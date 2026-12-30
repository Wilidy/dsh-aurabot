import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { normalize } from '../../src/core/config/index.ts'
import { createModules } from '../../src/core/module/kernel/create.ts'
import { personaDataDir, seedPersonas, personaScope } from '../../src/persona/personas.ts'
import { dataDir } from '../../src/core/store/index.ts'
import * as moodMod from '../../packages/modules/mood/index.ts'

export function registerMoodTests({ withTempDataDir, loadPanelComponents }) {
  test('旧 mood.json 首次迁移后人格共享情绪，各账号分别保留历史与原因，包括离线账号', async (t) => {
    withTempDataDir(t)
    seedPersonas(true)

    let cfg = normalize({
      enabled: true,
      persona: { current: 'dafeiyu', dataOwner: 'dafeiyu' },
      mood: { enabled: true, halfLifeHours: 24, base: 60, judge: false },
    })

    const legacyFile = personaDataDir(cfg, 'dafeiyu', 'mood.json')
    mkdirSync(join(legacyFile, '..'), { recursive: true })
    const now = Date.now()
    writeFileSync(
      legacyFile,
      JSON.stringify({
        value: 82,
        at: now,
        reason: '旧快照里被主人夸了',
        reasonAt: now,
        reasonChat: '',
        history: [{ at: now - 1000, from: 60, to: 82, reason: '旧快照里被主人夸了', chatId: '' }],
        emotions: { amused: 0.7 },
        emotionsAt: now,
      }),
      'utf8',
    )

    const connections = [
      {
        instanceId: 'adapter-onebot@a',
        platform: 'qq',
        id: 'bot-a',
        selfId: '10001',
        nickname: '大肥鱼A',
        avatar: 'https://example.com/a.png',
        status: 'online',
        stage: 'connected',
        enabled: true,
        adapterEnabled: true,
      },
      {
        instanceId: 'adapter-onebot@b',
        platform: 'qq',
        id: 'bot-b',
        selfId: '10002',
        nickname: '大肥鱼B',
        avatar: 'https://example.com/b.png',
        status: 'offline',
        stage: 'offline',
        reason: '已断开',
        enabled: true,
        adapterEnabled: true,
      },
    ]

    const mods = createModules({
      ctx: {},
      core: {
        http: {
          query(req) {
            return req.query || {}
          },
          body: async (req) => req.body || {},
          send() {},
        },
      },
      getConfig: () => cfg,
      setConfig() {},
      logger: {
        info() {},
        warn() {},
        debug() {},
        error() {},
        child() {
          return this
        },
      },
      version: '2.0.0',
      builtins: [{ id: 'mood', ...moodMod }],
      initialServices: {
        'bot-connections': { list: () => connections },
      },
    })
    t.after(() => mods.dispose())
    await mods.boot()

    const mood = mods.use('mood')
    assert.ok(mood)

    const stateA0 = mood.state({ platform: 'qq', botId: 'bot-a' })
    const stateB0 = mood.state({ platform: 'qq', botId: 'bot-b' })
    assert.equal(stateA0.value, 82)
    assert.equal(stateB0.value, 82)
    assert.equal(stateA0.reason, '旧快照里被主人夸了')
    assert.equal(stateB0.reason, '旧快照里被主人夸了')
    assert.ok(existsSync(dataDir('module-homes', 'mood', 'data', 'bots', 'qq', 'bot-a', 'mood.json')))
    assert.ok(existsSync(dataDir('module-homes', 'mood', 'data', 'bots', 'qq', 'bot-b', 'mood.json')))

    mood.nudge(12, '只夸了机器人 A', 'private:u1#qq/bot-a', { platform: 'qq', botId: 'bot-a' })
    mood.feel('excited', { bot: { platform: 'qq', botId: 'bot-a' }, weight: 0.9 })
    const beforePressure = mood.state({ platform: 'qq', botId: 'bot-a' }).affect.pressure
    mood.nudge(-25, '机器人 B 被冷落了', 'private:u2#qq/bot-b', { platform: 'qq', botId: 'bot-b' })

    const botsRes = await mods.handle('/aurabot/api/mood/bots', { method: 'GET', query: {} }, {})
    assert.equal(botsRes.ok, true)
    assert.equal(botsRes.bots.length, 2, '/mood/bots 应包含在线与离线机器人')
    const rowA = botsRes.bots.find((b) => b.botId === 'bot-a')
    const rowB = botsRes.bots.find((b) => b.botId === 'bot-b')
    assert.equal(rowA.value, 94)
    assert.equal(rowA.reason, '只夸了机器人 A')
    assert.equal(rowA.personaId, 'dafeiyu')
    assert.equal(rowA.personaName, '小鲸鱼')
    assert.equal(rowA.history, undefined, '/mood/bots 摘要不夹带完整 history')
    assert.equal(rowB.value, 57)
    assert.equal(rowA.affect.value, rowB.affect.value)
    assert.ok(rowA.affect.pressure > beforePressure)
    assert.ok(!JSON.stringify(rowB.affect).includes('机器人 A'))
    assert.equal(mood.current({ platform: 'qq', botId: 'bot-a' }), rowB.affect.value)
    assert.equal(rowB.reason, '机器人 B 被冷落了')
    assert.equal(rowB.status, 'offline')

    const histA = await mods.handle(
      '/aurabot/api/mood/history',
      { method: 'GET', query: { platform: 'qq', botId: 'bot-a' } },
      {},
    )
    const histB = await mods.handle(
      '/aurabot/api/mood/history',
      { method: 'GET', query: { platform: 'qq', botId: 'bot-b' } },
      {},
    )
    assert.equal(histA.history[0].reason, '只夸了机器人 A')
    assert.equal(histB.history[0].reason, '机器人 B 被冷落了')
    const outside = { platform: 'qq', botId: 'adapter-onebot@shared' }
    const inside = { platform: 'qq', botId: 'adapter-onebot-notrainmeow@shared' }
    mood.nudge(3, '共同的心情', 'private:u1#qq/' + inside.botId, inside)
    assert.notEqual(mood.state(outside).reason, '共同的心情')
    mood.nudge(-4, '外置更新', 'private:u1#qq/' + outside.botId, outside)
    assert.equal(mood.state(inside).reason, '共同的心情')
    assert.equal(mood.state({ platform: 'qq', botId: 'adapter-onebot@other' }).value, 82)
    assert.ok(!histA.history.some((h) => h.reason === '机器人 B 被冷落了'))
    assert.ok(!histB.history.some((h) => h.reason === '只夸了机器人 A'))
    const account = { platform: 'qq', botId: 'bot-a' }
    const first = mood.current(account)
    personaScope.run('another-persona', () => {
      const second = mood.state(account)
      assert.equal(second.affect.value, 60)
      assert.equal(second.reason, '')
      assert.equal(second.history.length, 0)
      mood.nudge(4, '另一个人格的经历', 'private:u1#qq/bot-a', account)
      assert.equal(mood.current(account), 64)
    })
    assert.equal(mood.current(account), first)
    assert.equal(mood.state(account).reason, '只夸了机器人 A')

    cfg = { ...cfg, adapterChat: { 'adapter-onebot@a': { personaId: 'another-persona' } } }
    const selected = mood.listBots()
    assert.equal(selected.find(b => b.botId === 'bot-a').personaId, 'another-persona')
    assert.equal(selected.find(b => b.botId === 'bot-a').reason, '另一个人格的经历')
    assert.equal(selected.find(b => b.botId === 'bot-b').personaId, 'dafeiyu')
    const rebound = await mods.handle('/aurabot/api/mood/history', { method: 'GET', query: account }, {})
    assert.ok(rebound.history.some(h => h.reason === '另一个人格的经历'))
    assert.ok(!rebound.history.some(h => h.reason === '只夸了机器人 A'))
    cfg = { ...cfg, adapterChat: {} }
    assert.equal(mood.listBots().find(b => b.botId === 'bot-a').reason, '只夸了机器人 A')
  })

  test('概览页与心情页共用 bot 心情数据源：账号与心情合并、操作与禁用逻辑、心情隔离与同人格提示', async () => {
    const historyByBot = {
      'bot-a': [{ at: Date.now() - 30_000, from: 60, to: 88, reason: 'A 被夸可爱' }],
      'bot-b': [{ at: Date.now() - 20_000, from: 60, to: 41, reason: 'B 没人理' }],
      'bot-c': [{ at: Date.now() - 10_000, from: 60, to: 62, reason: 'C 很平静' }],
    }
    const moodBotsPayload = [
      {
        platform: 'qq',
        botId: 'bot-a',
        instanceId: 'adapter-onebot@a',
        selfId: '10001',
        nickname: '大肥鱼A',
        status: 'online',
        stage: 'connected',
        personaId: 'dafeiyu',
        personaName: '大肥鱼',
        value: 88,
        label: '超开心',
        reason: 'A 被夸可爱',
        emotions: { excited: 0.85 },
        emotionsItems: [{ key: 'excited', label: '兴奋', icon: '🤩', value: 0.85 }],
        emotionTop: { key: 'excited', label: '兴奋', icon: '🤩', value: 0.85 },
      },
      {
        platform: 'qq',
        botId: 'bot-b',
        instanceId: 'adapter-onebot@b',
        selfId: '10002',
        nickname: '大肥鱼B',
        status: 'online',
        stage: 'connected',
        personaId: 'dafeiyu',
        personaName: '大肥鱼',
        value: 41,
        label: '有点低落',
        reason: 'B 没人理',
        emotions: { lonely: 0.72 },
        emotionsItems: [{ key: 'lonely', label: '寂寞', icon: '😔', value: 0.72 }],
        emotionTop: { key: 'lonely', label: '寂寞', icon: '😔', value: 0.72 },
      },
      {
        platform: 'telegram',
        botId: 'bot-c',
        instanceId: 'adapter-telegram@c',
        selfId: 'tg-999',
        nickname: '离线小鱼',
        status: 'offline',
        stage: 'offline',
        personaId: 'xiaohui',
        personaName: '小绘精灵',
        value: 62,
        label: '平平常常',
        reason: 'C 很平静',
        emotions: {},
        emotionsItems: [{ key: 'content', label: '平静', icon: '😊', value: 0.3 }],
        emotionTop: null,
      },
    ]

    const { React, render, findAll, text, fetchCalls, dialogs } = loadPanelComponents((url) => {
      if (url.includes('/mood/bots')) return { ok: true, bots: moodBotsPayload }
      if (url.includes('/mood/history')) {
        const q = new URL(url, 'http://localhost').searchParams
        return { ok: true, history: historyByBot[q.get('botId')] || [] }
      }
      if (url.includes('/sessions/reset')) return { ok: true, message: '已重置' }
      if (url.includes('/purpose/fire')) return { ok: true, message: '已经去找你了' }
      return { ok: true }
    })

    const sharedState = {
      version: '2.0.0',
      config: {
        enabled: true,
        debug: false,
        persona: {
          current: 'dafeiyu',
          bindings: [{ platform: 'telegram', botId: 'bot-c', persona: 'xiaohui' }],
        },
        owners: [
          { platform: 'qq', botId: 'bot-a', userId: 'owner-sub', role: 4, note: '副主人' },
          { platform: 'qq', botId: 'bot-a', userId: 'owner-main', role: 5, note: '主主人' },

          { platform: 'telegram', botId: 'bot-c', userId: 'tg-owner', role: 5 },
        ],
        mood: { enabled: true, halfLifeHours: 3, base: 60, judge: false, emotions: [] },
        memory: { adaptStyle: true, keepChatlogDays: 7, mergeGroups: false },
      },
      connections: [
        {
          instanceId: 'adapter-onebot@a',
          platform: 'qq',
          id: 'bot-a',
          selfId: '10001',
          nickname: '大肥鱼A',
          status: 'online',
          stage: 'connected',
          enabled: true,
          adapterEnabled: true,
        },
        {
          instanceId: 'adapter-onebot@b',
          platform: 'qq',
          id: 'bot-b',
          selfId: '10002',
          nickname: '大肥鱼B',
          status: 'online',
          stage: 'connected',
          enabled: true,
          adapterEnabled: true,
        },
        {
          instanceId: 'adapter-telegram@c',
          platform: 'telegram',
          id: 'bot-c',
          selfId: 'tg-999',
          nickname: '离线小鱼',
          status: 'offline',
          stage: 'offline',
          reason: '已断开',
          enabled: true,
          adapterEnabled: true,
        },
      ],
      personas: [
        { id: 'dafeiyu', name: '大肥鱼' },
        { id: 'xiaohui', name: '小绘精灵' },
      ],
      modules: [
        { id: 'mood', running: 'builtin' },
        { id: 'purpose', running: 'builtin' },
        { id: 'memory', running: 'builtin' },
      ],
      mood: moodBotsPayload[0],
      moodBots: moodBotsPayload,
      stats: { received: 10, sent: 8 },
      sessions: {},
    }

    const overviewProps = {
      overviewMode: 'dashboard',
      st: sharedState,
      boot: { version: '2.0.0' },
      toast() {},
      go() {},
      reload: async () => {},
      runState: { cls: 'ok', text: '在线' },
      toggleRuntime() {},
    }
    const ovTree = render('Overview', overviewProps)
    const ovText = text(ovTree)
    assert.doesNotMatch(ovText, /给主人发一条自测/, '概览页必须删除“给主人发一条自测”')
    assert.doesNotMatch(ovText, /此刻心情/, '概览页底部不应再有重复的全局“此刻心情”卡')

    const rows = findAll(ovTree, n => n.props?.className === 'ab-ov-bot-row')
    assert.equal(rows.length, sharedState.connections.length, '账号与会话同一行，离线账号也可查')
    assert.match(text(rows[0]), /大肥鱼A.*10001.*超开心.*88 \/ 100/)
    assert.match(text(rows[1]), /大肥鱼B.*10002.*有点低落.*41 \/ 100/)
    assert.match(text(rows[2]), /离线小鱼.*tg-999.*平平常常.*62 \/ 100/)

    const scores = rows.flatMap((row) => findAll(row, (n) => n.props?.className === 'ab-ov-mood-value'))
    assert.deepEqual(
      scores.map((m) => text(m)),
      ['88 / 100', '41 / 100', '62 / 100'],
    )

    const ownerSelect = findAll(
      rows[0],
      (n) => n.props?.role === 'combobox' && n.props['aria-label']?.includes('联系的主人'),
    )[0]
    assert.ok(ownerSelect, '多主人时应显示行内选择器')
    assert.match(text(ownerSelect), /主主人|owner-main/, '多主人时默认选中主主人')

    const fireBtnA = findAll(rows[0], (n) => n.type === 'button' && text(n) === '主动私聊')[0]
    assert.ok(fireBtnA && !fireBtnA.props.disabled)
    await fireBtnA.props.onClick()
    const fireCall = fetchCalls.find((c) => c.url.includes('/purpose/fire'))
    assert.deepEqual(fireCall.body, {
      target: { platform: 'qq', botId: 'bot-a', type: 'private', id: 'owner-main', selfId: '10001' },
    })

    const resetBtnA = findAll(rows[0], (n) => n.type === 'button' && text(n) === '重新开始会话')[0]
    assert.ok(resetBtnA && !resetBtnA.props.disabled)
    await resetBtnA.props.onClick()
    assert.equal(dialogs.length, 1, '重新开始会话应弹出确认弹窗')
    assert.equal(dialogs[0].attrs['aria-label'], '重新开始会话')
    assert.equal(dialogs[0].children.at(-1).children.find(b => b.className.includes('primary')).textContent, '取消')
    const resetCall = fetchCalls.find((c) => c.url.includes('/sessions/reset'))
    assert.deepEqual(resetCall.body, {
      platform: 'qq',
      botId: 'bot-a',
      selfId: '10001',
      resetUsage: true,
    })

    const resetAll = findAll(ovTree, (n) => n.type === 'button' && text(n) === '重新开始所有会话')[0]
    await resetAll.props.onClick()
    assert.equal(dialogs.length, 2)
    assert.equal(dialogs[1].attrs['aria-label'], '重新开始所有会话')
    const batch = fetchCalls.filter((c) => c.url.includes('/sessions/reset')).slice(1)
    assert.deepEqual(batch.map((c) => c.body), sharedState.connections.map(({ platform, id, selfId }) => ({
      platform, botId: id, selfId, resetUsage: true,
    })))

    const bindBtnB = findAll(rows[1], (n) => n.type === 'button' && text(n) === '待绑定主人')[0]
    assert.ok(bindBtnB && !bindBtnB.props.disabled)
    assert.doesNotMatch(text(rows[1]), /主动私聊/)

    const resetBtnC = findAll(rows[2], (n) => n.type === 'button' && text(n) === '重新开始会话')[0]
    const fireBtnC = findAll(rows[2], (n) => n.type === 'button' && text(n) === '主动私聊')[0]
    assert.equal(resetBtnC.props.disabled, true)
    assert.equal(fireBtnC.props.disabled, true)
    assert.match(text(rows[2]), /机器人当前离线/)

    fetchCalls.length = 0
    const off = render('Overview', { ...overviewProps, st: { ...sharedState, modules: [] } }, { clear: true })
    React.runEffects()
    assert.doesNotMatch(text(off), /主动私聊|心情|A 被夸可爱/)
    assert.match(text(off), /重新开始会话/)
    assert.ok(!fetchCalls.some(c => c.url.includes('/mood/')))

    fetchCalls.length = 0
    const moodProps = {
      st: sharedState,
      draft: sharedState.config,
      setDraft() {},
      toast() {},
    }
    let moodTree = render('Mood', moodProps, { clear: true })
    React.runEffects()
    await new Promise((resolve) => setImmediate(resolve))
    moodTree = render('Mood', moodProps, { clear: false })

    const moodTextA = text(moodTree)
    assert.match(moodTextA, /当前机器人：大肥鱼A/)
    assert.match(moodTextA, /当前人格：大肥鱼/)
    assert.match(moodTextA, /心情随人格共享，原因和历史仅在各自账号保留/)
    assert.match(moodTextA, /88 \/ 100/, '心情页与概览页对 bot-a 显示一致')
    assert.match(moodTextA, /A 被夸可爱/)
    assert.match(moodTextA, /兴奋/)
    assert.ok(fetchCalls.some((c) => c.url.includes('/mood/history?platform=qq&botId=bot-a')))

    const botTabs = findAll(moodTree, (n) => n.type === 'button' && n.props?.role === 'tab')
    assert.equal(botTabs.length, 3)
    botTabs[1].props.onClick()
    moodTree = render('Mood', moodProps, { clear: false })
    React.runEffects()
    await new Promise((resolve) => setImmediate(resolve))
    moodTree = render('Mood', moodProps, { clear: false })

    const moodTextB = text(moodTree)
    assert.match(moodTextB, /当前机器人：大肥鱼B/)
    assert.match(moodTextB, /当前人格：大肥鱼/)
    assert.match(moodTextB, /心情随人格共享，原因和历史仅在各自账号保留/)
    assert.match(moodTextB, /41 \/ 100/, '心情页与概览页对 bot-b 显示一致')
    assert.match(moodTextB, /有点低落/)
    assert.match(moodTextB, /B 没人理/)
    assert.match(moodTextB, /寂寞/)
    assert.ok(fetchCalls.some((c) => c.url.includes('/mood/history?platform=qq&botId=bot-b')))

    const botTabs2 = findAll(moodTree, (n) => n.type === 'button' && n.props?.role === 'tab')
    botTabs2[2].props.onClick()
    moodTree = render('Mood', moodProps, { clear: false })
    assert.match(text(moodTree), /当前机器人：离线小鱼/)
    assert.match(text(moodTree), /当前人格：小绘精灵/)
    assert.doesNotMatch(text(moodTree), /心情随人格共享/)
  })
}
