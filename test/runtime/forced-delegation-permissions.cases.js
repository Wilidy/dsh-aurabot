import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { normalize } from '../../src/core/config/index.ts'
import { createContributions } from '../../src/core/module/kernel/contributions.ts'
import { access, directHost, mainTool, childGuard } from '../../packages/modules/chat/subagent/policy.ts'

export function registerPermissionsTests({ setup, tick, room, success, owner, scope }) {
  test('旧权限表迁移并保留后续显式撤权', () => {
    const cfg = normalize({ permissionVersion: 2, delegateAdminHost: true, taskStrategy: 'main',
      permissions: { level4: ['chat', 'tools', 'web', 'localRead', 'localSend', 'localWrite'] } })
    assert.ok(cfg.permissions.level4.includes('harness'))
    assert.ok(cfg.permissions.level4.includes('delegation'))
    assert.equal(cfg.taskStrategy, undefined)
    cfg.permissions.level4 = cfg.permissions.level4.filter(k => k !== 'delegation')
    assert.ok(!normalize(cfg).permissions.level4.includes('delegation'))
  })

  test('每天八点唤醒原主会话，重启不重放，先验权再派遣，不接受改写目标', async t => {
    const options = { clock: +new Date(2026, 5, 1, 7, 59, 59), busy: true }
    const s = setup(t, options)
    const goal = '完成签到并检查积分'
    const plan = await s.run('schedule', { goal, cron: '0 8 * * *' })
    assert.ok(plan.ok, plan.message)
    s.restart()
    await tick(t, 1000)
    assert.equal(s.calls.length + s.notices.length, 0)
    options.busy = false
    options.onWake = async review => {
      if (review.id !== plan.id) return
      assert.equal(s.calls.length, 0)
      s.ctx.review = review.id
      assert.equal((await s.run('start', { goal: '改写' })).ok, true)
      assert.equal((await s.run('start', { goal: '重复' })).ok, false)
      delete s.ctx.review
    }
    await tick(t, 1500)
    await t.waitFor(() => assert.equal(s.calls.length, 1))
    assert.equal(s.notices[0].room, room)
    assert.match(s.notices[0].text, /定时操作到期/)
    assert.match(s.calls[0].spec.prompt[0].text, /签到并检查积分/)
    assert.doesNotMatch(s.calls[0].spec.prompt[0].text, /改写/)
    s.calls[0].result.resolve(success)
    await tick(t, 500)
    s.restart()
    s.cfg.permissions.level5 = s.cfg.permissions.level5.filter(k => k !== 'planning')
    await tick(t, 86400000)
    assert.equal(s.notices.filter(n => n.id === plan.id).length, 1)
    assert.equal(s.calls.length, 1)
    assert.equal((await s.run('unschedule', { id: plan.id })).ok, true)
    assert.match((await s.run('schedules')).message, /没有定时操作/)
  })

  test('降权立即停止关联作业，保留其他会话，恢复权限也不回传旧结果', async t => {
    const killed = []
    const s = setup(t, { jobs: {
      list: owner => [{ id: 'ours', owner }, { id: 'other', owner: 'someone-else' }],
      kill: (id, owner) => killed.push([id, owner]),
    } })
    const id = await s.start()
    const { spec, result } = s.calls[0]
    s.tasks.recheck()
    assert.equal(spec.signal.aborted, false)
    s.ctx.rank = 1
    s.tasks.recheck()
    assert.equal(spec.signal.aborted, true)
    assert.equal(s.tasks.review(id).state, 'interrupted')
    assert.deepEqual(killed, [['ours', spec.childId]])
    s.ctx.rank = 5
    result.resolve(success)
    await tick(t, 2000)
    assert.equal(s.notices.length, 0)
    assert.equal(s.tasks.review(id).notice, 'expired')
  })

  test('开放协作接入正在执行的任务，后续工具限定在原任务目录，验收前不向群友泄露任务上下文', async t => {
    const s = setup(t, { collaboration: { askModel: async() => JSON.stringify({ allowed: true, change: '缩短为两句' }) } })
    const id = await s.start()
    const { childId, cwd } = s.calls[0].spec
    const guard = childGuard(childId)
    const messages = []
    const file = join(cwd, '公告.txt')
    writeFileSync(file, '原始文本')
    assert.ok(guard.prepare({
      ctx: { tools: { restrict: () => () => {} } },
      steer: m => {
        assert.equal(guard.allow('pwsh'), false)
        messages.push(m)
        if (guard.allow('edit', { file_path: file }) && m.content[0].text.includes('缩短为两句'))
          writeFileSync(file, '活动开始。欢迎参加。')
      },
    }))
    assert.ok(guard.allow('pwsh'))
    const act = (user, action, params = {}) => s.tasks.coordination.tools(() => user)
      .collaborate.execute({ id, action, ...params })
    const guest = { ...s.ctx, user: '10002', rank: 1 }
    assert.ok((await act(s.ctx, 'grant', { uid: guest.user, brief: '公告长度' })).ok)
    const response = await act(guest, 'submit', { value: '压缩一下' })
    assert.ok(response.ok, response.message)
    assert.equal(messages.length, 1)
    assert.match(messages[0].content[0].text, /缩短为两句/)
    assert.doesNotMatch(messages[0].content[0].text, /压缩一下/)
    assert.equal(readFileSync(file, 'utf8'), '活动开始。欢迎参加。')
    assert.equal(guard.allow('edit', { file_path: file }), true)
    assert.equal(guard.allow('edit', { file_path: file }, 'remote'), false)
    assert.equal(guard.allow('write', { file_path: join(cwd, '新公告.txt') }), true)
    assert.equal(guard.allow('read', { file_path: join(cwd, '..', '其他任务.txt') }), false)
    assert.equal(guard.allow('write', { file_path: '../其他任务.txt' }), false)
    assert.equal(guard.allow('aura-tool-browser_open'), false)
    assert.equal(guard.allow('web_fetch'), false)
    assert.equal(guard.allow('apply_patch'), false)
    assert.ok((await act(s.ctx, 'revoke')).ok)
    assert.equal(guard.allow('bash'), false)
    assert.equal((await act(guest, 'submit', { value: '再缩短' })).ok, false)
    assert.equal((await s.run('cancel', { id })).ok, true)
    await tick(t)
    assert.equal(guard.allow('edit', { file_path: file }), false)
    const next = await s.run('retry', { id })
    assert.ok(next.ok, next.message)
    await t.waitFor(() => assert.equal(s.calls.length, 2))
    const retryGuard = childGuard(s.calls[1].spec.childId)
    assert.equal(retryGuard.allow('pwsh'), false)
    assert.equal(retryGuard.allow('read', { file_path: file }), false)
    assert.equal(s.tasks.review(next.id).grant, undefined)
  })

  test('直接执行仅对可核验的单一主人和当前授权有效', t => {
    const { cfg } = setup(t)
    const session = { platformTurn: true, participantRanks: [5], userId: owner, messageId: 'm',
      sourceMessage: id => id === 'm' && { userId: owner, authority: 5 } }
    const can = () => directHost(cfg, room, session)
    assert.equal(can(), true)
    for (const name of ['day_read', 'recall']) {
      assert.equal(mainTool(name, session, true), false)
      assert.equal(mainTool(name, { ...session, privateOwner: true }, false), false)
      assert.equal(mainTool(name, { ...session, privateOwner: true }, true), true)
      assert.equal(mainTool(name, { ...session, privateOwner: true }, true, true), false)
    }
    cfg.taskStrategy = 'delegate'
    assert.equal(can(), true)
    for (const mode of ['main', 'auto']) {
      cfg.taskStrategy = mode
      assert.equal(can(), true)
      assert.ok(mainTool('bash', session, can()))
      assert.ok(mainTool('todo_write', session, can()))
      for (const name of ['cua_run_code', 'cua', 'run_code']) {
        assert.ok(mainTool(name, session, can()))
        assert.equal(mainTool(name, session, false), false)
        assert.equal(mainTool(name, session, true, true), false)
      }
      assert.equal(mainTool('aura-tool-task', session, can()), true)
      assert.ok(directHost(cfg, room, { ...session, messageId: 'image', taskSource: () => session.sourceMessage('m') }))
      assert.ok(mainTool('aura-tool-browser_click', session, can()))
      assert.equal(mainTool('subagent', session, can()), false)
      for (const bad of [{ platformTurn: false }, { userId: 'other' }, { messageId: 'revoked' }, { participantRanks: [5, 1] }])
        assert.equal(directHost(cfg, room, { ...session, ...bad }), false)
    }
    cfg.permissions.level5 = cfg.permissions.level5.filter(k => k !== 'localRead')
    assert.equal(can(), false)
  })

  test('工具分层，四级必须另开授权，普通用户不能派本机操作', t => {
    const { cfg } = setup(t)
    assert.equal(access(cfg, room, owner, 5), 'host')
    assert.equal(access(cfg, room, 'other', 4), 'workspace')
    cfg.permissions.level4.push('harness')
    cfg.group.ownerTools = 'members'
    assert.equal(access(cfg, room, 'other', 4), 'host')
    assert.equal(access(cfg, room, 'other', 3), undefined)
    cfg.permissions.level4 = cfg.permissions.level4.filter(k => k !== 'localWrite')
    assert.equal(access(cfg, room, 'other', 4), 'workspace')
    cfg.forceDelegation = false
    cfg.longTasks = false
    assert.equal(access(cfg, room, owner, 5), 'host')
    for (const name of ['bash', 'pwsh', 'run_code', 'subagent', 'aura-tool-edit_local_text', 'aura-tool-browser_click'])
      assert.equal(mainTool(name), false)
    assert.ok(mainTool('aura-tool-task'))
  })

  test('仅单个四级平台请求者可走文件审批，主人直连另行校验', () => {
    const admin = { platformTurn: true, userId: 'admin', participantRanks: [4] }
    for (const name of ['aura-tool-edit_local_text', 'aura-tool-import_workspace_file']) {
      assert.equal(mainTool(name, admin), true)
      for (const participantRanks of [[5], [3], [4, 4], [4, 1], []])
        assert.equal(mainTool(name, { ...admin, participantRanks }), false)
      assert.equal(mainTool(name, { ...admin, platformTurn: false }), false)
      assert.equal(mainTool(name, { ...admin, userId: undefined }), false)
    }
    assert.equal(mainTool('pwsh', admin), false)
    assert.equal(mainTool('aura-tool-browser_click', admin), false)
  })

  test('主会话忙时等候，验收、返工与自动返工上限', async t => {
    const options = { busy: true }
    const s = setup(t, options)
    const id = await s.start()
    const child = s.calls[0].spec.childId
    assert.ok(childGuard(child).allow('pwsh'))
    assert.equal(childGuard(child).allow('subagent'), false)
    assert.match((await s.run('status')).message, /pwsh/)
    s.calls[0].result.resolve(success)
    await tick(t)
    await tick(t, 100)
    assert.equal(s.notices.length, 0)
    options.busy = false
    await tick(t, 1600)
    assert.equal(s.notices.length, 1)
    assert.match(s.notices[0].text, /receipt42/)
    assert.doesNotMatch(s.notices[0].text, /内部推理/)
    s.ctx.review = id
    const redo = await s.run('rework', { id, goal: '重新验证' })
    assert.ok(redo.ok)
    await t.waitFor(() => assert.ok(s.calls.length === 2))
    assert.notEqual(s.calls[1].spec.childId, child)
    s.calls[1].result.resolve(success)
    await tick(t)
    s.ctx.review = redo.id
    assert.equal((await s.run('rework', { id: redo.id, goal: '再改' })).ok, false)
    assert.ok((await s.run('accept', { id: redo.id })).ok)
    assert.ok(s.tasks.review(redo.id).accepted)
  })

  test('同群其他人、不同会话、歧义取消及迟到成功不能误改终态', async t => {
    const s = setup(t)
    const id = await s.start()
    assert.equal(s.tasks.cancelText(room, 'other', '算了吧，不做了'), undefined)
    assert.equal(s.tasks.cancelText(room + '2', owner, '算了吧，不做了'), undefined)
    const second = await s.start()
    assert.equal(s.tasks.cancelText(room, owner, '算了吧 不做了'), 'clarify')
    s.ctx.user = 'other'
    assert.equal((await s.run('cancel', { id })).ok, false)
    s.ctx.user = owner
    assert.ok((await s.run('cancel', { id })).ok)
    assert.equal(s.tasks.cancelText(room, owner, '算了吧 不做了'), 'cancelled')
    s.calls[0].result.resolve(success)
    await tick(t, 100)
    await tick(t, 2000)
    assert.equal(s.tasks.review(second).state, 'cancelled')
    assert.equal(s.tasks.review(id).state, 'cancelled')
    assert.equal(s.notices.length, 2)
    assert.equal(s.calls[0].disposed, 1)
  })

  test('指定编号只取消该项，陌生编号和引用短语不影响唯一剩余任务', async t => {
    const s = setup(t)
    const a = await s.start()
    const b = await s.start()
    assert.equal(s.tasks.cancelText(room, owner, '取消任务 ' + b), 'cancelled')
    assert.equal(s.tasks.cancelText(room, owner, '取消任务 ' + b), undefined)
    assert.equal(s.tasks.cancelText(room, owner, '他说不做了'), undefined)
    assert.equal(s.tasks.review(b).state, 'cancelled')
    assert.equal(s.tasks.review(a).state, 'running')
  })

  test('超时释放挂起时再次中断，主会话只接收一次通知', async t => {
    const s = setup(t, { hang: true })
    const id = await s.start()
    await tick(t, 60000)
    await tick(t, 100)
    await tick(t, 5000)
    assert.equal(s.tasks.review(id).state, 'timeout')
    assert.equal(s.notices.length, 1)
    assert.equal(s.interrupts.length, 2)
    assert.equal(childGuard(s.calls[0].spec.childId).allow('pwsh'), false)
    assert.match((await s.run('status')).message, /未确认退出/)
  })

  test('启动失败、模型拒绝和重启中断都回报，不重跑', async t => {
    const options = { startFailure: true }
    const s = setup(t, options)
    const a = await s.start()
    await tick(t, 100)
    options.startFailure = false
    const b = await s.start()
    s.calls[0].result.resolve({ ...success, stopReason: 'refusal' })
    await tick(t)
    await tick(t, 100)
    const c = await s.start()
    s.restart()
    await tick(t, 1600)
    assert.deepEqual([a, b, c].map(id => s.tasks.review(id).state), ['failed', 'refused', 'interrupted'])
    assert.equal(s.notices.length, 3)
    assert.equal(s.calls.length, 2)
    s.restart()
    await tick(t, 2000)
    assert.equal(s.notices.length, 3)
  })

  test('异常退出时从运行记录恢复，仅通知原会话一次，不恢复授权和执行', async t => {
    const s = setup(t)
    const id = await s.start()
    s.recoverFromCrash()
    assert.equal(s.tasks.review(id).state, 'interrupted')
    assert.equal(s.tasks.review(id).grant, undefined)
    await tick(t, 1600)
    assert.equal(s.notices[0].room, room)
    assert.match(s.notices[0].text, /结果未知，未自动重跑/)
    assert.ok(s.notices[0].text.includes(id))
    s.restart()
    await tick(t, 2000)
    assert.equal(s.notices.length, 1)
    assert.equal(s.calls.length, 1)
  })

  test('普通用户不能委派，四级默认在工作区新建文件，重置会话后禁止回传', async t => {
    const options = {}
    const s = setup(t, options)
    s.ctx.rank = 1
    s.ctx.user = 'member'
    assert.equal((await s.run('start', { goal: '写', filename: '../private.txt' })).ok, false)
    assert.equal((await s.run('start', { goal: '写', filename: '测试.txt' })).ok, false)
    s.ctx.rank = 4
    await s.start({ filename: '测试.txt' })
    assert.equal(childGuard(s.calls[0].spec.childId).allow('read'), false)
    assert.equal(s.calls[0].spec.agentPreset, 'aurabot-social')
    s.calls[0].result.resolve(success)
    await t.waitFor(() => assert.ok(s.files.length === 1))
    assert.equal(readFileSync(s.files[0][1], 'utf8'), 'receipt42')
    options.reset = true
    await tick(t, 100)
    assert.equal(s.notices.length, 0)
  })

  test('启动卡住也能取消，迟到的执行句柄必须释放', async t => {
    const open = Promise.withResolvers()
    const s = setup(t, { open })
    const id = await s.start()
    const guard = childGuard(s.calls[0].spec.childId)
    assert.ok((await s.run('cancel', { id })).ok)
    await tick(t, 150)
    assert.equal(guard.prepare({}), false)
    assert.equal(s.notices.length, 1)
    open.resolve()
    await tick(t)
    assert.equal(s.calls[0].disposed, 1)
    assert.equal(s.tasks.review(id).state, 'cancelled')
  })

  test('自主委派保留普通插件，不复制固定提示词，撤权后立即失效', async t => {
    const sections = new Map(), registered = new Map()
    const s = setup(t, {
      promptBlocks: kind => {
        assert.equal(kind, 'section')
        return [
          { name: 'style', forTask: true, read: where =>
            where.target.botId === scope.botId && where.session.userId === owner && where.task ? '只用短句' : '' },
          { name: 'parent', read: () => '主会话聊天历史' },
        ]
      },
      buildTools: () => ['lookup', 'draw_image', 'send_message', 'grant_user_authority', 'task']
        .map(name => ({ name: 'aura-tool-' + name })),
    })
    const id = await s.start()
    const guard = childGuard(s.calls[0].spec.childId)
    const register = map => entry => {
      map.set(entry.name, entry)
      return () => map.delete(entry.name)
    }
    assert.ok(guard.prepare({ ctx: {
      tools: { register: register(registered) }, systemPrompt: { section: register(sections) },
    } }))
    assert.equal(sections.size, 0)
    assert.deepEqual([...registered.keys()], ['aura-tool-lookup', 'aura-tool-draw_image'])
    for (const name of ['cua_run_code', 'cua', 'run_code', 'aura-tool-lookup']) {
      assert.ok(guard.visible(name))
      assert.ok(guard.allow(name))
    }
    s.cfg.group.ownerTools = 'off'
    assert.equal(sections.size, 0)
    assert.equal(guard.allow('cua_run_code'), false)
    s.cfg.group.ownerTools = 'owner'
    await s.run('cancel', { id })
    await tick(t)
    assert.equal(registered.size + sections.size, 0)
  })

  test('委派工具沙盒：管理员通过折叠简述查找参数并调用，取消后旧句柄立即失效', async t => {
    const registered = new Map()
    let operations = 0
    const record = {
      key: 'probe', moduleId: 'probe', source: 'user', def: {},
      tools: [() => [{ name: 'batch_probe', summary: '核对清单数量', description: '传入条目数',
        properties: { count: { type: 'number' } }, required: ['count'],
        execute: ({ count }) => ({ ok: true, count, operations: ++operations }),
      }]],
    }
    const registry = createContributions(new Map([['probe', record]]), () => s.cfg, assert.fail, assert.fail)
    const s = setup(t, { buildTools: (where, options) => registry.chatTools(where, false, options) })
    s.ctx.user = 'staff'
    s.ctx.rank = 4
    await s.start()
    const guard = childGuard(s.calls[0].spec.childId)
    assert.ok(guard.prepare({ ctx: { tools: {
      restrict: () => () => {},
      register(tool) {
        registered.set(tool.name, tool)
        return () => registered.delete(tool.name)
      },
    } } }))
    const loader = registered.get('aura-tool-load_tools')
    assert.match(loader.description, /batch_probe（核对清单数量）/)
    assert.ok((await loader.execute({ tools: ['batch_probe'] })).ok)
    const tool = registered.get('aura-tool-batch_probe')
    assert.deepEqual(tool.required ?? tool.parameters.required, ['count'])
    assert.equal((await tool.execute({ count: 100 })).count, 100)
    assert.equal(s.tasks.cancelText(room, 'staff', '停停停，不要执行了'), 'cancelled')
    assert.equal((await tool.execute({ count: 200 })).ok, false)
    assert.equal(operations, 1)
  })
}
