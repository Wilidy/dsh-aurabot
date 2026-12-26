import { test, before } from 'node:test'
import assert from 'node:assert/strict'
import { personaWakeWords } from '../../src/persona/personas.ts'

export function registerGroupsTests({ BOT, grp, text, until, groupTurnsSince, sleep, sentTo, OWNER, fakePng, priv, stickerQuery, wavFixture }, fixture) {
  test('群聊一段一回：好几个人连着 @ 她，她看完整段只回一次，提示词里有每个人的话', async () => {
    const before = fixture.fake.turns.length
    const at = (t) => [
      { type: 'at', data: { qq: BOT } },
      { type: 'text', data: { text: ' ' + t } },
    ]
    fixture.mock.push(grp('558', '701', at('第一个人说话'), '甲'))
    fixture.mock.push(grp('558', '702', at('第二个人说话'), '乙'))
    fixture.mock.push(grp('558', '703', text('第三个人没叫她'), '丙'))
    fixture.mock.push(grp('558', '704', at('第四个人说话'), '丁'))
    await until(() => groupTurnsSince('558', before).length > 0, 20000)
    await sleep(1500)
    const mine = groupTurnsSince('558', before)
    assert.equal(mine.length, 1, '只交给她一次')
    for (const w of ['第一个人', '第二个人', '第三个人', '第四个人'])
      assert.ok(mine[0].userText.includes(w), w)
    assert.match(mine[0].userText, /刚才新说的（4 条）.*看完这一段再回/)

    const sid = fixture.api.hub.sessions()['group:558#qq/adapter-onebot'].sessionId
    assert.doesNotMatch(fixture.api.hub.lastTextOf(sid), /挨个回|引用回复/)
    assert.match(fixture.api.hub.lastTextOf(sid), /第一个人说话/)
    assert.deepEqual(fixture.api.hub.speakersOf(sid).sort(), ['701', '702', '703', '704'])
    const reply = sentTo('group', '558').at(-1).params.message
    assert.ok(
      !reply.some((seg) => seg.type === 'reply' || seg.type === 'at'),
      '多个人同时叫她时不猜要引用或 @ 谁',
    )
  })

  test('群聊：她还在回上一段时新来的消息先攒着，回完再一起看（不会一条一轮）', async () => {
    const at = (t) => [
      { type: 'at', data: { qq: BOT } },
      { type: 'text', data: { text: ' ' + t } },
    ]
    const before = fixture.fake.turns.length
    fixture.groupTaskStarted = false
    fixture.mock.push(grp('558', '720', at('慢慢想一下这个问题。'), '戊'))
    await until(() => fixture.groupTaskStarted, 20000)
    fixture.mock.push(grp('558', '721', at('补充一句A'), '己'))
    fixture.mock.push(grp('558', '722', at('补充一句B'), '庚'))
    fixture.mock.push(grp('558', '723', at('补充一句C'), '辛'))
    await until(() => groupTurnsSince('558', before).length >= 2, 20000)
    await sleep(1500)
    const mine = groupTurnsSince('558', before)
    assert.equal(mine.length, 2, '第一段一轮，她想的时候来的三条合成第二轮')
    assert.ok(['补充一句A', '补充一句B', '补充一句C'].every((w) => mine[1].userText.includes(w)))
  })

  test('群聊被引用仍能唤醒，模型的普通回复不附加引用或 @', async () => {
    const outgoing = await fixture.api.hub.sendText('group:555#qq/adapter-onebot', '前一条测试消息')
    const sentId = String(outgoing.message_id)
    const target = grp('555', '779', [{ type: 'reply', data: { id: sentId } }, ...text('谢谢你')])
    const n = sentTo('group', '555').length
    fixture.mock.push(target)
    await until(() => sentTo('group', '555').length > n, 20000)
    const segs = sentTo('group', '555')[n].params.message
    assert.ok(segs.some((seg) => seg.type === 'text' && seg.data.text.trim()))
    assert.ok(segs.every((seg) => seg.type !== 'reply' && seg.type !== 'at'))
  })

  test('群聊引用回复：她写 <quote id="消息ID"/>，发出去的那条带上对应消息的引用', async () => {
    const at = (t) => [
      { type: 'at', data: { qq: BOT } },
      { type: 'text', data: { text: ' ' + t } },
    ]
    const first = grp('558', '730', text('先随便说一句'), '壬')
    const target = grp('558', '731', at('引用测试 这条要被引用'), '癸')
    fixture.mock.push(first)
    fixture.mock.push(target)
    const n = sentTo('group', '558').length
    await until(() => sentTo('group', '558').length >= n + 2)
    const [quoted, plain] = sentTo('group', '558').slice(n)
    assert.deepEqual(quoted.params.message[0], {
      type: 'reply',
      data: { id: String(target.message_id) },
    })
    assert.deepEqual(quoted.params.message.map((seg) => seg.type), ['reply', 'text'])
    assert.equal(quoted.params.message.at(-1).data.text.trim(), '收到这条啦')
    assert.equal(plain.params.message[0].type, 'text', '其余的照常发，不引用')
  })

  test('戳一戳：主人戳她，她会回话，还会戳回去；20 秒内重复戳只算一次', async () => {
    const turns = fixture.fake.turns.length
    const poke = {
      post_type: 'notice',
      notice_type: 'notify',
      sub_type: 'poke',
      self_id: Number(BOT),
      user_id: Number(OWNER),
      sender_id: Number(OWNER),
      target_id: Number(BOT),
    }
    fixture.mock.push(poke)
    await until(() => fixture.mock.sent('send_poke').length === 1)
    assert.match(fixture.fake.turns.at(-1).userText, /戳了戳你/)
    assert.equal(fixture.mock.sent('send_poke')[0].params.user_id, Number(OWNER))
    assert.equal(sentTo('private', OWNER).at(-1).params.message[0].data.text, '干嘛戳我')
    fixture.mock.push(poke)
    await sleep(1200)
    assert.equal(fixture.fake.turns.length, turns + 1, '连着戳只算一次')

    fixture.mock.push({ ...poke, target_id: 12345 })
    await sleep(800)
    assert.equal(fixture.fake.turns.length, turns + 1)
  })

  test('戳一戳：缺少通用接口时使用私聊或群聊接口，业务拒绝时只发一次', async () => {
    const bot = fixture.api.bots.list().find((bot) => bot.selfId === BOT)
    try {
      fixture.mock.state.pokeError = 'unknown action send_poke'
      await bot.sendPrivateMessage(OWNER, '<poke/>')
      assert.deepEqual(fixture.mock.sent('friend_poke').at(-1).params, { user_id: Number(OWNER) })
      await bot.sendMessage('555', '<poke id="' + OWNER + '"/>')
      assert.equal(fixture.mock.sent('group_poke').at(-1).params.group_id, '555')
      assert.equal(fixture.mock.sent('group_poke').at(-1).params.user_id, Number(OWNER))
      const count = fixture.mock.calls.length
      fixture.mock.state.pokeError = 'permission denied'
      await assert.rejects(bot.sendMessage('555', '<poke id="' + OWNER + '"/>'), /permission denied/)
      assert.deepEqual(
        fixture.mock.calls.slice(count).map((c) => c.action),
        ['send_poke'],
      )
    } finally {
      delete fixture.mock.state.pokeError
    }
  })

  test('合并转发：她能看到转发里的聊天记录', async () => {
    fixture.mock.state.forwards = {
      fw1: [
        {
          sender: { user_id: 801, nickname: '转发甲' },
          message: [{ type: 'text', data: { text: '转发里的话甲' } }],
        },
        {
          sender: { user_id: 802, nickname: '转发乙' },
          message: [{ type: 'text', data: { text: '转发里的话乙' } }],
        },
      ],
    }
    const before = fixture.fake.turns.length
    fixture.mock.push(
      grp(
        '558',
        '805',
        [
          { type: 'at', data: { qq: BOT } },
          { type: 'text', data: { text: ' 你看看这个' } },
          { type: 'forward', data: { id: 'fw1' } },
        ],
        '寄件人',
      ),
    )
    await until(() => fixture.fake.turns.length > before)
    const t = fixture.fake.turns.at(-1).userText
    assert.match(t, /合并转发的聊天记录（2 条）/)
    assert.match(t, /转发甲：转发里的话甲/)
    assert.match(t, /转发乙：转发里的话乙/)
  })

  test('群聊刹车：主动接话才歇着，明确 @ 或叫名字能叫动，旁人裸追问保持旁听（#182）', async () => {
    const at = (t) => [
      { type: 'at', data: { qq: BOT } },
      { type: 'text', data: { text: ' ' + t } },
    ]
    for (let i = 0; i < 2; i++) {
      const n = sentTo('group', '559').length
      fixture.mock.push(grp('559', '710', at(['你现在方便说话吗？', '明天可以一起去吃饭吗？'][i])))
      await until(() => sentTo('group', '559').length > n)
      await sleep(600)
    }
    let turns = fixture.fake.turns.length
    fixture.mock.push(grp('559', '711', text('今天天气不错')))
    await sleep(1200)
    assert.equal(fixture.fake.turns.length, turns, '说够 2 次了，没叫她的消息先不回')
    fixture.mock.push(grp('559', '711', at('可以再回答我一次吗？')))
    await until(() => fixture.fake.turns.length > turns)

    let sends = sentTo('group', '559').length
    turns = fixture.fake.turns.length
    fixture.mock.push(
      grp('559', '712', text(personaWakeWords(fixture.api.getConfig())[0] + '，你刚才说的是什么意思？')),
    )
    await until(() => fixture.fake.turns.length > turns, 20000)
    await until(() => sentTo('group', '559').length > sends, 20000)

    let quiet = -1
    for (let i = 0; i < 20 && quiet !== fixture.mock.calls.length; i++) {
      quiet = fixture.mock.calls.length
      await sleep(200)
    }

    turns = fixture.fake.turns.length
    sends = sentTo('group', '559').length
    fixture.mock.push(grp('559', '714', text('人呢')))
    await sleep(10000)
    assert.equal(fixture.fake.turns.length, turns, '新成员的裸追问不能绕过旁听限额')
    assert.equal(sentTo('group', '559').length, sends)
    fixture.mock.push(grp('559', '714', at('人呢')))
    await until(() => sentTo('group', '559').length > sends)
    await sleep(600)
    turns = fixture.fake.turns.length
    fixture.mock.push(grp('559', '713', [{ type: 'at', data: { qq: '714' } }, ...text('你们先聊')]))
    fixture.mock.push(grp('559', '714', text('人呢')))
    await sleep(10000)
    assert.equal(fixture.fake.turns.length, turns, '群友互相追问不抢答')

    turns = fixture.fake.turns.length
    fixture.mock.push(grp('559', OWNER, at('你能告诉我现在几点了吗？'), 'xiaoming'))
    await until(() => fixture.fake.turns.length > turns)
  })

  test('看图：主人发来表情包，首次和重复聊天共用收藏的识别结果', async (t) => {
    const original = fixture.fake.ctx.llm.stream
    let calls = 0
    fixture.fake.ctx.llm.stream = function (options) {
      if (options.system?.includes('整理表情包')) calls++
      return original.call(this, options)
    }
    t.after(() => { fixture.fake.ctx.llm.stream = original })
    const start = fixture.fake.turns.length
    const png = fakePng(240, 240, 1)
    fixture.mock.push(
      priv(OWNER, [
        {
          type: 'mface',
          data: { emoji_id: 'x1', summary: '[开心]', file: 'base64://' + png.toString('base64') },
        },
      ]),
    )
    await until(() => fixture.fake.turns.length > start)
    assert.equal(fixture.fake.turns.at(-1).images, 0)
    assert.match(fixture.fake.turns.at(-1).userText, /已识别的表情包.*可爱的小鲸鱼/)
    await until(() => fixture.mock.sent('add_custom_face').length === 1)
    await until(() => fixture.mock.sent('modify_custom_face').length === 1)
    assert.equal(fixture.mock.sent('modify_custom_face')[0].params.desc, '可爱的小鲸鱼')
    const lib = (await fixture.fake.call('/stickers' + stickerQuery)).json()
    assert.equal(lib.items.length, 1)
    assert.deepEqual(lib.items[0].tags, ['开心', '卖萌'])
    const before = fixture.fake.turns.length
    fixture.mock.push(
      priv(OWNER, [
        {
          type: 'mface',
          data: { emoji_id: 'x2', summary: '[笑脸]', file: 'base64://' + png.toString('base64') },
        },
        ...text('这张表情又来了'),
      ]),
    )
    const repeat = await until(() =>
      fixture.fake.turns.slice(before).find((turn) => turn.userText.includes('这张表情又来了')),
    )
    assert.equal(repeat.images, 0)
    assert.match(repeat.userText, /已识别的表情包.*可爱的小鲸鱼/)
    assert.equal(calls, 1, '首次聊天、收藏重命名和重复聊天合计只识别一次')
    assert.equal(fixture.mock.sent('add_custom_face').length, 1)
  })

  test('普通照片不收进表情库', async () => {
    const photo = fakePng(1080, 720, 2)
    fixture.mock.push(
      priv(OWNER, [
        { type: 'image', data: { sub_type: 0, file: 'base64://' + photo.toString('base64') } },
      ]),
    )
    await until(() => fixture.fake.turns.at(-1)?.images === 1 && fixture.fake.turns.length > 0)
    await sleep(300)
    assert.equal(fixture.mock.sent('add_custom_face').length, 1, '数量没变')
  })

  test(
    '语音：回复里的 <voice> 变成 QQ 语音条',
    { skip: process.platform !== 'win32' && '依赖 Windows TTS 引擎' },
    async () => {
      fixture.mock.push(priv(OWNER, text('晚安')))
      await until(
        () => sentTo('private', OWNER).some((c) => c.params.message[0].type === 'record'),
        20000,
      )
      const rec = sentTo('private', OWNER).find((c) => c.params.message[0].type === 'record')
      assert.match(rec.params.message[0].data.file, /^base64:\/\//)
    },
  )

  test('引用 + 语音：语音条单独一条发，不和引用/@ 拼在同一条（issue #103）', async () => {
    const http = await import('node:http')

    const srv = http.createServer((req, res) => {
      res.setHeader('content-type', 'audio/wav')
      res.end(wavFixture())
    })
    await new Promise((r) => srv.listen(0, '127.0.0.1', r))
    await fixture.fake.call('/save', {
      voice: {
        engine: 'http',
        http: { urlTemplate: `http://127.0.0.1:${srv.address().port}/tts?text={text}` },
      },
    })
    try {
      const at = (t) => [
        { type: 'at', data: { qq: BOT } },
        { type: 'text', data: { text: ' ' + t } },
      ]
      const before = fixture.mock.calls.length
      fixture.mock.push(grp('557', '999', at('语音带引用'), 'xiaoming'))
      await until(
        () =>
          fixture.mock.calls
            .slice(before)
            .some(
              (c) =>
                c.action === 'send_group_msg' &&
                (c.params.message || []).some((s) => s.type === 'record'),
            ),
        20000,
      )
      const recs = fixture.mock.calls
        .slice(before)
        .filter(
          (c) =>
            c.action === 'send_group_msg' &&
            (c.params.message || []).some((s) => s.type === 'record'),
        )
      assert.equal(recs.length, 1, '语音条应该只发一条')
      assert.deepEqual(
        recs[0].params.message.map((s) => s.type),
        ['record'],
        '语音条必须单独一条，不能带引用/@：' +
          JSON.stringify(recs[0].params.message.map((s) => s.type)),
      )
    } finally {
      srv.close()
      await fixture.fake.call('/save', { voice: { engine: 'windows' } })
    }
  })

  test('试听用当前页面草稿：换地址/模型后不用先保存也会变', async () => {
    const http = await import('node:http')
    const wavA = Buffer.concat([Buffer.from('RIFF'), Buffer.alloc(1000, 1)])
    const wavB = Buffer.concat([Buffer.from('RIFF'), Buffer.alloc(1000, 2)])
    const srv = http.createServer((req, res) => {
      res.setHeader('content-type', 'audio/wav')
      res.end(req.url.includes('/b') ? wavB : wavA)
    })
    await new Promise((r) => srv.listen(0, '127.0.0.1', r))
    try {
      const post = async (voice) => (await fixture.fake.call('/voice/test', { text: '试听', voice })).json()
      const a = await post({
        engine: 'http',
        http: { urlTemplate: `http://127.0.0.1:${srv.address().port}/a?text={text}` },
      })
      const b = await post({
        engine: 'http',
        http: { urlTemplate: `http://127.0.0.1:${srv.address().port}/b?text={text}` },
      })
      assert.equal(a.ok, true)
      assert.equal(b.ok, true)
      assert.equal(a.engine, 'http')
      assert.equal(b.engine, 'http')
      assert.notEqual(a.data, b.data, '草稿换了服务地址，音频必须跟着换')
    } finally {
      srv.close()
    }
  })

  test('语音条不把 QQ 表情/emoji 念出来（face 标签和 emoji 在 TTS 前去掉）', async () => {
    const http = await import('node:http')
    let spoken = ''
    const srv = http.createServer((req, res) => {
      spoken = new URL(req.url, 'http://x').searchParams.get('text') || ''
      res.end(wavFixture())
    })
    await new Promise((r) => srv.listen(0, '127.0.0.1', r))
    await fixture.fake.call('/save', {
      voice: {
        engine: 'http',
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
            .some((c) => (c.params.message || []).some((s) => s.type === 'record')),
        20000,
      )
      assert.match(spoken, /晚安/, '能念的字要保留：' + spoken)
      assert.doesNotMatch(spoken, /呲牙|face:|😁|在读/, '表情标签和 emoji 不能念出来：' + spoken)
    } finally {
      srv.close()
      await fixture.fake.call('/save', { voice: { engine: 'windows' } })
    }
  })

  test('听语音：收到语音先转文字再交给她', async () => {
    fixture.mock.push(priv(OWNER, [{ type: 'record', data: { file: 'abc.amr' } }]))
    await until(() => fixture.fake.turns.at(-1)?.userText.includes('[语音] 今天想吃白米饭'))
  })
}
