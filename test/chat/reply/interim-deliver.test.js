import { filterGroup } from '../../helpers/canvas-filter.js'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createHub } from '../../helpers/hub.js'
import { normalize } from '../../../src/core/config/index.ts'
import { cleanupDir } from '../../helpers/cleanup.js'

function setup(t, patch = {}, canRender) {
  const dir = mkdtempSync(join(tmpdir(), 'aurabot-interim-deliver-'))
  const old = process.env.AURABOT_DATA_DIR
  process.env.AURABOT_DATA_DIR = dir
  const file = join(dir, 'voice.wav')
  writeFileSync(file, 'wav')

  const png = join(dir, 'dot.png')
  writeFileSync(
    png,
    Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
      'base64',
    ),
  )
  const calls = []
  const cfg = normalize({
    enabled: true,
    workspaceDir: dir,
    owners: [{ platform: 'qq', botId: 'adapter-onebot', userId: '1', role: 5 }],
    ownerLevel: 'full',
    files: { enabled: true, imageByPath: true, dirs: [dir] },
    voice: { enabled: true, autoChance: 1, autoMaxChars: 300 },
    stickers: { enabled: true, autoChance: 1 },
    ...patch,
  })
  const stickers = {
    match: () => null,
    segmentFor: () => null,
    pickForReply: () => null,
    markUsed: () => {},
  }
  const hub = createHub({
    dsh: {},
    stickers,
    getConfig: () => cfg,
    log: Object.fromEntries(['info', 'warn', 'debug', 'error'].map((k) => [k, () => {}])),
    onebot: {
      async call(action, params) {
        calls.push({ action, params })
        return { message_id: 1 }
      },
    },
    tts: {
      canRender,
      async speak() {
        return { file, engine: 'test' }
      },
    },
  })
  t.after(() => {
    hub.dispose()
    if (old === undefined) delete process.env.AURABOT_DATA_DIR
    else process.env.AURABOT_DATA_DIR = old
    cleanupDir(dir)
  })
  return { hub, calls, png }
}

const segmentsOf = (calls) => calls.flatMap((c) => (c.params && c.params.message) || [])

test('群里替人传话时只提及模型指定的对象，不引用或提醒请求者', async (t) => {
  const s = setup(t, { persona: { current: 'xiaohui' }, voice: { enabled: false } })
  const room = 'group:9#qq/adapter-onebot'
  await s.hub.deliver(
    room,
    '<message><at id="2" name="甲"/> 测试也叫事</message>' +
      '<message>你们一个个跟抓到大案子似的</message>' +
      '<message><at id="3" name="乙"/> 还有你</message>',
    {
      modelReply: true,
      sourceUserId: '1',
      quoteIds: ['19'],
      replyToken: { replySenders: new Set(['1']) },
    },
  )
  const messages = s.calls.filter((c) => c.action === 'send_group_msg').map((c) => c.params.message)
  assert.deepEqual(
    messages.map((parts) => parts.map((el) => el.type)),
    [['at', 'text'], ['text'], ['at', 'text']],
  )
  const mentions = messages.flat().filter((el) => el.type === 'at')
  assert.deepEqual(
    mentions.map((el) => el.data.qq),
    ['2', '3'],
  )
})

test('群聊逐条选择引用和提及，未知引用不回退到请求者，显式引用不被自动转语音吞掉', async (t) => {
  const s = setup(t)
  const options = { modelReply: true, sourceUserId: '1', quoteIds: ['18', '19'] }
  const room = 'group:9#qq/adapter-onebot'
  await s.hub.deliver(room, '<message><quote id="18"/>看到啦</message>', options)
  await s.hub.deliver(
    room,
    '<message><quote id="404"/>@甲 你好</message><message><quote id="19"/><at id="2"/> 在这</message>',
    options,
  )
  const messages = s.calls.filter((c) => c.action === 'send_group_msg').map((c) => c.params.message)
  assert.deepEqual(
    messages.map((parts) => parts.map((el) => el.type)),
    [['reply', 'text'], ['text'], ['reply', 'at', 'text']],
  )
  assert.equal(messages[0][0].data.id, '18')
  assert.equal(messages[1][0].data.text, '@甲 你好')
  assert.equal(messages[2][0].data.id, '19')
  assert.equal(messages[2][1].data.qq, '2')
})

