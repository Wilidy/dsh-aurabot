import { journalPath } from '../../packages/modules/chat/subagent/work-journal.ts'
import { workControl } from '../../packages/modules/chat/subagent/work-control.ts'
import { registerPermissionsTests } from './forced-delegation-permissions.cases.js'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { dataDir } from '../../src/core/store/index.ts'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  renameSync,
  readFileSync,
  readdirSync,
  writeFileSync,
} from 'node:fs'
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
    scope,
    botOf: () => bot,
    getConfig: () => cfg,
    log: { warn() {} },
    buildTools: options.buildTools,
    promptBlocks: options.promptBlocks,
    collaboration: options.collaboration,
    rankOf: () => ctx.rank,
    current: () => !options.reset,
    sendFile: async (...args) => {
      files.push(args)
      return true
    },
    dsh: {
      jobs: options.jobs,
      subagents: {
        getProvider: () => ({
          continuable: !options.unsupported,
          capabilities: { agentOptions: options.inheritModel },
        }),
        startActivation: async (spec) => {
          if (options.startFailure) throw Error('startup failed')
          const result = Promise.withResolvers()
          const row = { spec, result, disposed: 0 }
          calls.push(row)
          if (options.open) await options.open.promise
          return {
            childId: spec.childId,
            result: result.promise,
            dispose: async () => {
              row.disposed++
              if (options.hang) await new Promise(() => {})
            },
          }
        },
        interrupt(id) {
          interrupts.push(id)
        },
      },
    },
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

async function protectedJob(t) {
  const s = setup(t, { buildTools: () => [] })
  const directory = join(s.cfg.workspaceDir, '待整理')
  mkdirSync(directory, { recursive: true })
  writeFileSync(join(directory, '原件.txt'), '原始内容')
  s.cfg.files.enabled = true
  s.ctx.source = { text: '整理 ' + directory + ' 中的资料，重命名并更新原文' }
  const id = await s.start({ directory })
  const tools = new Map()
  const child = childGuard(s.calls[0].spec.childId)
  child.prepare({
    ctx: {
      tools: {
        register: (tool) => {
          tools.set(tool.name, tool)
          return () => tools.delete(tool.name)
        },
      },
    },
  })
  const change = (args) => tools.get('aura-tool-work_files').execute(args)
  const note = (args) => tools.get('aura-tool-work_context').execute(args)
  return { s, directory, id, change, note, child }
}

test('授权目录被同名目录替换时不动新目录，受保护任务不能通过系统工具跳过记录', async (t) => {
  const { s, directory, id, change, child } = await protectedJob(t)
  for (const name of ['write', 'edit', 'apply_patch', 'pwsh', 'bash', 'run_code'])
    assert.equal(child.allow(name), false, name)
  renameSync(directory, directory + '-original')
  mkdirSync(directory)
  writeFileSync(join(directory, '原件.txt'), '后来创建的文件')
  const result = await change({ action: 'replace', file: '原件.txt', content: '不应替换' })
  assert.equal(result.ok, false)
  assert.match(result.message, /目录已改变/)
  assert.equal(readFileSync(join(directory, '原件.txt'), 'utf8'), '后来创建的文件')
  await s.run('pause', { id })
  await tick(t)
  assert.equal((await s.run('resume', { id })).ok, false)
})
test('派发后关闭文件输出，已完成的工作不再写出或发送文件', async (t) => {
  const s = setup(t)
  const id = await s.start({ filename: 'report.txt' })
  s.cfg.files.enabled = false
  s.calls[0].result.resolve(success)
  await t.waitFor(() => assert.equal(s.tasks.review(id).state, 'failed'))
  assert.equal(s.files.length, 0)
  assert.match(s.tasks.review(id).evidence, /未发送/)
})

test('低等级仅继承委派时准许的绘图能力，临时授权过期后旧工作不能继续使用', async (t) => {
  const s = setup(t, { buildTools: () => [{ name: 'aura-tool-draw_image' }] })
  s.ctx.rank = 2
  s.ctx.user = 'member'
  s.cfg.permissions.level2 = ['chat', 'tools', 'outputs', 'delegation']
  const id = await s.start()
  const prepared = []
  const connect = (call) => {
    const child = childGuard(call.spec.childId)
    child.prepare({
      ctx: {
        tools: {
          restrict: () => () => {},
          register: (tool) => {
            prepared.push(tool.name)
            return () => {}
          },
        },
      },
    })
    return child
  }
  const first = connect(s.calls[0])
  assert.equal(prepared.includes('aura-tool-draw_image'), false)
  assert.equal(first.allow('aura-tool-draw_image'), false)
  const rule = {
    ...scope,
    userId: 'member',
    feature: 'drawing',
    effect: 'allow',
    expiresAt: Date.now() + 60000,
  }
  s.cfg.accessRules = [rule]
  assert.equal(first.allow('aura-tool-draw_image'), false)
  await s.run('cancel', { id })
  const second = await s.start()
  const current = connect(s.calls[1])
  assert.equal(current.allow('aura-tool-draw_image'), true)
  assert.equal(current.allow('read'), false)
  rule.expiresAt = Date.now() - 1
  assert.equal(current.allow('aura-tool-draw_image'), false)
  await s.run('cancel', { id: second })
})

