import test from 'node:test'
import assert from 'node:assert/strict'
import { artworkClicks, artworkFrames, artworkIdle } from '../../client/core/ui/artwork-motion.ts'

test('空白区域连点门槛在 2 到 10 之间，操作控件或暂停打断连击，触发后冷却', () => {
  const random = [0, .999, 0]
  const trigger = artworkClicks(() => random.shift())
  assert.equal(trigger(10, true), false)
  assert.equal(trigger(20, false), false)
  assert.equal(trigger(30, true), false)
  assert.equal(trigger(2400, true), false)
  assert.equal(trigger(2500, true), true)
  for (let i = 1; i < 20; i++) assert.equal(trigger(2500 + i * 900, true), false)
  for (let i = 0; i < 9; i++) assert.equal(trigger(20500 + i * 100, true), false)
  assert.equal(trigger(21400, true), true)
})

test('不点击也会自动播放，首次等 12–24 秒，之后每次重新取样且手动播放后重新计时', t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] })
  const doc = new EventTarget()
  const samples = [0, .8, .2, 0, 0]
  let count = 0
  const idle = artworkIdle(doc, () => count++, () => samples.shift())
  const tick = ms => t.mock.timers.tick(ms)
  tick(11999)
  assert.equal(count, 0)
  tick(1)
  assert.equal(count, 1)
  tick(78999)
  assert.equal(count, 1)
  tick(1)
  assert.equal(count, 2)
  tick(45000)
  idle.schedule()
  tick(34999)
  assert.equal(count, 2)
  tick(1)
  assert.equal(count, 3)
  idle.dispose()
})

test('手动触发替换首次待机任务，隐藏期间暂停倒计时，卸载后不再播放', t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] })
  const doc = new EventTarget()
  const tick = ms => t.mock.timers.tick(ms)
  let count = 0
  const idle = artworkIdle(doc, () => count++, () => 0)
  tick(11000)
  idle.schedule()
  tick(30000)
  assert.equal(count, 0)
  doc.hidden = true
  doc.dispatchEvent(new Event('visibilitychange'))
  tick(100000)
  assert.equal(count, 0)
  doc.hidden = false
  doc.dispatchEvent(new Event('visibilitychange'))
  tick(4999)
  assert.equal(count, 0)
  tick(1)
  assert.equal(count, 1)
  idle.dispose()
  doc.dispatchEvent(new Event('visibilitychange'))
  tick(100000)
  assert.equal(count, 1)
})

test('两套旋转图案始终顺向前进，转满一圈不回摆，鱼尾和滑梯回到初始姿态', () => {
  for (const [accent, step] of [['mono', 60], ['coffee', 30]]) {
    let angle = 0
    for (let i = 0; i < 360 / step; i++) {
      const next = artworkFrames(accent, angle)
      assert.deepEqual(next.transforms, ['rotate(' + angle + 'deg)', 'rotate(' + (angle + step) + 'deg)'])
      angle = next.angle
    }
    assert.equal(angle, 0)
  }
  for (const accent of ['ocean', 'ink']) assert.equal(artworkFrames(accent, 0).transforms.at(-1), 'none')
})
