import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { setTimeout as delay } from 'node:timers/promises'
import { tempV2Dir } from '../helpers/v2-data.js'
import { startMockOneBot } from '../helpers/mock-onebot.js'
import { createFakeDsh } from '../helpers/fake-dsh.js'
import { prepareStorage } from '../../src/core/store/layout.ts'
import { canvasTree, writeSettings } from '../../src/core/config/state/files.ts'
import { personaScope, savePersona } from '../../src/persona/personas.ts'
import { roomKey } from '../../src/core/bot/room.ts'

test('后台思考与主动私聊按调用分组选择账号、聊天、人格和模型，撤权后丢弃迟到的结果', async t => {
  const previous = process.env.AURABOT_DATA_DIR
  const root = tempV2Dir(join(tmpdir(), 'canvas-background-'))
  process.env.AURABOT_DATA_DIR = root
  const userId = '10000001', selfId = '20000002', botId = 'adapter-onebot'
  const target = { type: 'private', platform: 'qq', id: userId, botId }
  const room = roomKey(target)
  const mock = await startMockOneBot({ selfId })
  const started = Promise.withResolvers(), resume = Promise.withResolvers()
  const fake = createFakeDsh({ brain: async ({ text }) => {
    if (text?.includes('迟到')) {
      started.resolve()
      await resume.promise
    }
    return '<message>已准备好</message>'
  } })
  t.after(async () => {
    resume.resolve()
    await fake.dispose()
    await mock.close()
    if (previous === undefined) delete process.env.AURABOT_DATA_DIR
    else process.env.AURABOT_DATA_DIR = previous
  })
  prepareStorage()
  const name = 'background-probe'
  const folder = join(root, 'data', 'modules', name)
  mkdirSync(folder, { recursive: true })
  writeFileSync(join(folder, 'package.json'), JSON.stringify({
    name, version: '1.0.0', type: 'module', main: 'index.mjs', aurabot: { api: 3 },
  }))
  writeFileSync(join(folder, 'index.mjs'), `
    export function apply(ctx) {
      ctx.server.post('/run', async req => {
        const { target, room, kind, prompt } = await ctx.server.body(req)
        const scope = ctx.chat.backgroundScope(target)
        const model = ctx.chat.modelFor({ roomTarget: target })
        try {
          if (kind === 'history') return {
            journal: await ctx.chatLog.read(target, prompt),
            timeline: ctx.get('room-timeline').read(target, scope.selfId, scope.persona),
          }
          const result = kind === 'think'
            ? await ctx.think(ctx.bots.get(target.botId, target.platform), target, prompt, { noTools: true })
            : await ctx.chat.runTurnInChat(room, prompt, { noTools: true, suppressDelivery: true })
          return { scope, model, result }
        } catch (error) {
          return { error: error.message }
        }
      })
    }
  `)
  for (const id of ['home', 'work']) savePersona(id, { name: id, body: '本次测试人格' + id })
  const extra = config => [{ id: 'work', enabled: true, detached: true, config }]
  const filter = value => ({ rule: { field: 'userId', op: 'eq', value } })
  writeSettings({
    enabled: true, setupDone: true, owners: [{ platform: 'qq', botId, userId }],
    inboundAccess: { privateUsers: [{ platform: 'qq', botId, id: userId }] },
    persona: { current: 'home' }, speakUp: { enabled: true, reminderEnabled: true },
    modules: { purpose: { enabled: true }, [name]: { enabled: true }, [botId]: { enabled: true, instanceBotIds: [botId] },
      chat: { enabled: true }, persona: { enabled: true }, llm: { enabled: true }, filter: { enabled: true } },
    ext: {
      purpose: { enabled: true },
      [botId]: { selfId, httpEnabled: true, httpUrl: mock.httpUrl, wsUrl: mock.wsUrl, httpToken: mock.token, wsToken: mock.token },
      chat: { instances: extra({}) }, filter: filter(userId),
      persona: { personaId: 'home', instances: extra({ personaId: 'work' }) },
      llm: { provider: 'fake', model: 'fake-1', instances: extra({ provider: 'fake', model: 'm-owner' }) },
    },
  }, {})
  const tree = canvasTree({ type: 'add', label: '工作', parentId: canvasTree().rootId }, canvasTree().revision)
  const groupId = tree.groups.find(row => row.label === '工作').id
  for (const row of tree.instances.filter(row => row.instance === 'work' || ['filter', name].includes(row.moduleId)))
    canvasTree({ type: 'move', id: row.id, groupId }, canvasTree().revision)
  const app = (await import('../../packages/app/index.ts')).apply(fake.ctx)
  await app.ready
  await fake.call('/bots/reconnect', { instance: botId })
  for (let i = 0; i < 120 && !mock.connected(); ++i) await delay(100)
  const debug = () => JSON.stringify(fake.logs.slice(-10))
  assert.ok(mock.connected(), debug())
  const invoke = async (kind, prompt) => (await fake.call('/ext/' + name + '/run', { target, room, kind, prompt })).json()
  assert.ok(app.modules.running(name), JSON.stringify(fake.logs.filter(s => s.includes(name))))
  const rootScope = app.hub.backgroundScope(target)
  assert.equal(rootScope?.persona, 'home', debug())
  for (const kind of ['think', 'draft']) {
    const answer = await invoke(kind, '覆盖测试' + kind)
    assert.equal(answer.scope?.chat, 'chat@work', JSON.stringify(answer) + debug())
    assert.equal(answer.scope.persona, 'work')
    assert.equal(answer.model?.model, 'm-owner')
    assert.ok(kind === 'think' ? answer.result.includes('已准备好') : answer.result.ok, JSON.stringify(answer))
    const turn = fake.turns.at(-1)
    assert.match(turn.ctxText, /本次测试人格work/)
    assert.doesNotMatch(turn.ctxText, /本次测试人格home/)
    assert.equal(turn.request.model, 'm-owner')
  }
  const chatUuid = instance => tree.instances.find(row => row.moduleId === 'chat' && (row.instance || '') === instance).id
  await personaScope.run('work', () => app.hub.logChat(room, '用户', '另一份聊天的后台记录', userId))
  const day = app.hub.chatLogDays().at(-1)
  const records = app.hub.chatLogOf(day).filter(row => row.personaId === 'work' && row.selfId === selfId)
  assert.equal(records.find(row => row.text.includes('覆盖测试think'))?.chatUuid, chatUuid('work'))
  assert.equal(records.find(row => row.text.includes('另一份聊天'))?.chatUuid, chatUuid(''))
  const history = await invoke('history', day)
  for (const rows of [history.journal, history.timeline?.messages]) {
    assert.ok(rows?.some(row => row.text.includes('覆盖测试think')), JSON.stringify(history))
    assert.ok(!rows.some(row => row.text.includes('另一份聊天')))
  }
  const probe = text => app.modules.runAs(name, () => app.hub.runSystemTurn('same', '同名任务', text,
    { key: 'daily', roomTarget: target, noTools: true }))
  await probe('分组任务')
  const work = fake.turns.at(-1)
  await app.hub.runSystemTurn('same', '同名任务', '根任务', { roomTarget: target, noTools: true, key: 'daily' })
  const home = fake.turns.at(-1)
  assert.notEqual(home.sessionId, work.sessionId)
  assert.match(home.ctxText, /本次测试人格home/)
  assert.match(work.ctxText, /本次测试人格work/)
  const purpose = app.modules.use('purpose', name)
  const select = () => purpose.select(target)
  const future = new Date(Date.now() + 2 * 86400000).toISOString().slice(0, 10) + ' 12:00'
  const reminder = select().addReminder(future, '根私聊提醒')
  assert.equal(reminder.ok, true, JSON.stringify(reminder))
  assert.equal(select().reminders()[0].id, reminder.id)
  const late = invoke('draft', '迟到的草稿')
  await Promise.race([started.promise, late.then(result => assert.fail(JSON.stringify(result)))])
  const cfg = app.getConfig()
  app.setConfig({ ...cfg, ext: { ...cfg.ext, filter: filter('someone-else') } })
  resume.resolve()
  const stale = await late
  assert.equal(stale.result?.ok, false, JSON.stringify(stale))
  assert.equal(select().reminders()[0].id, reminder.id)
  const before = fake.turns.length
  assert.match((await invoke('think', '已撤权')).error, /分组|范围/)
  assert.equal((await invoke('draft', '已撤权')).result.ok, false)
  assert.equal(fake.turns.length, before)
  app.setConfig(cfg)
  assert.equal(select().reminders()[0].id, reminder.id)
  app.modules.stop('chat@work')
  assert.equal(select().reminders()[0].id, reminder.id)
  assert.equal(app.hub.backgroundScope(target)?.chat, 'chat')
  assert.equal((await invoke('draft', '停用工作聊天')).result.ok, false)
  assert.equal(fake.turns.length, before)
  app.modules.stop('chat')
  assert.equal(select(), undefined)
  assert.equal(mock.calls.some(row => row.action === 'send_private_msg'), false)
})
