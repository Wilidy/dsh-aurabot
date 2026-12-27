import test from 'node:test'
import assert from 'node:assert/strict'
import { find, findAll, loadPanel, text } from '../helpers/panel-render.js'

function table(schema, rows) {
  const panel = loadPanel(['SchemaField'])
  panel.env.structuredClone = structuredClone
  const field = { key: 'rules', type: 'array', role: 'table', ...schema }
  const render = () => panel.render('SchemaField', {
    field, value: rows, onChange: (next) => { rows = next },
  }).tree
  return {
    render,
    values: () => rows,
    button: (name) => find(render(), (node) =>
      node.type === 'button' && (node.props['aria-label'] === name || text(node) === name),
    ).props,
  }
}

test('对象表格只保留表级菜单，编辑和换序保留隐藏字段及多选值', () => {
  const item = { type: 'object', fields: [
    { key: 'bot', type: 'string', label: '在线机器人' },
    { key: 'files', type: 'array', label: 'Markdown 文件', role: 'select',
      item: { type: 'string', options: ['a.md', 'b.md'] } },
    { key: 'extra', type: 'string', hidden: true },
  ] }
  const t = table({ item }, [{ bot: 'A', files: ['a.md', 'b.md'], extra: 'keep' }, { bot: 'B' }])
  const tree = t.render()
  assert.equal(findAll(tree, (n) => n.props?.['aria-haspopup'] === 'menu').length, 1)
  assert.equal(findAll(tree, (n) => n.type === 'th').length, 3)
  assert.equal(t.button('上移第 1 行').disabled, true)
  assert.equal(t.button('下移第 2 行').disabled, true)
  find(tree, (n) => n.type === 'input').props.onChange({ target: { value: 'C' } })
  t.button('下移第 1 行').onClick()
  assert.equal(t.values()[1].bot, 'C')
  assert.equal(t.values()[1].extra, 'keep')
  assert.equal(t.values()[1].files.join(','), 'a.md,b.md')
  t.button('删除第 1 行').onClick()
  assert.equal(t.values().length, 1)
  assert.equal(t.values()[0].bot, 'C')
})

test('基础类型表格可以从空表添加，遵守数组长度限制', () => {
  const item = { type: 'string', default: 'new' }
  const t = table({ item, max: 2 }, [])
  t.button('添加行').onClick()
  assert.equal(t.values()[0], 'new')
  t.button('添加行').onClick()
  assert.equal(t.button('添加行').disabled, true)
  const limited = table({ item, min: 1 }, ['one'])
  assert.equal(limited.button('删除第 1 行').disabled, true)
})

test('多行字符串默认最多八行，插件指定的行数优先', () => {
  const panel = loadPanel(['ScalarInput'])
  for (const [rows, min, max] of [[undefined, 3, 8], [[2, 4], 2, 4]]) {
    const { tree } = panel.render('ScalarInput', {
      field: { key: 'note', type: 'string', role: 'textarea', rows },
      value: '长文本\n'.repeat(60), onChange() {},
    })
    const input = find(tree, n => n.type === 'textarea')
    assert.equal(input.props.rows, min)
    assert.equal(input.props.style.maxHeight, 'calc(' + max * 1.5 + 'em + 14px)')
    assert.equal(input.props.style.overflowY, 'auto')
  }
})
