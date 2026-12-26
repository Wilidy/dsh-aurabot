import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { createAuditor, verifyAuditChain, isAutotelicChat, AUTOTELIC_CHAT_PREFIX } from '../../packages/modules/autotelic/impl/observe/audit.ts'

export function registerConversationTests({ mkAuditor, chainFile, tmpDir }) {
  test('是她的聊天：只有 system:autotelic 前缀算数', () => {
    assert.equal(isAutotelicChat('system:autotelic'), true)
    assert.equal(isAutotelicChat('system:autotelic:task-1'), true)
    assert.equal(isAutotelicChat('system:purpose'), false)
    assert.equal(isAutotelicChat('private:10000#qq/adapter-onebot'), false)
    assert.equal(isAutotelicChat('group:123#qq/adapter-onebot'), false)
    assert.equal(isAutotelicChat(''), false)
    assert.equal(AUTOTELIC_CHAT_PREFIX, 'system:autotelic')
  })

  test('审计只记她自己的会话：主人私聊 / 群聊 / GUI 会话都不进账本（场景 23）', async (t) => {
    const { dir, auditor } = mkAuditor(t, 'filter', {
      chatMap: {
        her: 'system:autotelic',
        owner: 'private:10000#qq/adapter-onebot',
        group: 'group:123#qq/adapter-onebot',
        gui: '',
      },
      owned: (sid) => sid !== 'gui',
    })
    const next = async () => ({ kind: 'allow' })
    for (const [sid, tool] of [
      ['her', 'fs'],
      ['owner', 'send_message'],
      ['group', 'fs'],
      ['gui', 'pwsh'],
    ]) {
      const r = await auditor.preExecute(
        { name: tool, arguments: { command: 'echo hi' }, agent: { session: { id: sid } } },
        next,
      )
      assert.deepEqual(r, { kind: 'allow' }, '审计钩子永远放行，不改变执行结果')
    }
    await auditor.flush()
    const chain = await verifyAuditChain(dir)
    assert.equal(chain.total, 1, '只有她那一调用进了账本')
    const text = readFileSync(join(dir, chainFile(dir)), 'utf8')
    assert.match(text, /"tool":"fs"/)
    assert.match(text, /system:autotelic/)
    assert.doesNotMatch(text, /send_message|private:|group:/)
  })

  test('第二道门（P2.3）：她的会话碰 shell / 进程级工具直接拒并记账；别人的会话不拦', async (t) => {
    const { dir, auditor } = mkAuditor(t, 'gate', {
      chatMap: { her: 'system:autotelic', owner: 'private:10000#qq/adapter-onebot' },
    })
    const next = async () => ({ kind: 'allow' })
    const exec = (sid, tool) => ({
      name: tool,
      arguments: { command: 'Remove-Item /' },
      agent: { session: { id: sid } },
    })
    const denied = await auditor.preExecute(exec('her', 'pwsh'), next)
    assert.equal(denied.kind, 'deny', '她的 pwsh 被拒（第一道门在 preset 不给，这里是兜底）')
    assert.match(denied.reason, /动作菜单|提案/)
    const spawnDenied = await auditor.preExecute(exec('her', 'spawn_teammate'), next)
    assert.equal(spawnDenied.kind, 'deny')
    const ownerOk = await auditor.preExecute(exec('owner', 'pwsh'), next)
    assert.deepEqual(ownerOk, { kind: 'allow' }, '主人私聊不受第二道门管')
    await auditor.flush()
    const chain = await verifyAuditChain(dir)
    assert.equal(chain.total, 2, '她两次被拒的调用留了账；主人的调用不进她的账本')
    const text = readFileSync(join(dir, chainFile(dir)), 'utf8')
    assert.match(text, /tool\/denied/)
  })

  test('哈希链：连续记录 prevHash 首尾相接，面板校验通过（场景 24 的正面）', async (t) => {
    const { dir, auditor } = mkAuditor(t, 'chain', { chatMap: { her: 'system:autotelic' } })
    const next = async () => ({ kind: 'allow' })
    const exec = (tool) => ({ name: tool, arguments: { q: tool }, agent: { session: { id: 'her' } } })
    await auditor.preExecute(exec('fs'), next)
    await auditor.preExecute(exec('fetch'), next)
    await auditor.preExecute(exec('fs-search'), next)
    await auditor.flush()
    const chain = await verifyAuditChain(dir)
    assert.equal(chain.ok, true)
    assert.equal(chain.total, 3)
    const lines = readFileSync(join(dir, chainFile(dir)), 'utf8')
      .split('\n')
      .filter((l) => l.trim())
      .map((l) => JSON.parse(l))
    assert.equal(lines[0].prevHash, '', '第一条的 prevHash 是空串')
    for (let i = 1; i < lines.length; i++)
      assert.equal(lines[i].prevHash, lines[i - 1].hash, '每条接上一条的 hash')
  })

  test('账本被删 / 被改会露：断链能被校验出来并报出位置（场景 24）', async (t) => {
    const { dir, auditor } = mkAuditor(t, 'tamper', { chatMap: { her: 'system:autotelic' } })
    const next = async () => ({ kind: 'allow' })
    for (const tool of ['fs', 'fetch', 'fs-search']) {
      await auditor.preExecute({ name: tool, arguments: {}, agent: { session: { id: 'her' } } }, next)
    }
    await auditor.flush()
    const file = join(dir, chainFile(dir))
    const lines = readFileSync(file, 'utf8')
      .split('\n')
      .filter((l) => l.trim())

    writeFileSync(file, lines.filter((_, i) => i !== 1).join('\n') + '\n', 'utf8')
    const broken = await verifyAuditChain(dir)
    assert.equal(broken.ok, false)
    assert.equal(broken.brokenAt.file, chainFile(dir))
    assert.equal(broken.brokenAt.line, 2, '断点在第 2 条')
    assert.match(broken.brokenAt.reason, /断链|对不上/)
  })

  test('结果回填：结果不另起一行，回填到她这次动作的那行（2026-11-05 修 3 连冗余）', async (t) => {
    const { dir, auditor } = mkAuditor(t, 'result', { chatMap: { her: 'system:autotelic' } })
    const session = { id: 'her' }
    await auditor.preExecute(
      { name: 'fs', arguments: { path: 'x' }, agent: { session: { id: session.id } } },
      async () => ({ kind: 'allow' }),
    )
    auditor.onSessionEvent(session, { type: 'tool/result', data: { toolName: 'fs', result: 'ok' } })
    auditor.onSessionEvent(session, { type: 'assistant/message', data: { message: {} } })
    auditor.onSessionEvent(session, { type: 'turn/end', data: { turn: 1 } })
    await auditor.flush()
    const chain = await verifyAuditChain(dir)
    assert.equal(chain.total, 1, '同一动作只落一行（意图 + 结果回填，不再是 3 行）')
    const text = readFileSync(join(dir, chainFile(dir)), 'utf8')
    assert.match(text, /tool\/call/)
    assert.match(text, /"tool":"fs"/)
    assert.match(text, /outcome.*ok/, '结果回填到同一行的 outcome')
  })

  test('结果回填按 DSH 真实事件形状（tool/result 的载荷是 {turn,step,message}，工具名不在顶层）', async (t) => {
    const { dir, auditor } = mkAuditor(t, 'realshape', { chatMap: { her: 'system:autotelic' } })
    const session = { id: 'her' }
    const next = async () => ({ kind: 'allow' })
    await auditor.preExecute(
      {
        name: 'read',
        callId: 'call-1',
        arguments: { path: 'a.md' },
        agent: { session: { id: 'her' } },
      },
      next,
    )

    auditor.onSessionEvent(session, {
      type: 'tool/result',
      data: {
        turn: 1,
        step: 1,
        message: {
          role: 'tool',
          toolCallId: 'call-1',
          content: [{ type: 'text', text: '文件内容：大肥鱼' }],
        },
      },
    })
    await auditor.flush()
    const lines = readFileSync(join(dir, chainFile(dir)), 'utf8')
      .split('\n')
      .filter((l) => l.trim())
      .map((l) => JSON.parse(l))
    assert.equal(lines.length, 1, '同一动作仍然只落一行')
    assert.match(
      lines[0].outcome,
      /文件内容：大肥鱼/,
      `结果要真回填（真机旧实现这里是空的）：${JSON.stringify(lines[0])}`,
    )
  })

  test('结果回填按 callId 关联：同一工具并发调用不会串行（按工具名会串）', async (t) => {
    const { dir, auditor } = mkAuditor(t, 'callid', { chatMap: { her: 'system:autotelic' } })
    const next = async () => ({ kind: 'allow' })

    await auditor.preExecute(
      {
        name: 'read',
        callId: 'c-1',
        arguments: { path: 'first.md' },
        agent: { session: { id: 'her' } },
      },
      next,
    )
    await auditor.preExecute(
      {
        name: 'read',
        callId: 'c-2',
        arguments: { path: 'second.md' },
        agent: { session: { id: 'her' } },
      },
      next,
    )
    const session = { id: 'her' }
    auditor.onSessionEvent(session, {
      type: 'tool/result',
      data: { message: { toolCallId: 'c-1', content: [{ type: 'text', text: '第一个的结果' }] } },
    })
    await auditor.flush()
    const lines = readFileSync(join(dir, chainFile(dir)), 'utf8')
      .split('\n')
      .filter((l) => l.trim())
      .map((l) => JSON.parse(l))
    assert.equal(lines.length, 2, '两次调用各一行')
    const hit = lines.filter((l) => /第一个的结果/.test(l.outcome || ''))
    assert.equal(hit.length, 1, `结果只能落到一条上，实得 ${hit.length} 条`)
  })

  test('第二道门补拦 MCP / 团队类工具（真机审计：browser_navigate、team_task_list、list_agents 被她调到了）', async (t) => {
    const { dir, auditor } = mkAuditor(t, 'mcpgate', {
      chatMap: { her: 'system:autotelic', owner: 'private:10000#qq/adapter-onebot' },
    })
    const next = async () => ({ kind: 'allow' })
    const exec = (sid, tool) => ({ name: tool, arguments: {}, agent: { session: { id: sid } } })
    for (const tool of [
      'mcp__browser__browser_navigate',
      'mcp__browser__browser_snapshot',
      'team_task_list',
      'task_board_list',
      'list_agents',
    ]) {
      const r = await auditor.preExecute(exec('her', tool), next)
      assert.equal(r.kind, 'deny', `她的会话不许碰 ${tool}`)
    }

    const ok = await auditor.preExecute(exec('her', 'read'), next)
    assert.deepEqual(ok, { kind: 'allow' }, 'read 照常放行')

    const ownerOk = await auditor.preExecute(exec('owner', 'mcp__browser__browser_navigate'), next)
    assert.deepEqual(ownerOk, { kind: 'allow' }, '主人自己用浏览器不受她的闸管')
    await auditor.flush()
    const text = readFileSync(join(dir, chainFile(dir)), 'utf8')
    assert.match(text, /tool\/denied/, '被拒的要留账')
  })

  test('写工具只许写她自己目录：目录外拒绝，目录内放行（真机审计：她用 edit/write 改过自己的 notes）', async (t) => {
    const root = tmpDir(t, 'writeroot')
    const { dir, auditor } = mkAuditor(t, 'writescope', {
      chatMap: { her: 'system:autotelic' },
      ownRoot: root,
    })
    const next = async () => ({ kind: 'allow' })
    const exec = (tool, p) => ({
      name: tool,
      arguments: { file_path: p },
      agent: { session: { id: 'her' } },
    })
    const inside = await auditor.preExecute(exec('write', join(root, 'notes', 'a.md')), next)
    assert.deepEqual(inside, { kind: 'allow' }, '写自己 notes 放行')
    const outside = await auditor.preExecute(
      exec('edit', 'D:/Trae CN/project/pulis/aurabot/repo/src/host.js'),
      next,
    )
    assert.equal(outside.kind, 'deny', '写框架代码要被拒')
    const escape = await auditor.preExecute(exec('write', join(root, '..', 'outside.md')), next)
    assert.equal(escape.kind, 'deny', '用 .. 跳出目录也要被拒')
    await auditor.flush()
    const text = readFileSync(join(dir, chainFile(dir)), 'utf8')
    assert.match(text, /tool\/denied/)
  })

  test('孤儿结果：没有对应意图的结果事件不落行（非她会话的结果被前置过滤挡住）', async (t) => {
    const { dir, auditor } = mkAuditor(t, 'orphan', { chatMap: { her: 'system:autotelic' } })
    const session = { id: 'her' }
    auditor.onSessionEvent(session, { type: 'tool/result', data: { toolName: 'fs', result: 'ok' } })
    await auditor.flush()
    const chain = await verifyAuditChain(dir)
    assert.equal(chain.total, 0, '没有意图的结果事件没有行可回填，直接丢')
  })

  test('参数截断：超长参数只留头部，落盘不炸', async (t) => {
    const { dir, auditor } = mkAuditor(t, 'clip', { chatMap: { her: 'system:autotelic' } })
    const big = { text: 'x'.repeat(100_000) }
    await auditor.preExecute(
      { name: 'fs', arguments: big, agent: { session: { id: 'her' } } },
      async () => ({ kind: 'allow' }),
    )
    await auditor.flush()
    const chain = await verifyAuditChain(dir)
    assert.equal(chain.ok, true)
    const text = readFileSync(join(dir, chainFile(dir)), 'utf8')
    assert.ok(text.length < 5000, '参数被截断，不整段落盘')
  })

  test('重启恢复链头：新审计器接旧链能续上', async (t) => {
    const dir = tmpDir(t, 'resume')
    const opts = {
      dir,
      chatOfSession: (sid) => (sid === 'her' ? 'system:autotelic' : ''),
      isOwnedSession: () => true,
      flushMs: 1,
    }
    const first = createAuditor({ ...opts, log: { debug: () => {} } })
    await first.preExecute(
      { name: 'fs', arguments: {}, agent: { session: { id: 'her' } } },
      async () => ({}),
    )
    await first.dispose()

    const second = createAuditor({ ...opts, log: { debug: () => {} } })
    await second.preExecute(
      { name: 'fetch', arguments: {}, agent: { session: { id: 'her' } } },
      async () => ({}),
    )
    await second.dispose()
    const chain = await verifyAuditChain(dir)
    assert.equal(chain.ok, true, '新实例接着旧链写，不断')
    assert.equal(chain.total, 2)
  })

  test('跨天续链：重启后新一天首条要接昨天文件的链尾（2026-11-08 真机「账本断了」回归）', async (t) => {
    const dir = tmpDir(t, 'crossday')
    const opts = {
      dir,
      chatOfSession: (sid) => (sid === 'her' ? 'system:autotelic' : ''),
      isOwnedSession: () => true,
      flushMs: 1,
    }

    const first = createAuditor({
      ...opts,
      log: { debug: () => {} },
      now: () => new Date('2026-11-07T12:00:00'),
    })
    await first.preExecute(
      { name: 'fs', arguments: {}, agent: { session: { id: 'her' } } },
      async () => ({}),
    )
    await first.dispose()

    const second = createAuditor({
      ...opts,
      log: { debug: () => {} },
      now: () => new Date('2026-11-08T09:00:00'),
    })
    await second.preExecute(
      { name: 'fetch', arguments: {}, agent: { session: { id: 'her' } } },
      async () => ({}),
    )
    await second.dispose()
    const chain = await verifyAuditChain(dir)
    assert.equal(chain.ok, true, '跨天首条接昨天链尾，整条链不断')
    assert.equal(chain.total, 2)
  })
}
