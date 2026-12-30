import { test } from 'node:test'
import assert from 'node:assert/strict'
import { affectAt, affectEvent, describeAffect, affectEffects } from '../../packages/modules/mood/affect.ts'

const now = Date.parse('2026-11-21T09:00:00Z')
const config = {
  base: 60,
  halfLifeHours: 4,
  emotions: [
    { key: 'pride', label: '骄傲', valence: 0.8, arousal: 0.7 },
    { key: 'shy', label: '害羞', valence: -0.15, arousal: 0.75 },
  ],
}
test('自定义情绪并存。工作和休息只在真实事件时结算，衰减不依赖轮询次数', () => {
  const base = affectAt(null, config, now)
  const mixed = affectEvent(base, { boost: { pride: 0.8, shy: 0.66 }, delta: 7 }, config)
  assert.match(describeAffect(mixed, config).nuance, /骄傲、害羞/)
  let tired = mixed
  for (let i = 0; i < 12; i++) tired = affectEvent(tired, { outcome: 'failed', duration: 60 * 60000 }, config)
  assert.ok(tired.pressure > mixed.pressure)
  assert.ok(tired.energy < mixed.energy)
  const recovered = affectAt(tired, config, now + 2 * 86400_000)
  assert.ok(recovered.energy > tired.energy + 50)
  assert.ok(recovered.pressure < 20)
  assert.ok(recovered.value < 61)
  assert.equal(describeAffect(recovered, config).nuance, '')
  const effects = { delay: 1, sticker: 1, voice: 1, chatty: 1 }
  assert.ok(affectEffects(effects, tired).chatty < affectEffects(effects, recovered).chatty)
  assert.deepEqual(affectAt(tired, config, now + 2 * 86400_000), recovered)
})
