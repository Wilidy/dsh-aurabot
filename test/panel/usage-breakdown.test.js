import test from 'node:test'
import assert from 'node:assert/strict'
import { loadPanel, find, findAll, text } from '../helpers/panel-render.js'

const plots = node => findAll(node, el => el.props?.['data-ui'] === 'breakdown')
const rows = node => findAll(node, el => el.props?.className === 'ab-plot-item')
const more = node => find(node, el => el.props?.className === 'ab-disclosure-toggle')
const button = (node, label) => find(node, el => el.type === 'button' && text(el) === label)

test('概览三份用量共用左图右表，更多按需挂载，展开与收起互不干扰', () => {
  const page = loadPanel(['UsageBreakdown'])
  let opened = ''
  const data = {
    totals: { promptTokens: 1200000, cachedTokens: 200000, completionTokens: 5, runs: 28 },
    hitRate: '16.7%',
    rows: Array.from({ length: 7 }, (_, n) => ({
      key: 'source-' + n, totalTokens: n ? n : 1199984, runs: n + 1, open: () => { opened = 'source-' + n },
    })),
    chatParts: { system: 800, persona: 200, speakers: 500, history: 500, tools: 20, output: 30, other: 0 },
  }
  const render = () => plots(page.render('UsageBreakdown', data).tree)
  const first = render()
  assert.deepEqual(first.map(el => el.props['aria-label']), ['Token 构成', '插件占比', '聊天用量明细'])
  for (const plot of first) {
    const body = find(plot, el => el.props.className === 'ab-plot-body')
    assert.equal(body.children[0].type, 'figure')
    const wedges = findAll(body.children[0], el => el.type === 'path')
    assert.ok(wedges.length > 1)
    for (const wedge of wedges) assert.match(wedge.props.d, /^M0 0 L.+ A92 92 0 [01] 1 .+ Z$/)
    assert.equal(body.children[1].props.className, 'ab-plot-list')
  }
  assert.deepEqual(first.map(el => rows(el).length), [3, 4, 4])
  assert.equal(more(first[0]), null)
  assert.equal(text(more(first[1])), '更多（3）')
  assert.equal(text(more(first[2])), '更多（2）')
  assert.match(rows(first[1])[0].props.title, /1,199,984 Token · >99.9%/)
  const large = rows(first[1])[0]
  const compact = find(large, el => el.props?.className === 'ab-count-short')
  assert.equal(text(compact), '1.2M')
  assert.equal(compact.props.title, '1,199,984')
  assert.equal(text(find(large, el => el.props?.className === 'ab-count-full')), '1,199,984')
  assert.equal(find(rows(first[0]).at(-1), el => el.props?.className === 'ab-count-short'), null)
  assert.match(rows(first[0]).at(-1).props.title, /<0.1%/)
  more(first[1]).props.onClick({ currentTarget: null })
  const expanded = render()
  assert.deepEqual(expanded.map(el => rows(el).length), [3, 7, 4])
  rows(expanded[1]).at(-1).props.onClick()
  assert.equal(opened, 'source-1')
  more(expanded[1]).props.onClick({ currentTarget: null })
  assert.deepEqual(render().map(el => rows(el).length), [3, 4, 4])
  button(render()[1], '调用').props.onClick()
  const byRuns = render()
  assert.match(rows(byRuns[1])[0].props.title, /source-6 · 7 次调用/)
  assert.equal(button(byRuns[1], '调用').props['aria-selected'], true)
  assert.equal(button(byRuns[0], '全部').props['aria-selected'], true)
  assert.equal(plots(page.render('UsageBreakdown', { ...data, chatParts: { output: 0 } }).tree).length, 2)
})

test('数字滚动的静态降级保留单位、精度、补零以及版本号的构建信息', () => {
  const page = loadPanel(['FlowNumber', 'VersionText'])
  for (const value of ['16.8K', '<0.1%', '0.00 MB', '—'])
    assert.equal(text(page.render('FlowNumber', { value }).tree), value)
  assert.equal(text(page.render('FlowNumber', { value: 8, minDigits: 2, group: false }).tree), '08')
  const value = 'v2.0.0-canvas.10+1a9ef5'
  assert.equal(text(page.render('VersionText', { value }).tree), value)
})