test('小绘在工具前后和同轮多个气泡中明确指定的引用都保留', async (t) => {
  const s = setup(t, {
    persona: { current: 'xiaohui' },
    voice: { enabled: false },
    stickers: { enabled: false },
  })
  const room = 'private:1#qq/adapter-onebot'
  const options = { modelReply: true, replyToken: {}, quoteIds: ['19'] }
  const reply = (body) => `<message><quote id="19"/>${body}</message>`
  await s.hub.deliver(room, reply('稍等'), { ...options, interim: true })
  await s.hub.deliver(room, reply('查到了') + reply('明天开'), options)
  await s.hub.deliver(room, reply('还有这条'), { ...options, replyToken: {} })
  const messages = s.calls
    .filter((call) => call.action === 'send_private_msg')
    .map((call) => call.params.message)
  assert.deepEqual(
    messages.map((parts) => parts.map((el) => el.type)),
    Array.from({ length: 4 }, () => ['reply', 'text']),
  )
  assert.equal(messages[0][0].data.id, '19')
})

test('小绘私聊不默认引用最近消息，后续气泡的显式引用不会前移', async (t) => {
  const s = setup(t, {
    persona: { current: 'xiaohui' },
    voice: { enabled: false },
    stickers: { enabled: false },
  })
  const room = 'private:1#qq/adapter-onebot'
  const options = { modelReply: true, replyToken: {}, quoteIds: ['18', '19', '0'] }
  await s.hub.deliver(room, '<message><sticker name="缺少"/></message><message>稍等</message>', {
    ...options,
    interim: true,
  })
  await s.hub.deliver(room, '<message>拿到了</message>', options)
  await s.hub.deliver(room, '<message>我懂了</message><message><quote id="18"/>说这条</message>', {
    ...options,
    replyToken: {},
  })
  await s.hub.deliver(room, '<message>线程内</message>', {
    ...options,
    replyToken: { replyTo: 'parent' },
  })
  await s.hub.deliver(room, '<message>下一轮没有编号</message>', {
    modelReply: true,
    replyToken: {},
  })
  const replies = s.calls
    .filter((call) => call.action === 'send_private_msg')
    .map((call) => call.params.message.find((el) => el.type === 'reply')?.data.id)
  assert.deepEqual(replies, [undefined, undefined, undefined, '18', undefined, undefined])
})

test('中间段不转语音：就算对方要语音、概率也是 1', async (t) => {
  const s = setup(t)
  await s.hub.deliver('private:1#qq/adapter-onebot', '这段是一句普通闲聊，长度完全在语音阈值内', {
    interim: true,
    wantVoice: true,
  })
  const types = segmentsOf(s.calls).map((x) => x.type)
  assert.ok(!types.includes('record'), '中间段不该被改成语音条：' + JSON.stringify(types))
  assert.ok(types.includes('text'), '原话要以文字发出去')
})

test('中间段不补表情：表情概率 1 也不加', async (t) => {
  const s = setup(t)
  await s.hub.deliver('private:1#qq/adapter-onebot', '一句短话', { interim: true })
  const segs = segmentsOf(s.calls)
  assert.equal(segs.length, 1, '只该有这一段文字：' + JSON.stringify(segs.map((x) => x.type)))
  assert.equal(segs[0].type, 'text')
})

test('语音过滤器覆盖自动转语音、主动要求和多发言者，未放行时只保留普通文字', async (t) => {
  const { allows, set } = filterGroup('voice')
  set({ field: 'userId', op: 'eq', value: '2' })
  const s = setup(t, {}, input => allows('voice', input))
  const room = 'private:1#qq/adapter-onebot'
  await s.hub.deliver(room, '短回复', {})
  await s.hub.deliver(room, '想听语音', { wantVoice: true })
  await s.hub.deliver(room, '<voice>不会发语音</voice>', {})
  assert.equal(segmentsOf(s.calls).length, 2)
  await s.hub.deliver('group:9#qq/adapter-onebot', '大家好', { sourceUserIds: ['1', '2'] })
  assert.deepEqual(
    segmentsOf(s.calls).map((x) => x.type),
    ['text', 'text', 'text'],
  )
  await s.hub.deliver('private:2#qq/adapter-onebot', '可以发语音', {})
  assert.equal(segmentsOf(s.calls).at(-1).type, 'record')
})

test('明确不要语音时即使自动概率为 100% 也保留文字', async (t) => {
  const s = setup(t)
  await s.hub.deliver('private:1#qq/adapter-onebot', '<message>好的</message>', {
    modelReply: true, wantVoice: false,
  })
  assert.deepEqual(segmentsOf(s.calls).map((x) => x.type), ['text'])
})

test('普通回复照旧加戏：同样配置下会转语音', async (t) => {
  const s = setup(t)
  await s.hub.deliver('private:1#qq/adapter-onebot', '一句短话', {})
  const types = segmentsOf(s.calls).map((x) => x.type)
  assert.ok(types.includes('record'), '对照组：不标 interim 时该转成语音：' + JSON.stringify(types))
})

