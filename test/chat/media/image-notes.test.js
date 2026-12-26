import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { createStickerLabels } from '../../../src/core/message/media/sticker-label.ts'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  createImageNotes,
  stripImageNotes,
  classifyImages,
} from '../../../packages/modules/chat/media/image-notes.ts'

const image = (text) => ({ type: 'image', data: Buffer.from(text).toString('base64') })
test('按原图哈希记表情，原样重复的普通图保留；序号按本次实际附图计算', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'aura-image-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const path = join(dir, 'labels.json')
  const notes = createImageNotes(path)
  notes.remember(Buffer.from('rawGif'), Buffer.from('compressed'), false, '')
  const content = [image('screenshot'), image('compressed')]
  const turn = await notes.prepare(content)
  assert.equal(turn.count, 2)
  const raw = '<message>你好</message><sticker-note image="2" description="猫猫眨眼"/>'
  assert.equal(stripImageNotes(raw), '<message>你好</message>')
  turn.complete(raw)
  assert.equal((await notes.prepare(content)).count, 1)
  const next = await createImageNotes(path).prepare([image('rawGif'), image('screenshot')])
  assert.match(next.blocks[0].text, /猫猫眨眼/)
  assert.equal(next.blocks[1].type, 'image')
  assert.equal((await createImageNotes().prepare(content)).count, 2)
  assert.match(classifyImages, /GIF 九宫格/)
})

test('不提交和越界描述不污染缓存，平台已标注表情可回退到平台说明', async () => {
  const notes = createImageNotes()
  const content = [image('abc')]
  await notes.prepare(content)
  const turn = await notes.prepare(content)
  turn.complete('<sticker-note image="9" description="不对应"/>')
  assert.equal((await notes.prepare(content)).count, 1)
  notes.remember(Buffer.from('abc'), Buffer.from('abc'), true, '点赞')
  const fallback = await notes.prepare(content)
  fallback.complete('好')
  assert.match((await notes.prepare(content)).blocks[0].text, /点赞/)
})

test('仅有图库描述也能命中，三种模式不会改变相邻截图的附图位置', async () => {
  const notes = createImageNotes()
  const md5 = createHash('md5').update('known').digest('hex')
  const library = { items: [{ md5, description: '猫咪抱着纸箱' }] }
  const content = [image('known'), image('screen')]
  const recognize = () => assert.fail('已有画面或普通截图无需调用识别')
  const input = Buffer.from('known')
  notes.remember(input, input, true, '')
  const first = await notes.prepare(content, library, { recognize })
  assert.match(first.blocks[0].text, /猫咪抱着纸箱/)
  assert.equal(first.blocks[1], content[1])
  assert.equal(notes.inspect(input, library).description, '猫咪抱着纸箱')
  const both = await notes.prepare(content, library, { mode: 'both', recognize })
  assert.deepEqual(both.blocks, [first.blocks[0], ...content])
  assert.equal(both.count, 2)
  both.complete('<sticker-note image="1" description="误标"/>', [0, 1])
  assert.equal(notes.inspect(input).description, '')
  const original = await notes.prepare(content, library, { mode: 'original', recognize })
  assert.deepEqual(original.blocks, content)
})

test('无效识别和平台占位符不吞图，下次可以重试，账号切换后不写入旧结果', async () => {
  const notes = createImageNotes()
  const raw = Buffer.from('a')
  notes.remember(raw, raw, true, '[平台表情包]')
  const content = [image('a')]
  const first = await notes.prepare(content, undefined, {
    recognize: async () => ({ name: '未知图片' }),
  })
  assert.deepEqual(first.blocks, content)
  first.complete('<sticker-note image="1" description="未识别"/>')
  assert.equal(notes.inspect(raw).description, '')
  const ac = new AbortController()
  await assert.rejects(
    notes.prepare(content, undefined, {
      signal: ac.signal,
      recognize: async () => {
        ac.abort()
        return { name: '不应写入' }
      },
    }),
    { name: 'AbortError' },
  )
  assert.equal(notes.inspect(raw).description, '')
  const retry = await notes.prepare(content, undefined, {
    recognize: async () => ({ name: '猫咪举手' }),
  })
  assert.equal(retry.count, 0)
  assert.equal(notes.inspect(raw).description, '猫咪举手')
})

test('普通照片和截图直传聊天，重复表情按原图哈希复用描述', async () => {
  const notes = createImageNotes()
  const raw = Buffer.from('sticker')
  const fitted = Buffer.from('compressed')
  notes.remember(raw, fitted, true, '')
  const content = [image('photo'), image('compressed'), image('screenshot')]
  let calls = 0
  const settings = {
    labels: createStickerLabels(),
    recognize: async (bytes) => {
      assert.deepEqual(bytes, fitted)
      calls++
      return { name: '小猫点头' }
    },
  }
  for (let i = 0; i < 2; i++) {
    const turn = await notes.prepare(content, null, settings)
    assert.equal(turn.count, 2)
    assert.equal(turn.blocks[0], content[0])
    assert.match(turn.blocks[1].text, /小猫点头/)
    assert.equal(turn.blocks[2], content[2])
    turn.complete('收到')
  }
  const original = await createImageNotes().prepare([image('sticker')], null, settings)
  assert.match(original.blocks[0].text, /小猫点头/)
  assert.equal(calls, 1)
})
