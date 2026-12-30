import test from 'node:test'
import assert from 'node:assert/strict'
import { createGroupScenes } from '../../src/chat/policy/rules/group-scene.ts'

const key = JSON.stringify(['qq', 'bot', '小绘', 'room'])
function setup(scope = key, scenes = createGroupScenes()) {
  let seq = 0
  const say = (at, uid, text, fields = {}) =>
    scenes.observe(scope, { mid: 'm' + ++seq, at, uid, text, ...fields })
  const send = (at, text, participants, fields = {}) =>
    scenes.deliver(scope, { at, text, participants, messageIds: ['b' + ++seq], ...fields })
  return { say, send, scenes, context: (id) => scenes.context(scope, id) }
}

test('另一对群友插话只影响他们自己的对话，原人仍可续接', () => {
  const { say, send } = setup()
  const sceneId = send(0, '不偷偷拿呀', ['kanami'])
  const first = say(6000, 'kanami', '没关系，他还要上班')
  assert.equal(first.sceneId, sceneId)
  assert.equal(first.kind, 'continue')
  assert.ok(first.waitMs > 7000)
  const side = say(9000, '泷泷菜', '几点下线？', { atIds: ['小学'] })
  assert.equal(side.kind, 'background')
  const next = say(13000, 'kanami', '不会知道的')
  assert.equal(next.sceneId, sceneId)
  assert.equal(next.kind, 'continue')
  assert.ok(next.waitMs < first.waitMs)
})

test('主动插话仅在原话题已关闭或被连续新话题取代后撤销', () => {
  const { say, send, scenes } = setup()
  const id = send(0, '晚上去吃鱼吗', ['a'])
  say(100, 'a', '行呀')
  assert.ok(scenes.isRelevant(key, id))
  say(800, 'b', '下午开会么', { atIds: ['c'] })
  assert.ok(scenes.isRelevant(key, id))
  say(1200, 'c', '两点到办公室', { atIds: ['b'] })
  assert.equal(scenes.isRelevant(key, id), false)
  say(1450, 'a', '换成烤鱼吧', { quoteId: 'b1' })
  assert.ok(scenes.isRelevant(key, id))
  scenes.close(key, id)
  assert.equal(scenes.isRelevant(key, id), false)
})

test('有两个真实收件可能时保留两个现场和原话，不延长其中任何一段', () => {
  const { say, send, context } = setup()
  const id = send(0, '不偷偷拿呀', ['kanami'])
  say(6000, 'kanami', '他还要上班')
  const other = say(7500, '泷泷菜', '群主知道我改群名吗？', { atIds: ['kanami', '小学'] })
  const both = say(13000, 'kanami', '不会知道的')
  assert.equal(both.kind, 'ambiguous')
  assert.equal(both.sceneId, '')
  assert.deepEqual(both.candidates, [id, other.sceneId])
  assert.equal(both.waitMs, 0)
  const rows = context(id)
  assert.deepEqual(
    rows.map((row) => row.text),
    ['不偷偷拿呀', '他还要上班', '群主知道我改群名吗？', '不会知道的'],
  )
  assert.equal(rows.at(-1).relation, '指向待定')
  assert.equal(say(14000, 'kanami', '真不会').kind, 'ambiguous')
  const clarified = say(15000, 'kanami', '我是回你', { replyId: 'm3' })
  assert.equal(clarified.kind, 'background')
  assert.equal(clarified.sceneId, other.sceneId)
})

test('群友明确答彼此仍可属于同一话题，小绘没有自动获得新的发言机会', () => {
  const { say, send } = setup()
  const id = send(0, '我不偷偷拿', ['kanami'])
  say(1000, 'kanami', '他上班呢')
  const side = say(2000, '泷泷菜', '他看账单不就知道了', { replyId: 'm2', atIds: ['kanami'] })
  assert.equal(side.sceneId, id)
  assert.equal(side.kind, 'background')
  assert.equal(say(3000, 'kanami', '不会知道的', { replyId: 'm3' }).kind, 'background')
})

