import test from 'node:test'
import assert from 'node:assert/strict'
import { createPluginContext } from '../../src/core/module/context/plugin-context.ts'
import { ServiceRegistry } from '../../src/core/service/registry.ts'
import { createLlmFacade } from '../../src/core/llm/facade.ts'

test('模型请求同时响应调用实例与单次请求的中止，旧请求不阻塞卸载', async t => {
  const calls = []
  const ask = options => {
    calls.push(options)
    return new Promise(() => {})
  }
  const services = new ServiceRegistry()
  services.provide('llm', createLlmFacade({ ask }))
  const start = async () => {
    const lifetime = new AbortController()
    const ctx = await createPluginContext({
      id: 'reader', instanceId: 'reader@a', signal: lifetime.signal,
      ask, settings: () => ({}), log: {}, on: () => () => {},
      onDispose: fn => t.after(fn),
    }, { services })
    return { ctx, lifetime }
  }
  const { ctx, lifetime } = await start()
  const once = new AbortController()
  const options = { text: 'one', signal: once.signal }
  const single = ctx.llm.generate(options)
  const pending = [
    ctx.ask('hello'),
    ctx.ask({ text: 'two' }),
    ctx.llm.generate({ text: 'three' }),
    ctx.services.require('llm').generate({ text: 'four' }),
    ctx.get('llm').rewrite('five'),
    ctx.llm.polish('six'),
    ctx.llm.summarize('seven', { maxLength: 1 }),
  ]
  assert.equal(calls[1].text, 'hello')
  assert.equal(calls.length, 8)
  assert.notEqual(calls[0].signal, once.signal)
  assert.equal(options.signal, once.signal)
  once.abort()
  await assert.rejects(single, { name: 'AbortError' })
  assert.ok(calls.slice(1).every(row => !row.signal.aborted))
  lifetime.abort()
  await Promise.all(pending.map(task => assert.rejects(task, { name: 'AbortError' })))
  assert.ok(calls.every(row => row.signal.aborted))
  const next = await start()
  const fresh = next.ctx.ask('new')
  assert.equal(calls.at(-1).signal.aborted, false)
  next.lifetime.abort()
  await assert.rejects(fresh, { name: 'AbortError' })
})
