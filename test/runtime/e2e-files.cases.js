import { test, before } from 'node:test'
import assert from 'node:assert/strict'
import { writeFileSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { cleanupDir } from '../helpers/cleanup.js'

export function registerFilesTests({ fileMessages, priv, OWNER, text, until, sentTo, fileUploadCount, lastCall, stickerQuery, fakePng, grp, mention, sleep }, fixture) {
  test('#52 发文件：主人私聊让她发本机文件，使用 OneBot 私聊文件段', async () => {
    const before = fileMessages('private').length
    fixture.mock.push(priv(OWNER, text('发文件测试一')))
    await until(() => fileMessages('private').length > before)
    const call = fileMessages('private').at(-1)
    assert.equal(String(call.params.user_id), OWNER)
    assert.equal(call.params.file, pathToFileURL(fixture.sendFilePath).href)
    assert.equal(call.params.name, '发个文件.txt')
    await until(() =>
      sentTo('private', OWNER).some((c) =>
        c.params.message.some((s) => s.type === 'text' && s.data.text === '文件发出去啦'),
      ),
    )
    assert.equal(fixture.fake.turns.at(-1).toolCalls.at(-1).result.ok, true)
  })

  test('#52 发文件：网关看不到本机路径时，小文件自动改走 base64', async () => {
    fixture.mock.state.failUploadPath = true
    try {
      const before = fileMessages('private').length
      fixture.mock.push(priv(OWNER, text('发文件测试二')))
      await until(() => fileMessages('private').length >= before + 2)
      const tried = fileMessages('private').slice(before)
      assert.equal(tried[0].params.file, pathToFileURL(fixture.sendFilePath).href, '先按本机路径发')
      assert.match(String(tried[1].params.file), /^base64:\/\//)
      assert.equal(
        Buffer.from(String(tried[1].params.file).slice('base64://'.length), 'base64').toString(
          'utf8',
        ),
        '这是一个测试文件',
      )
      await until(() =>
        sentTo('private', OWNER).some((c) =>
          c.params.message.some((s) => s.type === 'text' && s.data.text === '文件发出去啦'),
        ),
      )
    } finally {
      fixture.mock.state.failUploadPath = false
    }
  })

  test('#52 发文件：模拟测试里只截获，不真的上传', async () => {
    const before = fileUploadCount()
    const r = (
      await fixture.fake.call('/modules/tool', {
        name: 'send_file',
        args: { file: fixture.sendFilePath, name: '发个文件.txt' },
      })
    ).json()
    assert.equal(r.ok, true)
    assert.equal(r.result.ok, true, r.result.message)
    assert.match(JSON.stringify(r.sent), /\[文件\]/)
    assert.equal(fileUploadCount(), before, '模拟里不能真上传')
  })

  test('#52 发文件：只允许发 QQ 工作区 / 面板加过的目录里的文件', async () => {
    const before = fileUploadCount()
    fixture.mock.push(priv(OWNER, text('发文件越界一')))
    const { result } = await lastCall('发文件越界一')
    assert.equal(result.ok, false)
    assert.match(result.message, /目录|工作区/)
    assert.equal(fileUploadCount(), before, '越界的文件没有上传')
  })

  test('#52 发文件：超过大小上限不发，并说明上限', async () => {
    const before = fileUploadCount()
    fixture.mock.push(priv(OWNER, text('发文件超限一')))
    await until(() =>
      sentTo('private', OWNER).some((c) =>
        c.params.message.some((s) => s.type === 'text' && String(s.data.text).includes('文件太大')),
      ),
    )
    assert.equal(fileUploadCount(), before, '超限的文件没有上传')
  })

  test('#52 发文件：主人让她发给白名单里的群（使用群文件段）', async () => {
    const before = fileMessages('group').length
    fixture.mock.push(priv(OWNER, text('发文件发给群一')))
    await until(() => fileMessages('group').length > before)
    const call = fileMessages('group').at(-1)
    assert.equal(String(call.params.group_id), '555')
    assert.equal(call.params.file, pathToFileURL(fixture.sendFilePath).href)
    assert.equal(call.params.name, '发个文件.txt')
  })

  test('#52 发文件：target 不在白名单里就拒绝', async () => {
    const before = fileUploadCount()
    fixture.mock.push(priv(OWNER, text('发文件目标越界一')))
    await until(() =>
      sentTo('private', OWNER).some((c) =>
        c.params.message.some(
          (s) => s.type === 'text' && String(s.data.text).includes('不在白名单里'),
        ),
      ),
    )
    assert.equal(fileUploadCount(), before)
  })

  test('#52 发文件：旧档案显式禁用本机文件发送后不提供工具', async () => {
    await fixture.fake.call('/save', { files: { enabled: false } })
    try {
      const before = fileUploadCount()
      fixture.mock.push(priv(OWNER, text('发文件测试三')))
      await until(() =>
        sentTo('private', OWNER).some((c) =>
          c.params.message.some(
            (s) => s.type === 'text' && String(s.data.text).includes('没有这个工具'),
          ),
        ),
      )
      assert.equal(fileUploadCount(), before, '关掉后不会上传')
    } finally {
      await fixture.fake.call('/save', { files: { enabled: true } })
    }
  })

  test('#58 在 DSH 会话窗口里直接打字：这一轮按主人说的算（重开会话后也一样）', async () => {
    await fixture.fake.call('/sessions/reset', { platform: 'qq', botId: 'adapter-onebot' })

    const n = fixture.fake.turns.length
    fixture.mock.push(priv(OWNER, text('在吗')))
    await until(() => {
      const id = fixture.api.hub.sessions()[`private:${OWNER}#qq/adapter-onebot`]?.sessionId
      return id && fixture.fake.turns.slice(n).some((turn) => turn.sessionId === id)
    })

    const sid = fixture.api.hub.sessions()[`private:${OWNER}#qq/adapter-onebot`]?.sessionId
    assert.ok(sid, '新会话建出来了')

    fixture.api.hub.onSessionEvent(
      { id: sid },
      {
        type: 'user/message',
        data: {
          role: 'user',
          source: { kind: 'user' },
          content: [{ type: 'text', text: '帮我把 B 站头像改一下' }],
        },
      },
    )
    assert.equal(fixture.api.hub.turnSendersAllOwner(sid), true, '面板里直接打字也算主人')
    assert.equal(fixture.api.hub.turnHasOwner(sid), true)

    const tool = fixture.fake.agents.get(sid)?.tools.get('aura-tool-chat_whitelist')
    if (tool) {
      const r = await tool.execute(
        { action: 'add', kind: 'private', id: '30000003' },
        { agent: fixture.fake.agents.get(sid) },
      )
      assert.equal(r.ok, false)
    }

    fixture.api.hub.onSessionEvent(
      { id: sid },
      { type: 'turn/end', data: { turn: 999999, reason: { kind: 'completed' } } },
    )
    fixture.api.hub.onSessionEvent(
      { id: sid },
      {
        type: 'user/message',
        data: { role: 'user', source: { kind: 'aurabot' }, content: [{ type: 'text', text: 'x' }] },
      },
    )
    assert.equal(
      fixture.api.hub.turnSendersAllOwner(sid),
      false,
      '没有接纳平台请求的回合不能沿用私聊主人身份',
    )
  })

  test('模块热重载后：已有会话下一轮会重挂新实例的工具（issue #73）', async (t) => {
    const modsDir = fixture.storeDir('modules', 'probe73')
    t.after(() => cleanupDir(modsDir))
    mkdirSync(modsDir, { recursive: true })
    writeFileSync(
      join(modsDir, 'package.json'),
      JSON.stringify({ name: 'probe73', version: '1.0.0', main: 'index.mjs', aurabot: { api: 3 } }),
    )
    const writeProbe = (v) =>
      writeFileSync(
        join(modsDir, 'index.mjs'),
        `export function apply(api) {
    api.tool(({ chat, level }) => level === 'chat' ? [] : [api.defineTool({
      name: 'probe73', description: '探针', properties: {},
      execute: async () => ({ ok: true, message: ${JSON.stringify(v)} }),
    })])
}`,
      )
    const ask = async () => {
      const n = fixture.fake.turns.length
      fixture.mock.push(priv(OWNER, text('热重载探针。')))
      const turn = await until(() =>
        fixture.fake.turns.slice(n).find((t) => t.userText.includes('热重载探针。')),
      )
      return turn
    }
    writeProbe('v1')
    await fixture.api.modules.sync()
    const original = await ask()
    assert.match(original.reply, /探针:v1/)
    writeProbe('v2')
    await fixture.api.modules.sync()
    const reloaded = await ask()
    assert.equal(reloaded.sessionId, original.sessionId, '重载必须保留原有会话')
    assert.match(reloaded.reply, /探针:v2/, '同一会话应调用重载后的工具实现')
  })

  test('#77 群里 at 标签和表情包同时出现：at 是真 @，表情包单独一条', async () => {
    const up = (
      await fixture.fake.call('/sticker/upload' + stickerQuery, {
        data: fakePng(200, 200, 7).toString('base64'),
        name: '开心',
      })
    ).json()
    assert.equal(up.ok, true)
    const before = sentTo('group', '557').length
    fixture.mock.push(grp('557', '999', mention('at+表情测试。'), 'xiaoming'))
    await until(() =>
      sentTo('group', '557')
        .slice(before)
        .some((c) => c.params.message.some((s) => s.type === 'image')),
    )
    const sent = sentTo('group', '557')
      .slice(before)
      .map((c) => c.params.message)
    const atMsg = sent.find((m) => m.some((s) => s.type === 'at'))
    assert.ok(atMsg, '要有真 @ 消息：' + JSON.stringify(sent))
    assert.deepEqual(
      sent.flat().filter((seg) => seg.type === 'at' || seg.type === 'reply'),
      [{ type: 'at', data: { qq: OWNER } }],
      '只提醒模型指定的人，不额外提醒或引用触发消息的群友',
    )
    assert.ok(
      sent.some((m) => m !== atMsg && m.some((s) => s.type === 'image')),
      '表情包要单独一条：' + JSON.stringify(sent),
    )
    assert.ok(
      !sent.some((m) => m.some((s) => s.type === 'text' && /@10000001/.test(s.data.text))),
      '不能把 at 降级成文字：' + JSON.stringify(sent),
    )
  })

  test('慢工具卡住超过 1.5 秒先发一条「正在做」提示，不让主人干等整轮（issue #74）', async (t) => {
    const modsDir = fixture.storeDir('modules', 'slow74')
    t.after(() => cleanupDir(modsDir))
    mkdirSync(modsDir, { recursive: true })
    writeFileSync(
      join(modsDir, 'package.json'),
      JSON.stringify({ name: 'slow74', version: '1.0.0', main: 'index.mjs', aurabot: { api: 3 } }),
    )
    writeFileSync(
      join(modsDir, 'index.mjs'),
      `export function apply(api) {
    api.tool(({ chat, level }) => level === 'chat' ? [] : [api.defineTool({
      name: 'slow74', description: '慢工具探针',
      slow: '还在忙，稍等一会儿～',
      properties: {},
      execute: async () => { await new Promise((r) => setTimeout(r, 1800)); return { ok: true, message: '慢的好了' } },
    })])
}`,
    )
    await fixture.api.modules.sync()
    const before = fixture.mock.calls.length
    const start = fixture.fake.turns.length
    fixture.mock.push(priv(OWNER, text('慢工具测试。')))
    const completed = await until(() =>
      fixture.fake.turns.slice(start).find((turn) => turn.userText.includes('慢工具测试。')),
    )
    assert.ok(completed.toolCalls.some((c) => c.name === 'aura-tool-slow74' && c.result?.ok))
    assert.match(completed.reply, /慢工具好了/)

    await until(
      () =>
        fixture.mock.calls
          .slice(before)
          .some(
            (c) =>
              c.action === 'send_private_msg' &&
              JSON.stringify(c.params.message).includes('慢工具好了'),
          ),
      8000,
    )
    const sent = fixture.mock.calls
      .slice(before)
      .filter((c) => c.action === 'send_private_msg')
      .map((c) => c.params.message)
    const texts = sent.map((m) =>
      (m || [])
        .filter((s) => s.type === 'text')
        .map((s) => s.data.text)
        .join(''),
    )
    const noticeAt = texts.findIndex((x) => /还在忙/.test(x))
    const doneAt = texts.findIndex((x) => /慢工具好了/.test(x))
    assert.ok(noticeAt >= 0, '慢工具卡住时要先发提示：' + JSON.stringify(texts))
    assert.ok(doneAt > noticeAt, '提示要比最终回复先到：' + JSON.stringify(texts))
  })

  test('来源章标明说话人：主人 owner，别人 guest，后台任务 none（#145）', async () => {
    const speaker = async (event, marker) => {
      const start = fixture.fake.turns.length
      fixture.mock.push(event)
      const turn = await until(() => fixture.fake.turns.slice(start).find((t) => t.userText.includes(marker)))
      return turn.source.speaker
    }
    assert.deepEqual(await speaker(priv(OWNER, text('私聊来源章。')), '私聊来源章。'), {
      role: 'owner',
      chat: 'private',
    })
    assert.deepEqual(
      await speaker(grp('557', OWNER, mention('管理者来源章。'), '主人'), '管理者来源章。'),
      { role: 'owner', chat: 'group' },
    )
    assert.deepEqual(
      await speaker(grp('557', '999', mention('群友来源章。'), '群友'), '群友来源章。'),
      { role: 'guest', chat: 'group' },
    )
    const start = fixture.fake.turns.length
    await fixture.api.hub.runSystemTurn('source-test', '来源章', '后台来源章。', { timeoutMs: 5000 })
    const background = fixture.fake.turns.slice(start).find((t) => t.userText.includes('后台来源章。'))
    assert.deepEqual(background?.source.speaker, { role: 'none' })
  })

  test('DSH 要授权时合并成一条通知到主人 QQ（整个 DSH，不只 Aurabot 工作区）（#136）', async () => {
    let sid = fixture.api.hub.sessions()['private:10000001#qq/adapter-onebot']?.sessionId
    if (!sid) {
      const n = fixture.fake.turns.length
      fixture.mock.push(priv(OWNER, text('建审批测试会话')))
      await until(() => fixture.fake.turns.length > n)
      sid = fixture.api.hub.sessions()['private:10000001#qq/adapter-onebot']?.sessionId
    }
    assert.ok(sid, '主人私聊会话已建好')
    await sleep(300)
    await until(() => !fixture.api.hub.busy())
    const before = fixture.mock.calls.length
    const ask = {
      type: 'approval/asked',
      data: { id: 'approval-1', toolName: 'pwsh', reason: '要跑命令' },
    }
    fixture.fake.emit('session/event', { id: sid, title: '测试会话' }, ask)
    fixture.fake.emit('session/event', { id: sid, title: '测试会话' }, ask)
    fixture.fake.emit(
      'session/event',
      { id: 'external-workspace-session', title: '另一个项目' },
      {
        type: 'approval/asked',
        data: { id: 'approval-external', toolName: 'pwsh', reason: '别的项目' },
      },
    )

    await until(
      () =>
        fixture.mock.calls
          .slice(before)
          .some(
            (c) =>
              c.action === 'send_private_msg' && JSON.stringify(c.params.message).includes('pwsh'),
          ),
      20000,
    )
    await sleep(200)
    const sent = fixture.mock.calls
      .slice(before)
      .filter(
        (c) =>
          c.action === 'send_private_msg' &&
          String(c.params.user_id) === OWNER &&
          JSON.stringify(c.params.message).includes('pwsh'),
      )
    assert.equal(sent.length, 1, '窗口内的几条合并成一条，重复的按 id 去重')
    assert.match(JSON.stringify(sent[0].params.message), /pwsh/, '消息里要能看到是哪个工具')
  })

  test('主人私聊和群聊没有本轮请求者时均不继承权限', async () => {
    const n = fixture.fake.turns.length
    fixture.mock.push(priv(OWNER, text('私聊兜底测试。')))
    const turn = await until(() =>
      fixture.fake.turns.slice(n).find((t) => t.userText.includes('私聊兜底测试。')),
    )
    const sid = turn.sessionId
    assert.ok(sid, '主人私聊会话应该已经建过')
    fixture.api.hub.simulateTurn(sid, [])
    fixture.api.hub.onSessionEvent(
      { id: sid },
      { type: 'turn/end', data: { turn: 999, reason: { kind: 'completed' } } },
    )
    assert.equal(fixture.api.hub.turnSendersAllOwner(sid), false)
    assert.equal(fixture.api.hub.turnHasOwner(sid), false)
    const start = fixture.fake.turns.length
    fixture.mock.push(grp('557', '999', mention('群聊兜底测试。')))
    const group = await until(() =>
      fixture.fake.turns.slice(start).find((t) => t.userText.includes('群聊兜底测试。')),
    )
    fixture.api.hub.simulateTurn(group.sessionId, [])
    fixture.api.hub.onSessionEvent(
      { id: group.sessionId },
      { type: 'turn/end', data: { turn: 998, reason: { kind: 'completed' } } },
    )
    assert.equal(fixture.api.hub.turnSendersAllOwner(group.sessionId), false, '群聊不能兜底成主人')
  })
}
