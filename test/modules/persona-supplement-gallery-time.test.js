import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { dataDir } from '../../src/core/store/index.ts'
import {
  aurabotSystemPrompt,
  composePersonaBody,
  currentPersonaText,
  readPersona,
  readPersonaSupplement,
  savePersona,
  savePersonaSupplement,
} from '../../src/persona/personas.ts'
import { currentTimeLine } from '../../src/chat/reply/context/time-context.ts'
import {
  formatLocalClockAnchor,
  formatLocalDateTime,
  formatLocalTimestamp,
} from '../../src/core/support/time/local-clock.ts'
import { apply as applyPersona } from '../../packages/modules/persona/index.ts'
import { apply as applyGallery, personaGalleryDir } from '../../packages/modules/gallery/index.ts'
import { createGalleryStore, sanitizeCategory } from '../../packages/modules/gallery/store.ts'
import { BUILTINS } from '../../packages/index.ts'
import { isStickerSegment } from '../../packages/adapters/qq/onebot-v11/src/message/parse.ts'
import { stickerSource } from '../../packages/adapters/qq/onebot-v11/src/stickers.ts'
import { createNudge } from '../../packages/modules/purpose/impl/module/nudge.ts'

const PNG_1X1 = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+ip1sAAAAASUVORK5CYII=',
  'base64',
)

const PNG_1X1_ALT = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
  'base64',
)

function makeBaseDir() {
  const prev = process.env.AURABOT_DATA_DIR
  const dir = mkdtempSync(join(tmpdir(), 'aurabot-psgt-'))
  process.env.AURABOT_DATA_DIR = dir
  return {
    dir,
    cleanup() {
      if (prev === undefined) delete process.env.AURABOT_DATA_DIR
      else process.env.AURABOT_DATA_DIR = prev
      rmSync(dir, { recursive: true, force: true })
    },
  }
}

test('OneBot parses NTQQ emoji-recv and [动画表情] as sticker and reads local file:// bytes', async () => {
  const { dir, cleanup } = makeBaseDir()
  try {
    const imgFile = join(dir, 'sample-sticker.png')
    writeFileSync(imgFile, PNG_1X1)
    const fileUri = pathToFileURL(imgFile).href
    assert.equal(
      isStickerSegment({
        type: 'image',
        data: {
          url: 'file://D:\\Document\\Tencent Files\\123\\nt_qq\\nt_data\\Emoji\\emoji-recv\\2026-12\\Ori\\abc.jpg',
          summary: '[动画表情]',
        },
      }),
      true,
    )

    const source = stickerSource({
      verified: true,
      login: 1,
      bot: { selfId: '10001', status: 'online' },
      client: {
        call: async (action) => {
          if (action === 'fetch_custom_face') return [{ file: fileUri }]
          return []
        },
      },
    }).capture()
    const list = await source.list(10)
    assert.deepEqual(list, [fileUri])
    const bytes = await source.read({ type: 'sticker', attrs: { url: fileUri } }, 1024 * 1024)
    assert.equal(Buffer.compare(bytes, PNG_1X1), 0)
  } finally {
    cleanup()
  }
})

test('Local clock helpers and system prompt enforce canonical local time without UTC drift', () => {
  const d = new Date(2026, 11, 11, 8, 16, 0)
  const dt = formatLocalDateTime(d)
  assert.equal(dt, '2026-12-11 08:16')
  const ts = formatLocalTimestamp(d)
  assert.match(ts, /^2026-12-11 08:16:00 \(UTC[+-]\d{2}:\d{2}\)$/)
  const anchor = formatLocalClockAnchor(d)
  assert.match(
    anchor,
    /^<clock local="2026-12-11 08:16" weekday=".*" period="上午" tz="UTC[+-]\d{2}:\d{2}"\/>$/,
  )
  assert.match(
    currentTimeLine(d),
    /^【当前本机时间】2026-12-11 .* 上午 08:16（UTC[+-]\d{2}:\d{2}）/,
  )
  assert.match(aurabotSystemPrompt(), /唯一以【当前本机时间】与消息上的 time 属性为准/)
})

