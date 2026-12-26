import test from 'node:test'
import assert from 'node:assert/strict'
import { afterTransition, motionAllowed, playMotion } from '../../client/core/ui/interaction.ts'
import { findAll, loadPanel } from '../helpers/panel-render.js'

test('系统偏好和旧版控制台开关均不改变动画时长', () => {
  let system = true
  let reduced = false
  const calls = []
  const node = {
    ownerDocument: { defaultView: { matchMedia: () => ({ matches: system }) } },
    closest: () => reduced,
    animate: (frames, options) => { calls.push(options.duration) },
  }
  assert.equal(motionAllowed(null), false)
  playMotion(node, [], { duration: 100 })
  system = false
  reduced = true
  playMotion(node, [], { duration: 100 })
  reduced = false
  playMotion(node, [], { duration: 120 })
  assert.deepEqual(calls, [100, 100, 120])
})

test('折叠动画结束或中断均卸载明细，立即重新展开不会被旧动画关闭', async () => {
  let finishes = 0
  const complete = () => { finishes++ }
  const property = 'grid-template-rows'
  afterTransition({}, property, complete)
  afterTransition({ getAnimations: () => [{ transitionProperty: 'opacity' }] }, property, complete)
  assert.equal(finishes, 2)
  for (const mode of ['finished', 'cancelled', 'reopened']) {
    const { promise, resolve, reject } = Promise.withResolvers()
    const release = afterTransition({
      getAnimations: () => [{ transitionProperty: property, finished: promise }],
    }, property, complete)
    if (mode === 'reopened') release()
    if (mode === 'finished') resolve()
    else reject(new Error('cancelled'))
    await Promise.resolve()
  }
  assert.equal(finishes, 4)
})

test('动效不读取系统偏好或旧版设置，卸载后跳过动画', () => {
  const view = { matchMedia() { assert.fail('不应读取媒体偏好') } }
  const node = { closest: () => true, isConnected: true, ownerDocument: { defaultView: view } }
  assert.equal(motionAllowed(node), true)
  node.isConnected = false
  assert.equal(motionAllowed(node), false)
  assert.equal(motionAllowed(null), false)
})

test('开关拖动只改变预览，释放后只提交一次，取消与丢失捕获不误切换', () => {
  const page = loadPanel(['SquishSwitch'])
  const changes = []
  const { props } = page.render('SquishSwitch', {
    checked: false, label: '运行', onChange: v => changes.push(v),
  }).tree
  const attrs = new Map()
  const node = {
    getBoundingClientRect: () => ({ width: 50 }), offsetWidth: 50, offsetHeight: 26,
    closest: () => null,
    setPointerCapture() {}, hasPointerCapture: () => true, releasePointerCapture() {},
    setAttribute: key => attrs.set(key, ''), removeAttribute: key => attrs.delete(key),
    style: { setProperty: (k, v) => attrs.set(k, v), removeProperty: k => attrs.delete(k) },
  }
  const down = { currentTarget: node, button: 0, isPrimary: true, pointerType: 'mouse',
    pointerId: 1, clientX: 0, timeStamp: 0 }
  const move = { ...down, clientX: 26, timeStamp: 48 }
  function click(detail) {
    let stopped = false
    props.onClickCapture({ detail, preventDefault() {}, stopPropagation() { stopped = true } })
    if (!stopped) props.onClick()
  }
  for (const action of ['onPointerCancel', 'onLostPointerCapture', 'onPointerUp']) {
    props.onPointerDown(down)
    props.onPointerMove(move)
    assert.equal(attrs.get('--ab-grip-x'), '24px')
    assert.equal(changes.length, 0)
    props[action](move)
    assert.equal(attrs.size, 0)
    click(1)
  }
  assert.deepEqual(changes, [true])
  props.onPointerDown(down)
  props.onPointerUp(down)
  click(1)
  click(0)
  assert.deepEqual(changes, [true, true, true])
})

test('异步按钮在首次渲染结束前也拒绝连续提交，异常结束后允许重试', async () => {
  const page = loadPanel(['Btn'])
  const { promise, reject } = Promise.withResolvers()
  let calls = 0
  const draw = () => page.render('Btn', { onClick: () => { if (++calls === 1) return promise } }, '添加').tree
  const first = draw()
  const pending = first.props.onClick()
  await first.props.onClick()
  assert.equal(calls, 1)
  assert.equal(draw().props['aria-busy'], true)
  reject(new Error('offline'))
  await assert.rejects(pending, /offline/)
  const next = draw()
  assert.equal(next.props['aria-busy'], undefined)
  await next.props.onClick()
  assert.equal(calls, 2)
})

test('当前标签停用时保留键盘入口，方向键跳过不可用标签', () => {
  const page = loadPanel(['Seg'])
  const selected = []
  const focused = []
  const tabs = findAll(page.render('Seg', {
    tabs: { label: '选项' }, value: 0,
    options: [0, 1, 2, 3].map(value => ({ value, label: String(value), disabled: value % 2 === 0 })),
    onChange: value => selected.push(value),
  }).tree, el => el.props?.role === 'tab')
  assert.deepEqual(tabs.map(tab => tab.props.tabIndex), [-1, 0, -1, -1])
  const children = tabs.map((_, index) => ({ focus: () => focused.push(index) }))
  const press = (i, key) => tabs[i].props.onKeyDown({ key, preventDefault() {}, currentTarget: { parentElement: { children } } })
  press(1, 'ArrowRight')
  press(3, 'Home')
  press(1, 'ArrowLeft')
  assert.deepEqual(selected, [3, 1, 3])
  assert.deepEqual(focused, selected)
})

test('插件入口的悬停和选中背景同宽，宽度不越过滚动区边界', () => {
  const { placeRowLight } = loadPanel(['placeRowLight']).panelTest
  const mark = { style: {}, dataset: {} }
  const list = {
    clientLeft: 0, clientTop: 0, scrollLeft: 0, scrollTop: 120, clientWidth: 258,
    querySelector: () => mark, getBoundingClientRect: () => ({ left: 295, top: 130 }),
  }
  const row = {
    closest: selector => selector === '.canvas-entries',
    getBoundingClientRect: () => ({ left: 305, top: 310, width: 240, height: 40 }),
  }
  for (const kind of ['ab-hover-track', 'v2-indicator']) {
    placeRowLight(list, row, kind)
    assert.equal(mark.style.transform, 'translate3d(2px,300px,0)')
    assert.equal(mark.style.width, '256px')
  }
  list.clientWidth = 250
  placeRowLight(list, row, 'v2-indicator')
  assert.equal(mark.style.width, '248px')
})

test('市场首次加载提供九个占位卡片，已有列表刷新时不再占位', () => {
  const page = loadPanel(['MarketStatus'])
  const draw = result => page.render('MarketStatus', { name: '插件', result, loading: true }).tree
  const skeleton = findAll(draw(null), n => n.props?.className === 'ab-market-skeleton')[0]
  assert.equal(skeleton.children.flat().length, 9)
  assert.equal(draw({ ok: true }), null)
})
