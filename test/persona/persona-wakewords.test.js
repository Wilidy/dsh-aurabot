import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { cleanupDir } from '../helpers/cleanup.js'
import { normalize } from '../../src/core/config/index.ts'
import {
  normalizePersonaList,
  parsePersonaFrontMatter,
  serializePersonaFrontMatter,
} from '../../src/persona/frontmatter.ts'
import {
  deletePersona,
  listPersonas,
  personaWakeWords,
  personaNow,
  personaScope,
  readPersona,
  savePersona,
  seedPersonas,
  sessionWakeWords,
} from '../../src/persona/personas.ts'
import { registerPersonaRoutes } from '../../packages/app/panel/agent/personas.ts'
import { createIncomingMessages } from '../../packages/modules/chat/events/message.ts'
import { targetOfBot } from '../../src/core/bot/index.ts'
import { dataDir } from '../../src/core/store/index.ts'
import { lookImages, readLook } from '../../src/persona/persona-look.ts'
import { ROOT } from '../../src/core/support/util/root.ts'

function withTempDataDir(t) {
  const dir = mkdtempSync(join(tmpdir(), 'aurabot-persona-wakewords-'))
  const previous = process.env.AURABOT_DATA_DIR
  process.env.AURABOT_DATA_DIR = dir
  t.after(() => {
    if (previous === undefined) delete process.env.AURABOT_DATA_DIR
    else process.env.AURABOT_DATA_DIR = previous
    cleanupDir(dir)
  })
  return dir
}

function makeIncomingHarness(getConfig) {
  const enqueued = []
  const account = { selfId: '' }
  const groups = {
    groupBuf: new Map(),
    groupSaid: new Map(),
    groupEngaged: new Map(),
    groupEngagedRun: new Map(),
    groupInterjects: new Map(),
    groupMusts: new Map(),
  }
  const { onMessage } = createIncomingMessages({
    getConfig,
    log: { info() {}, warn() {}, debug() {}, error() {} },
    isDisposed: () => false,
    store: {
      pnow: () => personaNow(getConfig()),
      isBeforeMemoryReset: () => false,
    },
    activity: { selfId: '' },
    groups,
    turnGuard: { pending: new Map(), busyTurns: new Map() },
    policy: {
      isMuted: () => false,
      dislikes: () => false,
      random: () => 0.99,
      onActivity() {},
      hooks: {},
      maybeReact: async () => {},
      mood: () => ({ chatty: 1 }),
      memoryScore: () => 0,
    },
    media: {
      faces: { nameOf: () => '' },
      stickers: { collect() {} },
      currentMedia: () => account,
      transcribe: async () => '',
      imagesOf: async () => [],
      animatedNote: () => '',
      quotes: { info: () => null, images: async () => [] },
    },
    conversation: {
      stats: { bump() {} },
      logChat: async () => {},
      refreshFriends() {},
      repliedToBot: () => false,
      sendSegments: async () => {},
    },
    enqueue: (chat, content, userId, voice, mode) => {
      enqueued.push({ chatId: chat.chatId, chat, content, userId, voice, mode })
    },
  })
  return { onMessage, enqueued, groups }
}

function makeGroupSession({
  botId = 'bot-a',
  selfId = '10001',
  groupId = '9001',
  userId = '20002',
  text,
}) {
  const bot = { platform: 'qq', id: botId, selfId }
  const target = targetOfBot(bot, 'group', groupId)
  return {
    bot,
    target,
    type: 'group',
    channelId: groupId,
    userId,
    userName: '测试用户',
    content: text,
    elements: [{ type: 'text', attrs: { content: text } }],
    authority: 1,
    timestamp: Date.now(),
    messageId: 'm-' + Math.random().toString(36).slice(2),
  }
}