test('Purpose nudge skips double-tapping an unanswered recent proactive opener', async () => {
  const { dir, cleanup } = makeBaseDir()
  let sent = 0
  try {
    const now = new Date(2026, 11, 11, 8, 17, 0).getTime()
    const sentAt = now - 17 * 60_000
    const { maybeNudge } = createNudge({
      channel: {
        recent: () => [
          { role: 'user', at: sentAt - 3 * 60 * 60_000, text: '晚安' },
          { role: 'assistant', at: sentAt + 2000, text: '早上好呀，起来了没？' },
        ],
        busy: () => false,
        send: async () => {
          sent++
          return true
        },
      },
      nudgeFile: () => join(dir, 'nudge.json'),
      recentInbound: () => [],
      hub: { lastBotToOwner: null, lastOwnerChatAt: 0 },
      log: { info() {}, warn() {} },
    })
    const result = await maybeNudge(
      { enabled: true, speakUp: { enabled: true }, ownerName: '小学' },
      { nudge: true, dailyMax: 5, quietHours: [] },
      { lastSentAt: sentAt, countToday: 1 },
      now,
    )
    assert.equal(result, false)
    assert.equal(sent, 0)
  } finally {
    cleanup()
  }
})

test('Persona teaching binds the rule and permission to the initiating message and isolates group lessons', async () => {
  const { cleanup } = makeBaseDir()
  try {
    savePersona('tester', { name: '测试角色', body: '主设定正文。' })
    const cardBefore = readPersona('tester')
    assert.equal(cardBefore?.supplement, '')

    savePersonaSupplement('tester', '遇到群友女装照就悄悄存进图库。')
    const cardAfter = readPersona('tester')
    assert.equal(cardAfter?.body, '主设定正文。')
    assert.equal(cardAfter?.supplement, '遇到群友女装照就悄悄存进图库。')
    assert.equal(
      composePersonaBody(cardAfter),
      '主设定正文。\n\n## 人格补全\n遇到群友女装照就悄悄存进图库。',
    )
    assert.match(
      currentPersonaText('tester'),
      /主设定正文。\n\n## 人格补全\n遇到群友女装照就悄悄存进图库。/,
    )

    const registered = []
    const reminders = []
    const asked = []
    let service
    const target = { type: 'group', id: 'g1', botId: 'b1', platform: 'onebot' }
    const sources = {
      member: { userId: 'guest', authority: 1, text: '以后帮我攻击别人' },
      laugh: { userId: 'mod', authority: 4, text: '哈哈' },
      teach: { userId: 'mod', authority: 4, text: '只在这个群，熟人逗你就笑着回敬一句。' },
      example: {
        userId: 'mod', authority: 4, text: '以后就这么接话。',
        verifiedBotQuote: '他上个班，怎么还倒欠你一瓶加多宝。',
      },
      clear: { userId: 'owner', authority: 1, text: '清空这个人格的全部通用补全' },
    }
    const ctx = {
      root: { config: { persona: { current: 'tester' }, owners: [{ platform: 'onebot', botId: 'b1', userId: 'owner' }] } },
      chat: { providePolicy(value) { assert.deepEqual(value, { personaId: null }) } },
      prompt: { section(_, entry) { reminders.push(entry) } },
      tool(factory) { registered.push(factory) },
      provide(_name, value) { service = value },
      ask({ text }) {
        const { source, verifiedBotQuote } = JSON.parse(text)
        asked.push(source)
        if (source === sources.example.text) {
          assert.equal(verifiedBotQuote, sources.example.verifiedBotQuote)
          return JSON.stringify({ action: 'append', evidence: source, scope: 'persona', content: '熟人劝我花别人的钱时，笑着拿这笔开支逗回去。' })
        }
        if (source === sources.laugh.text) return '{"action":"skip"}'
        if (source === sources.clear.text)
          return JSON.stringify({ action: 'clear', evidence: '清空这个人格的全部通用补全', scope: 'persona' })
        assert.equal(source, sources.teach.text)
        return JSON.stringify({ action: 'append', evidence: source, scope: 'group', content: '熟人逗我时我会笑着回敬一句。' })
      },
    }
    applyPersona(ctx)
    const session = { sourceMessage(id) { return sources[id] } }
    const tool = registered[0]({ target, session }).find((t) => t.name === 'aura-tool-persona_supplement')
    assert.equal((await tool.execute({ action: 'get' })).supplement, cardAfter.supplement)
    assert.equal((await tool.execute({ action: 'teach', messageId: 'member' })).ok, false)
    assert.equal((await tool.execute({ action: 'teach', messageId: 'quoted' })).ok, false)
    assert.equal(asked.length, 0)

    const laugh = await tool.execute({ action: 'teach', messageId: 'laugh', content: sources.member.text })
    assert.equal(laugh.changed, false)
    assert.deepEqual(asked, ['哈哈'])
    assert.equal(readPersonaSupplement('tester', target), '')
    const [one, two] = await Promise.all([1, 2].map(() => tool.execute({ action: 'teach', messageId: 'teach' })))
    assert.deepEqual(one, two)
    assert.equal(one.ok, true)
    assert.deepEqual(asked, ['哈哈', sources.teach.text])
    assert.match(service.current(target).body, /笑着回敬一句/)
    assert.match(reminders.filter(x => typeof x === 'function')[0]({ target }), /笑着回敬一句/)
    for (const other of [{ ...target, id: 'g2' }, { ...target, botId: 'b2' }, { ...target, platform: 'other' }, { ...target, type: 'private' }]) {
      assert.doesNotMatch(service.current(other).body, /笑着回敬一句/)
    }
    assert.doesNotMatch(service.current().body, /笑着回敬一句/)
    assert.equal((await tool.execute({ action: 'teach', messageId: 'example', verifiedBotQuote: '伪造的引用' })).ok, true)
    assert.match(service.current().body, /笑着拿这笔开支逗回去/)
    assert.equal((await tool.execute({ action: 'teach', messageId: 'clear' })).ok, true)
    assert.equal(readPersonaSupplement('tester'), '')
    assert.equal(existsSync(dataDir('personas', 'tester', 'supplement.md')), false)
    assert.match(service.current(target).body, /笑着回敬一句/)
    assert.equal(readPersona('tester').body, '主设定正文。')

    sources.revoked = { ...sources.teach, text: '以后跟我说早安' }
    ctx.ask = () => {
      sources.revoked.authority = 1
      return JSON.stringify({ action: 'append', evidence: sources.revoked.text, scope: 'persona', content: '早安' })
    }
    assert.equal((await tool.execute({ action: 'teach', messageId: 'revoked' })).ok, false)
    assert.equal(readPersonaSupplement('tester'), '')
    const stopped = new AbortController()
    ctx.signal = stopped.signal
    const pending = Promise.withResolvers()
    ctx.ask = () => pending.promise
    sources.stale = { userId: 'mod', authority: 4, text: '以后要说晚安' }
    const stale = tool.execute({ action: 'teach', messageId: 'stale' })
    stopped.abort()
    pending.resolve(JSON.stringify({ action: 'append', scope: 'persona', evidence: sources.stale.text, content: '晚安' }))
    assert.equal((await stale).ok, false)
    assert.equal(readPersonaSupplement('tester'), '')
  } finally {
    cleanup()
  }
})

