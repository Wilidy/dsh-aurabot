import test from 'node:test'
import assert from 'node:assert/strict'
import { find, findAll, loadPanel } from '../helpers/panel-render.js'

test('主题共享一对明暗按钮，切换配色沿用明暗，单色插件不显示切换', () => {
  const ui = loadPanel(['Appearance'])
  const saved = []
  const colors = '#121212 #333 #444 #fff #ddd #ccc #111 #eee #dae #333'
  const props = {
    appearance: { scheme: 'default', accent: 'ocean', mode: 'dark', fontSize: 16 },
    changeAppearance: next => saved.push({ ...next }),
    extraThemes: {
      'ext-red': { name: '春联', mode: 'dark', colors, alternate: { mode: 'light', colors } },
      'ext-only': { name: '单色', mode: 'light', colors },
    },
  }
  const draw = () => ui.render('Appearance', props).tree
  const button = (tree, name) => find(tree, node => node.type === 'button' && node.props?.['aria-label'] === name)
  const tiles = tree => findAll(tree, node => node.props?.['data-palette']).map(node => node.props['data-palette'])
  const before = draw()
  assert.deepEqual([...tiles(before)], ['ocean', 'mono', 'ink', 'coffee', 'ext-red', 'ext-only'])
  assert.equal(button(before, '深色').props['aria-checked'], true)
  assert.equal(findAll(before, n => n.props?.['aria-label'] === '浅色').length, 1)
  assert.equal(findAll(before, node => node.props?.className === 'window-mini').length, 6)
  const after = draw()
  assert.deepEqual(tiles(after), tiles(before))
  assert.equal(saved.length, 0)
  button(after, '哈基米').props.onClick()
  button(after, '浅色').props.onClick()
  button(after, '春联').props.onClick()
  button(after, '单色').props.onClick()
  const single = ui.render('Appearance', { ...props, appearance: saved.at(-1) }).tree
  assert.equal(button(single, '深色'), null)
  assert.deepEqual(saved, [
    { ...props.appearance, accent: 'ink' },
    { ...props.appearance, mode: 'light' },
    { ...props.appearance, scheme: 'ext-red', mode: 'dark' },
    { ...props.appearance, scheme: 'ext-only', mode: 'light' },
  ])
})

test('主题快照准备期间立即反选，过时的回调不能覆盖最后一次选择', async () => {
  const ui = loadPanel(['Appearance'])
  const saved = []
  const { tree } = ui.render('Appearance', {
    appearance: { scheme: 'default', mode: 'dark', accent: 'ocean' },
    changeAppearance: value => saved.push(value),
  })
  let update
  let skipped = false
  const root = {
    ownerDocument: {
      documentElement: { dataset: {} },
      defaultView: { CSS: { supports: () => true } },
      startViewTransition(fn) {
        update = fn
        return { ready: Promise.resolve(), finished: Promise.resolve(), skipTransition() { skipped = true } }
      },
    },
    style: { removeProperty() {} },
  }
  tree.props.ref.current.closest = () => root
  const click = name => find(tree, node => node.type === 'button' && node.props?.['aria-label'] === name).props.onClick()
  click('哈基米')
  click('哦鲸鲸')
  assert.equal(skipped, true)
  await update()
  assert.deepEqual(saved, [])
  assert.deepEqual(root.ownerDocument.documentElement.dataset, {})
})

test('切页只移动固定渐变和内容层，连续切换回收旧动画并保留新动画', async () => {
  const ui = loadPanel(['revealPage'])
  ui.env.CSS = { supports: () => true }
  const animations = []
  function animate(frames, timing) {
    const done = Promise.withResolvers()
    const record = { frames, timing, finished: done.promise, finish: done.resolve, cancel() { this.cancelled = true } }
    animations.push(record)
    return record
  }
  const mask = { animate, dataset: {}, classList: { contains: key => key === 'ab-reveal-mask' } }
  const content = { parentElement: mask, animate, querySelector: () => ({ isConnected: true }) }
  const stop = ui.panelTest.revealPage(content, false)
  ui.panelTest.revealPage(content, false)
  stop()
  assert.equal(animations.length, 4)
  assert.ok(animations.slice(0, 2).every(a => a.cancelled))
  assert.ok(animations.slice(2).every(a => !a.cancelled))
  assert.ok(animations.every(a => a.frames.every(frame => Object.keys(frame).join() === 'transform')))
  assert.equal(animations[2].timing, animations[3].timing)
  assert.ok('revealing' in mask.dataset)
  animations[2].finish()
  await Promise.resolve()
  assert.ok(animations.every(a => a.cancelled))
  assert.equal('revealing' in mask.dataset, false)
})

test('仅在遮挡相近时按目标卡片绘制底色，空页和加载状态不保留旧剪影', async () => {
  const { env, panelTest } = loadPanel(['rememberPageCoverage', 'retainPageSurfaces', 'releasePageSurfaces'])
  let layer = null, busy = false, rows
  env.getComputedStyle = () => ({ backgroundColor: 'rgb(32, 32, 32)', borderRadius: '16px' })
  env.document.createElement = () => ({
    style: {}, children: [], setAttribute() {},
    append(item) { this.children.push(item) },
    get childElementCount() { return this.children.length },
    remove() { layer = null },
  })
  const frame = {
    classList: { contains: key => key === 'ab-reveal-window' },
    getBoundingClientRect: () => ({ top: 50, left: 200, width: 800, height: 600, bottom: 650, right: 1000 }),
  }
  const card = top => ({
    textContent: '旧表单',
    getBoundingClientRect: () => ({ top, left: 240, width: 720, height: 300, right: 960, bottom: top + 300 }),
  })
  const content = {
    parentElement: { parentElement: frame, before(el) { layer = el } },
    querySelectorAll: () => rows,
    querySelector: () => busy,
    addEventListener() {},
    removeEventListener() {},
  }
  const switchTo = (from, to) => {
    rows = from
    panelTest.rememberPageCoverage(content)
    rows = to
    panelTest.retainPageSurfaces(content)
  }
  switchTo([card(50), card(350)], [card(50)])
  assert.equal(layer, null)
  switchTo([card(50)], [])
  assert.equal(layer, null)
  busy = true
  switchTo([card(50)], [card(100)])
  assert.equal(layer, null)
  busy = false
  switchTo([card(50)], [card(100), card(720)])
  assert.equal(layer.children.length, 1)
  assert.equal(layer.children[0].textContent, undefined)
  assert.equal(layer.children[0].style.top, '50px')
  assert.equal(layer.children[0].style.height, '300px')
  assert.equal(layer.children[0].style.backgroundColor, 'rgb(32, 32, 32)')
  panelTest.releasePageSurfaces(content, { finished: Promise.resolve() })
  switchTo([card(100)], [card(150)])
  await Promise.resolve()
  assert.equal(layer.children[0].style.top, '100px')
  panelTest.releasePageSurfaces(content, { finished: Promise.resolve() })
  await Promise.resolve()
  assert.equal(layer, null)
})

test('插件服务按分组去重计数，保留适配器和渲染器信息', () => {
  const { panelTest } = loadPanel(['capabilityGroups'])
  const groups = panelTest.capabilityGroups({
    tools: ['search', 'search'], services: ['a', 'b'], commands: ['help'],
    renderers: { components: ['image'] },
  })
  assert.deepEqual(Array.from(groups, group => group.title + group.names.length), ['工具1', '服务2', '指令1', 'XML 渲染器1'])
  assert.equal(panelTest.capabilityGroups({}).length, 0)
})