test('共享 front matter 解析与序列化支持 wakeWords 且不混入正文', () => {
  assert.deepEqual(normalizePersonaList('  大肥鱼 , 肥鱼， 大肥鱼 , , "鱼鱼" , \'肥鱼\'  '), [
    '大肥鱼',
    '肥鱼',
    '鱼鱼',
  ])

  const inlineRaw = [
    '---',
    'name: 大肥鱼',
    'description: 一条鱼',
    'tags: [可爱, 女仆]',
    'wakeWords: [ 大肥鱼 , 肥鱼, 鱼鱼 , 肥鱼 ]',
    '---',
    '',
    '这是正文第一行。',
  ].join('\n')
  const parsedInline = parsePersonaFrontMatter('dafeiyu', inlineRaw)
  assert.deepEqual(parsedInline.wakeWords, ['大肥鱼', '肥鱼', '鱼鱼'])
  assert.equal(parsedInline.body, '这是正文第一行。')
  assert.ok(!parsedInline.body.includes('wakeWords'))

  const yamlListRaw = [
    '---',
    'name: 小绘精灵',
    'wakeWords:',
    '  - 小绘精灵',
    '  - 小绘',
    '  - 小绘',
    '  - 星绘',
    '---',
    '',
    '星庇所正文。',
  ].join('\n')
  const parsedYaml = parsePersonaFrontMatter('xiaohui', yamlListRaw)
  assert.deepEqual(parsedYaml.wakeWords, ['小绘精灵', '小绘', '星绘'])
  assert.equal(parsedYaml.body, '星庇所正文。')

  const serialized = serializePersonaFrontMatter({
    id: 'custom',
    name: '星光',
    description: '测试简介',
    tags: ['温柔', '温柔', ''],
    wakeWords: ['  星光 ', '小星', '星光', ''],
    body: '你是星光。',
  })
  const roundTrip = parsePersonaFrontMatter('custom', serialized)
  assert.deepEqual(roundTrip.tags, ['温柔'])
  assert.deepEqual(roundTrip.wakeWords, ['星光', '小星'])
  assert.equal(roundTrip.body, '你是星光。')
  assert.ok(!roundTrip.body.includes('wakeWords'))
})

test('savePersona/readPersona/listPersonas 与面板接口保存并读取 wakeWords 顺序与内容', async (t) => {
  withTempDataDir(t)

  const saved = savePersona('star', {
    name: '星绘',
    description: '测试卡',
    tags: ['测试'],
    wakeWords: ['  星绘 ', '小星', '星绘', '  ', '阿星'],
    body: '你是星绘。',
  })
  assert.deepEqual(saved.wakeWords, ['星绘', '小星', '阿星'])
  assert.equal(saved.body, '你是星绘。')

  const reread = readPersona('star')
  assert.deepEqual(reread.wakeWords, ['星绘', '小星', '阿星'])
  assert.ok(!reread.body.includes('wakeWords'))

  const listed = listPersonas().find((item) => item.id === 'star')
  assert.deepEqual(listed.wakeWords, ['星绘', '小星', '阿星'])

  const preserved = savePersona('star', { name: '星绘', tags: ['测试'], body: '你是星绘 v2。' })
  assert.deepEqual(preserved.wakeWords, ['星绘', '小星', '阿星'])
  const cleared = savePersona('star', {
    name: '星绘',
    tags: ['测试'],
    wakeWords: [],
    body: '你是星绘 v3。',
  })
  assert.deepEqual(cleared.wakeWords, [])

  const routes = new Map()
  const cfg = normalize({ persona: { current: 'star' } })
  registerPersonaRoutes({
    http: {
      send() {},
      route: (path, handler) => routes.set(path, handler),
      query: (req) => req.query || {},
      readRaw: async (req) => Buffer.from(JSON.stringify(req.body || {})),
      readBody: async (req) => req.body || {},
    },
    ctx: {},
    generate: async () => '',
    getConfig: () => cfg,
    setConfig() {},
    bridge: { refresh() {} },
    use: () => null,
    hub: { busy: () => false },
    log: { info() {}, warn() {} },
    community: {},
  })

  const saveRes = await routes.get('/persona/save')(
    {
      method: 'POST',
      body: {
        id: 'star',
        name: '星绘',
        description: '更新简介',
        tags: ['测试'],
        wakeWords: ['  星绘 ', '阿星', '星绘', ''],
        body: '你是星绘正文。',
      },
    },
    {},
  )
  assert.equal(saveRes.ok, true)
  assert.deepEqual(saveRes.persona.wakeWords, ['星绘', '阿星'])
  assert.equal(saveRes.persona.body, '你是星绘正文。')

  const getRes = await routes.get('/persona/get')({ query: { id: 'star' } })
  assert.equal(getRes.ok, true)
  assert.deepEqual(getRes.persona.wakeWords, ['星绘', '阿星'])

  const listRes = await routes.get('/personas')({})
  assert.equal(listRes.ok, true)
  assert.deepEqual(listRes.list.find((item) => item.id === 'star').wakeWords, ['星绘', '阿星'])
})