test('中间段里的标签还是解析的：markdown 图片不会当文字发', async (t) => {
  const s = setup(t, { voice: { enabled: false }, stickers: { enabled: false } })
  await s.hub.deliver('private:1#qq/adapter-onebot', '看这个 ![图](' + s.png + ')', {
    interim: true,
  })
  const segs = segmentsOf(s.calls)
  assert.ok(
    segs.some((x) => x.type === 'image'),
    '图片段要发出来：' + JSON.stringify(segs.map((x) => x.type)),
  )
  const text = segs
    .filter((x) => x.type === 'text')
    .map((x) => x.data && x.data.text)
    .join('')
  assert.ok(!text.includes('!['), 'markdown 语法不该漏成文字：' + text)
})

test('模型回复只交付完整消息块：文字可省 text，纯图片进入发送链路', async (t) => {
  const s = setup(t, { voice: { enabled: false }, stickers: { enabled: false } })
  const room = 'private:1#qq/adapter-onebot'
  for (const raw of ['裸文本', '<text>裸文本</text>', '<message>未闭合']) {
    assert.equal((await s.hub.deliver(room, raw, { modelReply: true })).silent, true)
  }
  await s.hub.deliver(room, '草稿<message><text>好</text>呀</message>尾注', { modelReply: true })
  await s.hub.deliver(room, '<message><img src="' + s.png + '"/></message>', { modelReply: true })
  const segments = segmentsOf(s.calls)
  assert.deepEqual(
    segments.map((item) => item.type),
    ['text', 'image'],
  )
  assert.equal(segments[0].data.text, '好呀')
})

for (const width of [3, 4]) {
  test('模型代码块逐字送达且不会触发块内动作，围栏长度 ' + width, async (t) => {
    const s = setup(t, { voice: { enabled: false }, stickers: { enabled: false } })
    const fence = '`'.repeat(width)
    const literal = [
      fence,
      '晚风',
      '<message>晚安</message>',
      '',
      '  <img src="demo.png"/> <at:123456> <face:笑>',
      fence,
    ].join('\n')
    const compact = fence + ' 晚风 <message>晚安'
    const room = 'group:1#qq/adapter-onebot'
    const opts = { modelReply: true }
    await s.hub.deliver(room, fence + '\n<message>代码里的示例</message>\n' + fence, opts)
    await s.hub.deliver(
      room,
      '<message>' + compact + '</message>块外文字<message>' + literal + '</message>',
      opts,
    )
    assert.deepEqual(
      segmentsOf(s.calls).map((segment) => [segment.type, segment.data.text]),
      [
        ['text', compact],
        ['text', literal],
      ],
    )
  })
}

test('模型的混合消息保留元素顺序；一个失效的 file URI 不影响后续视频和文字', async (t) => {
  const { hub, calls, png } = setup(t, { voice: { enabled: false }, stickers: { enabled: false } })
  const { pathToFileURL } = await import('node:url')
  const base = new URL('.', pathToFileURL(png))
  const file = new URL('sample%20note.txt', base)
  writeFileSync(file, '示例')
  const video = new URL('sample.mp4', base)
  writeFileSync(video, 'adapter fixture')
  const result = await hub.deliver(
    'private:1#qq/adapter-onebot',
    '<message>开始<img src="' +
      pathToFileURL(png).href +
      '"/><file src="' +
      file.href +
      '"/><file src="' +
      new URL('missing.txt', base).href +
      '"/><video src="' +
      video.href +
      '"/>结束</message>',
    { modelReply: true },
  )
  const parts = segmentsOf(calls)
  assert.deepEqual(
    parts.map((part) => part.type),
    ['text', 'image', 'file', 'video', 'text'],
  )
  assert.equal(parts.at(-1).data.text, '结束')
  assert.equal(result.failed, 1)
  assert.equal(calls.filter((call) => call.params?.message).length, 1)
})

test('同一份正式回复明确要求的三个相同消息块逐条送达', async (t) => {
  const s = setup(t, { voice: { enabled: false }, stickers: { enabled: false } })
  const line = '今天如果是疯狂星期四就好了'
  await s.hub.deliver(
    'private:1#qq/adapter-onebot',
    ('<message>' + line + '</message>').repeat(3),
    { modelReply: true, sourceUserId: '1' },
  )
  assert.deepEqual(
    segmentsOf(s.calls)
      .filter((x) => x.type === 'text')
      .map((x) => x.data.text),
    [line, line, line],
  )
})

test('关闭语音时模型发来的 XML 不回显内部文字，保留前后消息', async (t) => {
  const s = setup(t, { voice: { enabled: false }, stickers: { enabled: false } })
  const chat = 'private:1#qq/adapter-onebot'
  await s.hub.deliver(chat, '<message><voice>隐去</voice></message>', { modelReply: true })
  assert.equal(segmentsOf(s.calls).length, 0)
  await s.hub.deliver(chat, '<message>甲<voice>隐去</voice>乙</message>', { modelReply: true })
  assert.equal(segmentsOf(s.calls).map((s) => s.data.text).join(''), '甲乙')
})
