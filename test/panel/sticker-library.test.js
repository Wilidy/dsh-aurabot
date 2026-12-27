import assert from 'node:assert/strict'
import test from 'node:test'
import { setImmediate as flush } from 'node:timers/promises'
import { loadPanel } from '../helpers/panel-render.js'

function library() {
  const { React, env } = loadPanel(['useLibrary'])
  const timers = new Set()
  env.setTimeout = callback => { timers.add(callback); return callback }
  env.clearTimeout = callback => timers.delete(callback)
  const effects = []
  let index = 0
  const hooks = {
    ...React,
    useRef: initial => React.useState(() => ({ current: initial }))[0],
    useEffect(run, deps) {
      const i = index++
      const prev = effects[i]
      if (prev && deps.every((value, k) => prev.deps[k] === value)) return
      prev?.dispose?.()
      effects[i] = { deps, dispose: run() }
    },
  }
  const { panelTest } = env.loader.factory(() => hooks)
  const scope = 'platform=qq&botId=adapter-onebot&selfId=123'
  const notices = []
  const render = (active = true) => {
    React.reset()
    index = 0
    return panelTest.useLibrary(scope, active, message => notices.push(message), false)
  }
  const tick = async () => {
    const [poll] = timers
    assert.ok(poll)
    timers.delete(poll)
    await poll()
  }
  const respond = fn => {
    env.fetch = async url => {
      assert.ok(url.endsWith(scope))
      const data = await fn(url.split('?')[0])
      return { json: async () => data }
    }
  }
  return { render, timers, tick, respond, notices }
}

test('从接入引导进入账号表情库，新增时自动显示，导入完成后停止轮询，切回页面重新读取', async () => {
  const page = library()
  let batch = { id: 'new', running: true, added: 0 }
  let items = []
  page.respond(path => path.endsWith('/stickers') ? { ok: true, total: items.length, items, batch } : batch)
  page.render()
  await flush()
  assert.equal(page.render().importing, true)
  batch = { ...batch, added: 1 }
  items = [{ md5: 'a' }]
  await page.tick()
  assert.equal(page.render().stickerTotal, 1)
  batch = { ...batch, added: 2, running: false, message: '导入成功' }
  items = [...items, { md5: 'b' }]
  await page.tick()
  assert.equal(page.render().items.length, 2)
  assert.equal(page.timers.size, 0)
  assert.deepEqual(page.notices, ['导入成功'])
  page.render(false)
  items = [...items, { md5: 'c' }]
  page.render()
  await flush()
  assert.equal(page.render().stickerTotal, 3)
})

test('导入后较早发出的空列表晚到，不会覆盖已加载的表情', async () => {
  const page = library()
  const first = Promise.withResolvers()
  page.respond(() => first.promise)
  const view = page.render()
  page.respond(() => ({ ok: true, total: 1, items: [{ md5: 'a' }] }))
  await view.load()
  first.resolve({ ok: true, total: 0, items: [] })
  await flush()
  assert.equal(page.render().stickerTotal, 1)
})
