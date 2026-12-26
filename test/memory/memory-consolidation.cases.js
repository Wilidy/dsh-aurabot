import { test } from 'node:test'
import assert from 'node:assert/strict'

export function registerConsolidationTests({ day, logs, line, asked, hubState }, fixture) {
  test('旧版整理时间不再驱动记忆提炼，保留关闭设置', () => {
    const cfg = fixture.normalize({ memory: { dailyConsolidate: false, consolidateTimes: ['04:00', '16:00'] } })
    assert.equal(cfg.memory.consolidateTimes, undefined)
    assert.equal(cfg.memory.dailyConsolidate, false)
  })

  test('整理：提炼记忆、相处经验和说话方式；同一天再整理只处理新增的聊天', async () => {
    const today = day(new Date())
    logs.set(today, [line('我超爱吃辣'), line('hhh'), line('今天好累'), line('嗯嗯', 'bot')])
    let r = await fixture.mem.consolidate({ includeToday: true })
    assert.equal(r.ok, true, r.message)
    assert.equal(r.added, 1)
    assert.equal(fixture.mem.insights()[0].list[0].text, '他喜欢被吐槽')
    assert.deepEqual(fixture.mem.styles()['private:10000001#qq/adapter-onebot'], [
      '消息很短，常一句话分几条发',
      '爱用 hhh',
    ])
    assert.ok(logs.has(today), '今天的流水留着（写日记要用）')

    const n = asked.filter((a) => a.system.includes('整理长期记忆')).length
    r = await fixture.mem.consolidate({ includeToday: true })
    assert.equal(
      asked.filter((a) => a.system.includes('整理长期记忆')).length,
      n,
      '没有新聊天就不再提炼',
    )

    logs.get(today).push(line('周末去爬山'), line('你去不去'), line('hhh 来嘛'))
    await fixture.mem.consolidate({ includeToday: true })
    const last = asked.filter((a) => a.system.includes('整理长期记忆')).at(-1)
    assert.ok(last.text.includes('爬山') && !last.text.includes('爱吃辣'), '只处理新的那几行')
  })

  test('说话方式会进到聊天上下文里', () => {
    const ctx = fixture.mem.contextFor(
      { kind: 'private', userId: '10000001', chatId: 'private:10000001#qq/adapter-onebot' },
      's1',
    )
    assert.match(ctx, /说话方式/)
    assert.match(ctx, /hhh/)
    assert.match(ctx, /别刻意模仿/)
  })

  test('过了一天的流水整理完删掉', async () => {
    const y = new Date(Date.now() - 86400000)
    logs.set(day(y), [line('昨天吃了火锅 好辣'), line('哈哈'), line('晚安')])
    await fixture.mem.consolidate({ includeToday: false })
    assert.equal(logs.has(day(y)), false)
  })

  test('检索：同时偏向好几个说话人（群里这一段谁在说）', async () => {
    const { buildIndex, search } = await import('../helpers/memory-engine.js')
    const idx = buildIndex([
      { id: 'a', text: '阿花养了一只猫', about: '30000003', importance: 0.5, at: Date.now() },
      { id: 'b', text: '小明在学吉他', about: '30000004', importance: 0.5, at: Date.now() },
      { id: 'c', text: '天气预报说要下雨', about: '', importance: 0.5, at: Date.now() },
    ])
    const about = ['30000003', '30000004']
    for (const q of ['养了一只猫', '在学吉他'])
      assert.ok(search(idx, q, { about })[0].score > search(idx, q)[0].score, q)
  })

  test('经历：她做过的事常驻上下文；群里优先想起正在说话的人', () => {
    fixture.mem.addEvent({
      chatId: 'private:10000001#qq/adapter-onebot',
      text: '给主人唱了《小幸运》',
      about: '10000001',
      tags: ['唱歌'],
    })
    assert.equal(fixture.mem.recentEvents()[0].text, '给主人唱了《小幸运》')
    const ctx = fixture.mem.contextFor(
      { kind: 'private', userId: '10000001', chatId: 'private:10000001#qq/adapter-onebot' },
      's1',
    )
    assert.match(ctx, /你最近做过的事：刚才给主人唱了《小幸运》/)
    fixture.mem.add({
      text: '阿花最近在减肥',
      about: '30000003',
      aboutName: '阿花',
      importance: 0.6,
      source: 'tool',
      chatId: 'group:555#qq/adapter-onebot',
    })
    hubState.text = '今天吃什么'
    hubState.speakers = ['30000003']
    const g = fixture.mem.contextFor(
      { kind: 'group', groupId: '555', chatId: 'group:555#qq/adapter-onebot' },
      's2',
    )

    assert.doesNotMatch(g, /阿花最近在减肥/)
    assert.doesNotMatch(g, /你记得这些事/)
    const hint = fixture.mem.recallHint(
      { kind: 'group', groupId: '555', chatId: 'group:555#qq/adapter-onebot' },
      '阿花最近在减肥吗',
    )
    assert.match(hint, /阿花最近在减肥/)
    assert.doesNotMatch(hint, /小幸运/, '最近经历已经列过的不重复')
    assert.ok(hint.length <= 350, '相关记忆提示要短，实际 ' + hint.length)
    hubState.text = ''
    hubState.speakers = []
  })

  test('整理：群聊里的事按成员 ID 记到人头上', async () => {
    const today = day(new Date())
    logs.set(today, [
      ...(logs.get(today) || []),
      { chatId: 'group:555#qq/adapter-onebot', who: '阿花', uid: '30000003', text: '我周末去看海了' },
    ])
    const n = asked.length
    await fixture.mem.consolidate({ includeToday: true })
    assert.ok(
      asked.slice(n).some((a) => a.text.includes('阿花(30000003)')),
      '群流水带着成员 ID 交给模型',
    )
    const hit = fixture.mem.list('看海')[0]
    assert.equal(hit.about, '30000003')
  })

  test('遗忘：自动记忆按遗忘曲线淡去，普通经历超过 90 天过期', async () => {
    const { shouldForget } = await import('../helpers/memory-engine.js')
    const old = Date.now() - 91 * 86400_000
    assert.equal(shouldForget({ source: 'auto', importance: 0.4, at: old }), true)
    assert.equal(
      shouldForget({ source: 'auto', importance: 0.4, at: old, lastHit: Date.now() }),
      false,
      '最近被想起过',
    )
    assert.equal(shouldForget({ source: 'auto', importance: 0.8, at: old }), false, '重要的不忘')
    assert.equal(shouldForget({ source: 'tool', importance: 0.3, at: old }), false)
    assert.equal(shouldForget({ source: 'event', importance: 0.3, at: old }), true)
  })

  test('想起来的记忆带时间；最近想起了什么有记录（含想不起来的那次）', async () => {
    const { whenText } = await import('../helpers/memory-engine.js')
    const now = new Date(2026, 9, 25, 12).getTime()
    assert.equal(whenText(now, now), '今天')
    assert.equal(whenText(now - 86400_000, now), '昨天')
    assert.equal(whenText(now - 3 * 86400_000, now), '3 天前')
    assert.equal(whenText(now - 400 * 86400_000, now).startsWith('去年'), true)

    fixture.mem.add({
      text: '阿花最近爱晒太阳',
      about: '30000003',
      aboutName: '阿花',
      importance: 0.6,
      source: 'tool',
      chatId: 'private:30000003#qq/adapter-onebot',
    })
    hubState.text = '阿花最近怎么样'
    const hint = fixture.mem.recallHint(
      { kind: 'private', userId: '30000003', chatId: 'private:30000003#qq/adapter-onebot' },
      '阿花最近怎么样',
    )

    assert.ok(hint.includes('[今天 私聊30000003] [阿花(30000003)] 阿花'), hint)
    const log = fixture.mem.recalls()[0]
    assert.equal(log.where, 'private:30000003#qq/adapter-onebot')
    assert.ok(log.hits.length && log.hits[0].why.length)
    hubState.text = '完全无关的量子力学'
    fixture.mem.recallHint(
      { kind: 'group', groupId: '9', chatId: 'group:9#qq/adapter-onebot' },
      '完全无关的量子力学',
    )
    assert.equal(fixture.mem.recalls()[0].hits.length, 0)
    hubState.text = ''
  })

  test('导入旧档案：挑出候选、去掉已经记过的，勾选后存进去', async () => {
    const c = await fixture.mem.importCandidates('一大段旧档案：阿强喜欢钓鱼。阿花周末去看海了。')
    assert.deepEqual(
      c.map((x) => x.text),
      ['阿强喜欢钓鱼'],
      '阿花看海已经记过，去掉',
    )
    assert.equal(fixture.mem.importCommit(c), 1)
    assert.equal(fixture.mem.list('钓鱼')[0].source, 'import')
  })

  test('遗忘曲线：没被想起的两个月左右淡掉；隔几天就被想起的记得久', async () => {
    const { retention, shouldForget } = await import('../helpers/memory-engine.js')
    const now = Date.now()
    const base = { source: 'auto', importance: 0.5, at: now - 60 * 86400_000 }
    assert.ok(retention(base, now) < 0.06)
    assert.equal(shouldForget(base, now), true)
    const often = { ...base, hitDays: 5, lastHit: now - 30 * 86400_000 }
    assert.ok(retention(often, now) > 0.7)
    assert.equal(shouldForget(often, now), false)
    assert.equal(
      shouldForget({ ...base, invalidAt: now - 10 * 86400_000 }, now),
      false,
      '过时的先留着',
    )
    assert.equal(shouldForget({ ...base, invalidAt: now - 200 * 86400_000 }, now), true)
  })

  test('整理时比对旧记忆：新事实说明旧的过时了，旧的标过时（不删），想起来的是新的', async () => {
    const old = fixture.mem.list('喜欢吃辣').find((m) => m.text === '小明喜欢吃辣')
    assert.ok(old)
    const today = day(new Date())
    logs.get(today).push(line('我最近戒辣了'), line('胃不好'), line('医生让我少吃'))
    await fixture.mem.consolidate({ includeToday: true })
    const asked1 = asked.filter((a) => a.system.includes('整理长期记忆')).at(-1)
    assert.ok(asked1.text.includes('#' + old.id), '旧记忆带着编号交给模型比对')
    const all = fixture.mem.list('')
    const was = all.find((m) => m.id === old.id)
    assert.ok(was.invalidAt, '旧的标成过时')
    const now = all.find((m) => m.text === '小明戒辣了')
    assert.ok(now && !now.invalidAt)
    assert.equal(was.supersededBy, now.id)
    assert.equal(was.supersededText, '小明戒辣了')
    assert.equal(all.at(-1).id, old.id, '过时的排在最后')
    hubState.text = '戒辣'
    const ctx = fixture.mem.recallHint(
      { kind: 'private', userId: '10000001', chatId: 'private:10000001#qq/adapter-onebot' },
      '戒辣',
    )
    assert.ok(ctx.includes('小明戒辣了') && !ctx.includes('小明喜欢吃辣'), ctx)
    assert.equal(fixture.mem.stats().outdated, 1)
    assert.equal(fixture.mem.restore(old.id).ok, true)
    assert.ok(!fixture.mem.list('').find((m) => m.id === old.id).invalidAt)
    fixture.mem.remove(old.id)
    hubState.text = ''
  })

  test('人物小档案：按这个人的记忆写，群里不带主人的档案', async () => {
    fixture.mem.add({ text: '小明爱钓鱼', about: '10000001', aboutName: '小明', source: 'tool' })
    fixture.mem.add({ text: '小明是程序员', about: '10000001', aboutName: '小明', source: 'tool' })
    fixture.mem.add({ text: '小明养了一只狗', about: '10000001', aboutName: '小明', source: 'tool' })
    assert.equal(await fixture.mem.buildProfile('10000001'), true)
    assert.equal(fixture.mem.profiles()[0].qq, '10000001')
    hubState.text = '在干嘛'
    const p = fixture.mem.contextFor(
      { kind: 'private', userId: '10000001', chatId: 'private:10000001#qq/adapter-onebot' },
      's6',
    )
    assert.match(p, /你对对方的印象：小明是主人/)
    hubState.speakers = ['10000001']
    const g = fixture.mem.contextFor(
      { kind: 'group', groupId: '7', chatId: 'group:7#qq/adapter-onebot' },
      's7',
    )
    assert.doesNotMatch(g, /小明是主人/)
    assert.equal(await fixture.mem.buildProfile('99999999'), false, '记忆太少不写')
    hubState.text = ''
    hubState.speakers = []
  })

  test('短句（「嗯嗯」）：群里不翻无主记忆，主人私聊仍可连同上一句找', () => {
    hubState.text = '嗯嗯'
    hubState.prev = '你还记得阿强喜欢干啥吗 钓鱼'

    const group = fixture.mem.recallHint(
      { kind: 'group', groupId: '8', chatId: 'group:8#qq/adapter-onebot' },
      '嗯嗯',
      '你还记得阿强喜欢干啥吗 钓鱼',
    )
    assert.doesNotMatch(group, /阿强喜欢钓鱼/)

    hubState.text = '嗯嗯'
    hubState.prev = '你还记得阿强喜欢干啥吗 钓鱼'
    const priv = fixture.mem.recallHint(
      { kind: 'private', userId: '10000001', chatId: 'private:10000001#qq/adapter-onebot' },
      '嗯嗯',
      '你还记得阿强喜欢干啥吗 钓鱼',
    )
    assert.ok(priv.length > 0, '主人私聊仍应能带出相关记忆提示')
    hubState.text = ''
    hubState.prev = ''
    hubState.speakers = []
  })

  test('相关记忆提示有长度上限（#79：上下文增长优化）', () => {
    for (let i = 0; i < 20; i++)
      fixture.mem.add({
        text: '测试记忆第' + i + '条，内容是阿花喜欢的东西和周末计划',
        about: '30000003',
        aboutName: '阿花',
        importance: 0.5,
        source: 'tool',
        chatId: 'group:555#qq/adapter-onebot',
      })
    hubState.speakers = ['30000003']
    const hint = fixture.mem.recallHint(
      { kind: 'group', groupId: '555', chatId: 'group:555#qq/adapter-onebot' },
      '阿花喜欢什么 周末计划',
    )

    const bodyCap = 600
    assert.ok(hint.length > 0 && hint.length <= bodyCap + 120, 'hint 长度 ' + hint.length)

    const body = hint.slice(hint.indexOf('：') + 1, hint.lastIndexOf('）'))
    assert.ok(body.split('；').length >= 2, '至少给出多条')
    hubState.speakers = []
  })
}