test('工作使用主会话选定的模型和推理配置，能力缺失不发送伪产物', async (t) => {
  const s = setup(t, { inheritModel: true })
  const model = { provider: 'local', model: 'primary', reasoningEffort: 'high' }
  s.ctx.parent.model = { current: () => model }
  const id = await s.start({ filename: 'report.txt' })
  assert.deepEqual(s.calls[0].spec.agentOptions, model)
  s.calls[0].result.resolve({
    ...success,
    output: [{ type: 'text', text: '[TASK_UNSUPPORTED] image_input' }],
  })
  await tick(t)
  assert.equal(s.tasks.review(id).state, 'unsupported')
  assert.match(s.tasks.review(id).evidence, /图片输入/)
  assert.equal(s.files.length, 0)
  assert.equal(s.calls.length, 1)
})
test('文件检查期间收到普通聊天，临时挂起后自动接续，修改要求则停在已确认的边界', async (t) => {
  const { s, directory, id, change } = await protectedJob(t)
  const job = s.tasks.review(id)
  for (const turn of ['chat', 'change']) {
    const gate = Promise.withResolvers()
    const control = workControl({
      candidates: () => [
        {
          id,
          session: job.child,
          room,
          user: owner,
          persona: 'self',
          login: job.login,
          phase: '执行中',
          current: () => true,
          stop: assert.fail,
          change: async (text) => {
            job.instruction += text
          },
        },
      ],
      ask: () => gate.promise,
      log: { warn: assert.fail },
    })
    const result = change({ action: 'replace', file: '原件.txt', content: turn })
    // Let the running tool enter its asynchronous file inspection first.
    await new Promise((resolve) => setImmediate(resolve))
    const hold = control({
      room,
      text: turn,
      user: owner,
      login: job.login,
      persona: 'self',
      valid: () => true,
    })
    await new Promise((resolve) => setImmediate(resolve))
    gate.resolve(JSON.stringify({ action: turn, ids: [id] }))
    await hold
    const receipt = await result
    assert.equal(receipt.ok, turn === 'chat', receipt.message)
    if (turn === 'change') assert.match(receipt.message, /修改要求/)
    assert.equal(readFileSync(join(directory, '原件.txt'), 'utf8'), 'chat')
    assert.equal(job.changesDone, 1)
  }
  await s.run('pause', { id })
})

test('100 个文件批量改名，实际完成 35 项后暂停、重启并按映射还原', async (t) => {
  const { s, directory, id, change } = await protectedJob(t)
  const pairs = Array.from({ length: 100 }, (_, i) => ({
    from: '资料' + i + '.txt',
    to: '编号' + i + '.txt',
  }))
  for (const [i, { from }] of pairs.entries()) writeFileSync(join(directory, from), String(i))
  let done = false
  const result = change({ action: 'rename', pairs }).finally(() => {
    done = true
  })
  const job = s.tasks.review(id)
  while (!done && (job.changesDone || 0) < 35 && job.state === 'running')
    await new Promise((resolve) => setImmediate(resolve))
  assert.equal(job.changesDone, 35)
  await s.run('pause', { id })
  assert.equal((await result).ok, false)
  await tick(t)
  assert.equal(job.changesDone, 35)
  assert.equal(readdirSync(directory).filter((n) => n.startsWith('编号')).length, 35)
  s.restart()
  s.ctx.source = { text: '撤销这次工作改动' }
  const receipt = await s.run('undo', { id })
  assert.ok(receipt.ok, receipt.message)
  assert.match(receipt.message, /35 项/)
  for (const [i, { from, to }] of pairs.entries()) {
    assert.equal(readFileSync(join(directory, from), 'utf8'), String(i))
    assert.equal(existsSync(join(directory, to)), false)
  }
})
for (const phase of ['pending', 'undoPending'])
  test('工作中断于 ' + phase + '，只跳过已核实的原件并继续还原之前的变更', async (t) => {
    const { s, directory, id, change } = await protectedJob(t)
    const at = (name) => join(directory, name)
    writeFileSync(at('第二份.txt'), '第二份内容')
    const pairs = [
      { from: '原件.txt', to: '编号1.txt' },
      { from: '第二份.txt', to: '编号2.txt' },
    ]
    assert.equal((await change({ action: 'rename', pairs })).ok, true)
    await s.run('pause', { id })
    await tick(t)
    const dir = dataDir('modules-data', 'chat', 'tasks')
    const file = join(
      dir,
      readdirSync(dir).find((name) => name.endsWith('.json')),
    )
    const path = journalPath(file, s.tasks.review(id)) + '.changes'
    const events = JSON.parse(readFileSync(path, 'utf8'))
    // Simulate interruption between the write-ahead entry and its confirmation.
    renameSync(at('编号2.txt'), at('第二份.txt'))
    if (phase === 'pending') events[1].status = 'pending'
    else events[1].undoPending = true
    writeFileSync(path, JSON.stringify(events))
    s.restart()
    s.ctx.source = { text: '恢复我刚才的文件' }
    writeFileSync(at('第二份.txt'), '修改过的第二份')
    const conflict = await s.run('undo', { id })
    assert.equal(conflict.ok, false)
    assert.match(conflict.message, /冲突/)
    assert.equal(readFileSync(at('第二份.txt'), 'utf8'), '修改过的第二份')
    assert.equal(existsSync(at('编号1.txt')), true)
    writeFileSync(at('第二份.txt'), '第二份内容')
    const result = await s.run('undo', { id })
    assert.equal(result.ok, true, result.message)
    assert.match(result.message, /1 项/)
    assert.equal(readFileSync(at('原件.txt'), 'utf8'), '原始内容')
    assert.equal(readFileSync(at('第二份.txt'), 'utf8'), '第二份内容')
    assert.equal(existsSync(at('编号1.txt')), false)
  })

