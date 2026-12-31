import assert from 'node:assert/strict'
import test from 'node:test'
import { cardIndex, cardStep, coverOpacity, coverSlots, nearestCard, sampleCardStep, wheelCards } from '../../client/affectui/cover-flow-position.ts'
import { edgePull, rubberBand } from '../../client/core/ui/scroll-edges.ts'
import { find, loadPanel, text } from '../helpers/panel-render.js'

test('人格卡按钮和侧卡单步缓入缓出，连续点击从当前帧接手，反向不越界', () => {
  assert.equal(cardStep(3, 3, 0), null)
  for (const direction of [-1, 1]) {
    const start = direction > 0 ? 5 : 0
    const target = start + direction
    const step = cardStep(start, target, 0)
    assert.equal(step.duration, .44)
    assert.equal(sampleCardStep(step, 0).pos, start)
    assert.ok(Math.abs(sampleCardStep(step, .11).pos - start) < .2)
    assert.equal(sampleCardStep(step, .22).pos, start + direction * .5)
    for (const hz of [30, 60, 90, 120, 144]) {
      let last = start
      for (let n = 1; n <= Math.ceil(step.duration * hz); n++) {
        const sample = sampleCardStep(step, n / hz)
        assert.ok((sample.pos - last) * direction >= 0)
        assert.ok(Math.abs(sample.pos - last) < .13)
        last = sample.pos
      }
      assert.equal(last, target)
    }
    const midway = sampleCardStep(step, .18)
    const next = cardStep(midway.pos, target + direction, midway.vel)
    assert.equal(sampleCardStep(next, 0).pos, midway.pos)
    assert.ok(Math.abs(sampleCardStep(next, 0).vel - midway.vel) < 1e-8)
    const reverse = cardStep(midway.pos, start, midway.vel)
    assert.equal(sampleCardStep(reverse, 0).pos, midway.pos)
    assert.ok(Math.abs(sampleCardStep(reverse, .1).pos - start) < Math.abs(midway.pos - start))
    assert.equal(sampleCardStep(reverse, 1).pos, start)
    assert.equal(sampleCardStep(reverse, 1).done, true)
  }
})

test('人格卡首尾双向衔接，长卡组仅挂载附近的卡，回收的卡已离场', () => {
  assert.deepEqual(coverSlots(0, 0, false), [])
  assert.deepEqual(coverSlots(0, 1, false), [0])
  assert.deepEqual(coverSlots(0, 3, false), [0, 1, 2])
  for (const count of [2, 3, 4, 7, 16, 101]) {
    for (const center of [-10001, -count, -1, 0, count - 1, count, 10001]) {
      const slots = coverSlots(center, count, true)
      assert.ok(slots.length <= 17)
      assert.equal(slots[Math.floor(slots.length / 2)], center)
      assert.equal(coverOpacity(0, count), 1)
      assert.equal(coverOpacity(1, count), 1)
      for (const direction of [1, -1]) {
        const next = coverSlots(center + direction, count, true)
        const entering = next.find(i => !slots.includes(i))
        assert.equal(coverOpacity(Math.abs(entering - center - direction * .5), count), 0)
        assert.equal(cardIndex(center + direction * count, count), cardIndex(center, count))
        assert.equal(cardIndex(center + direction, count), (cardIndex(center, count) + direction + count) % count)
      }
    }
  }
})

test('圆点选最近的一份，精细滚动保留小数并限制大幅滚轮输入', () => {
  assert.equal(nearestCard(0, 3.1, 4), 4)
  assert.equal(nearestCard(3, 0, 4), -1)
  assert.equal(nearestCard(0, -4.1, 4), -4)
  assert.equal(nearestCard(0, 30, 1), 0)
  assert.equal(wheelCards(12, 0, 100), .12)
  assert.equal(wheelCards(-3, 1, 100), -1)
  assert.equal(wheelCards(3000, 2, 100), 1)
  assert.equal(wheelCards(-3000, 0, 100), -3)
})

test('滚动边缘只响应溢出方向，短页面、中间位置和反向输入保持原生滚动', () => {
  const view = { scrollHeight: 1200, clientHeight: 800, scrollTop: 0 }
  assert.equal(edgePull(view, 40), 40)
  assert.equal(edgePull(view, -40), 0)
  view.scrollTop = 220
  assert.equal(edgePull(view, 40), 0)
  assert.equal(edgePull(view, -40), 0)
  view.scrollTop = 399.6
  assert.equal(edgePull(view, -40), -40)
  assert.equal(edgePull(view, 40), 0)
  view.scrollHeight = view.clientHeight
  assert.equal(edgePull(view, -40), 0)
  assert.equal(edgePull(view, 40), 0)
})

test('回弹上下对称，手势越长阻力越大，位移受视口尺寸限制', () => {
  assert.equal(rubberBand(0, 700), 0)
  for (const height of [240, 600, 1280]) {
    const first = rubberBand(100, height)
    const second = rubberBand(200, height)
    assert.equal(rubberBand(-100, height), -first)
    assert.ok(0 < first && first < second && second < 2 * first)
    assert.ok(rubberBand(1e6, height) < Math.min(72, height * .085))
  }
})

test('可折叠卡片与配置分区同样按需挂载，收起时及时退出键盘焦点顺序', () => {
  for (const kind of ['Card', 'Fold']) {
    const page = loadPanel([kind])
    const draw = () => {
      const { tree } = page.render(kind, { title: '自定义情绪', defaultOpen: false, collapsible: true }, '情绪编辑器')
      const trigger = find(tree, node => node.props?.className?.includes('ab-fold-trigger'))
      const region = find(tree, node => node.props?.className === 'ab-fold-body')
      assert.equal(trigger.props['aria-controls'], region.props.id)
      assert.equal(trigger.props['aria-expanded'], !region.props.inert)
      assert.equal(region.props['aria-hidden'], region.props.inert)
      return { trigger, region }
    }
    const closed = draw()
    assert.equal(text(closed.region), '')
    closed.trigger.props.onClick({ currentTarget: {} })
    const open = draw()
    assert.equal(text(open.region), '情绪编辑器')
    open.trigger.props.onClick({ currentTarget: {} })
    const closing = draw()
    assert.equal(closing.region.props.inert, true)
    assert.equal(text(closing.region), '情绪编辑器')
    assert.equal(text(draw().region), '')
  }
})