test('小绘索要的图片仅由目标人兑现；旁人的裸图不触发模型', () => {
  const { say, send, context } = setup()
  const id = say(0, 'kanami', '怎么还有加多宝', { called: true }).sceneId
  send(1000, '哪张图？发我看看', ['kanami'], {
    sourceIds: ['m1'],
    expect: { uid: 'kanami', kind: 'image' },
  })
  const fields = { mediaOnly: true, hasImage: true }
  assert.equal(say(62000, '小学', '[图]', fields).kind, 'background')
  const photo = say(64000, 'kanami', '[图]', fields)
  assert.equal(photo.kind, 'continue')
  assert.equal(photo.sceneId, id)
  assert.deepEqual(
    context(id).map((r) => r.mid),
    ['m1', 'b2', 'm4'],
  )
  assert.equal(say(66000, 'kanami', '[图]', fields).kind, 'background')
})

test('明确转向优先于等待回复，图片预期可跨数分钟，过期后停止认领', () => {
  const { say, send } = setup()
  const id = send(0, '发图', ['甲'], { expect: { uid: '甲', kind: 'image' } })
  assert.equal(
    say(6000, '甲', '', { hasImage: true, mediaOnly: true, atIds: ['乙'] }).kind,
    'background',
  )
  assert.equal(say(300000, '甲', '', { hasImage: true, mediaOnly: true }).sceneId, id)
  send(301000, '还有吗', ['甲'], { expect: { uid: '甲', kind: 'image' } })
  assert.equal(say(1000000, '甲', '', { hasImage: true, mediaOnly: true }).kind, 'background')
})

test('图片后再 @ 和文字补充合入原批，另一个明确引用优先，已提交的批次不再合并', () => {
  const { say, send } = setup()
  const old = send(0, '之前的另一张图', ['kanami'], { messageIds: ['old'] })
  const id = send(1000, '你发来看看', ['kanami'], { expect: { uid: 'kanami', kind: 'image' } })
  assert.equal(say(62000, 'kanami', '[图]', { mediaOnly: true, hasImage: true }).sceneId, id)
  const current = { pendingSceneIds: [id] }
  assert.equal(say(66000, 'kanami', '🐷死', { ...current, called: true }).sceneId, id)
  assert.equal(say(76000, 'kanami', '明明还有和绝区零的联动', current).sceneId, id)
  assert.equal(
    say(77000, 'kanami', '说的是前面那张', { ...current, called: true, replyId: 'old' }).sceneId,
    old,
  )
  assert.notEqual(say(78000, 'kanami', '那再问个事', { called: true }).sceneId, old)
})

test('每段的续接次数只随确认投递更新，再次被叫恢复；重复回执不计数', () => {
  const { say, send } = setup()
  const first = say(0, '甲', '在吗', { called: true }).sceneId
  const second = say(1000, '乙', '在吗', { called: true }).sceneId
  const fields = { sceneId: first, messageIds: ['receipt'], mode: 'engaged' }
  send(2000, '在', ['甲'], fields)
  send(2100, '在', ['甲'], fields)
  assert.equal(say(3000, '甲', '嗯嗯').engagedRun, 1)
  send(4000, '在呀', ['乙'], { sceneId: second, mode: 'interject' })
  assert.equal(say(5000, '乙', '好').engagedRun, 0)
  assert.equal(say(6000, '甲', '说的这个', { quotedBot: true, replyId: 'receipt' }).engagedRun, 0)
})