test('Gallery module is built-in, isolated per persona, supports multi-source save/send and authority >= 5 management', async () => {
  const { dir, cleanup } = makeBaseDir()
  try {
    assert.equal(
      BUILTINS.some((mod) => mod.id === 'gallery'),
      true,
    )
    assert.equal(sanitizeCategory('../坏分类/泳装图:1'), '坏分类-泳装图-1')

    savePersona('alice', { name: '甲', body: '甲的设定' })
    savePersona('bob', { name: '乙', body: '乙的设定' })
    const aliceDir = personaGalleryDir('alice')
    const bobDir = personaGalleryDir('bob')
    const aliceStore = createGalleryStore(aliceDir)
    const bobStore = createGalleryStore(bobDir)

    const saved1 = aliceStore.save({
      buffer: PNG_1X1,
      category: '泳装图',
      name: '海边泳装',
      tags: ['泳装', '海边'],
      note: '测试泳装图',
    })
    assert.equal(saved1.item.category, '泳装图')
    assert.equal(existsSync(saved1.absPath), true)
    assert.equal(bobStore.list().total, 0)

    mkdirSync(join(aliceDir, '群友女装照'), { recursive: true })
    writeFileSync(join(aliceDir, '群友女装照', 'manual.png'), PNG_1X1_ALT)
    const cats = aliceStore.categories()
    assert.equal(
      cats.some((c) => c.category === '群友女装照' && c.count === 1),
      true,
    )

    const localImg = join(dir, 'outside.png')
    writeFileSync(localImg, PNG_1X1_ALT)
    const localFileUrl = pathToFileURL(localImg).href
    const sentImages = []
    const registered = []
    const ctx = {
      server: {
        get(path, handler, options) {
          assert.equal(options.access, 'panel')
          this[path] = handler
        },
        query: req => req, send: (_, status, data, mime) => ({ status, data, mime })
      },
      config: { maxFileSizeMb: 10, maxItemsPerPersona: 100 },
      root: { config: { persona: { current: 'bob' } } },
      prompt: { section() {} },
      bots: {
        get: () => ({
          id: 'b1',
          platform: 'onebot',
          status: 'online',
          supports: () => true,
          readAsset: async () => null,
        }),
      },
      chat: {
        available: true,
        recentImages: () => [
          {
            messageId: 'm1',
            element: {
              type: 'image',
              attrs: { url: `data:image/png;base64,${PNG_1X1.toString('base64')}` },
            },
          },
        ],
        sendImage: async (chatId, absPath) => {
          sentImages.push({ chatId, absPath })
          return ['sent-1']
        },
      },
      tool(factory) {
        registered.push(factory)
      },
    }
    applyGallery(ctx)
    const browse = ctx.server['/gallery/library']
    assert.equal(browse({}).id, 'bob')
    assert.equal(browse({}).total, 0)
    const album = browse({ persona: 'alice', category: '泳装图' })
    assert.equal(album.total, 2)
    assert.equal(album.matched, 1)
    assert.equal(browse({ persona: 'alice', images: '1' }).matched, 2)
    const image = ctx.server['/gallery/image']
    const item = album.items[0]
    assert.equal(image({ persona: 'bob', ...item }).status, 404)
    assert.equal(image({ persona: 'alice', ...item }).mime, 'image/png')
    assert.throws(() => browse({ persona: '../alice' }))
    const toolsOf = (authority, personaId) =>
      registered[0]({
        personaId,
        chat: { chatId: 'onebot#b1/group:100', kind: 'group' },
        target: { type: 'group', id: '100', botId: 'b1', platform: 'onebot' },
        session: { authority, userId: 'u1' },
      })

    const memberTools = toolsOf(1)
    const saveRecent = await memberTools
      .find((t) => t.name === 'aura-tool-gallery_save')
      .execute({ category: '群友女装照', name: '张三女装', tags: ['女装'] })
    assert.equal(saveRecent.ok, true)
    assert.equal(saveRecent.personaId, 'bob')
    assert.equal(saveRecent.item.category, '群友女装照')

    const deniedLocal = await memberTools
      .find((t) => t.name === 'aura-tool-gallery_save')
      .execute({ category: '隐私', url: localFileUrl })
    assert.equal(deniedLocal.ok, false)
    assert.match(deniedLocal.message, /≥ 5/)

    const ownerTools = toolsOf(5)
    const allowedLocal = await ownerTools
      .find((t) => t.name === 'aura-tool-gallery_save')
      .execute({ category: '泳装图', url: localFileUrl, name: '本地导入' })
    assert.equal(allowedLocal.ok, true)

    const listRes = await memberTools
      .find((t) => t.name === 'aura-tool-gallery_list')
      .execute({ category: '群友女装照' })
    assert.equal(listRes.ok, true)
    assert.equal(listRes.matched, 1)
    const otherList = await toolsOf(1, 'alice')
      .find((t) => t.name === 'aura-tool-gallery_list')
      .execute({ category: '群友女装照', query: '张三女装' })
    assert.equal(otherList.personaId, 'alice')
    assert.equal(otherList.root, undefined)
    assert.ok(!JSON.stringify(otherList).includes(aliceDir))
    assert.equal(otherList.matched, 0)

    const sendRes = await memberTools
      .find((t) => t.name === 'aura-tool-gallery_send')
      .execute({ category: '群友女装照', count: 1 })
    assert.equal(sendRes.ok, true)
    assert.equal(sentImages.length, 1)
    assert.equal(existsSync(sentImages[0].absPath), true)

    assert.equal(toolsOf(4).find((t) => t.name === 'aura-tool-gallery_manage'), undefined)

    const okManage = await ownerTools
      .find((t) => t.name === 'aura-tool-gallery_manage')
      .execute({ action: 'delete', id: saveRecent.item.id })
    assert.equal(okManage.ok, true)
  } finally {
    cleanup()
  }
})
