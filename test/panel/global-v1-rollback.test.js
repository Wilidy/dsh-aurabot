import test from 'node:test'
import assert from 'node:assert/strict'
import { find, text, loadPanel } from '../helpers/panel-render.js'

test('备份页回退需确认，取消不提交，不调用数据重置或迁移接口', async () => {
  const ui = loadPanel(['MaintenanceActions'])
  ui.env.AbortController = AbortController
  const render = () => ui.render('MaintenanceActions', { toast() {} }).tree
  const btn = (tree, label) => find(tree, n => n.type === 'button' && text(n) === label)
  const submitted = () => ui.calls.filter(call => call.method === 'POST')
  await btn(render(), '回退到 V1 版本').props.onClick()
  let tree = render()
  assert.ok(btn(tree, '确认回退').props.disabled)
  await btn(tree, '取消').props.onClick()
  assert.deepEqual(submitted(), [])
  await btn(render(), '回退到 V1 版本').props.onClick()
  tree = render()
  find(tree, n => n.type === 'input' && n.props.type === 'checkbox').props.onChange({ target: { checked: true } })
  tree = render()
  assert.equal(btn(tree, '确认回退').props.disabled, false)
  ui.setReply({ ok: true, rollback: { busy: true, phase: 'download', received: 20, total: 100 } })
  await btn(tree, '确认回退').props.onClick()
  assert.deepEqual(submitted(), [{
    url: '/aurabot/api/panel/v1/rollback',
    method: 'POST',
    body: { confirm: true, verify: 'rollback' },
  }])
  tree = render()
  assert.equal(find(tree, n => n.props?.role === 'progressbar').props['aria-valuenow'], 20)
  assert.ok(btn(tree, '重置全部数据').props.disabled)
  assert.equal(btn(tree, '确认回退'), null)
})
