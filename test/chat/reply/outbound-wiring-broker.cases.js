import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createOutboundPolicy } from '../../../src/chat/policy/outbound/index.ts'
import { scopeCoreForModule } from '../../../src/core/module/index.ts'

export function registerBrokerTests({ makeBroker, makeHub }, fixture) {
  test('broker 档：白名单模块显式声明 turnNotice 时直发不经代发决断', async (t) => {
    const { counters, submitted, sent, state, scopedFor } = makeBroker(t)
    const scoped = scopedFor('imagegen')
    const r = await scoped.hub.sendText(
      'private:10001#qq/adapter-onebot',
      '哟 憋半天是想要这款 行 给你画 别太兴奋',
      undefined,
      undefined,
      undefined,
      { turnNotice: true },
    )
    assert.deepEqual(r, { message_id: 'm1' }, '回合内直发返回真实发送回执（sendText 立刻完成）')
    assert.equal(sent.length, 1, '这条真的发到 QQ 了')
    assert.equal(submitted.length, 0, '不进代发决断——慢工具兜底与代发不会再重复同一句话')
    assert.equal(counters.reserves, 0, '回合内直发不占策略源额度')

    state.inTurn = false
    const r2 = await scoped.hub.sendText(
      'private:10001#qq/adapter-onebot',
      '抖音日报来了',
      undefined,
      undefined,
      undefined,
      { turnNotice: true },
    )
    assert.ok(r2, '回合结束后的发送照旧走代发')
    assert.deepEqual(submitted, [{ to: 'private:10001#qq/adapter-onebot', text: '抖音日报来了' }])
    assert.equal(sent.length, 1, '代发路径不直接调 hub')
  })

  test('broker 档：非白名单模块在她回合内仍受代发治理（闸门不被回合窗口整体旁路）', async (t) => {
    const { counters, submitted, sent, state, scopedFor } = makeBroker(t)

    const douyin = scopedFor('douyin')
    const r = await douyin.hub.sendText(
      'private:10001#qq/adapter-onebot',
      '抖音日报来了',
      undefined,
      undefined,
      undefined,
      { turnNotice: true },
    )
    assert.ok(r, '照旧走代发并返回真值')
    assert.deepEqual(
      submitted,
      [{ to: 'private:10001#qq/adapter-onebot', text: '抖音日报来了' }],
      '仍进代发决断',
    )
    assert.equal(sent.length, 0, '非白名单模块不得在回合内直发')
    assert.equal(state.inTurn, true, '前提：此刻她的回合确实在跑（否则这条用例测不到旁路风险）')
  })

  test('broker 档：白名单模块不声明 turnNotice 时，回合内也照旧走代发', async (t) => {
    const { submitted, sent, scopedFor } = makeBroker(t)
    const scoped = scopedFor('imagegen')
    const r = await scoped.hub.sendText('private:10001#qq/adapter-onebot', '抖音日报来了')
    assert.ok(r, '没声明就按普通主动发言处理')
    assert.deepEqual(
      submitted,
      [{ to: 'private:10001#qq/adapter-onebot', text: '抖音日报来了' }],
      '未声明标记 → 走代发',
    )
    assert.equal(sent.length, 0)
  })

  test('broker 档：决断不发 + 日志口各种坏形态都不炸链路（2026-11-06 生产 TypeError 回归）', async (t) => {
    const svc = createOutboundPolicy({
      getConfig: () => ({
        owners: [{ platform: 'qq', userId: '10001' }],
        ext: { outboundPolicy: { tier: 'broker' } },
      }),
      dataDir: null,
      hooks: { fsSync: false },
    })
    svc.registerPolicySource({
      name: 'purpose',
      state: () => 'ready',
      ready: () => true,
      reserve: () => ({ ok: true, reserveId: 'r1' }),
      commit: () => ({ ok: true }),
      release: () => ({ ok: true }),
    })
    svc.setDeliverer(async () => false, '决断不发：deliverer 返回 false')
    const { hub } = makeHub(t)

    const badLogs = [
      undefined,
      {},
      { warn: 42 },
      {
        warn: () => {
          throw new Error('日志器炸了')
        },
      },
    ]
    for (const log of badLogs) {
      const core = { hub, outbound: svc, logger: log }
      const scoped = scopeCoreForModule(core, 'probe-badlog')
      const r = await scoped.hub.sendText('private:10001#qq/adapter-onebot', '决断不发的一条')
      assert.equal(
        r,
        null,
        `决断不发返回 null（log 形态：${log === undefined ? 'undefined' : JSON.stringify(Object.keys(log))}）`,
      )
    }
  })

  test('broker 档：代发本身抛异常也收敛成 null（异常路径不让链路炸）', async (t) => {
    const svc = createOutboundPolicy({
      getConfig: () => ({
        owners: [{ platform: 'qq', userId: '10001' }],
        ext: { outboundPolicy: { tier: 'broker' } },
      }),
      dataDir: null,
      hooks: { fsSync: false },
    })
    svc.registerPolicySource({
      name: 'purpose',
      state: () => 'ready',
      ready: () => true,
      reserve: () => ({ ok: true, reserveId: 'r1' }),
      commit: () => ({ ok: true }),
      release: () => ({ ok: true }),
    })

    svc.submit = async () => {
      throw new Error('宿主代发器崩了')
    }
    const { hub } = makeHub(t)

    const core = {
      hub,
      outbound: svc,
      logger: {
        child: () => ({
          warn: () => {
            throw new Error('日志器也炸了')
          },
        }),
      },
    }
    const scoped = scopeCoreForModule(core, 'probe-delegate-throw')
    const r = await scoped.hub.sendText('private:10001#qq/adapter-onebot', '代发异常的一条')
    assert.equal(r, null, '代发抛异常收敛为 null')
  })

  test('broker 档：群聊 / 朋友私聊不走代发（保持原路径）', async (t) => {
    const svc = createOutboundPolicy({
      getConfig: () => ({
        owners: [{ platform: 'qq', userId: '10001' }],
        ext: { outboundPolicy: { tier: 'broker' } },
      }),
      dataDir: null,
      hooks: { fsSync: false },
    })
    svc.registerPolicySource({
      name: 'purpose',
      state: () => 'ready',
      ready: () => true,
      reserve: () => ({ ok: true, reserveId: 'r1' }),
      commit: () => ({ ok: true }),
      release: () => ({ ok: true }),
    })
    const submitted = []
    svc.setDeliverer(async (to, text) => {
      submitted.push({ to, text })
      return true
    })
    const { api } = await fixture.startProbeModule(t, { outbound: svc }, 'probe-scope')
    await api.sendText('group:555#qq/adapter-onebot', '群里说话')
    assert.equal(submitted.length, 0, '群消息不代发')
    await api.sendText('private:20000#qq/adapter-onebot', '给朋友')
    assert.equal(submitted.length, 0, '朋友私聊不代发')
  })

  test('gate 档：模块快捷发送保持原样（只判定放行，不改走代发）', async (t) => {
    const svc = createOutboundPolicy({
      getConfig: () => ({
        owners: [{ platform: 'qq', userId: '10001' }],
        ext: { outboundPolicy: { tier: 'gate' } },
      }),
      dataDir: null,
      hooks: { fsSync: false },
    })
    svc.registerPolicySource({
      name: 'purpose',
      state: () => 'ready',
      ready: () => true,
      reserve: () => ({ ok: true, reserveId: 'r1' }),
      commit: () => ({ ok: true }),
      release: () => ({ ok: true }),
    })
    const submitted = []
    svc.setDeliverer(async (to, text) => {
      submitted.push({ to, text })
      return true
    })
    const { api, sends } = await fixture.startProbeModule(t, { outbound: svc }, 'probe-gate')
    const r = await api.sendText('private:10001#qq/adapter-onebot', 'gate 档直发')
    assert.deepEqual(r, { message_id: 1 }, 'gate 档照旧直接调 hub')
    assert.equal(sends.length, 1, 'gate 档不代发')
    assert.equal(submitted.length, 0)
  })

  test('broker 档：图片（无可审文本）被策略源拒绝也照发（识别不了就直发）', async (t) => {
    const svc = createOutboundPolicy({
      getConfig: () => ({
        owners: [{ platform: 'qq', userId: '10001' }],
        ext: { outboundPolicy: { tier: 'broker' } },
      }),
      dataDir: null,
      hooks: { fsSync: false },
    })
    let reserves = 0
    svc.registerPolicySource({
      name: 'purpose',
      state: () => 'ready',
      ready: () => true,
      reserve: () => {
        reserves++
        return { ok: false, reason: 'quiet' }
      },
      commit: () => ({ ok: true }),
      release: () => ({ ok: true }),
    })
    const { api } = await fixture.startProbeModule(t, { outbound: svc }, 'probe-img-quiet')
    const r = await api.sendImage('private:10001#qq/adapter-onebot', 'base64://abc')
    assert.deepEqual(r, { message_id: 3 }, '策略源说不发，图片也直发出去（识别不了就直发）')
    assert.equal(reserves, 0, '直发口径不进门闸、不碰策略源')
  })

  test('broker 档：放行的图片发送不占策略源额度（与代发同口径，不 reserve 不结算）', async (t) => {
    const svc = createOutboundPolicy({
      getConfig: () => ({
        owners: [{ platform: 'qq', userId: '10001' }],
        ext: { outboundPolicy: { tier: 'broker' } },
      }),
      dataDir: null,
      hooks: { fsSync: false },
    })
    const reserves = []
    const commits = []
    const releases = []
    svc.registerPolicySource({
      name: 'purpose',
      state: () => 'ready',
      ready: () => true,
      reserve: () => {
        reserves.push(1)
        return { ok: true, reserveId: 'r1' }
      },
      commit: (id, p) => {
        commits.push([id, p])
        return { ok: true }
      },
      release: (id, p) => {
        releases.push([id, p])
        return { ok: true }
      },
    })
    const { api } = await fixture.startProbeModule(t, { outbound: svc }, 'probe-img-release')
    const r = await api.sendFile('private:10001#qq/adapter-onebot', 'C:/a.zip')
    assert.deepEqual(r, { message_id: 4 }, '图片照常发出')
    assert.equal(reserves.length, 0, '直发口径不 reserve（不占额度）')
    assert.equal(commits.length, 0)
    assert.equal(releases.length, 0)
  })

  test('broker 档：纯文本被策略源拒绝仍拦下（文本走门闸 + 代发决断，口径不变）', async (t) => {
    const svc = createOutboundPolicy({
      getConfig: () => ({
        owners: [{ platform: 'qq', userId: '10001' }],
        ext: { outboundPolicy: { tier: 'broker' } },
      }),
      dataDir: null,
      hooks: { fsSync: false },
    })
    svc.registerPolicySource({
      name: 'purpose',
      state: () => 'ready',
      ready: () => true,
      reserve: () => ({ ok: false, reason: 'budget' }),
      commit: () => ({ ok: true }),
      release: () => ({ ok: true }),
    })
    const { api, sends } = await fixture.startProbeModule(t, { outbound: svc }, 'probe-text-deny')
    const r = await api.sendText('private:10001#qq/adapter-onebot', '主动私聊主人')
    assert.equal(r, null, '纯文本被拒仍返回 null（旧真值语义）')
    assert.equal(sends.length, 0, '纯文本不能绕过门闸直发')
  })

  test('gate 档：图片被策略源拒绝仍拦下（直发口径只对 broker 生效）', async (t) => {
    const svc = createOutboundPolicy({
      getConfig: () => ({
        owners: [{ platform: 'qq', userId: '10001' }],
        ext: { outboundPolicy: { tier: 'gate' } },
      }),
      dataDir: null,
      hooks: { fsSync: false },
    })
    svc.registerPolicySource({
      name: 'purpose',
      state: () => 'ready',
      ready: () => true,
      reserve: () => ({ ok: false, reason: 'quiet' }),
      commit: () => ({ ok: true }),
      release: () => ({ ok: true }),
    })
    const { api } = await fixture.startProbeModule(t, { outbound: svc }, 'probe-img-gate')
    const r = await api.sendImage('private:10001#qq/adapter-onebot', 'base64://abc')
    assert.equal(r, null, 'gate 档的判定语义不变：拒绝就是不发')
  })

  test('broker 档：图片发朋友（治理范围外）不触直发口径，照旧过门闸放行', async (t) => {
    const svc = createOutboundPolicy({
      getConfig: () => ({
        owners: [{ platform: 'qq', userId: '10001' }],
        ext: { outboundPolicy: { tier: 'broker' } },
      }),
      dataDir: null,
      hooks: { fsSync: false },
    })
    let reserves = 0
    svc.registerPolicySource({
      name: 'purpose',
      state: () => 'ready',
      ready: () => true,
      reserve: () => {
        reserves++
        return { ok: false, reason: 'quiet' }
      },
      commit: () => ({ ok: true }),
      release: () => ({ ok: true }),
    })
    const { api } = await fixture.startProbeModule(t, { outbound: svc }, 'probe-img-friend')
    const r = await api.sendImage('private:20000#qq/adapter-onebot', 'base64://abc')
    assert.deepEqual(r, { message_id: 3 }, '治理范围外（非主人私聊）admit 本就放行，照旧直发')
    assert.equal(reserves, 0, '范围外不 reserve（admit 的 out-of-scope 短路，行为不变）')
  })
}