test('小鲸鱼四张内置卡使用独立封面和正文，共用外貌、人设图和触发条件', (t) => {
  withTempDataDir(t)
  const ids = ['dafeiyu', 'dafeiyu-qq', 'dafeiyu-blue', 'dafeiyu-proplus']
  assert.deepEqual(listPersonas().map(card => card.id).filter(id => ids.includes(id)), ids)
  const cards = ids.map(readPersona)
  const [original] = cards
  assert.equal(new Set(cards.map(card => card.name)).size, 4)
  assert.equal(new Set(cards.map(card => card.body)).size, 4)
  assert.equal(new Set(cards.map(card => card.referenceImages[0])).size, 4)
  assert.ok(original.appearance.includes('鲸尾'))
  for (const card of cards) {
    assert.deepEqual(card.wakeWords, original.wakeWords)
    assert.deepEqual(card.interests, original.interests)
    assert.equal(readLook(card.id).appearance, original.appearance)
    assert.equal(card.referenceImages.length, 3)
    assert.deepEqual(card.referenceImages.slice(1), original.referenceImages.slice(1))
    assert.doesNotMatch(card.body, /send_message|send_sticker|memory_append|replyToMessageId|===== FILE:/)
    const images = lookImages(card.id)
    assert.equal(images.length, 3)
    card.referenceImages.forEach((url, index) => {
      const prefix = 'https://github.com/aureth-labs/dsh-aurabot/blob/v2/'
      assert.ok(url.startsWith(prefix))
      assert.ok(images[index].equals(readFileSync(join(ROOT, url.slice(prefix.length)))))
    })
  }
  savePersona('dafeiyu-qq', { name: '自定义群友', body: '保留编辑' })
  deletePersona('dafeiyu-blue')
  seedPersonas(true)
  assert.equal(readPersona('dafeiyu-qq').body, '保留编辑')
  assert.equal(readPersona('dafeiyu-blue'), null)
  assert.equal(readPersona('dafeiyu').body, original.body)
})

test('内置人格卡带有默认唤醒词，刷新已修改的卡时保留自定义内容', (t) => {
  withTempDataDir(t)
  seedPersonas(true)

  const dafeiyu = readPersona('dafeiyu')
  assert.equal(dafeiyu.name, '小鲸鱼')
  assert.deepEqual(dafeiyu.wakeWords, ['大肥鱼', '肥鱼', '鱼鱼', '鲸鱼', '小鲸鱼', 'DeepSeek娘'])

  const customRaw =
    '---\nname: 大肥鱼\ntags: [自定义]\nwakeWords: [专属鱼]\n---\n\n我的自定义正文。\n'
  const dafeiyuPath = join(dataDir('personas'), 'dafeiyu', 'dafeiyu.md')
  writeFileSync(dafeiyuPath, customRaw, 'utf8')
  seedPersonas(true)
  assert.equal(readFileSync(dafeiyuPath, 'utf8'), customRaw)
})

