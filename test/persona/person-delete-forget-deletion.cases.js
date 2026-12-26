import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createMemoryStore } from '../helpers/memory-engine.js'

export function registerDeletionTests({ fixture, oldState, row, A, B, privateChat, OWNER, log }) {
  test('删除一个人清理整套记忆及引用，别人的事实只提名字仍保留', async (t) => {
    const f = fixture(t, oldState())
    f.rows.push(row(A), row(B), row(A, { chatId: `private:${A}#qq/adapter-onebot` }))
    assert.equal((await f.memory.deletePerson(A)).ok, true)
    const s = f.state()
    for (const key of ['profiles', 'dirtyProfiles']) assert.equal(s[key]?.[A], undefined, key)
    for (const key of ['shortTerm', 'insights', 'insightNames', 'styles'])
      assert.equal(s[key]?.[privateChat(A).chatId], undefined, key)
    assert.deepEqual(
      s.items.map((m) => m.id),
      ['b'],
    )
    assert.match(s.items[0].text, /阿甲/)
    assert.deepEqual(s.items[0].related, [])
    assert.equal(s.items[0].followUp.question, '画画了吗')
    assert.deepEqual(
      s.relations.map((r) => r.id),
      ['other'],
    )
    assert.deepEqual(
      s.gists.map((g) => g.id),
      ['gb'],
    )
    assert.equal(s.gistParts, undefined)
    assert.ok(f.rows.filter((r) => r.uid === A).every((r) => r.forgottenAt))
    assert.ok(f.rows.filter((r) => r.uid === B).every((r) => !r.forgottenAt))
    assert.equal(
      f.memory.personaOverview().some((p) => p.qq === A),
      false,
    )
  })

  test('主人不能删除、不能停止记忆，旧数据里的错误标记也不屏蔽主人', async (t) => {
    const f = fixture(t, { items: [], profiles: { [OWNER]: { text: '主人', noMemory: true } } })
    const before = f.state()
    assert.equal((await f.memory.deletePerson(OWNER)).ok, false)
    assert.equal((await f.memory.setNoMemory(OWNER, true)).ok, false)
    assert.equal(f.memory.remembers(OWNER), true)
    assert.deepEqual(f.state(), before)
  })

  test('删除打断正在跑的提炼，事实、画像、关系都不能写回，后续整理也不复活', async (t) => {
    const f = fixture(t)
    f.rows.push(row(A, { interaction: [A] }))
    f.model.output.relations = [
      { subj: '阿甲', subj_qq: A, pred: '是朋友', obj: '阿乙', obj_qq: B, speaker: A },
    ]
    let entered, release
    const started = new Promise((resolve) => {
      entered = resolve
    })
    const wait = new Promise((resolve) => {
      release = resolve
    })
    f.model.beforeExtract = async () => {
      entered()
      await wait
    }
    const running = f.memory.consolidate({ includeToday: true })
    await started
    await f.memory.deletePerson(A)
    release()
    await running
    assert.equal(f.state().items.length, 0)
    assert.equal(f.state().profiles?.[A], undefined)
    assert.equal(f.state().relations?.length || 0, 0)
    f.model.beforeExtract = null
    await f.memory.consolidate({ includeToday: true })
    assert.equal(f.state().items.length, 0)
    assert.equal(
      f.memory.personaOverview().some((p) => p.qq === A),
      false,
    )
  })

  test('不再记住保留旧数据但不提炼、不注入、不召回、不生成摘要和跟进；流水照常', async (t) => {
    const f = fixture(t, oldState())
    f.cfg.speakUp.allow = [A]
    await f.memory.setNoMemory(A, true)
    const old = f.state().profiles[A]
    assert.equal(old.noMemory, true)
    assert.equal(old.text, '画画朋友')
    assert.equal(
      (
        await f.memory.noteVia({
          via: 'test-chat',
          chatId: privateChat(A).chatId,
          who: 'user',
          text: '我还喜欢画画',
        })
      ).ok,
      true,
    )
    assert.ok(f.rows.some((r) => r.uid === A && r.text === '我还喜欢画画' && !r.forgottenAt))
    assert.equal(f.memory.add({ about: A, text: '不应该写入' }).ok, false)
    assert.equal(f.memory.setProfile(A, '不应该写入'), false)
    f.memory.setInsights(privateChat(A).chatId, ['不应该写入'])
    f.memory.setStyle(privateChat(A).chatId, ['不应该写入'])
    assert.equal(
      f.memory.saveRelation({ subj: '阿甲', pred: '是朋友', obj: '阿乙', speaker: B }).ok,
      false,
      '关系只有名字也不能绕过停止记忆',
    )
    assert.equal(f.memory.savePersonaPerson(A, { text: '不应该写入' }).ok, false)
    assert.equal(f.memory.contextFor(privateChat(A), ''), '')
    assert.equal(f.memory.contextVia({ chatId: privateChat(A).chatId, query: '画画面试' }), '')
    assert.equal(f.memory.dueFollowUp(A), null)
    assert.equal(
      f.memory.recall('面试', { limit: 20 }).some((h) => h.it.about === A),
      false,
    )
    assert.equal(f.memory.lookupPerson(privateChat(OWNER), A).message.includes('画画朋友'), false)
    await f.memory.consolidate({ includeToday: true })
    await f.memory.tick()
    const s = f.state()
    assert.equal(
      s.items.some((m) => m.text === '不应该写入'),
      false,
    )
    assert.equal(s.profiles[A].alias, '甲甲')
    assert.equal(s.profiles[A].noMemory, true)
    assert.deepEqual(s.insights[privateChat(A).chatId], [{ text: '耐心听阿甲说话' }])
    assert.deepEqual(s.styles[privateChat(A).chatId], ['爱用叠字'])
    assert.equal(s.shortTerm?.[privateChat(A).chatId], undefined)
    assert.equal(s.items.find((m) => m.id === 'a').followUp, undefined)
    assert.equal(
      f.calls.some((c) => c.text.includes('我还喜欢画画')),
      false,
    )
  })

  test('不再记住在提炼途中开启也会撤销在途结果', async (t) => {
    const f = fixture(t)
    f.rows.push(row(A, { chatId: `private:${A}#qq/adapter-onebot` }))
    f.model.beforeExtract = () => f.memory.setNoMemory(A, true)
    await f.memory.consolidate({ includeToday: true })
    assert.equal(f.state().items.length, 0)
    assert.deepEqual(f.state().profiles[A], { noMemory: true })
    assert.ok(
      f.rows.every((r) => !r.forgottenAt),
      '停止记忆不等于忘掉原话',
    )
  })

  test('撤销恢复后续提炼；讨厌标签与不再记住分别设置', async (t) => {
    const f = fixture(t)
    f.memory.savePersonaPerson(A, { tags: ['讨厌'] })
    await f.memory.setNoMemory(A, true)
    assert.equal(f.memory.dislikes(A), true)
    f.memory.savePersonaPerson(A, { tags: ['朋友'] })
    assert.equal(f.memory.remembers(A), false)
    f.memory.savePersonaPerson(A, { tags: ['讨厌'] })
    await f.memory.setNoMemory(A, false)
    assert.equal(f.memory.remembers(A), true)
    assert.equal(f.memory.dislikes(A), true)
    f.rows.push(row(A, { chatId: `private:${A}#qq/adapter-onebot` }))
    await f.memory.consolidate({ includeToday: true })
    assert.ok(f.state().items.some((m) => m.about === A))
    assert.equal(f.state().profiles[A].alias, '画友')
    assert.match(f.memory.contextFor(privateChat(A), ''), /画友/)
  })

  test('开启时可同时删除已有记忆，重建 store 后 noMemory 标记仍在', async (t) => {
    const f = fixture(t, oldState())
    await f.memory.setNoMemory(A, true, { deleteExisting: true })
    assert.deepEqual(f.state().profiles[A], { noMemory: true })
    assert.ok(f.state().items.every((m) => m.about !== A))
    const reloaded = createMemoryStore({ getConfig: () => f.cfg, hub: f.hub, log })
    assert.equal(reloaded.remembers(A), false)
    assert.equal((await reloaded.setNoMemory(A, false)).ok, true)
    assert.equal(reloaded.remembers(A), true)
  })

  test('路过群友不形成人物记忆，群公共事实保留；旧画像不删除也不更新', async (t) => {
    const f = fixture(t, { items: [], profiles: { [A]: { text: '历史印象', alias: '旧称呼' } } })
    f.rows.push(row(A))
    f.model.output.facts.push({ text: '群里周六举行绘画活动', scope: 'group', speaker: A, tier: 2 })
    f.model.output.relations = [
      { subj: '阿甲', subj_qq: A, pred: '是朋友', obj: '阿乙', obj_qq: B, speaker: A },
    ]
    assert.equal(f.memory.isAcquainted(A), false)
    assert.equal(f.memory.setProfile(A, '不能自动建画像'), false)
    await f.memory.consolidate({ includeToday: true })
    const s = f.state()
    assert.equal(s.profiles[A].text, '历史印象')
    assert.equal(s.profiles[A].alias, '旧称呼')
    assert.equal(
      s.items.some((m) => m.about === A),
      false,
    )
    assert.ok(s.items.some((m) => m.scope === 'group' && /绘画活动/.test(m.text)))
    assert.equal(s.relations?.length || 0, 0)
    f.memory.setInsights(privateChat(A).chatId, ['不该记录'])
    f.memory.setStyle(privateChat(A).chatId, ['不该记录'])
    assert.equal(f.state().insights?.[privateChat(A).chatId], undefined)
    assert.equal(f.state().styles?.[privateChat(A).chatId], undefined)
    for (const text of ['喜欢猫', '喜欢茶', '喜欢围棋']) f.memory.add({ about: A, text })
    assert.equal(await f.memory.buildProfile(A), false)
  })
}
