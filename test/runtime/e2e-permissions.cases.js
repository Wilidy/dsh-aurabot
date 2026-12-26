import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { writeFileSync, mkdirSync, readFileSync } from 'node:fs'
import { join, sep } from 'node:path'
import { gunzipSync } from 'node:zlib'
import { rowsOfRoot } from '../helpers/chatlog.mjs'
import { cleanupDir } from '../helpers/cleanup.js'

export function registerPermissionsTests({ grp, OWNER, mention, until, wavFixture, sentTo, priv, text, sleep, fakePng, BOT }, fixture) {
  test('上一轮还在跑时排队的新消息，不会让下一轮的「仅主人」判断失效（#90）', async (t) => {
    const modsDir = fixture.storeDir('modules', 'permprobe90')
    t.after(() => cleanupDir(modsDir))
    mkdirSync(modsDir, { recursive: true })
    writeFileSync(
      join(modsDir, 'package.json'),
      JSON.stringify({
        name: 'permprobe90',
        version: '1.0.0',
        main: 'index.mjs',
        aurabot: { api: 3 },
      }),
    )
    writeFileSync(
      join(modsDir, 'index.mjs'),
      `export function apply(api) {
    api.tool(({ level, sessionId }) => level === 'chat' ? [] : [api.defineTool({
      name: 'permprobe90', description: '权限探针',
      properties: {},
      execute: async () => ({ ok: true, message: 'allOwner=' + api.turnFromOwner(sessionId) }),
    })])
}`,
    )
    await fixture.api.modules.sync()
    const start = fixture.fake.turns.length
    fixture.mock.push(grp('557', OWNER, mention('排队权限测试0。请检查现在发言的人是不是主人？'), '主人'))
    const ready = await until(() =>
      fixture.fake.turns
        .slice(start)
        .find((t) => t.toolCalls.some((call) => call.name === 'aura-tool-permprobe90')),
    )
    assert.match(ready.reply, /allOwner=true/)
    fixture.permissionTurnStarted = false
    const before = fixture.fake.turns.length
    fixture.mock.push(grp('557', OWNER, mention('排队权限测试1。请帮我查询天气，好吗？'), '主人'))
    await until(() => fixture.permissionTurnStarted)
    fixture.mock.push(grp('557', OWNER, mention('排队权限测试2。我能用这个工具了吗？'), '主人'))
    const second = await until(
      () => fixture.fake.turns.slice(before).find((t) => /allOwner=/.test(String(t.reply))),
      20000,
    )
    assert.match(String(second.reply), /allOwner=true/, '排队轮次也要认出主人：' + second.reply)
  })

  test('语音里的表情和语音分开发：表情单独补一条文字气泡（开关关掉就不补）', async () => {
    const http = await import('node:http')
    const srv = http.createServer((req, res) => {
      res.setHeader('content-type', 'audio/wav')
      res.end(wavFixture())
    })
    await new Promise((r) => srv.listen(0, '127.0.0.1', r))
    await fixture.fake.call('/save', {
      voice: {
        engine: 'http',
        emojiSeparate: true,
        http: { urlTemplate: `http://127.0.0.1:${srv.address().port}/tts?text={text}` },
      },
    })
    try {
      const n = sentTo('private', OWNER).length
      fixture.mock.push(priv(OWNER, text('表情语音测试')))
      await until(
        () =>
          sentTo('private', OWNER)
            .slice(n)
            .some((c) =>
              (c.params.message || []).some((s) => s.type === 'text' && s.data.text === '😁'),
            ),
        20000,
      )
      const after = sentTo('private', OWNER).slice(n)
      assert.equal(
        after.filter((c) => (c.params.message || []).some((s) => s.type === 'record')).length,
        1,
        '语音条还是单独的 1 条',
      )
      const emojiMsg = after.find((c) =>
        (c.params.message || []).some((s) => s.type === 'text' && s.data.text === '😁'),
      )
      assert.deepEqual(emojiMsg.params.message, [{ type: 'text', data: { text: '😁' } }])
      assert.ok(after.every((c) => !(c.params.message || []).some((s) => s.type === 'face')))

      await fixture.fake.call('/save', { voice: { emojiSeparate: false } })
      const m2 = sentTo('private', OWNER).length
      fixture.mock.push(priv(OWNER, text('表情语音测试')))
      await until(
        () =>
          sentTo('private', OWNER)
            .slice(m2)
            .some((c) => (c.params.message || []).some((s) => s.type === 'record')),
        20000,
      )
      await sleep(800)
      assert.equal(
        sentTo('private', OWNER)
          .slice(m2)
          .filter((c) =>
            (c.params.message || []).some((s) => s.type === 'text' && s.data.text === '😁'),
          ).length,
        0,
        '关掉补发后不该多出表情消息',
      )

      let last = -1
      for (let i = 0; i < 24 && last !== fixture.mock.calls.length; i++) {
        last = fixture.mock.calls.length
        await sleep(250)
      }
    } finally {
      srv.close()
      await fixture.fake.call('/save', { voice: { engine: 'windows', emojiSeparate: true } })
    }
  })

  test('语音发出去、补发表情失败：这一轮不算没发出去（补发和 failStore 隔开）', async () => {
    const http = await import('node:http')
    const srv = http.createServer((req, res) => {
      res.setHeader('content-type', 'audio/wav')
      res.end(wavFixture())
    })
    await new Promise((r) => srv.listen(0, '127.0.0.1', r))
    await fixture.fake.call('/save', {
      voice: {
        engine: 'http',
        emojiSeparate: true,
        http: { urlTemplate: 'http://127.0.0.1:' + srv.address().port + '/tts?text={text}' },
      },
    })
    const d = new Date()
    const day =
      d.getFullYear() +
      '-' +
      String(d.getMonth() + 1).padStart(2, '0') +
      '-' +
      String(d.getDate()).padStart(2, '0')
    const bots = () => {
      try {
        return rowsOfRoot(fixture.dataDir)
          .filter((row) => new Date(row.t).toLocaleDateString('sv-SE') === day)
          .filter((x) => x.who === 'bot')
      } catch {
        return []
      }
    }
    try {
      const before = bots().length
      const n = sentTo('private', OWNER).length
      fixture.mock.state.failEmojiText = true
      fixture.mock.push(priv(OWNER, text('表情补发失败测试')))
      await until(
        () =>
          sentTo('private', OWNER)
            .slice(n)
            .some((c) => (c.params.message || []).some((s) => s.type === 'record')),
        20000,
      )
      await until(() => bots().length > before, 8000)
      assert.ok(
        bots()
          .slice(before)
          .some((x) => /晚安/.test(x.text)),
        '语音发出去了就该记成说过：' + JSON.stringify(bots().slice(before)),
      )
      const tried = fixture.mock.calls.filter((c) =>
        [].concat(c.params?.message || []).some((s) => s?.type === 'text' && s.data.text === '😁'),
      )
      assert.ok(tried.length >= 1, '补发那一步确实试过（这次注定失败）')
    } finally {
      fixture.mock.state.failEmojiText = false
      srv.close()
      await fixture.fake.call('/save', { voice: { engine: 'windows', emojiSeparate: true } })
    }
  })

  test('群聊：同一段里群友发的图也能看到（限 5 分钟、最多 2 张）；旧视觉配置下仍传图（#181）', async () => {
    const img = (salt) => [
      {
        type: 'image',
        data: { sub_type: 0, file: 'base64://' + fakePng(200, 200, salt).toString('base64') },
      },
    ]

    for (let i = 0; i < 3; i++) fixture.mock.push(grp('555', String(810 + i), img(21 + i), '发图' + i))
    await sleep(800)
    let turns = fixture.fake.turns.length
    fixture.mock.push(grp('555', '820', mention('看看刚才的图。')))
    await until(() => fixture.fake.turns.length > turns)
    const t = fixture.fake.turns.at(-1)
    assert.equal(t.images, 2, '同一段里的群图最多带 2 张：' + t.userText)
    assert.match(t.userText, /\[图片\]/, '文字里的图片占位还在，但图这次真给她了')

    await fixture.fake.call('/save', { model: { vision: 'off' } })
    try {
      fixture.mock.push(grp('555', '821', img(31), '发图4'))
      await sleep(800)
      turns = fixture.fake.turns.length
      fixture.mock.push(grp('555', '822', mention('这张是啥。')))
      await until(() => fixture.fake.turns.length > turns)
      const t2 = fixture.fake.turns.at(-1)
      assert.ok(t2.images > 0 && t2.images <= 2, '旧视觉设置也应把群友的图片交给当前聊天模型')
      assert.match(t2.userText, /这张是啥/)
    } finally {
      await fixture.fake.call('/save', { model: { vision: 'auto' } })
    }
  })

  test('大 JSON 接口按 Accept-Encoding 压缩', async () => {
    const r = await fixture.fake.call('/state', null, { 'accept-encoding': 'gzip' })
    assert.equal(r.status, 200)
    const j = JSON.parse(gunzipSync(r.raw()).toString('utf8'))
    assert.equal(j.ok, true)
    assert.ok(j.config, '解压后还是完整的 state')
    assert.equal('history' in j.mood, false, '心情历史已移出 /state')
  })

  test('主人委派子会话导入外部参考图，独立验收后将工作区副本发到私聊', async (t) => {
    const downloads = join(fixture.dataDir, 'downloads')
    mkdirSync(downloads, { recursive: true })
    const source = join(downloads, 'reference.png')
    const bytes = Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/6isAAAAASUVORK5CYII=',
      'base64',
    )
    writeFileSync(source, bytes)
    const previous = fixture.api.getConfig()
    const { importWorkspaceFile } = await import('../../packages/modules/chat-tools/import-file.ts')
    const { childGuard } = await import('../../packages/modules/chat/subagent/policy.ts')
    fixture.reference = {}
    const host = fixture.fake.ctx.services.subagents
    fixture.fake.ctx.services.subagents = {
      getProvider: () => ({ continuable: true }),
      async startActivation({ childId }) {
        const guard = childGuard(childId)
        if (!guard?.allow('read', { file_path: source }) || !guard.allow('write'))
          throw Error('子任务没有读写权限')
        fixture.reference.path = await importWorkspaceFile(fixture.api.getConfig(), source)
        return { childId, result: Promise.resolve({
          stopReason: 'completed', output: [{ type: 'text', text: '已导入参考图' }],
        }), dispose() {} }
      },
    }
    t.after(async () => {
      fixture.reference = undefined
      fixture.fake.ctx.services.subagents = host
      await fixture.fake.call('/save', { files: previous.files, ownerLevel: previous.ownerLevel })
    })
    await fixture.fake.call('/save', { ownerLevel: 'full', files: { ...previous.files, dirs: [downloads] } })
    const before = sentTo('private', OWNER).length
    const first = fixture.fake.turns.length
    fixture.mock.push(priv(OWNER, text('导入并发送参考图验收。')))
    await until(() => fixture.reference.task)
    assert.ok(fixture.reference.task.ok, fixture.reference.task.message)
    assert.ok(fixture.reference.mainTools.includes('aura-tool-import_workspace_file'), '自主选择允许主人直接导入，也可委派')
    const accepted = await until(() => fixture.fake.turns.slice(first).flatMap(t => t.toolCalls)
      .find(c => c.name === 'aura-tool-task' && c.args.action === 'accept'))
    assert.ok(accepted.result.ok, accepted.result.message)
    assert.deepEqual(fixture.reference.reviewTools, ['aura-tool-task'])
    assert.ok(fixture.reference.path.startsWith(process.env.AURABOT_WORKSPACE + sep))
    assert.deepEqual(readFileSync(source), readFileSync(fixture.reference.path))
    fixture.mock.push(priv(OWNER, text('发送验收后的副本')))
    const turn = await until(() => fixture.fake.turns.slice(first)
      .find(t => t.toolCalls.some(c => c.name === 'aura-tool-send_file')))
    assert.equal(turn.toolCalls.find((c) => c.name === 'aura-tool-send_file')?.result.ok, true)
    assert.ok(
      sentTo('private', OWNER)
        .slice(before)
        .some((c) => c.params.message.some((s) => s.type === 'image')),
    )
  })

  test('OneBot 主人私聊用名单工具放行后，目标可立即开启私聊', async () => {
    fixture.mock.push(priv(OWNER, text('放行测试联系人')))
    await until(() =>
      sentTo('private', OWNER).some((call) =>
        call.params.message.some((segment) => segment.data.text === '联系人已放行'),
      ),
    )
    fixture.mock.push(priv('30000097', text('在吗')))
    await until(() => sentTo('private', '30000097').length > 0)
  })

  test('OneBot 主人在获准群中可放行私聊联系人', async () => {
    fixture.mock.push(grp('555', OWNER, [{ type: 'at', data: { qq: BOT } }, ...text('群内放行第二位联系人')]))
    await until(
      () =>
        sentTo('group', '555').some((call) =>
          call.params.message.some((segment) => segment.data.text?.trim() === '群内设置成功'),
        ),
      35000,
    )
    fixture.mock.push(priv('30000098', text('在吗')))
    await until(() => sentTo('private', '30000098').length > 0)
  })

  test('旧识图模型配置会被忽略，普通图片始终直传聊天模型', async (t) => {
    const original = fixture.fake.ctx.llm.stream
    const empty = { provider: '', model: '' }
    t.after(async () => {
      fixture.fake.ctx.llm.stream = original
      await fixture.fake.call('/save', { chatModels: { vision: empty } })
    })
    const requests = []
    fixture.fake.ctx.llm.stream = function (options) {
      if (options.model === 'm-pdef') requests.push(options)
      return original.call(this, options)
    }
    const vision = { provider: 'fake', model: 'm-pdef' }
    const image = { type: 'image', data: { sub_type: 0, file: 'base64://' + fakePng(640, 480, 19).toString('base64') } }
    for (const selected of [vision, empty]) {
      const saved = (await fixture.fake.call('/save', { chatModels: { vision: selected } })).json()
      assert.ok(saved.ok, saved.message)
      const n = fixture.fake.turns.length
      const label = selected.model ? '独立识图演示' : '恢复聊天看图'
      fixture.mock.push(priv(OWNER, [image, ...text(label)]))
      const turn = await until(() => fixture.fake.turns.slice(n).find((row) => row.userText.includes(label)))
      assert.equal(turn.images, 1)
      assert.doesNotMatch(turn.userText, /图片描述.*小鲸鱼/)
      assert.equal(requests.length, 0)
    }
  })

  test('非调试模式下网关只有 raw_message 时仍能处理主人私聊', async () => {
    const before = sentTo('private', OWNER).length
    const n = fixture.fake.turns.length
    assert.ok(!fixture.api.getConfig().debug)
    fixture.mock.push(priv(OWNER, undefined, { raw_message: '私聊原文测试' }))
    await until(() => sentTo('private', OWNER).slice(before).some(c => c.params.message[0].data.text === '已收到原文'))
    assert.equal(fixture.fake.turns.slice(n).filter(t => t.userText.includes('私聊原文测试')).length, 1)
  })
}
