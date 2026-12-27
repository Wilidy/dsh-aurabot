import test from 'node:test'
import assert from 'node:assert/strict'
import { loadPanel, find, findAll, text } from '../helpers/panel-render.js'

const plots = node => findAll(node, el => el.props?.['data-ui'] === 'breakdown')
const rows = node => findAll(node, el => el.props?.className === 'ab-plot-item')
const more = node => find(node, el => el.props?.className === 'ab-disclosure ab-plot-more')?.children[0] ?? null
const groups = node => findAll(node, el => el.props.className === 'ab-plot-group')
const toggle = group => find(group, el => el.props.className === 'ab-disclosure-toggle').props.onClick({ currentTarget: null })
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
  assert.match(rows(first[1])[0].props['data-hint'], /1,199,984 Token · >99.9%/)
  const large = rows(first[1])[0]
  assert.equal(text(find(large, el => el.type === 'b')), '1.2M')
  assert.equal(text(find(rows(first[0]).at(-1), el => el.type === 'b')), '5')
  const total = find(first[1], el => el.type === 'figcaption')
  assert.match(text(total), /1\.2M Token/)
  assert.equal(find(total, el => el.type === 'b').props['data-hint'], '1,200,005')
  assert.match(rows(first[0]).at(-1).props['data-hint'], /<0.1%/)
  more(first[1]).props.onClick({ currentTarget: null })
  const expanded = render()
  assert.deepEqual(expanded.map(el => rows(el).length), [3, 7, 4])
  toggle(groups(expanded[1]).at(-1))
  assert.equal(opened, '')
  button(render()[1], '打开插件配置').props.onClick()
  assert.equal(opened, 'source-1')
  more(expanded[1]).props.onClick({ currentTarget: null })
  assert.deepEqual(render().map(el => rows(el).length), [3, 4, 4])
  button(render()[1], '调用').props.onClick()
  const byRuns = render()
  assert.match(rows(byRuns[1])[0].props['data-hint'], /source-6 · 7 次调用/)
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

test('插件行按需展开，切换会话、模型、任务与构成，旧记录不伪造联系人', () => {
  const page = loadPanel(['UsageBreakdown'])
  const entries = [{ key: 'a', totalTokens: 1200, runs: 2 }, { key: '', totalTokens: 50, runs: 1 }]
  const data = {
    totals: { promptTokens: 1250, runs: 3 }, hitRate: '—',
    rows: [{ key: '主动私聊', moduleId: 'purpose', totalTokens: 1250, runs: 3, details: {
      rooms: [{ ...entries[0], kind: 'private', id: '999', name: '小鱼', platform: 'qq', botId: 'demo' }, entries[1]],
      models: [{ key: 'local / ds', totalTokens: 1250, runs: 3 }],
      tasks: [{ key: '私聊决策', totalTokens: 1250, runs: 3 }],
      parts: { definitions: 100, results: 950, persona: 200 },
    } }],
  }
  const render = () => plots(page.render('UsageBreakdown', data).tree)[1]
  assert.doesNotMatch(text(render()), /小鱼/)
  toggle(groups(render())[0])
  assert.match(text(render()), /私聊 · 小鱼999 · qq · demo1.2K Token/)
  assert.match(text(render()), /未记录对象/)
  button(render(), '模型').props.onClick()
  assert.match(text(render()), /local \/ ds/)
  button(render(), '任务').props.onClick()
  assert.match(text(render()), /私聊决策/)
  button(render(), '构成').props.onClick()
  assert.match(text(render()), /工具结果950 Token.*人设提示词200 Token.*工具定义100 Token/)
  toggle(groups(render())[0])
  assert.doesNotMatch(text(render()), /工具结果/)
})

test('聊天构成按分项展开会话，只展示该项非零的会话，百分比以该项为分母', () => {
  const page = loadPanel(['UsageBreakdown'])
  const rooms = [30, 70, 0].map((persona, i) => ({
    key: 'group:' + i, id: String(i), kind: 'group', totalTokens: 200, runs: 1,
    parts: { persona, output: 200 - persona },
  }))
  const parts = { persona: 100, output: 500 }
  const data = {
    totals: { promptTokens: 100, completionTokens: 500, runs: 3 }, hitRate: '—', chatParts: parts,
    rows: [{ key: '聊天', moduleId: 'chat', totalTokens: 600, runs: 3,
      details: { rooms, tasks: [], models: [], parts } }],
  }
  const render = () => plots(page.render('UsageBreakdown', data).tree)[2]
  toggle(groups(render())[1])
  const table = find(render(), el => el.type === 'ol')
  assert.match(text(table), /群聊 · 170 Token70%群聊 · 030 Token30%/)
  assert.doesNotMatch(text(table), /群聊 · 2/)
})