test('切换默认人格只识别当前人格唤醒词，无 wakeWords 的人格卡返回空数组不再回退全局', async (t) => {
  withTempDataDir(t)
  savePersona('alpha', { name: '阿法', wakeWords: ['阿法', '阿尔法'], body: '你是阿法。' })
  savePersona('beta', { name: '贝塔', wakeWords: ['贝塔'], body: '你是贝塔。' })
  mkdirSync(join(dataDir('personas'), 'legacy'), { recursive: true })
  writeFileSync(
    join(dataDir('personas'), 'legacy', 'legacy.md'),
    '---\nname: 旧人格\ntags: [旧版]\n---\n\n我是没有 wakeWords 字段的旧人格。\n',
    'utf8',
  )

  let cfg = normalize({
    enabled: true,
    wakeWords: ['老唤醒词'],
    persona: { current: 'alpha' },
    group: {
      proactiveEnabled: false,
      engagedEnabled: false,
      interjectChance: 0,
      quietHours: [0, 0],
    },
    inboundAccess: { allBots: [{ platform: 'qq', botId: 'bot-a' }] },
  })
  const { onMessage, enqueued } = makeIncomingHarness(() => cfg)

  assert.deepEqual(personaWakeWords(cfg), ['阿法', '阿尔法'])
  await onMessage(makeGroupSession({ text: '贝塔 在吗' }))
  await onMessage(makeGroupSession({ text: '老唤醒词 在吗' }))
  assert.equal(enqueued.length, 0)
  await onMessage(makeGroupSession({ text: '阿法 在吗' }))
  assert.equal(enqueued.length, 1)

  cfg = { ...cfg, persona: { ...cfg.persona, current: 'beta' } }
  await onMessage(makeGroupSession({ text: '阿法 在吗' }))
  assert.equal(enqueued.length, 1)
  await onMessage(makeGroupSession({ text: '贝塔 在吗' }))
  assert.equal(enqueued.length, 2)

  cfg = { ...cfg, chat: { ...cfg.chat, triggers: { ...cfg.chat.triggers, name: false } } }
  await onMessage(makeGroupSession({ text: '贝塔 在吗' }))
  assert.equal(enqueued.length, 2)

  cfg = {
    ...cfg,
    persona: { ...cfg.persona, current: 'legacy' },
    chat: { ...cfg.chat, triggers: { ...cfg.chat.triggers, name: true } },
  }
  assert.deepEqual(personaWakeWords(cfg), [])
  await onMessage(makeGroupSession({ text: '贝塔 在吗' }))
  assert.equal(enqueued.length, 2)
  await onMessage(makeGroupSession({ text: '老唤醒词 在吗' }))
  assert.equal(enqueued.length, 2)
})

test('分组人格决定唤醒词，两个账号共享人格时各自记录消息，旧绑定无效', async (t) => {
  withTempDataDir(t)
  savePersona('alpha', { name: '阿法', wakeWords: ['阿法'], body: '你是阿法。' })
  savePersona('beta', { name: '贝塔', wakeWords: ['贝塔'], body: '你是贝塔。' })

  const cfg = normalize({
    enabled: true,
    wakeWords: ['全局词'],
    persona: {
      current: 'alpha',
      bindings: [
        { platform: 'qq', botId: 'bot-a', persona: 'beta' },
        { platform: 'qq', botId: 'bot-b', persona: 'beta' },
      ],
    },
    group: {
      proactiveEnabled: false,
      engagedEnabled: false,
      interjectChance: 0,
      quietHours: [0, 0],
    },
    inboundAccess: {
      allBots: [
        { platform: 'qq', botId: 'bot-a' },
        { platform: 'qq', botId: 'bot-b' },
      ],
    },
  })

  const targetA = targetOfBot({ platform: 'qq', id: 'bot-a' }, 'group', '9001')
  const targetB = targetOfBot({ platform: 'qq', id: 'bot-b' }, 'group', '9001')
  assert.deepEqual(sessionWakeWords(cfg, targetA, '20002'), ['阿法'])
  assert.deepEqual(sessionWakeWords(cfg, targetB, '20002'), ['阿法'])
  const { onMessage: receive, enqueued, groups } = makeIncomingHarness(() => cfg)
  const onMessage = session => personaScope.run('beta', () => receive(session))

  await onMessage(
    makeGroupSession({ botId: 'bot-a', selfId: '10001', groupId: '9001', text: '阿法 你好' }),
  )
  await onMessage(
    makeGroupSession({ botId: 'bot-b', selfId: '10002', groupId: '9001', text: '阿法 你好' }),
  )
  assert.equal(enqueued.length, 0)

  await onMessage(
    makeGroupSession({ botId: 'bot-a', selfId: '10001', groupId: '9001', text: '贝塔 A 在吗' }),
  )
  await onMessage(
    makeGroupSession({ botId: 'bot-b', selfId: '10002', groupId: '9001', text: '贝塔 B 在吗' }),
  )
  assert.equal(enqueued.length, 2)
  assert.notEqual(enqueued[0].chatId, enqueued[1].chatId)
  assert.ok(enqueued[0].chatId.includes('bot-a'))
  assert.ok(enqueued[1].chatId.includes('bot-b'))

  const bufA = groups.groupBuf.get(enqueued[0].chatId) || []
  const bufB = groups.groupBuf.get(enqueued[1].chatId) || []
  assert.ok(bufA.some((entry) => entry.text.includes('贝塔 A')))
  assert.ok(!bufA.some((entry) => entry.text.includes('贝塔 B')))
  assert.ok(bufB.some((entry) => entry.text.includes('贝塔 B')))
  assert.ok(!bufB.some((entry) => entry.text.includes('贝塔 A')))
})
