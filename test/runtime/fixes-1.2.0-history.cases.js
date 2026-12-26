import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createMemoryStore } from '../helpers/memory-engine.js'
import { matchSticker, pickForReply } from '../../packages/modules/stickers/store.ts'
import { cleanupDir } from '../helpers/cleanup.js'

export function registerHistoryTests({ searchBuilder, searchTool, log }) {
  test('聊天流水：full 可以指定私聊、其他群，也可以搜索全部聊天', async () => {
    const builder = searchBuilder()
    const tool = searchTool(
      builder,
      {
        kind: 'private',
        userId: 'fictional-owner',
        chatId: 'private:fictional-owner#qq/adapter-onebot',
      },
      'full',
    )

    const privateResult = await tool.execute({
      query: '共同暗号',
      days: 0,
      chat: 'private:fictional-b',
    })
    assert.equal(privateResult.ok, true)
    assert.match(privateResult.message, /没找到/)
    assert.doesNotMatch(privateResult.message, /仅私聊的记录/)

    const groupResult = await tool.execute({ query: '共同暗号', days: 0, chat: 'group:fictional-b' })
    assert.equal(groupResult.ok, true)
    assert.match(groupResult.message, /找到 1 条/)
    assert.match(groupResult.message, /其他群的记录/)
    assert.doesNotMatch(groupResult.message, /本群的|仅私聊的/)

    const all = await tool.execute({ query: '共同暗号', days: 0 })
    assert.equal(all.ok, true)
    assert.match(all.message, /找到 3 条/)
    assert.doesNotMatch(all.message, /仅私聊的记录/)
    assert.match(all.message, /其他群的记录/)
  })

  test('聊天流水：群聊传入其他聊天也只能搜索当前群，不能读到私聊', async () => {
    const builder = searchBuilder()
    const tool = searchTool(
      builder,
      { kind: 'group', groupId: 'fictional-a', chatId: 'group:fictional-a#qq/adapter-onebot' },
      'social',
    )

    const current = await tool.execute({ query: '共同暗号', days: 0 })
    assert.equal(current.ok, true)
    assert.match(current.message, /找到 2 条/)
    assert.match(current.message, /本群的旧记录/)
    assert.match(current.message, /本群的新记录/)
    assert.doesNotMatch(current.message, /private:fictional-b|仅私聊的记录|其他群的记录/)

    const privateOnly = await tool.execute({
      query: '仅私聊的记录',
      days: 0,
      chat: 'private:fictional-b',
    })
    assert.equal(privateOnly.ok, true)
    assert.match(privateOnly.message, /没找到/)
    assert.doesNotMatch(privateOnly.message, /private:fictional-b/)

    const otherGroup = await tool.execute({
      query: '其他群的记录',
      days: 0,
      chat: 'group:fictional-b',
    })
    assert.equal(otherGroup.ok, true)
    assert.match(otherGroup.message, /没找到/)
  })

  test('聊天流水：date 定点只搜那一天，格式不对会拒绝，没有那天会说明', async () => {
    const builder = searchBuilder()
    const tool = searchTool(
      builder,
      {
        kind: 'private',
        userId: 'fictional-owner',
        chatId: 'private:fictional-owner#qq/adapter-onebot',
      },
      'full',
    )

    const oneDay = await tool.execute({ query: '共同暗号', days: 0, date: '2032-03-01' })
    assert.equal(oneDay.ok, true)
    assert.match(oneDay.message, /找到 1 条/)
    assert.match(oneDay.message, /本群的旧记录|仅私聊的记录/)
    assert.doesNotMatch(oneDay.message, /新记录|其他群的/)

    const missing = await tool.execute({ query: '共同暗号', date: '2032-03-09' })
    assert.equal(missing.ok, true)
    assert.match(missing.message, /流水里没有 2032-03-09/)

    const bad = await tool.execute({ query: '共同暗号', date: '2032年3月' })
    assert.equal(bad.ok, false)
    assert.match(bad.message, /YYYY-MM-DD/)
  })

  test('常驻记忆：超过 900 字截断并加省略号，恰好 900 字保留原文', (t) => {
    const dir = mkdtempSync(join(tmpdir(), 'aurabot-fixes-memory-'))
    const oldDir = process.env.AURABOT_DATA_DIR
    process.env.AURABOT_DATA_DIR = dir
    t.after(() => {
      if (oldDir === undefined) delete process.env.AURABOT_DATA_DIR
      else process.env.AURABOT_DATA_DIR = oldDir
      cleanupDir(dir)
    })

    const mem = createMemoryStore({
      dsh: {},
      getConfig: () => ({
        memory: { enabled: true, residentMaxChars: 900, profileOnlyAcquainted: false },
      }),
      hub: {},
      log,
    })
    const chat = {
      kind: 'private',
      userId: 'fictional-person',
      chatId: 'private:fictional-person#qq/adapter-onebot',
    }
    const key = chat.chatId
    mem.setProfile(chat.userId, '档'.repeat(190))
    mem.setInsights(
      key,
      Array.from({ length: 8 }, (_, i) => `经验${i}${'甲'.repeat(60)}`),
    )
    const beforeStyle = mem.contextFor(chat, 'fictional-session')
    assert.ok(beforeStyle.length < 900)
    assert.doesNotMatch(beforeStyle, /…$/)

    mem.setStyle(
      key,
      Array.from({ length: 5 }, (_, i) => `风格${i}${'乙'.repeat(37)}`),
    )
    const long = mem.contextFor(chat, 'fictional-session')
    assert.equal(long.length, 901, '900 字正文加一个省略号')
    assert.ok(long.startsWith(beforeStyle + '\n'))
    assert.match(long, /说话方式/)
    assert.equal(long.at(-1), '…')

    mem.setStyle(key, [])
    mem.setInsights(key, ['丙'])
    const oneChar = mem.contextFor(chat, 'fictional-session')
    const count = 900 - oneChar.length + 1
    assert.ok(count > 0)
    mem.setInsights(key, ['丙'.repeat(count)])
    const exact = mem.contextFor(chat, 'fictional-session')
    assert.equal(exact.length, 900)
    assert.doesNotMatch(exact, /…$/)

    mem.setInsights(key, ['丙'.repeat(count + 1)])
    const over = mem.contextFor(chat, 'fictional-session')
    assert.equal(over.length, 901)
    assert.equal(over.slice(0, 599), exact.slice(0, 599))
    assert.equal(over[599], '丙')
    assert.equal(over[900], '…')
  })

  test('自动配表情：不随机的表情既不参与关键词匹配，也不参与随机兜底', (t) => {
    t.mock.method(Math, 'random', () => 0)
    const blocked = { md5: 'fictional-blocked', name: '特别的表情', tags: ['不随机', '开心'] }
    const allowed = { md5: 'fictional-allowed', name: '普通表情', tags: ['无语'] }
    const items = [blocked, allowed]

    assert.equal(pickForReply(items, '今天很开心'), allowed)
    assert.equal(pickForReply(items, '有点无语'), allowed)
    assert.equal(pickForReply(items, '天气不错'), allowed)
    assert.equal(matchSticker(items, '特别的表情'), blocked, '手动匹配仍然能找到不随机的表情')
  })

  test('自动配表情：全部标记不随机时返回 null，手动匹配仍可用', () => {
    const items = [
      { md5: 'fictional-one', name: '特别的一号', tags: ['不随机', '开心'] },
      { md5: 'fictional-two', name: '特别的二号', tags: ['不随机', '无语'] },
    ]
    assert.equal(pickForReply(items, '今天很开心'), null)
    assert.equal(pickForReply(items, '天气不错'), null)
    assert.equal(matchSticker(items, '特别的二号'), items[1])
  })
}
