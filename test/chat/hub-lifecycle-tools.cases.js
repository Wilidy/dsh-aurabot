import { dataDir } from '../../src/core/store/index.ts'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { startMockOneBot } from '../helpers/mock-onebot.js'
import { createFakeDsh } from '../helpers/fake-dsh.js'
import { saveConfig } from '../../src/core/config/index.ts'
import { OneBotError } from '../../packages/adapters/qq/onebot-v11/src/client.ts'
import { cleanupDir } from '../helpers/cleanup.js'
import { stickerTools } from '../../packages/modules/stickers/tools.ts'
import { createStickerStore } from '../../packages/modules/stickers/store.ts'

export function registerToolsTests({ root, BOT, OWNER, apply, image, OTHER, setup, ownerChat, deferred, createHub, config, CHAT, settle, png, event }) {
  test('#829 OneBot 私聊混发普通图片和表情，工具按真实会话轮次限额', async t => {
    t.mock.timers.enable({ apis: ['setTimeout'] })
    let build
    const received = []
    const cfg = config({
      stickers: { autoPickImages: true, collect: false, caption: false },
      chat: { inputWait: { mode: 'off' } },
    })
    const { hub, fake } = setup(t, {
      cfg,
      buildTools: where => build(where),
      brain: async ({ callTool }) => {
        const pick = image_no => callTool('aura-tool-save_sticker', { image_no, auto_pick: true, square: false })
        if (!received.length) received.push(await pick(2))
        received.push(await pick(1))
        return '<message>收到</message>'
      },
    })
    const directory = mkdtempSync(join(root, 'picture-'))
    const store = createStickerStore({ directory, dsh: {}, getConfig: () => cfg, log: console })
    t.after(() => { store.dispose(); cleanupDir(directory) })
    stickerTools({
      root: { config: cfg }, chat: hub, bots: { get: hub.bot }, turnFromOwner: hub.turnSendersAllOwner,
      services: { get: () => ({ level: () => 5 }) }, tool: builder => { build = builder },
    }, { live: () => true, pick: hub.bot, source: () => undefined, of: () => store })
    const ordinary = n => ({ type: 'image', data: { ...image(n).data, sub_type: 0 } })
    const send = async (id, parts) => {
      await hub.onMessage({ ...event('看图', parts), message_id: id })
      t.mock.timers.tick(15001)
      for (let i = 0; i < 20 && fake.turns.length < id; i++) await settle()
      assert.equal(fake.turns.length, id, fake.logs.slice(-3).join('\n'))
      await settle()
    }
    await send(1, [ordinary(1), image(2), ordinary(3)])
    assert.equal(received[0]?.ok, true, JSON.stringify(received))
    assert.match(received[1].message, /每轮/)
    await send(2, [])
    assert.equal(received[2]?.ok, true, JSON.stringify(received))
    assert.deepEqual(store.library().items.map(item => store.picture(item.md5).bytes), [png(1), png(3)])
  })

  test(
    '同一会话连续重载两轮：5 级主人仍能在群里改名单和收藏表情，普通成员不能改名单',
    { timeout: 180000 },
    async (t) => {
      const data = mkdtempSync(join(root, 'host-'))
      const previous = process.env.AURABOT_DATA_DIR
      process.env.AURABOT_DATA_DIR = data
      const gateway = await startMockOneBot({ selfId: BOT })
      const groupId = '555'
      const botId = 'adapter-onebot'
      const groupChat = `group:${groupId}#qq/${botId}`
      saveConfig({
        enabled: true,
        setupDone: true,
        owners: [{ platform: 'qq', botId, userId: OWNER, role: 5 }],
        modules: { [botId]: { enabled: true }, sandbox: { enabled: false } },
        ext: {
          [botId]: {
            selfId: BOT,
            wsUrl: gateway.wsUrl,
            wsToken: gateway.token,
            httpEnabled: true,
            httpUrl: gateway.httpUrl,
            httpToken: gateway.token,
          },
        },
        inboundAccess: { groups: [{ platform: 'qq', botId, id: groupId }] },
        bridge: { dshTools: true },
        stickers: {
          enabled: true,
          collect: true,
          fromGroups: true,
          collectWho: 'owner',
          autoChance: 0,
          caption: false,
        },
      })
      const fake = createFakeDsh({
        brain: async ({ text, callTool }) => {
          const request = [...text.matchAll(/(放行|移除)联系人(\d+)/g)].at(-1)
          assert.ok(request, '当前群消息应包含名单请求')
          const result = await callTool('aura-tool-chat_whitelist', {
            action: request[1] === '移除' ? 'remove' : 'add',
            kind: 'private',
            id: request[2],
          })
          if (result?.ok) await callTool('aura-tool-collect_sticker', { index: 1, name: '新表情' })
          return result?.ok ? '<message>名单已更新</message>' : '<message>无权修改</message>'
        },
      })
      t.after(async () => {
        fake.dispose()
        await gateway.close()
        if (previous === undefined) delete process.env.AURABOT_DATA_DIR
        else process.env.AURABOT_DATA_DIR = previous
        cleanupDir(data)
      })
      let mid = 0
      async function ask(userId, request, extra = []) {
        const before = fake.turns.length
        const sent = gateway.sent('send_group_msg').length
        gateway.push({
          message_type: 'group',
          sub_type: 'normal',
          group_id: Number(groupId),
          message_id: ++mid,
          user_id: Number(userId),
          sender: { user_id: Number(userId), nickname: userId === OWNER ? '主人' : '群友' },
          message: [
            { type: 'at', data: { qq: BOT } },
            { type: 'text', data: { text: request } },
            ...extra,
          ],
        })
        const expectedReply = userId === OWNER ? '名单已更新' : '无权修改'
        await t.waitFor(
          () =>
            assert.ok(
              gateway
                .sent('send_group_msg')
                .slice(sent)
                .some(
                  (call) =>
                    String(call.params.group_id) === groupId &&
                    call.params.message.some((part) => part.data.text?.trim() === expectedReply),
                ),
              '网关应收到本轮名单操作的回复',
            ),
          { timeout: 35000 },
        )
        assert.equal(fake.turns.length, before + 1)
        return fake.turns[before]
      }

      let originalAgent
      let previousTool
      for (let round = 0; round < 3; round++) {
        const api = apply(fake.ctx)
        await api.ready
        await t.waitFor(() => assert.equal(api.bots.get(botId, 'qq')?.status, 'online'), {
          timeout: 10000,
        })
        const listed = (id) =>
          api
            .getConfig()
            .inboundAccess.privateUsers.some(
              (row) => row.platform === 'qq' && row.botId === botId && row.id === id,
            )
        const contact = '30000003'
        const adding = round !== 1
        assert.equal(listed(contact), !adding, '重载应保留上一轮的名单状态')
        const turn = await ask(OWNER, `${adding ? '放行' : '移除'}联系人${contact}。`, [
          image(round + 1),
        ])
        for (const call of turn.toolCalls)
          assert.equal(call.result.ok, true, `${call.name}: ${call.result.message}`)
        assert.deepEqual(
          turn.toolCalls.map((call) => call.name),
          ['aura-tool-chat_whitelist', 'aura-tool-collect_sticker'],
        )
        assert.equal(listed(contact), adding, '主人工具必须写入当前实例的名单')
        const agent = fake.agents.get(turn.sessionId)
        if (round === 0) {
          originalAgent = agent
          agent.ctx.tools.register({ name: 'external-tool' })
          agent.ctx.systemPrompt.context({ name: 'external-context', text: () => '' })
          agent.ctx.tools.restrict({ deny: ['external-restriction'] })
        }
        assert.equal(agent, originalAgent, '两次重载都应复用同一群会话')
        assert.ok(agent.sections.has('aurabot:chat'))
        assert.ok(agent.denied.has('aura-tool-aurabot_qq_send'))
        const currentTool = agent.tools.get('aura-tool-chat_whitelist')
        assert.ok(currentTool)
        assert.notEqual(currentTool, previousTool, '必须绑定本次加载的工具')
        previousTool = currentTool
        assert.ok(api.hub.stickerOf(groupChat, 1), '当前群应能读取刚收到的表情')
        const library = (await fake.call(`/stickers?platform=qq&botId=${botId}&selfId=${BOT}`)).json()
        assert.equal(library.total, round + 1, '每次重载都应收藏本轮的新图片')
        const now = Date.now
        try {
          Date.now = () => now() + 31 * 60_000
          assert.equal(api.hub.stickerOf(groupChat, 1), null)
        } finally {
          Date.now = now
        }

        const deniedContact = '40000004'
        const guest = await ask(OTHER, `放行联系人${deniedContact}。`)
        assert.equal(guest.sessionId, turn.sessionId)
        assert.deepEqual(
          guest.toolCalls.map((call) => call.name),
          ['aura-tool-chat_whitelist'],
        )
        assert.equal(guest.toolCalls[0].args.id, deniedContact)
        assert.equal(guest.toolCalls[0].result.ok, false)
        assert.ok(!agent.tools.has('aura-tool-chat_whitelist'), '切回普通成员时应撤下主人的工具')
        assert.ok(!listed(deniedContact))
        fake.dispose()
        assert.deepEqual([...agent.tools.keys()], ['external-tool'])
        assert.deepEqual([...agent.contexts.keys()], ['external-context'])
        assert.deepEqual([...agent.denied], ['external-restriction'])
        assert.equal(fake.ctx.globalTools.size, 0)
        assert.doesNotThrow(() => api.hub.dispose(), '重复卸载应安全')
      }
      assert.ok(!fake.logs.some((line) => /already registered|dup aurabot_/.test(line)))
    },
  )

  test('会话恢复等待中卸载，恢复结果不能重新挂载工具或启动轮次', { timeout: 5000 }, async (t) => {
    const { hub, fake } = setup(t, { buildTools: () => [{ name: 'aura-tool-test-tool' }] })
    await hub.pushToSession(ownerChat, [{ type: 'text', text: '先建会话' }], OWNER)
    const agent = [...fake.agents.values()][0]
    const entered = deferred()
    const gate = deferred()
    t.after(() => gate.resolve())
    fake.ctx.agents.get = () => null
    fake.ctx.services.sessionController.resolveAgent = async () => {
      entered.resolve()
      await gate.promise
      return { agent }
    }
    const work = hub
      .pushToSession(ownerChat, [{ type: 'text', text: '等待恢复' }], OWNER)
      .catch((error) => error)
    await entered.promise
    hub.dispose()
    gate.resolve()
    assert.equal((await work).code, 'AURABOT_DISPOSED')
    assert.equal(agent.tools.size, 0)
    assert.equal(agent.contexts.size, 0)
    assert.equal(fake.turns.length, 1)
  })

  test('旧实例建会话或改名期间卸载，不能覆盖新实例的会话映射', { timeout: 5000 }, async (t) => {
    for (const phase of ['create', 'rename'])
      await t.test(phase, async (t) => {
        const { hub: oldHub, fake } = setup(t)
        const controller = fake.ctx.services.sessionController
        const original = controller[phase]
        const entered = deferred(),
          gate = deferred()
        t.after(() => gate.resolve())
        let first = true
        controller[phase] = async (...args) => {
          const result = await original(...args)
          if (first) {
            first = false
            entered.resolve()
            await gate.promise
          }
          return result
        }
        const oldWork = oldHub
          .pushToSession(ownerChat, [{ type: 'text', text: '旧会话' }], OWNER)
          .catch((error) => error)
        await entered.promise
        oldHub.dispose()
        const newHub = createHub({
          dsh: fake.ctx,
          getConfig: () => config(),
          log: { info() {}, warn() {}, debug() {}, error() {} },
          onebot: {
            async call() {
              return {}
            },
          },
        })
        t.after(() => newHub.dispose())
        await newHub.pushToSession(ownerChat, [{ type: 'text', text: '新会话' }], OWNER)
        const file = dataDir('sessions.json')
        const before = JSON.parse(readFileSync(file, 'utf8'))
        assert.ok(before.chats[CHAT]?.sessionId)
        gate.resolve()
        assert.equal((await oldWork).code, 'AURABOT_DISPOSED')
        assert.deepEqual(JSON.parse(readFileSync(file, 'utf8')), before)
        assert.equal(fake.turns.length, 1)
        assert.match(fake.turns[0].userText, /新会话/)
      })
  })

  test('后台轮次取得 agent 后卸载，不登记超时或启动 followup', { timeout: 5000 }, async (t) => {
    const timers = t.mock.method(globalThis, 'setTimeout')
    let hub
    const s = setup(t, {
      buildTools: () => {
        queueMicrotask(() => hub.dispose())
        return []
      },
    })
    hub = s.hub
    const result = await hub
      .runSystemTurn('between', '后台', '不应执行', { timeoutMs: 123456 })
      .catch((error) => error)
    assert.equal(result.code, 'AURABOT_DISPOSED')
    await settle()
    assert.equal(
      timers.mock.calls.some((call) => call.arguments[1] === 123456),
      false,
    )
    assert.equal(s.fake.turns.length, 0)
  })

  test('图片准入等待中卸载，随后完成的准入不能提交旧消息', { timeout: 5000 }, async (t) => {
    const { hub, fake } = setup(t)
    const entered = deferred()
    const gate = deferred()
    t.after(() => gate.resolve())
    fake.ctx.attachments.admitPromptContent = async (content) => {
      entered.resolve()
      await gate.promise
      return content
    }
    const work = hub
      .pushToSession(
        ownerChat,
        [
          { type: 'text', text: '图片' },
          { type: 'image', data: png(1) },
        ],
        OWNER,
      )
      .catch((error) => error)
    await entered.promise
    hub.dispose()
    gate.resolve()
    assert.equal((await work).code, 'AURABOT_DISPOSED')
    assert.equal(fake.turns.length, 0)
  })

  test('消息合并等待中卸载，计时结束和新消息均不能再启动旧轮次', { timeout: 5000 }, async (t) => {
    const { hub, fake } = setup(t, {
      cfg: config({ merge: { enabled: true, waitSec: 0.05, maxSec: 0.05 } }),
    })
    await hub.onMessage(event('先攒着'))
    hub.dispose()
    await new Promise((r) => setTimeout(r, 90))
    await hub.onMessage(event('卸载后才到达'))
    await settle()
    assert.equal(fake.agents.size, 0)
    assert.equal(fake.turns.length, 0)
  })

  test('卸载后消息不再记录流水或登记合并计时器', async (t) => {
    const timers = t.mock.method(globalThis, 'setTimeout')
    let activity = 0
    const s = setup(t, {
      cfg: config({ merge: { enabled: true, waitSec: 5, maxSec: 5 } }),
      onActivity: () => {
        activity++
      },
    })
    s.hub.dispose()
    await s.hub.onMessage(event('卸载后才到达'))
    assert.equal(activity, 0)
    assert.equal(s.hub.stats().received, 0)
    assert.deepEqual(s.hub.chatLogDays(), [])
    assert.equal(timers.mock.calls.length, 0)
  })

  test('消息挂钩等待中卸载，挂钩结束后不记录或安排轮次', async (t) => {
    const entered = deferred(),
      gate = deferred()
    t.after(() => gate.resolve())
    let activity = 0
    const s = setup(t, {
      hooks: {
        message: async () => {
          entered.resolve()
          await gate.promise
          return false
        },
      },
      onActivity: () => {
        activity++
      },
    })
    const work = s.hub.onMessage(event())
    await entered.promise
    s.hub.dispose()
    gate.resolve()
    await work
    assert.equal(activity, 0)
    assert.deepEqual(s.hub.chatLogDays(), [])
    assert.equal(s.fake.turns.length, 0)
  })

  test('卸载后不发文件，在途请求失败后也不进行 base64 回退', async (t) => {
    const entered = deferred(),
      gate = deferred()
    t.after(() => gate.resolve())
    const calls = []
    const file = join(root, 'lifecycle-file.txt')
    writeFileSync(file, '测试')
    const s = setup(t, {
      cfg: config({ files: { enabled: true, dirs: [root] } }),
      onebot: {
        async call(action, params) {
          calls.push({ action, params })
          entered.resolve()
          await gate.promise
          throw new OneBotError(action, { message: '网关拒绝', status: 'failed' })
        },
      },
    })
    const work = s.hub.sendFile(CHAT, file)
    await entered.promise
    s.hub.dispose()
    gate.resolve()
    assert.equal(await work, null)
    assert.equal(await s.hub.sendFile(CHAT, file), null)
    assert.equal(calls.length, 1)
    assert.equal(s.hub.stats().sent, 0)
    assert.equal(s.hub.stats().errors, 0)
  })

  test('发送挂钩等待中卸载，挂钩完成后不再向网关发送', { timeout: 5000 }, async (t) => {
    const entered = deferred()
    const gate = deferred()
    t.after(() => gate.resolve())
    const { hub, calls } = setup(t, {
      cfg: config({}),
      hooks: {
        send: async (message) => {
          entered.resolve()
          await gate.promise
          return message
        },
      },
    })
    const work = hub.sendText(CHAT, '不应发出去')
    await entered.promise
    hub.dispose()
    gate.resolve()
    await work
    assert.equal(calls.length, 0)
  })
}