test('同批两秒内多人同时呼叫仅产生一个查看场景；明确引用、其它收件人和后来的叫声另算', () => {
  const { say, send, context } = setup()
  const old = send(0, '已结束的那段', ['戊'], { messageIds: ['old'] })
  const first = say(5000, '甲', '你看下这个', { called: true })
  const pending = { called: true, pendingSceneIds: [first.sceneId] }
  assert.equal(say(5200, '乙', '还有这件事', pending).sceneId, first.sceneId)
  const overheard = say(6100, '路人', '第三个人没叫她', { pendingSceneIds: [first.sceneId] })
  assert.deepEqual(
    [overheard.kind, overheard.sceneId, overheard.waitMs],
    ['background', first.sceneId, 0],
  )
  assert.equal(say(6900, '丙', '来了没？', pending).sceneId, first.sceneId)
  assert.deepEqual(
    context(first.sceneId)
      .filter((r) => r.relation === '本段')
      .map((r) => r.uid),
    ['甲', '乙', '路人', '丙'],
  )
  assert.notEqual(say(7100, '丁', '小绘', pending).sceneId, first.sceneId)
  assert.equal(say(7200, '戊', '接上之前', { ...pending, replyId: 'old' }).sceneId, old)
  assert.notEqual(say(7300, '己', '还要问庚', { ...pending, atIds: ['庚'] }).sceneId, first.sceneId)
})

test('明确结束一段后裸发不续接；另一段及显式引用仍然有效', () => {
  const { say, send, scenes } = setup()
  const first = send(0, '那先聊到这儿', ['甲'], {
    messageIds: ['closed'],
    expect: { uid: '甲', kind: 'image' },
  })
  const second = send(1000, '乙你继续', ['乙'])
  scenes.close(key, first)
  assert.equal(say(2000, '甲', '[图]', { hasImage: true, mediaOnly: true }).kind, 'background')
  assert.notEqual(say(3000, '甲', '好').kind, 'continue')
  assert.equal(say(4000, '乙', '刚才说到哪里').sceneId, second)
  assert.equal(say(5000, '甲', '再问一下', { quotedBot: true, replyId: 'closed' }).sceneId, first)
  assert.equal(say(6000, '甲', '补充一句').kind, 'continue')
})

test('另一位群友七分钟后 @ 并紧接一张图，同批获得必要的前情而不合并两段', () => {
  const { say, send, context } = setup()
  const id = send(0, '不拿主人的零花钱', ['甲'])
  say(6000, '甲', '他上班')
  say(13000, '甲', '不知道的')
  say(95000, '乙', '[路过的图]', { mediaOnly: true, hasImage: true })
  const fresh = say(410000, '小学', '你拿去花吧', { called: true })
  assert.notEqual(fresh.sceneId, id)
  const media = (uid) =>
    say(411000, uid, '[图片]', {
      pendingSceneIds: [fresh.sceneId],
      mediaOnly: true,
      hasImage: true,
    })
  assert.equal(media('乙').kind, 'background')
  assert.equal(media('小学').sceneId, fresh.sceneId)
  assert.equal(context(fresh.sceneId)[0].relation, '前一段，是否承接待判断')
  assert.equal(context(fresh.sceneId)[0].text, '不拿主人的零花钱')
})

test('冷群短评价交给同一候选；隔壁聊天占场后恢复为普通旁听机会', () => {
  const { say, send } = setup()
  const id = send(0, '联动公布了', ['甲'])
  const comment = say(172000, '新人', '竟然还是联网的')
  assert.deepEqual([comment.kind, comment.sceneId], ['candidate', id])
  say(173000, '乙', '在吗', { atIds: ['丙'] })
  const next = say(174000, '丁', '好强')
  assert.equal(next.kind, 'candidate')
  assert.notEqual(next.sceneId, id)
})

test('陌生人的旁听候选只在实际提交、收集或获答后才能升级为续接', () => {
  for (const state of ['未采用', '未提交', '生成中', '已答']) {
    const { say, send } = setup()
    const id = send(0, '刚回答甲', ['甲'])
    assert.equal(say(1000, '乙', '午饭呢').kind, 'candidate')
    if (state === '已答') send(1500, '乙问的午饭吗？', ['乙'], { sceneId: id })
    const scene = say(2000, '乙', '我去食堂', {
      pendingSceneIds: state === '未提交' ? [id] : [],
      activeSceneId: state === '生成中' ? id : undefined,
    })
    assert.equal(scene.kind, state === '未采用' ? 'candidate' : 'continue', state)
  }
})

