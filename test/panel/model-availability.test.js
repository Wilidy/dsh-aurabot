import test from 'node:test'
import assert from 'node:assert/strict'
import { find, text, loadPanel } from '../helpers/panel-render.js'

test('模型测速仅按按钮时发送草稿选项，单飞且不会把旧模型结果显示给新选择', async () => {
  const ui = loadPanel(['ModelLatency'])
  ui.env.AbortSignal = AbortSignal
  const response = Promise.withResolvers()
  const calls = []
  ui.env.fetch = (url, options) => {
    calls.push([url, options.method, JSON.parse(options.body)])
    return response.promise
  }
  const model = { provider: 'test', model: 'draft', reasoningEffort: 'high', key: 'never-send' }
  const draw = (choice = model) => ui.render('ModelLatency', { model: choice, disabled: false }).tree
  const button = tree => find(tree, node => node.type === 'button')
  const initial = draw()
  assert.equal(calls.length, 0)
  assert.match(text(initial), /API 访问延迟.*模型响应延迟/)
  const first = button(initial).props.onClick()
  await button(initial).props.onClick()
  assert.equal(button(draw()).props.disabled, true)
  assert.deepEqual(calls, [['/aurabot/api/model/ping', 'POST', { provider: 'test', model: 'draft', reasoningEffort: 'high' }]])
  response.resolve({ json: async () => ({ ok: true, apiMs: 23, firstTextMs: 45 }) })
  await first
  assert.doesNotMatch(text(draw({ ...model, model: 'other' })), /23 ms|45 ms/)
  assert.match(text(draw()), /23 ms.*45 ms/)
  assert.equal(calls.length, 1)
})

test('模型测速标明直达正文时的 API 上限，失败后不残留上次结果', async () => {
  const ui = loadPanel(['ModelLatency'])
  ui.env.AbortSignal = AbortSignal
  const draw = () => ui.render('ModelLatency', { model: {}, disabled: false }).tree
  const run = () => find(draw(), node => node.type === 'button').props.onClick()
  ui.setReply({ ok: true, apiMs: 14.5, firstTextMs: 14.5, apiUpperBound: true, provider: 'fake', model: 'host' })
  await run()
  assert.match(text(draw()), /≤ 14.5 ms.*默认模型.*fake.*host.*上限/)
  ui.setReply({ ok: false, message: '请求超时' })
  await run()
  assert.match(text(draw()), /请求超时/)
  assert.doesNotMatch(text(draw()), /14.5 ms/)
})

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
