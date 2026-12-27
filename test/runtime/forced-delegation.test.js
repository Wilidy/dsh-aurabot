import { registerPermissionsTests } from './forced-delegation-permissions.cases.js'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { dataDir } from '../../src/core/store/index.ts'
import { mkdtempSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { cleanupDir } from '../helpers/cleanup.js'
import { normalize } from '../../src/core/config/index.ts'
import { createTasks } from '../../packages/modules/chat/subagent/tasks.ts'
import { taskFailure } from '../../packages/modules/chat/subagent/task-state.ts'
import { mainTool, childGuard } from '../../packages/modules/chat/subagent/policy.ts'

const room = 'group:123#qq/adapter-onebot'
const owner = '10001'
const scope = { platform: 'qq', botId: 'adapter-onebot' }
const tick = async (t, ms = 0) => {
  t.mock.timers.tick(ms)
  for (let i = 0; i < 5; i++) await new Promise(setImmediate)
}
const success = { stopReason: 'completed', output: [
  { type: 'reasoning', text: '内部推理' }, { type: 'text', text: 'receipt42' },
] }
function setup(t, options = {}) {
  const root = mkdtempSync(join(tmpdir(), 'aura-queue-'))
  const prev = process.env.AURABOT_DATA_DIR
  process.env.AURABOT_DATA_DIR = join(root, 'data')
  t.mock.timers.enable(options.clock ? { apis: ['setTimeout', 'Date'], now: options.clock } : { apis: ['setTimeout'] })
  const cfg = normalize({ enabled: true,
    inboundAccess: { groups: [{ platform: 'qq', id: '123' }] },
    workspaceDir: join(root, 'work'), owners: [{ platform: 'qq', userId: owner }],
    group: { ownerTools: 'owner' }, delegatedTaskMinutes: 1 })
  const calls = [], notices = [], interrupts = [], files = []
  const ctx = { room, user: owner, rank: 5, parent: { id: 'main' }, sid: 'main' }
  const bot = { platform: 'qq', id: scope.botId, selfId: '888', status: 'online' }
  const deps = {
    scope, botOf: () => bot, getConfig: () => cfg, log: { warn() {} },
    buildTools: options.buildTools, promptBlocks: options.promptBlocks,
    collaboration: options.collaboration,
    rankOf: () => ctx.rank, current: () => !options.reset,
    sendFile: async (...args) => { files.push(args); return true },
    dsh: { jobs: options.jobs, subagents: {
      getProvider: () => ({ continuable: !options.unsupported }),
      startActivation: async spec => {
        if (options.startFailure) throw Error('startup failed')
        const result = Promise.withResolvers()
        const row = { spec, result, disposed: 0 }
        calls.push(row)
        if (options.open) await options.open.promise
        return { childId: spec.childId, result: result.promise,
          dispose: async () => { row.disposed++; if (options.hang) await new Promise(() => {}) } }
      },
      interrupt(id) { interrupts.push(id) },
    } },
    wake: async (room, text, review) => {
      if (options.busy) return { reason: 'busy' }
      review.claim()
      notices.push({ room, text, id: review.id })
      await options.onWake?.(review)
      return options.feedback?.() ?? { ok: true }
    },
  }
  let tasks = createTasks(deps)
  t.after(() => {
    tasks.dispose()
    if (prev === undefined) delete process.env.AURABOT_DATA_DIR
    else process.env.AURABOT_DATA_DIR = prev
    cleanupDir(root)
  })
  const run = (action, args = {}) => tasks.tool(() => ctx).execute({ action, ...args })
  const start = async (args = {}) => {
    const count = calls.length
    const res = await run('start', { goal: '计算', ...args })
    assert.equal(res.ok, true, res.message)
    await t.waitFor(() => assert.ok(calls.length > count || tasks.review(res.id).state === 'failed'))
    await tick(t)
    return res.id
  }
  return { ctx, cfg, bot, run, calls, notices, start, files, interrupts, get tasks() { return tasks },
    restart() { tasks.dispose(); tasks = createTasks(deps) },
    recoverFromCrash() {
      const dir = dataDir('modules-data', 'chat', 'tasks')
      const path = join(dir, readdirSync(dir).find(name => name.endsWith('.json')))
      const running = readFileSync(path)
      tasks.dispose()
      writeFileSync(path, running)
      tasks = createTasks(deps)
    } }
}

registerPermissionsTests({ setup, tick, room, success, owner, scope })

test('分离时聊天不执行本机操作，子会话按权限执行，发起人可在重启后单独调取详情', async t => {
  const s = setup(t)
  s.cfg.separateTasks = true
  const session = { platformTurn: true, participantRanks: [5], userId: owner, separateTasks: true }
  for (const name of ['bash', 'pwsh', 'read', 'write', 'web_search', 'run_code', 'aura-tool-browser_actions', 'aura-tool-edit_local_text'])
    assert.equal(mainTool(name, session, true), false)
  assert.equal(mainTool('aura-tool-task', session, true), true)
  assert.equal(mainTool('aura-tool-draw_image', session, true), true)
  const id = await s.start({ goal: '检查运行模式' })
  assert.ok(childGuard(s.calls[0].spec.childId).allow('bash'))
  s.calls[0].result.resolve({ ...success, output: [{ type: 'text', text: '记录'.repeat(500) + '完成核对 token=sample-secret' }] })
  await tick(t)
  await tick(t, 100)
  assert.doesNotMatch(s.notices[0].text, /完成核对|sample-secret/)
  s.restart()
  assert.doesNotMatch((await s.run('status')).message, /完成核对/)
  const report = await s.run('detail', { id })
  assert.ok(report.ok, report.message)
  assert.match(report.message, /检查运行模式.*完成核对/)
  assert.doesNotMatch(report.message, /sample-secret/)
  s.ctx.user = 'other'
  assert.equal((await s.run('detail', { id })).ok, false)
  s.ctx.user = owner
  s.cfg.permissions.level5 = []
  assert.equal((await s.run('detail', { id })).ok, false)
})

for (const [reason, notice] of [['timeout', 'unknown'], ['send-failed', 'unknown'],
  ['queued', 'queued'], ['silent', 'silent'], ['generation-failed', 'failed']]) {
  test('任务通知独立于执行结果：' + reason, async t => {
    const s = setup(t, { feedback: () => ({ ok: ['silent', 'queued'].includes(reason),
      reason, queued: reason === 'queued', silent: reason === 'silent' }) })
    const id = await s.start()
    s.calls[0].result.resolve(success)
    await tick(t)
    await tick(t, 100)
    for (let i = 0; i < 4; i++) await tick(t, 1500)
    s.restart()
    await tick(t, 2000)
    assert.equal(s.tasks.review(id).state, 'completed')
    assert.equal(s.tasks.review(id).notice, notice)
    assert.equal(s.calls.length, 1)
    assert.equal(s.notices.length, notice === 'failed' ? 3 : 1)
    if (notice === 'unknown') assert.match((await s.run('status')).message, /送达情况未知/)
  })
}

test('仅重试未生成的通知，成功后不再唤醒', async t => {
  let attempts = 0
  const s = setup(t, { feedback: () => ++attempts === 1 ? { ok: false, reason: 'generation-failed' } : { ok: true } })
  const id = await s.start()
  s.calls[0].result.resolve(success)
  await tick(t)
  await tick(t, 100)
  assert.equal(s.tasks.review(id).notice, 'pending')
  await tick(t, 1500)
  assert.equal(s.tasks.review(id).notice, 'done')
  assert.equal(s.calls.length, 1)
  assert.equal(attempts, 2)
})

test('子会话以普通正文拒绝时不发文件、不验收、不自动返工', async t => {
  const s = setup(t)
  s.ctx.user = 'member'
  s.ctx.rank = 4
  const id = await s.start({ filename: 'report.txt' })
  s.calls[0].result.resolve({ ...success, output: [{ type: 'text', text: '很抱歉，我无法满足这个请求。' }] })
  await tick(t)
  await tick(t, 100)
  assert.equal(s.tasks.review(id).state, 'refused')
  assert.equal(s.files.length, 0)
  assert.match(s.notices[0].text, /拒绝执行/)
  assert.doesNotMatch(s.notices[0].text, /rework/)
  for (const action of ['retry', 'resume', 'accept', 'rework'])
    assert.equal((await s.run(action, { id, goal: '再试' })).ok, false)
  assert.equal(s.calls.length, 1)
})

test('技术故障与明确拒绝分别记录，正文中的引文不作为拒绝', () => {
  assert.equal(taskFailure(success, '无法完成任务，连接失败。'), 'failed')
  assert.equal(taskFailure(success, '[TASK_FAILED]'), 'failed')
  assert.equal(taskFailure(success, '[TASK_REFUSED]'), 'refused')
  assert.equal(taskFailure(success, 'I cannot help with that request.'), 'refused')
  assert.equal(taskFailure(success, '原文是“我无法完成这个请求”。'), undefined)
  assert.equal(taskFailure({ output: [{ type: 'refusal' }] }, ''), 'refused')
})

test('四级桌面程序权限随统一授权变更', async t => {
  const s = setup(t)
  s.ctx.user = 'other'
  s.ctx.rank = 4
  for (const host of [false, true]) {
    s.cfg.group.ownerTools = 'members'
    if (host) s.cfg.permissions.level4.push('harness')
    await s.start()
    const child = childGuard(s.calls.at(-1).spec.childId)
    assert.equal(child.allow('pwsh'), host)
    for (const name of ['run_code', 'cua_run_code', 'cua']) {
      assert.equal(child.visible(name), host)
      assert.equal(child.allow(name), host)
    }
  }
})

test('验收轮次只给主会话任务入口，子模型按发起人权限操作插件', async t => {
  const registered = new Map()
  const names = ['draw_image', 'load_tools', 'task', 'send_message', 'grant_user_authority', 'group_settings', 'task_collaborate']
  const s = setup(t, { buildTools: (where, opts) => {
    assert.equal(where.session.userId, owner)
    return names.map(name => ({ name: 'aura-tool-' + name })).filter(tool => opts.allowTool(tool.name))
  } })
  s.cfg.taskStrategy = 'delegate'
  for (const name of [...names.map(n => 'aura-tool-' + n), 'pwsh', 'read', 'web_search'])
    assert.equal(mainTool(name, undefined, true, true), name === 'aura-tool-task')
  await s.start()
  const child = childGuard(s.calls[0].spec.childId)
  assert.ok(child.prepare({ ctx: { tools: { register(tool) {
    registered.set(tool.name, tool)
    return () => registered.delete(tool.name)
  } } } }))
  assert.deepEqual([...registered.keys()], ['aura-tool-draw_image', 'aura-tool-load_tools'])
  assert.ok(child.allow('aura-tool-draw_image'))
  assert.equal(child.allow('aura-tool-grant_user_authority'), false)
  assert.equal(child.allow('aura-tool-unregistered'), false)
  s.cfg.permissions.level5 = s.cfg.permissions.level5.filter(k => k !== 'drawing')
  assert.equal(child.allow('aura-tool-draw_image'), false)
  s.tasks.forget('main')
  await tick(t)
  assert.equal(registered.size, 0)
})

test('浏览器绑定独立子会话，收回权限后禁止继续操作，重置清理原任务', async t => {
  const registered = []
  const s = setup(t, { buildTools: where => {
    assert.equal(where.task, true)
    assert.notEqual(where.sessionId, 'main')
    return [{ name: 'aura-tool-browser_open' }, { name: 'aura-tool-send_message' }]
  } })
  const id = await s.start()
  const child = childGuard(s.calls[0].spec.childId)
  const agent = { ctx: { tools: { register: tool => {
    registered.push(tool.name)
    return () => registered.pop()
  } } } }
  assert.ok(child.prepare(agent))
  assert.ok(child.prepare(agent))
  assert.deepEqual(registered, ['aura-tool-browser_open'])
  s.cfg.group.ownerTools = 'off'
  assert.equal(child.allow('pwsh'), false)
  assert.equal(child.prepare(agent), false)
  s.tasks.forget('main')
  await tick(t, 100)
  assert.equal(s.tasks.review(id), undefined)
  assert.equal(s.calls[0].disposed, 1)
  assert.deepEqual(registered, [])
  assert.deepEqual(s.notices, [])
})

test('宿主不支持子会话时明确拒绝，不改用前台工具', async t => {
  const s = setup(t, { unsupported: true })
  const r = await s.run('start', { goal: '跑脚本' })
  assert.equal(r.ok, false)
  assert.match(r.message, /宿主不支持独立子会话/)
  assert.equal(s.calls.length, 0)
})

test('仅原发起人可定向补充要求，取消后恢复使用独立子会话核对上次产物', async t => {
  const s = setup(t)
  const id = await s.start()
  const messages = []
  const child = childGuard(s.calls[0].spec.childId)
  assert.ok(child.prepare({ steer: m => messages.push(m) }))
  assert.ok(child.allow('pwsh'))
  s.ctx.user = '旁人'
  assert.equal((await s.run('steer', { id, goal: '无关消息' })).ok, false)
  s.ctx.user = owner
  assert.ok((await s.run('steer', { id, goal: '保留两位小数' })).ok)
  assert.equal(messages.length, 1)
  assert.equal(messages[0].content[0].text, '发起人补充：保留两位小数')
  assert.ok((await s.run('cancel', { id })).ok)
  await tick(t)
  assert.equal((await s.run('steer', { id, goal: '迟到消息' })).ok, false)
  s.ctx.review = id
  assert.equal((await s.run('resume', { id })).ok, false)
  delete s.ctx.review
  const next = await s.run('resume', { id })
  assert.ok(next.ok, next.message)
  await t.waitFor(() => assert.equal(s.calls.length, 2))
  assert.notEqual(s.calls[1].spec.childId, s.calls[0].spec.childId)
  assert.notEqual(s.calls[1].spec.cwd, s.calls[0].spec.cwd)
  const text = s.calls[1].spec.prompt[0].text
  assert.match(text, /保留两位小数/)
  assert.match(text, /先核实.*pwsh/s)
  assert.ok(text.includes(JSON.stringify(s.calls[0].spec.cwd)))
  assert.doesNotMatch(text, /无关消息|迟到消息/)
  assert.equal((await s.run('retry', { id })).ok, false)
})

test('启动失败后允许手动重试，重启不自动重跑，原权限失效禁止恢复', async t => {
  const options = { startFailure: true }
  const s = setup(t, options)
  const id = await s.start()
  options.startFailure = false
  const r = await s.run('retry', { id })
  assert.ok(r.ok, r.message)
  await t.waitFor(() => assert.equal(s.calls.length, 1))
  await tick(t)
  assert.doesNotMatch(s.calls[0].spec.prompt[0].text, /从上次任务继续/)
  s.restart()
  await tick(t, 1600)
  assert.equal(s.calls.length, 1)
  s.ctx.rank = 1
  assert.equal((await s.run('resume', { id: r.id })).ok, false)
  s.ctx.rank = 5
  assert.ok((await s.run('resume', { id: r.id })).ok)
  await t.waitFor(() => assert.equal(s.calls.length, 2))
})

test('相同账号和会话换了聊天路径后不可查看或操作原任务与计划', async t => {
  const s = setup(t)
  s.ctx.route = 'work'
  const id = await s.start()
  const plan = await s.run('schedule', { goal: '查询进度', cron: '0 9 * * *' })
  assert.ok(plan.ok, plan.message)
  s.ctx.route = 'other'
  assert.match((await s.run('status')).message, /没有对应的任务/)
  assert.match((await s.run('schedules')).message, /没有定时操作/)
  assert.equal((await s.run('cancel', { id })).ok, false)
  assert.equal((await s.run('unschedule', { id: plan.id })).ok, false)
  s.ctx.route = 'work'
  assert.ok((await s.run('status')).message.includes(id))
  assert.ok((await s.run('schedules')).message.includes(plan.id))
  assert.equal((await s.run('cancel', { id })).ok, true)
})