test('同一人再次点名可以另起话题；引用多个出站气泡中的任一个可找回原段', () => {
  const { say, send, context } = setup()
  const first = say(0, '甲', '游戏更新了？', { called: true })
  send(1000, '更新了', ['甲'], { sceneId: first.sceneId, messageIds: ['12', '13'] })
  const second = say(2000, '甲', '我换个话题', { called: true })
  assert.notEqual(first.sceneId, second.sceneId)
  const back = say(3000, '乙', '哪个版本', { quotedBot: true, replyId: '13' })
  assert.equal(back.sceneId, first.sceneId)
  assert.ok(context(first.sceneId).every((r) => r.text !== '我换个话题'))
})

test('发送节奏可以由有明确依据的第一条到第二条的间隔学得；第二条的等待独立', () => {
  const { say, send } = setup()
  const times = [0, 50000, 100000, 150000]
  for (const [i, at] of times.entries()) {
    send(at, '这是第几张？', ['甲'], { messageIds: ['ask' + i] })
    say(at + 500, '甲', '我找一下', { replyId: 'ask' + i, quotedBot: true })
    say(at + 11500, '甲', '找到了', { replyId: 'ask' + i, quotedBot: true })
  }
  const first = say(200000, '甲', '你在吗', { called: true })
  assert.equal(first.waitMs, 12000)
  const second = say(211000, '甲', '补一张', { pendingSceneIds: [first.sceneId] })
  assert.ok(second.waitMs < first.waitMs)
  assert.equal(say(213000, '陌生人', '在吗', { called: true }).waitMs, 5000)
})

test('含糊的裸句和小绘过早插话的样本，均不能训练出“这个人爱发两条/一条”', () => {
  const { say, send } = setup()
  for (let i = 0; i < 8; i++) {
    const at = i * 50000
    const first = say(at, '甲', '小绘', { called: true })
    if (i % 2) send(at + 1000, '嗯？', ['甲'], { sceneId: first.sceneId })
    else {
      say(at + 2000, '乙', '问你件事', { atIds: ['甲'] })
      assert.equal(say(at + 4000, '甲', '这就来').kind, 'ambiguous')
    }
  }
  assert.equal(say(450000, '甲', '小绘', { called: true }).waitMs, 5000)
})

test('重复消息不训练不触发，孤立范围互不影响，按人和按群重置生效', () => {
  const { say, scenes } = setup()
  const scope2 = JSON.stringify(['qq', 'bot', '第二人格', 'room'])
  const other = setup(scope2, scenes)
  const first = say(0, '甲', '一', { mid: '1', called: true })
  assert.ok(say(1, '甲', '一', { mid: '1', called: true }).duplicate)
  const second = other.say(0, '乙', '二', { mid: '1', called: true })
  assert.equal(second.duplicate, false)
  scenes.forgetPerson('甲')
  assert.deepEqual(scenes.context(key, first.sceneId), [])
  assert.equal(scenes.context(scope2, second.sceneId).length, 1)
  scenes.forgetRoom('room')
  assert.deepEqual(scenes.context(scope2, second.sceneId), [])
})

test('现场教学的引用示例只取当前账号、当前群实际投递的那一条气泡', () => {
  const scenes = createGroupScenes()
  const scope = JSON.stringify(['qq', 'a', '小绘', '甲群'])
  scenes.deliver(scope, {
    at: 1000,
    text: '我不拿呀 你请客倒是行',
    participants: ['kanami'],
    messageIds: ['b1', 'b2'],
    receipts: [
      { mid: 'b1', text: '我不拿呀' },
      { mid: 'b2', text: '你请客倒是行' },
    ],
  })
  assert.equal(scenes.confirmedQuote(scope, 'b2', 2000), '你请客倒是行')
  assert.equal(scenes.confirmedQuote(scope, 'b3', 2000), undefined)
  assert.equal(
    scenes.confirmedQuote(JSON.stringify(['qq', 'b', '小绘', '甲群']), 'b2', 2000),
    undefined,
  )
  assert.equal(scenes.confirmedQuote(scope, 'b2', 700000), undefined)
  scenes.forgetRoom('甲群')
  assert.equal(scenes.confirmedQuote(scope, 'b2', 2000), undefined)
})
