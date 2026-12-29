import test from 'node:test'
import assert from 'node:assert/strict'
import { setImmediate as flush } from 'node:timers/promises'
import { loadPanel, text, find } from '../helpers/panel-render.js'

function welcome(replies, props = {}) {
  const page = loadPanel(['WelcomeMigration'])
  const calls = []
  let advanced = 0
  page.env.AbortController = AbortController
  page.env.fetch = async (path, init) => {
    calls.push([path, init.method || 'GET', init.body && JSON.parse(init.body)])
    return { json: async () => replies[path] }
  }
  const render = () => page.render('WelcomeMigration', {
    visible: true, connecting: true, next: () => { advanced++ }, ...props,
  }).tree
  return { render, calls, advanced: () => advanced }
}

const detection = '/aurabot/api/panel/v1/detected'
const preview = '/aurabot/api/panel/v1/preview'

test('系统选择可以取消，手动路径保存失败后允许重试', async () => {
  const page = loadPanel(['WelcomeStorage'])
  let advanced = 0
  const render = () => page.render('WelcomeStorage', {
    setup: { directory: '/srv/default', folder: 'dive', sep: '/' }, next: () => advanced++,
  }).tree
  const click = label => find(render(), el => el.type === 'button' && text(el) === label).props.onClick()
  page.setReply({ ok: true, cancelled: true })
  await click('选择文件夹')
  assert.ok(text(render()).includes('/srv/default/dive'))
  page.setReply({ ok: true, path: '/mnt/磁盘/' })
  await click('选择文件夹')
  assert.ok(text(render()).includes('/mnt/磁盘/dive'))
  await click('我无法选择文件夹')
  find(render(), el => el.type === 'input').props.onChange({ target: { value: '/srv/手动' } })
  page.setReply({ ok: false, message: '无法写入' })
  await click('确认并继续')
  assert.equal(page.calls[0].body.directory, '/srv/手动')
  assert.match(text(render()), /无法写入/)
  assert.equal(advanced, 0)
  page.setReply({ ok: true })
  await click('确认并继续')
  assert.equal(advanced, 1)
})

test('直接接入首个机器人时也检查 V1，排除沙盒和未配置的适配器，不重复弹窗', () => {
  const { checkV1BeforeConnection: check } = loadPanel(['checkV1BeforeConnection']).panelTest
  assert.equal(check([], false), true)
  assert.equal(check([{ instanceId: 'adapter-sandbox' }, { instanceId: 'adapter-onebot', configured: false }], false), true)
  assert.equal(check([{ instanceId: 'adapter-onebot', configured: true }], false), false)
  assert.equal(check([], true), false)
})

test('检测到 V1 后等待确认，稍后处理可继续接入，不自动写入', async () => {
  const page = welcome({
    [detection]: { ok: true, detected: true },
    [preview]: { ok: true, detected: true, count: 1, bytes: 48, memories: [], bots: [],
      cards: [{ id: 'old', name: '原人格' }], scripts: [], additions: [], services: [], works: {} },
  })
  page.render()
  await flush()
  const tree = page.render()
  assert.match(text(tree), /检测到 V1 数据，是否导入/)
  assert.match(text(tree), /保留并迁移数据/)
  assert.equal(page.advanced(), 0)
  find(tree, el => el.type === 'button' && text(el) === '稍后处理').props.onClick()
  assert.equal(page.advanced(), 1)
  assert.ok(page.calls.every(([, method]) => method === 'GET'))
})

test('确认所选项目后立即进入引导，不默认执行本地脚本', async () => {
  const started = []
  const page = welcome({
    [detection]: { ok: true, detected: true },
    [preview]: { ok: true, detected: true, count: 2, bytes: 83, memories: [],
      bots: [{ id: 'adapter-onebot', label: '待接入' }], stickers: 1,
      cards: [], scripts: [{ slot: 'demo', file: 'demo.js' }], additions: [], services: [], works: {} },
    '/aurabot/api/panel/v1/import': { ok: true, jobId: 'job' },
  }, { connecting: false, onStarted: id => started.push(id) })
  page.render()
  await flush()
  const initial = page.render()
  assert.match(text(initial), /本地表情包/)
  find(initial, el => el.type === 'button' && text(el).includes('保留并迁移数据')).props.onClick()
  const button = find(page.render(), el => el.type === 'button' && text(el).includes('确认导入并继续'))
  assert.ok(!button.props.disabled)
  await button.props.onClick()
  await flush()
  const body = page.calls.find(([,method]) => method === 'POST')[2]
  assert.deepEqual(body.include, ['stickers'])
  assert.equal(body.background, true)
  assert.equal(body.botId, 'adapter-onebot')
  assert.deepEqual(started, ['job'])
  assert.equal(page.advanced(), 1)
})

test('导入失败展示单独对话框，列出未完成的内容', async () => {
  const page = loadPanel(['V1ImportProgress'])
  page.env.AbortController = AbortController
  page.env.fetch = async () => ({ json: async () => ({
    ok: true, job: { id: 'job', running: false, summary: '已导入人格卡', issues: ['群印象未导入'] },
  }) })
  let done = 0
  const render = () => page.render('V1ImportProgress', {
    id: 'job', refresh: async () => {}, done: () => { done++ },
  }).tree
  assert.equal(render(), null)
  await flush()
  const tree = render()
  assert.match(text(tree), /V1 导入有未完成的项目.*已导入人格卡.*群印象未导入/s)
  find(tree, el => el.type === 'button' && text(el) === '知道了').props.onClick()
  assert.equal(done, 1)
})

test('未发现 V1 时直接继续，不请求完整清单', async () => {
  const page = welcome({ [detection]: { ok: true, detected: false } })
  page.render()
  await flush()
  assert.equal(page.render(), null)
  assert.equal(page.advanced(), 1)
  assert.ok(page.calls.every(([path]) => path === detection))
})

for (const route of [detection, preview]) {
  test(route + ' 异常时显示重试，不再当作没有旧数据', async () => {
    const page = welcome({
      [detection]: { ok: true, detected: true },
      [route]: { ok: false, message: '读取失败' },
    })
    page.render()
    await flush()
    const tree = page.render()
    assert.match(text(tree), /读取失败/)
    assert.match(text(tree), /重新检测/)
    assert.equal(page.advanced(), 0)
  })
}
