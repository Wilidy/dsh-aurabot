import { test } from 'node:test'
import assert from 'node:assert/strict'
import { setImmediate as flush } from 'node:timers/promises'
import { loadPanel } from '../helpers/panel-render.js'

for (const [name, key, delay] of [['Backup', 'localState', 1000], ['RemoteBackup', 'remoteState', 1500]]) {
  test(name + ' 慢请求不会被下一次轮询覆盖，完成后停止刷新', async () => {
    const { React, env } = loadPanel([name])
    const requests = [], effects = [], timers = new Map()
    const preview = {}
    let index
    const hooks = {
      ...React,
      useRef: value => React.useState(() => ({ current: value }))[0],
      useEffect(run, deps) {
        const i = index++, prev = effects[i]
        if (prev && deps && deps.length === prev.deps?.length && deps.every((v,k) => prev.deps[k] === v)) return
        prev?.dispose?.()
        effects[i] = { deps, dispose: run() }
      },
    }
    env.AbortController = AbortController
    env.setTimeout = (fn, ms) => { timers.set(fn, ms); return fn }
    env.clearTimeout = fn => timers.delete(fn)
    env.fetch = async (url, { signal }) => {
      const p = Promise.withResolvers()
      requests.push({ ...p, signal })
      return { json: () => p.promise }
    }
    const { panelTest } = env.loader.factory(() => hooks)
    const render = () => {
      React.reset()
      index = 0
      panelTest[name]({ st: {}, backupPreview: { current: preview }, preview, onMethod() {}, onReady() {} })
    }
    const reply = async state => {
      requests.shift().resolve(state)
      await flush()
      render()
    }
    const tick = ms => {
      assert.equal(timers.size, 1)
      const [fn, wait] = [...timers][0]
      assert.equal(wait, ms)
      timers.delete(fn)
      void fn()
      assert.equal(timers.size, 0)
      assert.equal(requests.length, 1)
    }
    const status = running => ({ ok: true, job: { running }, remote: {}, files: [], modules: [], git: {} })
    render()
    await reply(status(true))
    tick(delay)
    await reply({ ok: false, message: '读取超时' })
    tick(delay * 2)
    await reply(status(false))
    assert.equal(preview[key].job.running, false)
    assert.equal(timers.size, 0)
    for (const effect of effects) effect.dispose?.()
  })
}
