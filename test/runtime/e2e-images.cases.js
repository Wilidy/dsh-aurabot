import { test, before } from 'node:test'
import assert from 'node:assert/strict'
import { join } from 'node:path'

export function registerImagesTests({ fakePng, priv, OWNER, text, until, stickerQuery, sentTo, BOT }, fixture) {
  test('生图工具结果：宿主登记的预览可交给模型，关闭预览或登记失败时只给文字（#37）', async (t) => {
    const http = await import('node:http')

    const png = fakePng(240, 240, 7)
    const srv = http.createServer(async (req, res) => {
      for await (const _ of req) {
      }
      res.setHeader('content-type', 'application/json')
      res.end(JSON.stringify({ data: [{ b64_json: png.toString('base64') }] }))
    })
    t.after(() => srv.close())
    await new Promise((r) => srv.listen(0, '127.0.0.1', r))
    const baseUrl = `http://127.0.0.1:${srv.address().port}/v1`

    const draw = async (seeOwn = true) => {
      const request = '画一只鲸鱼，预览用例 ' + fixture.fake.turns.length + '。'
      const drawTurn = () =>
        fixture.fake.turns.find((turn) =>
          turn.userText.includes(request) &&
          turn.toolCalls?.some((call) => call.name === 'aura-tool-draw_image')
        )
      await fixture.fake.call('/save', {
        modules: { imagegen: { enabled: true } },
        imageGen: { enabled: true, baseUrl, model: 'test-model', apiKey: 'img-key-123456', seeOwn },
      })
      fixture.mock.push(priv(OWNER, text(request)))
      await until(drawTurn, 28000)
      return drawTurn().toolCalls.find((c) => c.name === 'aura-tool-draw_image').result
    }

    const withImg = await draw()
    assert.equal(withImg.ok, true, withImg.message)
    assert.ok(withImg.image, '能看图的模型应拿到 image')
    assert.equal(withImg.image.type, 'image')
    assert.ok(withImg.image.attachment?.attachmentId, '要登记成附件块')
    assert.equal(withImg.image.data, undefined, '不要裸 base64')
    const blocks = (await import('../../packages/modules/imagegen/engine.ts')).drawResultBlocks(
      {},
      withImg,
    )
    assert.equal(blocks.length, 2)
    assert.equal(blocks[1].type, 'image')
    assert.doesNotMatch(withImg.message, /你自己看到的画面/, '不再额外调模型写描述')
    assert.match(withImg.message || '', /画作编号 #1/, '画完给一个画作编号，换头像／收表情时用')

    assert.ok(
      withImg.path && /\.png$/.test(withImg.path),
      '能看图时要返回本地路径：' + JSON.stringify(withImg.path),
    )
    assert.match(withImg.message || '', /已保存到本机：/, '路径写进工具结果文字里')
    const { existsSync } = await import('node:fs')
    assert.equal(existsSync(withImg.path), true, '路径对应的文件真的存在')
    assert.equal(withImg.prompt, '一只蓝色小鲸鱼', '带上原始提示词')
    assert.ok(Number(withImg.bytes) > 0 && Number(withImg.elapsedMs) >= 0, '带字节数和耗时')

    const noLook = await draw(false)
    assert.equal(noLook.image, undefined, '关掉看一眼就不该塞图')
    assert.match(noLook.message || '', /没把图给你看/)
    assert.match(noLook.message || '', /画作编号 #1/)
    assert.doesNotMatch(noLook.message || '', /已保存到本机/, '开关关着时也不给路径')

    const admit = fixture.fake.ctx.attachments.admitPromptContent
    try {
      fixture.fake.ctx.attachments.admitPromptContent = async () => []
      const noPreview = await draw()
      assert.equal(noPreview.image, undefined)
      assert.match(noPreview.message, /没能把图片交给你看/)
      assert.doesNotMatch(noPreview.message, /已保存到本机/)
    } finally {
      fixture.fake.ctx.attachments.admitPromptContent = admit
      await fixture.fake.call('/save', { imageGen: { seeOwn: true } })
    }
  })

  test('画作编号：收表情能用，而且不靠文件路径', async () => {
    const before = (await fixture.fake.call('/stickers' + stickerQuery)).json().items.length
    fixture.mock.push(priv(OWNER, text('收画作表情测试')))
    const b = await fixture.lastCall('收画作表情测试')
    assert.equal(b.result.ok, true, JSON.stringify(b.result))
    const items = (await fixture.fake.call('/stickers' + stickerQuery)).json().items
    assert.equal(items.length, before + 1, '自己画的图能收进表情库')
    assert.ok(
      items.some((i) => i.name === '自画像'),
      '名字用她给的那个',
    )
    fixture.mock.push(priv(OWNER, text('存画作表情测试')))
    const saved = await fixture.lastCall('存画作表情测试')
    assert.equal(saved.result.ok, true, JSON.stringify(saved.result))
    assert.ok(saved.args.painting, '上游 save 工具也支持显式画作参数')
    fixture.mock.push(priv(OWNER, text('不存在画作表情测试')))
    const missing = await fixture.lastCall('不存在画作表情测试')
    assert.equal(missing.result.ok, false, '编号不存在时不能退回最近收到的图片')
    assert.match(missing.result.message, /找不到画作/)
  })

  test('面板试运行生图可保存并登记画作，只截获图片、不实际发送到 QQ', async () => {
    const http = await import('node:http')
    const { existsSync } = await import('node:fs')
    const png = fakePng(240, 240, 9)
    const srv = http.createServer(async (req, res) => {
      for await (const _ of req) {
      }
      res.setHeader('content-type', 'application/json')
      res.end(JSON.stringify({ data: [{ b64_json: png.toString('base64') }] }))
    })
    await new Promise((r) => srv.listen(0, '127.0.0.1', r))
    const baseUrl = `http://127.0.0.1:${srv.address().port}/v1`
    try {
      await fixture.fake.call('/save', {
        modules: { imagegen: { enabled: true } },
        imageGen: { enabled: true, baseUrl, model: 'test-model', apiKey: 'img-key-123456' },
      })
      const before = sentTo('private', OWNER).length
      const run = (
        await fixture.fake.call('/modules/tool', { name: 'draw_image', args: { prompt: '一只蓝色小鲸鱼' } })
      ).json()
      assert.equal(run.ok, true, run.message)
      assert.equal(run.result.ok, true, run.result.message)
      assert.match(run.result.message, /模拟发送，图片未实际发送/)
      assert.doesNotMatch(run.result.message, /画好发出去了/)
      assert.ok(existsSync(run.result.path), '画作仍要存盘')
      assert.match(run.result.message, /画作编号 #1/)
      assert.match(JSON.stringify(run.sent), /\[生图\]/)
      const deliveries = sentTo('private', OWNER)
        .slice(before)
        .flatMap((call) => call.params.message)
      assert.ok(
        !deliveries.some(
          (segment) => segment.type === 'image' || segment.data.text === '好，我来画。',
        ),
        '试运行的图片和提示只出现在面板回执里',
      )
    } finally {
      await fixture.fake.call('/save', {})
      srv.close()
    }
  })

  test('生图工具按需加载：旧订阅接口停用后提示选择支持的接口', async () => {
    const turn = [...fixture.fake.turns]
      .reverse()
      .find((t) => (t.toolCalls || []).some((c) => c.name === 'aura-tool-draw_image'))
    const agent = turn && fixture.fake.agents.get(turn.sessionId)
    assert.ok(agent, '应该有已挂载的会话')
    const prevProvider = (await fixture.fake.call('/state')).json().config.imageGen.provider || 'openai'
    try {
      await fixture.fake.call('/save', { imageGen: { enabled: true, provider: 'codex' } })
      assert.equal(fixture.api.hub.turnSendersAllOwner(turn.sessionId), false, '空闲时没有主人权限')
      const before = fixture.fake.turns.length
      fixture.mock.push(priv(OWNER, text('画一只鲸鱼，测试保存表情。')))
      await until(
        () =>
          fixture.fake.turns
            .slice(before)
            .some((t) => (t.toolCalls || []).some((c) => c.name === 'aura-tool-draw_image')),
        15000,
      )
      const t = fixture.fake.turns
        .slice(before)
        .find((x) => (x.toolCalls || []).some((c) => c.name === 'aura-tool-draw_image'))
      const call = t.toolCalls.find((c) => c.name === 'aura-tool-draw_image')
      assert.equal(call.result.ok, false, '旧接口应停止生成')
      assert.equal(call.result.message, '请在生图设置中选择可用的生图服务', '应引导选择受支持的接口')
    } finally {
      await fixture.fake.call('/save', { imageGen: { provider: prevProvider, enabled: true } })
    }
  })

  test('面板保存设置后，已挂载会话的工具清单立即刷新（不用等新消息）', async () => {
    const turn = [...fixture.fake.turns]
      .reverse()
      .find((t) => (t.toolCalls || []).some((c) => c.name === 'aura-tool-draw_image'))
    const agent = fixture.fake.agents.get(turn.sessionId)
    fixture.fake.emit('session/event', agent.session, {
      type: 'user/message', data: { source: { kind: 'user' }, content: [{ type: 'text', text: '测试工具刷新' }] },
    })
    try {
      assert.ok(agent.tools.has('aura-tool-draw_image'))
      await fixture.fake.call('/save', { imageGen: { enabled: false } })
      assert.ok(!agent.tools.has('aura-tool-draw_image'), '关掉生图后，已挂会话里的工具应该立刻消失')
      assert.ok(!agent.tools.get('aura-tool-load_tools')?.description.includes('imagegen：'))
      await fixture.fake.call('/save', { imageGen: { enabled: true } })
      assert.ok(agent.tools.has('aura-tool-draw_image'))
      assert.match(agent.tools.get('aura-tool-load_tools').description, /imagegen：/)
    } finally {
      fixture.fake.emit('session/event', agent.session, {
        type: 'turn/end', data: { turn: 999990, reason: { kind: 'completed' } },
      })
      await fixture.fake.call('/save', { imageGen: { enabled: true } })
    }
  })

  test('每日整理：往日的临时流水整理后清空，今天的保留', async () => {
    const { messageLogOf } = await import('../../src/core/store/messages.ts')
    const store = await messageLogOf(
      fixture.api.modules.services.get('database'),
      '',
      join(fixture.dataDir, 'chatlog'),
    )
    for (const [i, text] of ['你好', '我喜欢吃辣', '周末一起打游戏吧', '好呀'].entries()) {
      await store.append('2026-01-01', {
        t: i,
        chatId: `private:${OWNER}#qq/adapter-onebot`,
        who: i % 2 ? 'bot' : 'xiaoming',
        text,
      })
    }
    const r = (await fixture.fake.call('/memory/extract', {})).json()
    assert.equal(r.ok, true, r.message)
    assert.equal((await store.days()).includes('2026-01-01'), false, '往日的流水被清空')
    const today = new Date()
    const key = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, '0')}-${String(today.getDate()).padStart(2, '0')}`
    assert.equal((await store.days()).includes(key), true, '今天的流水保留')
  })

  test('表情包只在控制台修改名称、标签和删除', async () => {
    const query = '?platform=qq&botId=adapter-onebot&selfId=' + BOT
    const up = (
      await fixture.fake.call('/sticker/upload' + query, {
        data: fakePng(200, 200, 9).toString('base64'),
        name: '测试猫猫',
      })
    ).json()
    assert.equal(up.ok, true, up.message)
    const items = async () => (await fixture.fake.call('/stickers' + query)).json().items
    const target = (await items()).find((item) => item.name === '测试猫猫')
    assert.ok(target)
    assert.equal(
      (
        await fixture.fake.call('/sticker/rename' + query, {
          md5: target.md5,
          name: '改过的名字',
          tags: ['开心'],
        })
      ).json().ok,
      true,
    )
    const renamed = (await items()).find((item) => item.md5 === target.md5)
    assert.equal(renamed.name, '改过的名字')
    assert.deepEqual(renamed.tags, ['开心'])
    assert.equal(
      (await fixture.fake.call('/sticker/delete' + query, { md5: target.md5, remote: false })).json().ok,
      true,
    )
    assert.ok(!(await items()).some((item) => item.md5 === target.md5))
  })

  test('翻聊天记录：读当前聊天更早的消息', async () => {
    fixture.mock.state.history = [
      {
        time: Math.ceil(Date.now() / 1000),
        message_id: 89001,
        user_id: Number(OWNER),
        sender: { user_id: Number(OWNER), nickname: '老张' },
        message: [{ type: 'text', data: { text: '上周说好去吃火锅' } }],
      },
    ]
    fixture.mock.push(priv(OWNER, text('翻聊天记录看看')))
    await until(
      () => fixture.fake.turns.at(-1)?.userText.includes('翻聊天记录') && fixture.fake.turns.at(-1).toolCalls.length,
    )
    assert.match(fixture.fake.turns.at(-1).toolCalls[0].result.message, /老张：上周说好去吃火锅/)
  })
}
