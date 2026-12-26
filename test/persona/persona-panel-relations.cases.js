import { dataDir as dataPath } from '../../src/core/store/index.ts'
import { openEvidenceStore } from '../../src/core/store/evidence.ts'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { startMockOneBot } from '../helpers/mock-onebot.js'
import { createFakeDsh } from '../helpers/fake-dsh.js'
import { createSessionStore } from '../../packages/modules/chat/store/sessions.ts'
import { createConversationArchive } from '../../packages/modules/chat/recall.ts'

export function registerRelationsTests({ setup, relation, OWNER, ALICE, BOB }) {
  test('人物关系：同一对人只留最新的，别的聊天看不到，主人私聊也不读取其他群的关系', (t) => {
    const s = setup(t)
    const mem = s.make()
    mem.saveRelation(relation())
    mem.saveRelation(relation({ pred: '的前女友是' }))
    assert.deepEqual(mem.personaPerson('424242')?.relations?.map((r) => r.text) ?? [], [
      '小明 的前女友是 阿花',
    ])
    const owner = { kind: 'private', userId: OWNER, chatId: `private:${OWNER}#qq/adapter-onebot` }
    const here = { kind: 'group', groupId: '777', chatId: 'group:777#qq/adapter-onebot' }
    const there = { kind: 'group', groupId: '888', chatId: 'group:888#qq/adapter-onebot' }
    assert.doesNotMatch(mem.lookupPerson(owner, '424242').message, /前女友/)
    assert.match(mem.lookupPerson(here, '424242', ['424242']).message, /前女友/)
    assert.doesNotMatch(mem.lookupPerson(there, '424242', ['424242']).message, /前女友/)
    const id = mem.personaPerson('424242').relations[0].id
    assert.equal(mem.deleteRelation(id).ok, true)
    assert.equal(mem.deleteRelation(id).ok, false)
  })

  test('查人物：别人查不到主人，也看不到不在场的人的小档案', (t) => {
    const s = setup(t)
    const mem = s.make()
    mem.savePersonaPerson('424242', { text: '私聊里说过的心事', persona: '安静' })
    const owner = { kind: 'private', userId: OWNER, chatId: `private:${OWNER}#qq/adapter-onebot` }
    const group = { kind: 'group', groupId: '777', chatId: 'group:777#qq/adapter-onebot' }
    assert.doesNotMatch(mem.lookupPerson(owner, '424242').message, /心事/)
    assert.match(mem.lookupPerson({ kind: 'private', userId: '424242', chatId: 'private:424242#qq/adapter-onebot' }, '424242').message, /心事/)
    assert.doesNotMatch(
      mem.lookupPerson(group, '424242', ['424242']).message,
      /心事/,
      '本人正在群里发言也不能透露其私聊内容',
    )
    assert.match(
      mem.lookupPerson(group, '424242', ['1']).message,
      /没什么印象/,
      '这个群里没见过的人查不到',
    )
    assert.match(mem.lookupPerson(group, OWNER, ['1']).message, /没什么印象/)
    assert.equal(mem.lookupPerson(group, '', ['1']).ok, false)
  })

  test('查群印象：群里只看当前群，别人私聊看不了，主人只可查授权历史的群', (t) => {
    const s = setup(t)
    const mem = s.make()
    const owner = { kind: 'private', userId: OWNER, chatId: `private:${OWNER}#qq/adapter-onebot` }
    assert.match(
      mem.lookupChat({ kind: 'group', groupId: '777', chatId: 'group:777#qq/adapter-onebot' }, '888')
        .message,
      /热闹/,
    )
    assert.equal(
      mem.lookupChat({ kind: 'private', userId: '5', chatId: 'private:5#qq/adapter-onebot' }).ok,
      false,
    )
    assert.doesNotMatch(mem.lookupChat(owner, '777').message, /热闹/)
    s.cfg.inboundAccess.groups = [{ platform: 'qq', id: '777' }]

    assert.match(mem.lookupChat(owner, '777').message, /热闹/)
    assert.match(mem.lookupChat(owner).message, /777/)
  })

  test('人物关系进常驻上下文，说忘掉时一起忘', async (t) => {
    const s = setup(t)
    const mem = s.make()
    mem.saveRelation(relation({ chatId: 'private:424242#qq/adapter-onebot', obj: '奶茶店老板' }))
    const chat = { kind: 'private', userId: '424242', chatId: 'private:424242#qq/adapter-onebot' }
    assert.match(mem.contextFor(chat, 's'), /人物关系.*奶茶店老板/)
    await mem.handleCommand(chat, '忘掉奶茶店')
    assert.doesNotMatch(mem.contextFor(chat, 's'), /奶茶店老板/)
  })

  test('面板一键清理按 QQ 隔离，旧流水不再读入，下一条私聊走新会话', async (t) => {
    const s = setup(t)
    const dir = process.env.AURABOT_DATA_DIR
    writeFileSync(
      dataPath('bot-memory-restore.json'),
      JSON.stringify([{ scope: JSON.stringify(['qq', 'adapter-onebot']), state: s.state() }]),
    )
    const chatId = `private:${ALICE}#qq/adapter-onebot`
    const gateway = await startMockOneBot({ selfId: '20000002' })
    t.after(() => gateway.close())
    const onebot = {
      selfId: '20000002',
      httpEnabled: true,
      wsUrl: gateway.wsUrl,
      wsToken: gateway.token,
      httpUrl: gateway.httpUrl,
      httpToken: gateway.token,
    }
    const oldSession = 'old-alice-session'
    const debugSession = 'old-alice-debug-session'
    writeFileSync(
      join(dir, 'sessions.json'),
      JSON.stringify({
        chats: {
          [chatId]: { sessionId: oldSession, sessions: { live: oldSession, debug: debugSession } },
        },
      }),
    )
    writeFileSync(
      join(dir, 'config.json'),
      JSON.stringify({
        enabled: true,
        setupDone: true,
        owners: [{ platform: 'qq', userId: String(OWNER) }],
        inboundAccess: {
          groups: [{ platform: 'qq', botId: 'adapter-onebot', id: '777' }],
          privateUsers: [ALICE, BOB].map((id) => ({ platform: 'qq', botId: 'adapter-onebot', id })),
        },
        workspaceDir: join(dir, 'workspace'),
        modules: { 'adapter-onebot': { enabled: true, instanceBotIds: ['adapter-onebot'] } },
        ext: { 'adapter-onebot': onebot },
        chat: { seedHistory: true },
        conversationContext: { enabled: true },
        memory: { dailyConsolidate: false },
      }),
    )
    const fake = createFakeDsh({ brain: async () => '' })
    try {
      const { apply } = await import('../../packages/app/index.ts')
      const api = apply(fake.ctx)
      await api.ready
      assert.equal(
        (await fake.call('/bots/reconnect', { instance: 'adapter-onebot' })).json().ok,
        true,
      )
      const memory = api.modules.use('memory')
      const evidence = await openEvidenceStore(
        api.modules.services.get('database'),
        join(dir, 'conversation-context'),
      )
      const archive = createConversationArchive({
        store: () => Promise.resolve(evidence),
        directory: join(dir, 'conversation-context'),
        namespace: createSessionStore({
          scope: { platform: 'qq', botId: 'adapter-onebot' },
          getConfig: api.getConfig,
        }).archiveNamespace('20000002'),
      })
      await archive.append(chatId, {
        role: 'user',
        speakerId: ALICE,
        text: '清理前归档的原话',
        at: s.now - 1000,
      })
      archive.close()
      assert.equal((await api.hub.recentMessagesOf(chatId)).at(-1).text, '清理前归档的原话')
      await memory.setInsights(`private:${ALICE}#qq/adapter-onebot`, ['旧的相处经验'])
      await memory.setStyle(`private:${ALICE}#qq/adapter-onebot`, ['旧的说话方式'])
      await memory.setInsights(`private:${BOB}#qq/adapter-onebot`, ['其他人的经验'])
      await memory.saveRelation({ ...relation({ subjQq: ALICE }), id: 'alice-relation' })
      await memory.saveRelation({ ...relation({ subjQq: BOB, obj: '另一个人' }), id: 'bob-relation' })
      await api.hub.logChat(chatId, '用户', '清理前的私聊', ALICE, { at: s.now - 1000 })
      await api.hub.logChat('group:777#qq/adapter-onebot', '用户', '清理前的群发言', ALICE, {
        at: s.now - 1000,
      })
      await api.hub.logChat('group:777#qq/adapter-onebot', '其他人', '其他人的群发言', BOB, {
        at: s.now - 1000,
      })
      const headers = { 'content-type': 'application/json' }
      assert.equal(
        (
          await fake.call(
            '/persona/person/reset',
            { qq: ALICE },
            { ...headers, host: 'evil.example' },
          )
        ).status,
        403,
      )
      assert.equal((await fake.call(`/persona/person/reset?qq=${ALICE}`)).json().ok, false)
      assert.equal(
        (
          await fake.call(
            '/persona/person/reset',
            { qq: ALICE },
            { ...headers, origin: 'https://evil.example' },
          )
        ).status,
        403,
      )
      assert.equal(
        (
          await fake.call(
            '/persona/person/reset',
            { qq: ALICE },
            { ...headers, 'content-type': 'text/plain' },
          )
        ).json().ok,
        false,
      )
      assert.ok(await memory.personaPerson(ALICE))
      const reset = (await fake.call('/persona/person/reset', { qq: ALICE }, headers)).json()
      assert.equal(reset.ok, true, reset.message)
      assert.equal(await memory.personaPerson(ALICE), null)
      assert.deepEqual(await api.hub.recentMessagesOf(chatId), [])
      assert.deepEqual(
        (await memory.personaPerson(BOB)).reflections
          .find((row) => row.key === `private:${BOB}#qq/adapter-onebot`)
          .list.map((entry) => entry.text),
        ['其他人的经验'],
      )
      assert.ok((await memory.gists()).some((entry) => entry.id === 'group-gist'))
      assert.equal(
        (await memory.chats()).find((entry) => entry.chatId === 'group:777#qq/adapter-onebot')
          .impression,
        '很友好',
      )
      assert.deepEqual(
        api.getConfig().inboundAccess.privateUsers.map((rule) => rule.id),
        [ALICE, BOB, OWNER],
      )
      assert.equal(api.hub.chatOfSession(oldSession), '')
      assert.deepEqual(fake.ctx.workspaceRegistry.archivedSessionIds, [oldSession, debugSession])
      assert.equal(api.hub.chatOfSession(debugSession), '')
      const day = api.hub.chatLogDays()[0]
      const rows = () => api.hub.chatLogOf(day)
      assert.deepEqual(
        rows().map((entry) => entry.text),
        ['', '', '其他人的群发言'],
      )
      assert.ok(
        rows()
          .slice(0, 2)
          .every((entry) => entry.forgottenAt),
      )
      const cutoff = api.hub.memoryResetAt(ALICE)
      assert.equal(
        JSON.parse(readFileSync(dataPath('sessions.json'), 'utf8')).memoryCutoffs[chatId],
        cutoff,
      )
      await api.hub.logChat(chatId, '用户', '清理后新消息', ALICE, { at: cutoff + 1000 })
      assert.equal(rows().at(-1).text, '清理后新消息')
      assert.equal(
        await api.hub.logChat(chatId, '用户', '旧消息迟到', ALICE, { at: cutoff - 1 }),
        false,
      )
      assert.deepEqual(
        api.hub
          .filterHistory('group:777#qq/adapter-onebot', [
            { userId: ALICE, createdAt: cutoff - 1, content: '旧群消息' },
            { userId: BOB, createdAt: cutoff - 1, content: '其他人的群消息' },
          ])
          .map((message) => message.content),
        ['其他人的群消息'],
      )
      assert.deepEqual(api.hub.filterHistory('group:778#qq/adapter-onebot', [
        { userId: BOB, createdAt: cutoff + 1, content: '未放行的群消息' },
      ]), [])
      api.setConfig({ ...api.getConfig() })
      const bot = api.bots.list().find((entry) => entry.platform === 'qq')
      gateway.state.history = [
        { message_id: 1, time: Math.floor((cutoff - 1000) / 1000), message: 'QQ 历史里的旧消息' },
        { message_id: 2, message: 'QQ 历史里没有时间的消息' },
        { message_id: 3, time: Math.ceil((cutoff + 1000) / 1000), message: 'QQ 历史里的新消息' },
      ].map((row) => ({ ...row, user_id: ALICE }))
      await api.hub.pushToSession(
        { chatId, kind: 'private', userId: ALICE },
        [{ type: 'text', text: '你好' }],
        ALICE,
      )
      assert.notEqual(fake.turns.at(-1).sessionId, oldSession)
      assert.match(fake.turns.at(-1).userText, /QQ 历史里的新消息/)
      assert.doesNotMatch(fake.turns.at(-1).userText, /旧消息|没有时间/)
      const target = { platform: 'qq', botId: bot.id, type: 'private', id: ALICE }
      const tools = api.modules.buildTools({
        target,
        primaryChat: true,
        chat: { chatId, kind: 'private', userId: ALICE },
        level: 'social',
        sessionId: fake.turns.at(-1).sessionId,
      })
      const result = await tools.find((tool) => tool.name === 'aura-tool-chat_history').execute({})
      assert.match(result.message, /QQ 历史里的新消息/)
      assert.doesNotMatch(result.message, /旧消息|没有时间/)
      assert.equal((await api.hub.recentMessagesOf(chatId)).at(-1).text, '你好')
      await memory.setNoMemory(BOB, true)
      assert.equal((await fake.call('/persona/person/reset', { qq: BOB }, headers)).json().ok, true)
      assert.equal(await memory.remembers(BOB), false)
      assert.equal((await fake.call('/persona/person/reset', { qq: OWNER }, headers)).json().ok, true)
      assert.equal(api.getConfig().owners[0].userId, OWNER)
      assert.equal(await memory.remembers(OWNER), true)
    } finally {
      await fake.dispose()
    }
  })

  test('待重写的人物小档案仍显示旧正文，不因重写失败变空白（#107）', (t) => {
    const s = setup(t)
    const mem = s.make()
    const detail = mem.personaPerson(ALICE)
    assert.equal(detail.person.text, '旧档案')
    assert.equal(detail.person.stale, true)
  })
}
