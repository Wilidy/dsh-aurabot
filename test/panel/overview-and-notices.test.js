import { test } from 'node:test'
import { readFileSync } from 'node:fs'
import { find, loadPanel, text } from '../helpers/panel-render.js'
import assert from 'node:assert/strict'
import { serviceNotice } from '../../client/core/ui/service-notice.ts'
import { activityScale, activityWindow } from '../../client/tabs/overview/activity-scale.ts'

test('概览无消息时提供接入入口，单小时数据绘图位置有效', () => {
  let added = 0
  const show = hours => loadPanel(['Activity']).render('Activity', { stats: { activity: { hours } }, addBot() { added++ } }).tree
  const empty = show([{ at: 0, sent: 0, received: 0, dau: 0 }])
  assert.equal(find(empty, node => node.type === 'figure'), null)
  find(empty, node => node.type === 'button' && text(node) === '点击接入机器人').props.onClick()
  assert.equal(added, 1)
  const chart = show([{ at: 0, sent: 0, received: 2, dau: 1 }])
  assert.equal(find(chart, node => node.props.role === 'slider').props['aria-valuemax'], 1)
  assert.equal(find(chart, node => node.type === 'i' && node.props.style?.left).props.style.left, '50%')
})

test('近 24 小时图表的蒙版位于图例和读数下方，悬停与键盘仍可定位小时', () => {
  const css = readFileSync(new URL('../../client/tabs/overview/companion.css', import.meta.url), 'utf8')
  assert.match(css, /\.ab-activity\s*\{[^}]*isolation: isolate/)
  assert.match(css, /\.ab-activity::before\s*\{[^}]*z-index: -1[^}]*pointer-events: none[^}]*var\(--surface\)/)
  const { render } = loadPanel(['Activity'])
  const hours = [1, 2, 3].map(n => ({ at: n * 3600000, received: n, sent: n * 2, dau: n }))
  const graph = () => find(render('Activity', { stats: { activity: { hours } } }).tree, n => n.props.role === 'slider')
  const currentTarget = {
    style: { setProperty() {}, removeProperty() {} },
    getBoundingClientRect: () => ({ left: 10, width: 300 }),
  }
  graph().props.onPointerMove({ clientX: 160, currentTarget })
  assert.match(text(find(graph(), n => n.type === 'output')), /收到 2.*发出 4.*DAU 2/)
  graph().props.onKeyDown({ key: 'ArrowLeft', currentTarget, preventDefault() {} })
  assert.equal(graph().props['aria-valuenow'], 1)
  graph().props.onPointerLeave({ currentTarget })
  assert.equal(find(graph(), n => n.type === 'output'), null)
})

test('权限矩阵只在双击、长按或键盘激活时修改，滚动与只读状态不误触', () => {
  const ui = loadPanel(['PermissionMatrix'])
  const win = ui.env.window
  let fire, scroll, saved
  win.addEventListener = (name, fn) => { if (name === 'scroll') scroll = fn }
  win.setTimeout = fn => { fire = fn; return 1 }
  win.clearTimeout = () => { fire = undefined }
  const cell = editable => find(ui.render('PermissionMatrix', { editable, value: saved, onChange: value => { saved = value } }).tree,
    n => n.type === 'button' && n.props['aria-label'] === '0 级 · 模型聊天').props
  assert.equal(cell(false).disabled, true)
  const off = cell(true)
  assert.equal(off.disabled, false)
  off.onClick({ detail: 1 })
  assert.equal(saved, undefined)
  off.onDoubleClick()
  assert.deepEqual([...saved.level0], ['chat'])
  const on = cell(true)
  const down = () => on.onPointerDown({ isPrimary: true, button: 0, clientX: 0, clientY: 0 })
  down()
  scroll()
  assert.equal(fire, undefined)
  down()
  on.onPointerMove({ clientX: 0, clientY: 20 })
  assert.equal(fire, undefined)
  down()
  fire()
  assert.deepEqual([...saved.level0], [])
  cell(true).onClick({ detail: 0 })
  assert.deepEqual([...saved.level0], ['chat'])
})

test('概览仅略去开头的空时段，单小时居中并保留中间空档', () => {
  const empty = { received: 0, sent: 0, dau: null }
  const event = { received: 2, sent: 0, dau: 1 }
  assert.deepEqual(activityWindow(Array(24).fill(empty)).samples, [])
  const one = activityWindow([empty, event])
  assert.deepEqual(one.labels, [0])
  assert.equal(one.x(0), 300)
  const several = activityWindow([empty, event, empty, event, empty])
  assert.deepEqual(several.samples, [event, empty, event, empty])
  assert.deepEqual(several.labels, [0, 1, 2, 3])
  assert.equal(several.x(3), 600)
  assert.deepEqual(activityWindow(Array(24).fill(event)).labels, [0, 6, 12, 17, 23])
})

test('服务调用成功不驻留提示，待检测与失败状态保留，启动错误不重复', () => {
  const notice = serviceState => serviceNotice({ serviceState, running: true })
  assert.equal(notice('ready'), null)
  assert.equal(notice('untested').tone, 'warn')
  assert.equal(notice('configured').tone, 'warn')
  assert.match(notice('testing').text, /正在检测/)
  assert.equal(serviceNotice({ serviceState: 'failed', running: false }), null)
  assert.equal(serviceNotice({ serviceState: 'failed', running: true, serviceError: '超时' }).text, '服务检测失败。超时')
})

test('消息纵轴随实际范围变化，忽略缺测值并使用整数刻度', () => {
  assert.deepEqual(activityScale([0, 1, null]), { min: 0, max: 1, ticks: 1, step: 1 })
  assert.deepEqual(activityScale([0, 0]), activityScale([]))
  assert.equal(activityScale([98, 99, 100]).min, 98)
  for (const values of [[0], [8], [3, 6, 12], [1024, 1431], [100001, 100003]]) {
    const { min, max, step, ticks } = activityScale(values)
    assert.ok(min <= Math.min(...values) && max >= Math.max(...values))
    assert.ok(Number.isInteger(step) && step > 0 && max - min === step * ticks)
    assert.ok(ticks >= 1 && ticks <= 6)
  }
})