test('后台工作保留原始要求、检查点、工具回执，恢复不带私有推理', async (t) => {
  const { s, directory, id, note, child } = await protectedJob(t)
  child.record({
    type: 'assistant/message',
    data: {
      message: {
        content: [
          { type: 'reasoning', text: '私有推理' },
          { type: 'text', text: '已整理两项' },
        ],
      },
    },
  })
  child.record({
    type: 'tool/result',
    data: { message: { name: 'read', content: [{ type: 'text', text: '第一份回执' }] } },
  })
  assert.ok((await note({ note: '剩余 35 项，下一步核实列表' })).ok)
  assert.ok((await s.run('pause', { id })).ok)
  await tick(t)
  s.restart()
  assert.ok((await s.run('resume', { id })).ok)
  await t.waitFor(() => assert.equal(s.calls.length, 2))
  const text = s.calls.at(-1).spec.prompt[0].text
  assert.match(text, /已整理两项.*第一份回执.*剩余 35 项/s)
  assert.doesNotMatch(text, /私有推理/)
  assert.ok(text.includes(JSON.stringify(directory)))
})

test('批量改名与文本修改逐步记账，暂停重启后仅能由原发起人撤销，外部修改不覆盖', async (t) => {
  const { s, directory, id, change } = await protectedJob(t)
  const at = (name) => join(directory, name)
  assert.equal(
    (await change({ action: 'rename', pairs: [{ from: '../原件.txt', to: '新文件.txt' }] })).ok,
    false,
  )
  const ren = await change({ action: 'rename', pairs: [{ from: '原件.txt', to: '新文件.txt' }] })
  assert.ok(ren.ok, ren.message)
  const replace = await change({ action: 'replace', file: '新文件.txt', content: '已更新' })
  assert.ok(replace.ok, replace.message)
  assert.equal(readFileSync(at('新文件.txt'), 'utf8'), '已更新')
  assert.equal(s.tasks.review(id).changesDone, 2)
  assert.ok((await s.run('cancel', { id })).ok)
  await tick(t)
  s.restart()
  s.ctx.user = 'other'
  s.ctx.source = { text: '请撤销这个工作做出的文件变更' }
  assert.equal((await s.run('undo', { id })).ok, false)
  s.ctx.user = owner
  writeFileSync(at('新文件.txt'), '其他人的修改')
  const conflict = await s.run('undo', { id })
  assert.equal(conflict.ok, false)
  assert.match(conflict.message, /冲突/)
  assert.equal(readFileSync(at('新文件.txt'), 'utf8'), '其他人的修改')
  writeFileSync(at('新文件.txt'), '已更新')
  const restore = await s.run('undo', { id })
  assert.ok(restore.ok, restore.message)
  assert.equal(existsSync(at('新文件.txt')), false)
  assert.equal(readFileSync(at('原件.txt'), 'utf8'), '原始内容')
  assert.equal((await s.run('undo', { id })).ok, false)
})

