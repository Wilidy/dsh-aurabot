import { test } from 'node:test'
import assert from 'node:assert/strict'
import { buildIndex, search, shouldForget, tokenize } from '../helpers/memory-engine.js'

export function registerVisibilityTests({ setup, A, OWNER, B, dayKey, row, privateChat, groupChat, DAY, extractCalls, reflectCalls }) {
  test('主人确认第三人事实不形成直接交集，停记、猜测和聊天隔离仍生效', async (t) => {
    const C = '30000003'
    const s = await setup(t, ({ system }) =>
      system.includes('整理长期记忆')
        ? JSON.stringify([
            ...['小明喜欢咖啡', '小明住在杭州', '小明学习钢琴'].map((text) => ({
              text,
              about: '小明',
              about_qq: A,
              speaker: OWNER,
              status: 'fact',
            })),
            { text: '已停记的人喜欢喝茶', about_qq: B, speaker: OWNER, status: 'fact' },
            { text: '陌生人可能去上海', about_qq: C, speaker: OWNER, status: 'guess' },
          ])
        : '{"insights":[],"style":[]}',
    )
    const mem = s.make()
    await mem.setNoMemory(B, true)
    s.logs.set(dayKey(), [
      row(`private:${OWNER}#qq/adapter-onebot`, OWNER, '小明喜欢咖啡，住在杭州，学习钢琴'),
    ])
    assert.equal((await mem.consolidate({ includeToday: true })).ok, true)
    assert.equal(mem.list('').filter((m) => m.about === A).length, 3)
    assert.ok(
      mem
        .list('')
        .every(
          (m) =>
            m.about === A &&
            m.status === 'fact' &&
            m.speaker === OWNER &&
            m.chatId === `private:${OWNER}#qq/adapter-onebot`,
        ),
    )
    assert.equal(mem.isAcquainted(A), false)
    assert.equal(await mem.buildProfile(A), false, '事实足够也不能给没有交集的人建画像')
    assert.equal(s.state().profiles[A], undefined)
    assert.equal(
      s.state().items.some((m) => m.about === B || m.about === C),
      false,
    )
    assert.equal(mem.recallHint(privateChat(A), '小明喜欢咖啡'), '')
    assert.equal(mem.recallHint(groupChat('777'), '小明喜欢咖啡', '', '', [A]), '')
    assert.match(mem.recallHint(privateChat(OWNER), '小明喜欢咖啡'), /小明喜欢咖啡/)
  })

  test('主人私聊可修订第三人事实，不需要先与第三人互动', async (t) => {
    let id
    const s = await setup(t, ({ system }) =>
      system.includes('整理长期记忆')
        ? JSON.stringify([
            {
              op: 'outdated',
              id,
              text: '小明住在上海',
              about: '小明',
              about_qq: A,
              speaker: OWNER,
              status: 'fact',
            },
          ])
        : '{"insights":[],"style":[]}',
    )
    const mem = s.make()
    id = mem.add({
      text: '小明住在北京',
      about: A,
      speaker: OWNER,
      status: 'fact',
      source: 'auto',
      chatId: `private:${OWNER}#qq/adapter-onebot`,
    }).id
    s.logs.set(dayKey(), [row(`private:${OWNER}#qq/adapter-onebot`, OWNER, '小明搬到上海了')])
    assert.equal((await mem.consolidate({ includeToday: true })).ok, true)
    assert.ok(mem.list('').find((m) => m.id === id).invalidAt)
    const current = mem.list('').find((m) => m.text === '小明住在上海')
    assert.ok(current && !current.invalidAt)
    assert.equal(current.chatId, `private:${OWNER}#qq/adapter-onebot`)
    assert.equal(mem.isAcquainted(A), false)
  })

  test('容量按来源单独淘汰低重要度、旧条目，手动来源不受限', async (t) => {
    const s = await setup(t, () => '[]', { memory: { capacity: { auto: 2, event: 1, diary: 1 } } })
    const mem = s.make()
    mem.add({ text: '低权重事实 11', source: 'auto', importance: 0.2 })
    mem.add({ text: '重要事实 22', source: 'auto', importance: 0.8 })
    mem.add({ text: '另一事实 33', source: 'auto', importance: 0.5 })
    mem.add({ text: '普通经历 44', source: 'event', importance: 0.3 })
    mem.add({ text: '重要经历 55', source: 'event', importance: 0.7 })
    for (const source of ['said', 'panel', 'tool'])
      for (let i = 0; i < 3; i++) mem.add({ text: `${source} 手动记忆 ${i}`, source })
    const old = mem.add({ text: '旧经历 66', source: 'diary', importance: 0.5 }).id
    const state = s.state()
    state.items.find((m) => m.id === old).at -= DAY
    s.putState(state)
    mem.add({ text: '新经历 77', source: 'diary', importance: 0.5 })
    const items = mem.list('')
    assert.equal(
      items.some((m) => m.id === old),
      false,
      '同重要度时先删旧的',
    )
    assert.equal(items.filter((m) => m.source === 'auto').length, 2)
    assert.equal(
      items.some((m) => m.text === '低权重事实 11'),
      false,
    )
    assert.deepEqual(
      items.filter((m) => m.source === 'event').map((m) => m.text),
      ['重要经历 55'],
    )
    for (const source of ['said', 'panel', 'tool'])
      assert.equal(items.filter((m) => m.source === source).length, 3)
  })

  test('经历超过 90 天才过期，重要经历和关闭过期的不受影响', () => {
    const now = Date.now()
    assert.equal(shouldForget({ source: 'event', at: now - 89 * DAY, importance: 0.5 }, now), false)
    assert.equal(shouldForget({ source: 'event', at: now - 91 * DAY, importance: 0.5 }, now), true)
    assert.equal(shouldForget({ source: 'event', at: now - 91 * DAY, importance: 0.6 }, now), false)
    assert.equal(
      shouldForget({ source: 'event', at: now - 91 * DAY, importance: 0.5 }, now, -1),
      false,
    )
  })

  test('过滤纯语气噪声，RRF 只在同一分段里按关键词和说话时间排序', () => {
    assert.deepEqual(tokenize('哈哈呵呵吗吗'), [])
    assert.ok(tokenize('哈哈喜欢猫咪').includes('喜欢'))
    const now = Date.now()
    const idx = buildIndex([
      { id: 'old', text: '喜欢乌龙茶', at: now, saidAt: now - DAY, importance: 0.5 },
      { id: 'new', text: '喜欢乌龙茶', at: now, saidAt: now, importance: 0.5 },
      { id: 'other', text: '喜欢喝咖啡', at: now, importance: 0.5 },
    ])
    const hits = search(idx, '乌龙茶', { now, minScore: 0.01 })
    assert.deepEqual(
      hits.map((h) => h.it.id),
      ['new', 'old'],
    )
    assert.deepEqual(search(idx, '哈哈呵呵', { now }), [])
    const legacy = search(idx, '乌龙茶', { now, minScore: 0.01, rrf: false })
    assert.deepEqual(
      legacy.map((h) => h.it.id),
      ['old', 'new'],
    )
  })

  test('自主整理只处理指定会话，重启后手动整理不重复，无额外回顾', async (t) => {
    const s = await setup(t, ({ system }) =>
      system.includes('整理长期记忆') ? '[]' : '{"insights":[],"style":[]}',
    )
    const lines = []
    for (let i = 0; i < 25; i++) {
      lines.push(row(`private:${A}#qq/adapter-onebot`, A, `空闲消息A-${i}-结束`))
      lines.push(row(`private:${B}#qq/adapter-onebot`, B, `活跃消息B-${i}-结束`, Date.now()))
    }
    s.logs.set(dayKey(), lines)
    let mem = s.make()
    await mem.organizeMemory(privateChat(A).chatId)
    assert.equal(extractCalls(s).length, 1)
    assert.match(extractCalls(s)[0].text, /空闲消息A-0/)
    assert.doesNotMatch(extractCalls(s)[0].text, /活跃消息B-/)
    assert.equal(reflectCalls(s).length, 0)
    assert.ok(s.state().processed[dayKey()].idle.length)
    mem = s.make()
    await mem.consolidate({ includeToday: true })
    assert.equal(extractCalls(s).length, 2)
    assert.match(extractCalls(s)[1].text, /活跃消息B-0/)
    assert.doesNotMatch(extractCalls(s)[1].text, /空闲消息A-/)
    for (let i = 25; i < 50; i++)
      lines.push(row(`private:${A}#qq/adapter-onebot`, A, `空闲消息A-${i}-结束`))
    await mem.organizeMemory(privateChat(A).chatId)
    assert.equal(extractCalls(s).length, 3)
    assert.equal(reflectCalls(s).filter((x) => x.text.includes('空闲消息A')).length, 0)
  })

  test('自主整理失败后保留进度，重启后不重试，手动整理仍能补齐', async (t) => {
    let fail = true
    const s = await setup(t, ({ system, text }) => {
      if (system.includes('整理长期记忆') && text.includes('故障聊天') && fail) {
        fail = false
        return new Error('网络中断')
      }
      return system.includes('整理长期记忆') ? '[]' : '{"insights":[],"style":[]}'
    })
    const lines = [A, B].flatMap((qq) =>
      Array.from({ length: 20 }, (_, i) =>
        row(`private:${qq}#qq/adapter-onebot`, qq, `${qq === A ? '正常聊天' : '故障聊天'}-${i}`),
      ),
    )
    s.logs.set(dayKey(), lines)
    let mem = s.make()
    await mem.organizeMemory(privateChat(A).chatId)
    await mem.organizeMemory(privateChat(B).chatId)
    assert.equal(extractCalls(s).length, 2)
    assert.ok(s.state().processed[dayKey()].idle.length)
    mem = s.make()
    await mem.tick()
    await mem.organizeMemory(privateChat(B).chatId)
    assert.equal(extractCalls(s).length, 2)
    await mem.consolidate({ includeToday: true })
    assert.equal(extractCalls(s).length, 3)
    assert.match(extractCalls(s)[2].text, /故障聊天/)
    assert.doesNotMatch(extractCalls(s)[2].text, /正常聊天/)
  })

  test('自主和手动整理共享每日批次预算，次日恢复', async (t) => {
    const s = await setup(
      t,
      ({ system }) => (system.includes('整理长期记忆') ? '[]' : '{"insights":[],"style":[]}'),
      { memory: { extractDailyBatches: 2 } },
    )
    s.logs.set(
      dayKey(),
      [A, B, '30000003'].flatMap((qq) =>
        Array.from({ length: 20 }, (_, i) =>
          row(`private:${qq}#qq/adapter-onebot`, qq, `消息${qq}-${i}`),
        ),
      ),
    )
    const mem = s.make()
    await mem.organizeMemory(privateChat(A).chatId)
    await mem.organizeMemory(privateChat(B).chatId)
    assert.equal(extractCalls(s).length, 2)
    assert.equal(s.state().extractBatches.count, 2)
    assert.equal((await mem.consolidate({ includeToday: true })).budgetExhausted, true)
    await mem.tick()
    assert.equal(extractCalls(s).length, 2)
    const state = s.state()
    state.extractBatches.day = dayKey(new Date(Date.now() - DAY))
    s.putState(state)
    await mem.organizeMemory(privateChat('30000003').chatId)
    assert.equal(extractCalls(s).length, 3)
  })

  test('自主整理等待模型时阻止并发整理，期间忘记不会把旧内容重新写回', async (t) => {
    let release, started
    const entered = new Promise((resolve) => {
      started = resolve
    })
    const wait = new Promise((resolve) => {
      release = resolve
    })
    t.after(() => release())
    const s = await setup(t, async ({ system }) => {
      if (system.includes('整理长期记忆')) {
        started()
        await wait
        return JSON.stringify([{ text: '小明喜欢乌龙茶', about_qq: A, speaker: A }])
      }
      return '{"insights":[],"style":[]}'
    })
    const lines = Array.from({ length: 20 }, (_, i) =>
      row(`private:${A}#qq/adapter-onebot`, A, `我喜欢乌龙茶 ${i}`),
    )
    s.logs.set(dayKey(), lines)
    s.hub.forgetChatLog = (qq, query) => {
      for (const l of lines)
        if (l.chatId === `private:${qq}#qq/adapter-onebot` && l.text.includes(query))
          l.forgottenAt = Date.now()
      return lines.length
    }
    const mem = s.make()
    const ticking = mem.organizeMemory(privateChat(A).chatId)
    await entered
    assert.equal((await mem.consolidate({ includeToday: true })).ok, false)
    await mem.handleCommand(privateChat(A), '忘掉乌龙茶')
    release()
    await ticking
    assert.equal(
      mem.list('').some((m) => m.text.includes('乌龙茶')),
      false,
    )
  })

  test('即时记忆：聊天用语和说不清的内容不触发，密码不记', async () => {
    const { parseMemoryCommand: p } = await import('../helpers/memory-engine.js')
    for (const t of [
      '你记住了吗',
      '记住了',
      '记住了没',
      '忘掉吧',
      '别记这个',
      '忘掉那个',
      '记住 ok',
      '记住密码是123456',
      '记住 token abc',
    ])
      assert.equal(p(t), null, t)
    assert.deepEqual(p('记住我喜欢吃辣'), { action: 'remember', text: '我喜欢吃辣' })
    assert.equal(p('你要记得明天叫我').action, 'remember')
    assert.equal(p('忘掉我喜欢吃辣这件事').action, 'forget')
  })

  test('主人模式只汇总授权群，不向其他私聊或群透露私聊内容', async (t) => {
    const s = await setup(t, () => '[]', { memory: { sharing: 'owner' } })
    const now = Date.now()
    s.cfg.inboundAccess.groups = ['1', '2'].map((id) => ({ platform: 'qq', id }))
    const r = (chatId, who, uid, text, ago = 60000) => ({
      selfId: 'self',
      personaId: s.cfg.persona.current,
      t: now - ago,
      chatId,
      who,
      uid,
      text,
    })
    const busy = Array.from({ length: 30 }, (_, i) =>
      r('group:1#qq/adapter-onebot', 'bot', '', `活跃群里第${i}句话说的内容`),
    )
    s.logs.set(dayKey(), [
      r('group:2#qq/adapter-onebot', 'bot', '', '冷清群里我说过一句话', 3600000),
      r('group:2#qq/adapter-onebot', '路人', A, '路人说的群八卦内容'),
      r('group:2#qq/adapter-onebot', '主人', OWNER, '主人在群里交代的事情'),
      r(`private:${A}#qq/adapter-onebot`, 'bot', '', '我答应小花周六一起看电影'),
      r(`private:${A}#qq/adapter-onebot`, '小花', A, '小花私下说的秘密内容'),
      ...busy,
    ])

    const hint = s.make().recallHint(privateChat(OWNER), '群里说了什么')
    assert.ok(hint.length > 0)
    assert.match(hint, /冷清群里我说过/, '活跃的群不能占满名额')
    assert.match(hint, /主人在群里交代/)
    assert.doesNotMatch(hint, /我答应小花|小花私下/)
    assert.match(hint, /路人说的/)
    assert.equal(
      s.make().recallHint(groupChat('2'), '今天怎么样', '', '', [A]).includes('答应小花'),
      false,
    )
    assert.equal(s.make().recallHint(privateChat(A), '今天怎么样').includes('主人在群里'), false)
  })

  test('无来源身份的旧群流水不会共享', async (t) => {
    const s = await setup(t)
    s.logs.set(dayKey(), [
      {
        t: Date.now() - 60000,
        chatId: 'group:2#qq/adapter-onebot',
        who: 'bot',
        text: '冷清群里我说过一句话',
      },
    ])
    assert.equal(s.make().recallHint(privateChat(OWNER), '群里说了什么').includes('冷清群'), false)
  })

  test('模型一次调用同步更新群印象、用户印象和事实，后续只看新增发言', async (t) => {
    const room = groupChat('777').chatId
    const s = setup(
      t,
      () =>
        JSON.stringify({
          facts: [{ text: '小明喜欢红茶', speaker: A, about_qq: A }],
          people: [{ qq: A, style: '简短' }],
          chat: { topics: '喝茶' },
        }),
      { memory: { profileOnlyAcquainted: false } },
    )
    const lines = [
      row(room, A, '我喜欢红茶'),
      row(room, B, '周末来喝茶吗'),
      row(room, A, '来呀'),
      row(privateChat(A).chatId, A, '私聊内容'),
    ]
    s.logs.set(dayKey(), lines)
    const mem = s.make()
    assert.equal((await mem.organizeMemory(room)).ok, true)
    const state = s.state()
    assert.equal(state.profiles[A].style, '简短')
    assert.equal(state.chats[room].topics, '喝茶')
    assert.equal(state.items[0].text, '小明喜欢红茶')
    assert.equal(s.calls.length, 1)
    assert.doesNotMatch(s.calls[0].text, /私聊内容/)
    lines.push(row(room, A, '周末改成周六吧'))
    await mem.organizeMemory(room)
    assert.equal(s.calls.length, 2)
    assert.match(s.calls[1].text, /周末改成周六吧/)
    assert.doesNotMatch(s.calls[1].text, /周末来喝茶吗/)
  })
}
