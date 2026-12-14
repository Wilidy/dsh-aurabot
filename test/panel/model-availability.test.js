import test from 'node:test'
import assert from 'node:assert/strict'
import { find, text, loadPanel } from '../helpers/panel-render.js'

test('模型列表为空时提示登录，重新检测成功后无需刷新页面，不改写配置', async () => {
  const ui = loadPanel(['ModelAvailability'])
  const render = () => ui.render('ModelAvailability', {}).tree
  ui.setReply({ ok: true, list: [], issue: 'DeepSeek Harness 暂无可用模型，请先登录或在模型设置中配置服务。' })
  render()
  await new Promise((resolve) => setImmediate(resolve))
  const notice = render()
  assert.match(text(notice), /暂无可用模型.*已保存的模型设置会保留/)
  ui.setReply({ ok: true, list: [{ provider: 'a', model: 'b' }] })
  await find(notice, (n) => n.type === 'button' && text(n) === '重新检测').props.onClick()
  assert.deepEqual(ui.calls, [{ url: '/aurabot/api/models?refresh=1', method: 'GET', body: null }])
  assert.equal(render(), null)
})