test('跨两次暂停和重启保留最初的检查点和文件映射，连续变更倒序撤销', async (t) => {
  const { s, directory, id, change, note } = await protectedJob(t)
  assert.ok((await change({ action: 'rename', pairs: [{ from: '原件.txt', to: '草稿.txt' }] })).ok)
  assert.ok((await note({ note: '第一步已改名' })).ok)
  const next = async (previous) => {
    const count = s.calls.length
    assert.ok((await s.run('pause', { id: previous })).ok)
    await tick(t)
    s.restart()
    const resumed = await s.run('resume', { id: previous })
    assert.ok(resumed.ok, resumed.message)
    await t.waitFor(() => assert.equal(s.calls.length, count + 1))
    const tools = new Map()
    const call = s.calls.at(-1)
    const child = childGuard(call.spec.childId)
    assert.ok(
      child.prepare({
        ctx: {
          tools: {
            register: (tool) => {
              tools.set(tool.name, tool)
              return () => tools.delete(tool.name)
            },
          },
        },
      }),
    )
    return { id: resumed.id, tools, prompt: call.spec.prompt[0].text }
  }
  const second = await next(id)
  assert.match(second.prompt, /第一步已改名/)
  const rep = await second.tools
    .get('aura-tool-work_files')
    .execute({ action: 'replace', file: '草稿.txt', content: '工作成果' })
  assert.ok(rep.ok, rep.message)
  const third = await next(second.id)
  assert.match(third.prompt, /第一步已改名/)
  const history = await third.tools.get('aura-tool-work_context').execute({})
  assert.match(history.message, /原件.txt/)
  await s.run('cancel', { id: third.id })
  await tick(t)
  s.ctx.source = { text: '撤销这次工作改动' }
  const result = await s.run('undo', { id: third.id })
  assert.ok(result.ok, result.message)
  assert.match(result.message, /已恢复 2 项/)
  assert.equal(readFileSync(join(directory, '原件.txt'), 'utf8'), '原始内容')
  assert.equal(existsSync(join(directory, '草稿.txt')), false)
})
test('宿主确认收到了停止请求，仍须等作业真正退出后才可继续', async (t) => {
  let status = 'running',
    kills = 0
  const s = setup(t, {
    jobs: {
      list: (owner) => [{ id: 'slow', owner, status }],
      kill: () => {
        kills++
        status = 'stopping'
        return 'requested'
      },
    },
  })
  const id = await s.start()
  assert.ok((await s.run('pause', { id })).ok)
  await tick(t)
  assert.equal(s.tasks.review(id).externalPending, true)
  assert.equal((await s.run('resume', { id })).ok, false)
  assert.equal(kills, 1)
  status = 'killed'
  assert.ok((await s.run('resume', { id })).ok)
  assert.equal(kills, 1)
})
test('停止外部作业未获确认时，即使子会话已释放也不能重复启动', async (t) => {
  let blocked = true
  const s = setup(t, {
    jobs: { list: (owner) => (blocked ? [{ id: 'slow', owner }] : []), kill: () => false },
  })
  const id = await s.start()
  assert.ok((await s.run('pause', { id })).ok)
  await tick(t)
  assert.ok(s.tasks.review(id).externalPending)
  assert.equal((await s.run('resume', { id })).ok, false)
  blocked = false
  assert.ok((await s.run('resume', { id })).ok)
})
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
  s.ctx.rank = 1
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
  assert.equal(taskFailure(success, '[TASK_UNSUPPORTED] image_input'), 'unsupported')
  assert.equal(taskFailure({ error: { code: 'unsupported_tools' } }, ''), 'unsupported')
  assert.equal(taskFailure(success, '模型暂不支持工具调用。'), 'unsupported')
  assert.equal(taskFailure({ stopReason: 'content_filter' }, '[TASK_UNSUPPORTED]'), 'refused')
  assert.equal(taskFailure(success, '[TASK_REFUSED]'), 'refused')
  assert.equal(taskFailure(success, 'I cannot help with that request.'), 'refused')
  assert.equal(taskFailure(success, '原文是“我无法完成这个请求”。'), undefined)
  assert.equal(taskFailure({ output: [{ type: 'refusal' }] }, ''), 'refused')
})

test('四级桌面权限与主人一致，撤销管理员身份后立即失效', async t => {
  const s = setup(t)
  s.ctx.user = 'other'
  s.ctx.rank = 4
  await s.start()
  const child = childGuard(s.calls.at(-1).spec.childId)
  for (const name of ['pwsh', 'run_code', 'cua_run_code', 'cua']) {
    assert.ok(child.visible(name))
    assert.ok(child.allow(name))
  }
  assert.ok(child.trusted())
  s.ctx.rank = 3
  assert.equal(child.trusted(), false)
  assert.equal(child.allow('pwsh'), false)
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
  s.ctx.rank = 1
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
