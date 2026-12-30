import { test } from 'node:test'
import assert from 'node:assert/strict'
import * as engine from '../../../packages/modules/purpose/impl/engine/index.ts'
import {
  motiveWindow,
  contactSeed,
  prepareMotives,
  finishMotive,
} from '../../../packages/modules/purpose/impl/engine/state/motivation.ts'
import { followUpStatus } from '../../../packages/modules/purpose/impl/module/follow-up.ts'
import { cleanPurposeMessages } from '../../../packages/modules/purpose/impl/module/config.ts'

const h = 3600_000
const at = new Date(2026, 11, 29, 8, 0).getTime()
const config = engine.DEFAULT_PURPOSE_CONFIG
const source = { id: 'source', kind: 'owner', at, text: '明天下午我要去面试' }
const pick = (state, now, material = source, opts = {}) => {
  const m = prepareMotives(state, [material], now, opts)
  const candidate = { at: material.at, sourceId: material.id, text: '想听听面试的感受', weight: 1 }
  const ok = m.weigh(candidate)
  m.save()
  return ok ? candidate : null
}
test('早晚与隔天的事按原话日期计算，到期才进入动机，后文已有结果或明确拒绝就放下', () => {
  const state = engine.createPurposeState(at)
  assert.equal(pick(state, at), null)
  const due = new Date(2026, 11, 30, 18).getTime()
  assert.equal(state.motives[0].due, due)
  const afterRestart = engine.normalizePurposeState(JSON.parse(JSON.stringify(state)), at + 23 * h)
  assert.equal(pick(afterRestart, due - 1), null)
  assert.ok(pick(afterRestart, due))
  const answers = [{ role: 'user', at: due + 1, text: '面试已经通过了' }]
  assert.equal(
    pick(afterRestart, due + h, source, {
      closed: (reason, at) => followUpStatus(answers, reason, at, due + h),
    }),
    null,
  )
  assert.equal(afterRestart.motives[0].phase, 'fulfilled')
  assert.equal(pick(afterRestart, due + h * 2), null)
  const other = engine.createPurposeState(at)
  assert.equal(pick(other, due + 1, source, { closed: () => 'declined' }), null)
  assert.equal(other.motives[0].phase, 'dropped')
  assert.ok(motiveWindow({ text: '今天好冷' }, at).expires < at + h * 10)
  assert.ok(motiveWindow({ text: '下周三上午有考试' }, at).due > at + 6 * 24 * h)
})

test('通道自带历史和发言格式时不重复注入，旧版超长材料仍保留输出约定', () => {
  const options = {
    now: at,
    config: { promptMaxChars: 4000 },
    ownerName: '姓名'.repeat(2500),
    selected: { text: '接着聊试镜', evidence: '好'.repeat(6000), at },
    materials: [{ kind: 'owner', text: '单独的私聊记录', source: 'a'.repeat(6000), at }],
  }
  const prompt = engine.buildPurposePrompt(options)
  assert.ok(prompt.length <= 4000)
  assert.match(prompt, /单独的私聊记录/)
  assert.match(prompt, /<message>/)
  assert.match(prompt, /只输出 \/。/)
  const compact = engine.buildPurposePrompt({ ...options, conversationProvided: true })
  assert.doesNotMatch(compact, /单独的私聊记录|<message>/)
  assert.match(compact, /接着聊试镜/)
})
test('旧偏好与真实动机共存，兴趣和熟悉度影响权重，旧记录不会冒充新消息', () => {
  const state = engine.normalizePurposeState(
    { drives: { care: 0.88 }, history: [{ at, text: '旧的记录' }] },
    at,
  )
  assert.equal(state.drives.care, 0.88)
  assert.equal(state.history[0].text, '旧的记录')
  const material = {
    id: 'mem:123',
    kind: 'memory',
    at,
    text: '新买的望远镜拍到了月球',
    motive: '想聊聊月面的环形山',
  }
  const result = pick(state, at, material, { interests: ['月球'], rapport: 95 })
  assert.ok(result.weight > pick({}, at, material).weight)
  assert.equal(result.text, material.motive)
  finishMotive(state, result, 'sent', null, at, config)
  assert.equal(pick(state, at + h, { ...material, at: at + h }), null)
  const m = prepareMotives({}, [], at)
  assert.equal(m.weigh({ id: 'legacy', source: 'goal', evidence: '我在你眼里是什么', weight: 9 }), false)
  assert.equal(contactSeed({}, at), null)
  assert.ok(contactSeed({ lastInboundAt: at - 3 * 24 * h }, at))
})
test('稍后仅再考虑一次，选择等来信、放弃、记录、继续工作都不会发出备忘', () => {
  const event = { ...source, text: '昨晚看了流星雨' }
  for (const [choice, phase] of Object.entries({
    稍后: 'later',
    等待: 'waiting',
    记录: 'noted',
    工作: 'working',
    放弃: 'dropped',
  })) {
    const state = engine.createPurposeState(at)
    const first = pick(state, at, event)
    const raw = '【状态】' + choice
    const memo = engine.parsePurposeMemo(raw)
    assert.equal(cleanPurposeMessages(raw, {}), '')
    engine.applyPurposeOutcome(state, { now: at, planned: first, config, outcome: 'silent', memo })
    assert.equal(state.lastDecision, phase)
    assert.equal(state.waitForInboundAt, choice === '等待' ? at : 0)
    const restored = engine.normalizePurposeState(state, at + 60000)
    assert.equal(pick(restored, at + 60000, event), null)
    const again = pick(restored, at + 4 * h, event)
    if (phase === 'later') {
      assert.ok(again)
      finishMotive(restored, again, 'silent', memo, at + 4 * h, config)
      assert.equal(pick(restored, at + 8 * h, event), null)
    } else assert.equal(again, null)
  }
})
test('只提供一个动机，不把候选列表、固定九种需求或其他会话原文放进生成提示', () => {
  const prompt = engine.buildPurposePrompt({
    now: at,
    selected: { text: '提醒试镜', evidence: '明天演员试镜', at },
    candidates: [{ text: '其他无关候选' }],
    pending: [{ text: '过去的目的' }],
    materials: [
      { kind: 'member', text: '保密的群友原文' },
      { kind: 'owner', text: '另一会话', meta: { type: 'group' } },
    ],
  })
  assert.match(prompt, /提醒试镜/)
  assert.doesNotMatch(prompt, /其他无关候选|过去的目的|保密的群友原文|另一会话|【需求】|置信/)
  assert.match(prompt, /保持沉默/)
})
