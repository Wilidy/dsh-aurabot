import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'

export function registerVoiceTests({ BOT, grp, until, OWNER, priv, text, fakePng, sleep }, fixture) {
  test('群语音：没 @ 也先转写，后面 @ 时上下文能看到（#197）', async () => {
    const at = (t) => [
      { type: 'at', data: { qq: BOT } },
      { type: 'text', data: { text: ' ' + t } },
    ]
    const before = fixture.fake.turns.length
    fixture.mock.push(grp('555', '999', [{ type: 'record', data: { file: 'group.amr' } }], '小明'))
    fixture.mock.push(grp('555', '999', at('刚才那条语音说了什么'), '小明'))
    const turn = await until(() =>
      fixture.fake.turns.slice(before).find((t) => t.userText.includes('刚才那条语音说了什么')),
    )
    assert.match(
      String(turn.userText),
      /\[语音\] 今天想吃白米饭/,
      '没 @ 的群语音也要出现在后面的群聊上下文里',
    )
  })

  test('引用消息：私聊能看到被引用的内容；引用她自己时标「你」', async () => {
    fixture.mock.state.messages = {
      7001: {
        message_id: 7001,
        sender: { user_id: OWNER, nickname: '主人' },
        message: [{ type: 'text', data: { text: '上周说的那件事' } }],
      },
      7002: {
        message_id: 7002,
        target_id: OWNER,
        sender: { user_id: BOT, nickname: '大肥鱼' },
        message: [{ type: 'text', data: { text: '我说过的晚安' } }],
      },
    }
    try {
      let before = fixture.fake.turns.length
      fixture.mock.push(priv(OWNER, [{ type: 'reply', data: { id: '7001' } }, ...text('这个你看到了吗')]))
      await until(
        () => fixture.fake.turns.slice(before).some((t) => /上周说的那件事/.test(String(t.userText))),
        15000,
      )
      const t1 = fixture.fake.turns.slice(before).find((t) => /上周说的那件事/.test(String(t.userText)))
      assert.match(
        String(t1.userText),
        /<quote id="7001" userId="10000001" userName="主人"[^>]*content="上周说的那件事"\/>/,
      )

      before = fixture.fake.turns.length
      fixture.mock.push(priv(OWNER, [{ type: 'reply', data: { id: '7002' } }, ...text('你还记得吗')]))
      await until(
        () => fixture.fake.turns.slice(before).some((t) => /我说过的晚安/.test(String(t.userText))),
        15000,
      )
      const t2 = fixture.fake.turns.slice(before).find((t) => /我说过的晚安/.test(String(t.userText)))
      assert.match(
        String(t2.userText),
        /<quote id="7002"[^>]*role="bot"/,
        '引用的是她自己，要标成 role="bot"',
      )
    } finally {
      delete fixture.mock.state.messages
    }
  })

  test('引用消息：群聊里也能看到被引用的内容', async () => {
    fixture.mock.state.messages = {
      7101: {
        message_id: 7101,
        group_id: 557,
        sender: { user_id: '999', nickname: '小明' },
        message: [{ type: 'text', data: { text: '昨晚那把打得好' } }],
      },
    }
    try {
      const before = fixture.fake.turns.length
      fixture.mock.push(
        grp('557', OWNER, [
          { type: 'reply', data: { id: '7101' } },
          { type: 'at', data: { qq: BOT } },
          ...text('你看这个'),
        ], '主人'),
      )
      await until(
        () => fixture.fake.turns.slice(before).some((t) => /昨晚那把打得好/.test(String(t.userText))),
        20000,
      )
      const t = fixture.fake.turns.slice(before).find((t) => /昨晚那把打得好/.test(String(t.userText)))
      assert.match(
        String(t.userText),
        /<quote id="7101" userId="999" userName="小明"[^>]*content="昨晚那把打得好"\/>/,
        '群提示词里要带 Satori 引用块',
      )
    } finally {
      delete fixture.mock.state.messages
    }
  })

  test('引用消息：引用里的图片也作为附件给她看', async () => {
    const png = fakePng(240, 240, 7)
    fixture.mock.state.messages = {
      7201: {
        message_id: 7201,
        sender: { user_id: OWNER, nickname: '主人' },
        message: [
          { type: 'image', data: { sub_type: 0, file: 'base64://' + png.toString('base64') } },
        ],
      },
    }
    try {
      const before = fixture.fake.turns.length
      fixture.mock.push(priv(OWNER, [{ type: 'reply', data: { id: '7201' } }, ...text('这张图呢')]))
      await until(() => fixture.fake.turns.slice(before).some((t) => t.images >= 1), 20000)
      const t = fixture.fake.turns.slice(before).find((x) => x.images >= 1)
      assert.ok(t.images >= 1, '引用里的图片要作为附件交给她')
    } finally {
      delete fixture.mock.state.messages
    }
  })

  test('引用消息：引用里的表情包按描述和原图模式同时提交', async () => {
    const settings = fixture.api.getConfig().stickers
    await fixture.fake.call('/save', { stickers: { ...settings, collect: false, receiveMode: 'both' } })
    const png = fakePng(120, 120, 8)
    fixture.mock.state.messages = {
      7401: {
        message_id: 7401,
        sender: { user_id: OWNER, nickname: '主人' },
        message: [
          {
            type: 'image',
            data: { sub_type: 1, summary: '[表情包]', file: 'base64://' + png.toString('base64') },
          },
        ],
      },
    }
    try {
      const before = fixture.fake.turns.length
      fixture.mock.push(priv(OWNER, [{ type: 'reply', data: { id: '7401' } }, ...text('这个表情呢')]))
      await until(() => fixture.fake.turns.slice(before).some((t) => t.images >= 1), 20000)
      const t = fixture.fake.turns.slice(before).find((x) => x.images >= 1)
      assert.ok(t.images >= 1, '引用里的表情包要作为附件交给她')
      assert.match(t.userText, /已识别的表情包.*可爱的小鲸鱼/)
      assert.match(String(t.userText), /表情包/, '文字里也要注明引用的是表情包')
    } finally {
      delete fixture.mock.state.messages
      await fixture.fake.call('/save', { stickers: settings })
    }
  })

  test('引用消息：get_msg 只回空 url + 裸文件名时，从消息历史补图片地址', async () => {
    const settings = fixture.api.getConfig().stickers
    await fixture.fake.call('/save', { stickers: { ...settings, receiveMode: 'original' } })
    const png = fakePng(120, 120, 9)
    fixture.mock.state.messages = {
      7501: {
        message_id: 7501,
        target_id: OWNER,
        sender: { user_id: BOT, nickname: '大肥鱼' },
        message: [
          { type: 'image', data: { url: '', file: 'abc.png', sub_type: 1, summary: '[确认眼神]' } },
        ],
      },
    }
    fixture.mock.state.history = [
      {
        message_id: 7501,
        real_id: 7501,
        target_id: OWNER,
        sender: { user_id: BOT },
        message: [
          {
            type: 'image',
            data: {
              url: 'base64://' + png.toString('base64'),
              file: 'abc.gif',
              sub_type: 1,
              summary: '[确认眼神]',
            },
          },
        ],
      },
    ]
    try {
      const before = fixture.fake.turns.length
      fixture.mock.push(priv(OWNER, [{ type: 'reply', data: { id: '7501' } }, ...text('这个表情呢')]))
      await until(() => fixture.fake.turns.slice(before).some((t) => t.images >= 1), 20000)
      const t = fixture.fake.turns.slice(before).find((x) => x.images >= 1)
      assert.ok(t.images >= 1, '历史里的图片地址要补上，表情包才算真的看到')
      assert.doesNotMatch(t.userText, /已识别的表情包/)
      assert.match(
        String(t.userText),
        /<quote id="7501"[^>]*role="bot"/,
        '她自己的表情包标成 role="bot"',
      )
    } finally {
      delete fixture.mock.state.messages
      delete fixture.mock.state.history
      await fixture.fake.call('/save', { stickers: settings })
    }
  })

  test('引用消息：拉不到内容时明确告诉她没读到（不装看见）', async () => {
    fixture.mock.state.failGetMsg = true
    try {
      const before = fixture.fake.turns.length
      fixture.mock.push(priv(OWNER, [{ type: 'reply', data: { id: '7301' } }, ...text('这个呢')]))
      await until(
        () => fixture.fake.turns.slice(before).some((t) => /<quote id="7301"\/>/.test(String(t.userText))),
        15000,
      )
      const t = fixture.fake.turns.slice(before).find((t) => /<quote id="7301"\/>/.test(String(t.userText)))
      assert.match(String(t.userText), /<quote id="7301"\/>/, '只有引用 ID，不编造原文')
    } finally {
      fixture.mock.state.failGetMsg = false
    }
  })

  test('面板接口：概览、人格切换', async () => {
    const s = (await fixture.fake.call('/state')).json()
    assert.equal(s.ok, true)
    assert.ok(s.connections.some((row) => row.platform === 'qq' && row.stage === 'connected'))
    const p = (await fixture.fake.call('/personas')).json()
    assert.ok(p.list.some((x) => x.id === 'dafeiyu'))
    const saved = (
      await fixture.fake.call('/persona/save', { id: 'test2', name: '测试', body: '你是测试人格小蓝。' })
    ).json()
    assert.equal(saved.ok, true)
    await until(() => !fixture.api.hub.busy())
    const used = (await fixture.fake.call('/persona/use', { id: 'test2' })).json()
    assert.equal(used.ok, true, used.message)
    assert.match(fixture.fake.variables.get('aurabot_persona')(), /小蓝/)
    await fixture.fake.call('/persona/use', { id: 'dafeiyu' })
  })

  test('面板接口：token 用量（今日 / 昨日 / 近 7 天 / 近 30 天 + 模块 / 聊天 / 模型明细）', async () => {
    const u = (await fixture.fake.call('/usage')).json()
    assert.equal(u.ok, true)
    assert.equal(u.days, 90, '按最近 90 天的 token 记录汇总')
    for (const key of ['today', 'yesterday', 'last7', 'last30']) {
      const r = u.ranges[key]
      assert.equal(typeof r.runs, 'number', key + ' 要有调用次数')
      assert.equal(typeof r.totalTokens, 'number', key + ' 要有合计 token')
      assert.equal(typeof r.promptTokens, 'number', key + ' 要有输入 token')
      assert.equal(typeof r.cachedTokens, 'number', key + ' 要有缓存命中 token')
      assert.equal(typeof r.completionTokens, 'number', key + ' 要有输出 token')
    }
    assert.equal(u.ranges.last30.runs >= u.ranges.last7.runs, true, '近 30 天不会比近 7 天少')
    assert.ok(u.current, '要带所选区间的明细')
    for (const dim of ['byModule', 'byChat', 'byModel'])
      assert.ok(Array.isArray(u.current[dim]), dim + ' 要是个列表')
    assert.ok(u.current.cacheHitRate === null || typeof u.current.cacheHitRate === 'number')

    const today = (await fixture.fake.call('/usage?range=today')).json()
    assert.equal(today.range, 'today')
    assert.equal(today.current.runs, today.ranges.today.runs, 'range=today 时 current 就是今日')
    const d30 = (await fixture.fake.call('/usage?range=30')).json()
    assert.equal(d30.range, '30')
    assert.equal(d30.current.runs, d30.ranges.last30.runs, 'range=30 时 current 就是近 30 天')
  })

  test('用量归属：聊天里让她刷 B 站，处理工具结果那次调用算「刷 B 站」而不是「聊天」', async () => {
    let sid = fixture.api.hub.sessions()['private:10000001#qq/adapter-onebot']?.sessionId
    if (!sid) {
      const n = fixture.fake.turns.length
      fixture.mock.push(priv(OWNER, text('建个会话测用量归属')))
      await until(() => fixture.fake.turns.length > n)
      sid = fixture.api.hub.sessions()['private:10000001#qq/adapter-onebot']?.sessionId
    }
    assert.ok(sid, '主人私聊会话已建好')
    const sess = { id: sid, title: '测试会话' }
    const read = async () => (await fixture.fake.call('/usage?range=today')).json()
    const runsOf = (u, key) => (u.current.byModule.find((m) => m.key === key) || { runs: 0 }).runs

    const before = await read()
    const chatBefore = runsOf(before, '聊天')
    const biliBefore = runsOf(before, '刷 B 站')

    fixture.fake.emit('session/event', sess, {
      seq: 90010,
      time: Date.now(),
      type: 'tool/call',
      data: { turn: 9001, step: 1, callId: 'c1', name: 'bili_watch', arguments: '{"link":"BV1xx"}' },
    })
    fixture.fake.emit('session/event', sess, {
      seq: 90011,
      type: 'assistant/message',
      time: Date.now(),
      data: {
        turn: 9001,
        step: 2,
        usage: { inputTokens: 3000, outputTokens: 20, cacheReadTokens: 0 },
        message: { role: 'assistant', content: [{ type: 'text', text: '这视频挺好笑' }] },
      },
    })
    await sleep(200)

    const after = await read()
    assert.equal(runsOf(after, '刷 B 站') - biliBefore, 1, '刷 B 站那次调用要算到「刷 B 站」名下')
    assert.equal(runsOf(after, '聊天') - chatBefore, 0, '这一步不该再算一笔「聊天」')

    const mid = await read()
    const chat2 = runsOf(mid, '聊天')
    const bili2 = runsOf(mid, '刷 B 站')
    fixture.fake.emit('session/event', sess, {
      seq: 90020,
      time: Date.now(),
      type: 'tool/call',
      data: { turn: 9002, step: 1, callId: 'c2', name: 'send_message', arguments: '{}' },
    })
    fixture.fake.emit('session/event', sess, {
      seq: 90021,
      type: 'assistant/message',
      time: Date.now(),
      data: {
        turn: 9002,
        step: 2,
        usage: { inputTokens: 500, outputTokens: 10, cacheReadTokens: 0 },
        message: { role: 'assistant', content: [{ type: 'text', text: '嗯' }] },
      },
    })
    await sleep(200)
    const after2 = await read()
    assert.equal(runsOf(after2, '聊天') - chat2, 1, '聊天自己的工具仍算「聊天」')
    assert.equal(runsOf(after2, '刷 B 站') - bili2, 0)
  })
}
