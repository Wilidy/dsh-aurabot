import { test } from 'node:test'
import assert from 'node:assert/strict'
import { testDatabase } from '../helpers/database.js'
import { openBotMemories } from '../../packages/modules/memory/engine/store/store.ts'
import { createExperience } from '../../packages/modules/memory/experience.ts'
import { groupNews } from '../../packages/modules/memory/engine/chat-impression.ts'
import { roomKey } from '../../src/core/bot/room.ts'

const group = (id, platform = 'qq', botId = 'bot') => ({ type: 'group', id, platform, botId })
const source = group('A')
const destination = group('B', 'discord', 'another')
const room = roomKey(source)
const other = roomKey(destination)
const config = () => ({
  persona: { current: 'fish' },
  memory: { enabled: true, sharing: 'owner' },
  inboundAccess: { groups: [source, destination, group('C')], privateUsers: [], blockedUsers: [] },
})

test('工作经历持久化，跨账号只传自己做过的事情，随授权、遗忘、切号和人格隔离', async (t) => {
  const db = await testDatabase(t)
  const cfg = config()
  let at = Date.now()
  let first = 'sender-bot'
  let keep = true
  const create = () =>
    createExperience(
      () => db,
      () => cfg,
      (id) => (id === 'bot' ? first : 'other-bot'),
      () => keep,
      () => at,
    )
  let book = create()
  const task = {
    id: 'task',
    login: first,
    room,
    persona: 'fish',
    user: 'Alice',
    state: 'starting',
    created: at,
    deadline: at + 3600000,
    instruction: '帮小张整理一下商品价格，内部资料 S3CRET',
  }
  await book.record(task)
  at += 1000
  await book.record({ ...task, state: 'running', progress: '最近操作 browser_search' })
  await book.close()
  book = create()
  const ask = (target = other, actor = 'fish') => book.recall(target, 'other-bot', actor, true)
  const result = await ask()
  assert.match(result, /商品价格.*进行中.*已接手.*查阅资料/)
  assert.doesNotMatch(result, /小张|S3CRET|Alice|browser_search|sender-bot/)
  assert.doesNotMatch(JSON.stringify(await db.get('memory_experience', {})), /小张|S3CRET|browser_search/)
  assert.equal(await ask(other, 'someone'), '')
  assert.equal(await ask(roomKey({ ...destination, type: 'private', id: 'person' })), '')
  first = 'changed'
  assert.equal(await ask(), '')
  first = task.login
  keep = false
  assert.equal(await ask(), '')
  keep = true
  cfg.inboundAccess.groups.shift()
  assert.equal(await ask(), '')
  cfg.inboundAccess.groups.push(source)
  cfg.memory.sharing = 'off'
  assert.equal(await ask(), '')
  cfg.memory.sharing = 'owner'
  at += 3600000
  assert.match(await ask(), /结果未知/)
  await book.record({ ...task, state: 'cancelled' })
  assert.match(await ask(), /已停止调度/)
  await book.forget('qq', 'bot', first, 'Alice')
  assert.equal(await ask(), '')
  await book.close()
})

test('频道使用 Satori 的字符串 ID，跨平台同名频道不混淆，源频道撤权即时生效', async (t) => {
  const db = await testDatabase(t)
  const cfg = config()
  const src = { ...source, type: 'channel', id: '#图鉴 / 🌐:abc' }
  const dst = { ...destination, type: 'channel', id: src.id }
  cfg.inboundAccess.groups = [src, dst]
  const book = createExperience(
    () => db,
    () => cfg,
    (id) => (id === 'bot' ? 'login1' : 'login2'),
    () => true,
  )
  const at = Date.now()
  await book.record({
    id: 'x',
    login: 'login1',
    persona: 'fish',
    room: roomKey(src),
    user: 'acct:小明/🍒',
    state: 'running',
    created: at,
    deadline: at + 3600000,
    instruction: '整理图鉴中的内部样本',
  })
  const read = () => book.recall(roomKey(dst), 'login2', 'fish', true)
  const found = await read()
  assert.match(found, /整理图鉴/)
  assert.doesNotMatch(found, /内部样本|小明|abc|login1/)
  cfg.inboundAccess.groups.shift()
  assert.equal(await read(), '')
  await book.close()
})

for (const driver of ['sqlite', 'records'])
  test(driver + ' 跨平台话题只传近期摘要，双方授权、实际登录和人格缺一不可', async (t) => {
    const db = await testDatabase(t, driver)
    const store = (await openBotMemories(db)).open('qq')
    const cfg = config()
    const at = Date.now()
    const glimpses = [
      { at, kind: 'friend', text: '和果果成为朋友', speakers: ['someone'] },
      { at, kind: 'topic', text: '插件市场更新', speakers: ['someone'] },
    ]
    const origin = { shareTopics: true, glimpses, impression: '原始人物印象' }
    const update = () => store.write(() => store.save({ items: [], chats: { [room]: origin } }))
    await update()
    let blocked = false
    let self = 'login'
    let reads = 0
    const peer = {
      platform: source.platform,
      botId: source.botId,
      persona: 'fish',
      self,
      login: () => self,
      topics: () => {
        reads++
        return store.sharedTopics(() => blocked)
      },
    }
    const chats = { [other]: { shareTopics: false } }
    const read = () => groupNews(cfg, chats, other, 'second', 'fish', () => [peer])
    assert.equal(read(), '')
    assert.equal(reads, 0)
    chats[other].shareTopics = true
    assert.match(read(), /插件市场更新/)
    assert.doesNotMatch(read(), /果果|人物印象|someone|login|#qq|botId|speakers/)
    assert.deepEqual(peer.topics(), [{ room, at, text: '插件市场更新' }])
    self = 'other'
    assert.equal(read(), '')
    self = 'login'
    peer.persona = 'new-persona'
    assert.equal(read(), '')
    peer.persona = 'fish'
    blocked = true
    assert.equal(read(), '')
    blocked = false
    origin.shareTopics = false
    await update()
    assert.equal(read(), '')
    origin.shareTopics = true
    glimpses[1].at = at - 61 * 60_000
    await update()
    assert.equal(read(), '')
    glimpses[1].at = at
    glimpses[1].text = '密码已更换'
    await update()
    assert.equal(read(), '')
    glimpses[1].text = '约好周五打球'
    await update()
    assert.match(read(), /约好周五打球/)
    cfg.inboundAccess.groups.shift()
    assert.equal(read(), '')
    store.close()
  })

test('双向同意的授权群仅分享近期话题，排除人物、原文、过期或转入的敏感摘要', () => {
  const dest = roomKey(group('C'))
  const cfg = config()
  const glimpse = (text, kind = 'topic', age = 0) => ({ text, kind, at: Date.now() - age, speakers: ['u'] })
  const chats = {
    [room]: { shareTopics: true, glimpses: [glimpse('同事姓名', 'friend'), glimpse('新的插件市场')] },
    [dest]: {},
  }
  const read = () => groupNews(cfg, chats, dest, 'self', 'fish')
  assert.equal(read(), '')
  chats[dest].shareTopics = true
  assert.match(read(), /新的插件市场/)
  assert.doesNotMatch(read(), /同事姓名/)
  chats[room].glimpses = [glimpse('token=123'), glimpse('原来在下雨', 'topic', 3600001)]
  assert.equal(read(), '')
  chats[room].glimpses = [glimpse('明天有活动')]
  cfg.inboundAccess.groups.shift()
  assert.equal(read(), '')
})
