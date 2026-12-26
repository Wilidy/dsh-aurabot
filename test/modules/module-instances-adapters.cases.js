import { registerConnectionRoutes } from '../../packages/app/panel/platform/connect.ts'
import { qqScanSessions } from '../../packages/adapters/qq/qq-official/src/qr.ts'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { Schema } from '../../src/core/config/shape/schema.ts'

export function registerAdaptersTests({ fixture, state, multiModuleSource }) {
  test('内置适配器与独立包共用异步启动、实例配置及卸载', async (t) => {
    const stopped = []
    const plugin = {
      id: 'transport',
      name: 'Transport',
      kind: 'adapter',
      reusable: true,
      settings: [{ key: 'token', type: 'password' }],
      async apply(ctx, config) {
        await Promise.resolve()
        assert.equal(config.token, ctx.instanceId === 'transport' ? 'main-fixture' : undefined)
        return { tag: config.tag, dispose: () => stopped.push(ctx.instanceId) }
      },
    }
    const f = fixture(
      t,
      {
        transport: {
          tag: 'main',
          token: 'main-fixture',
          instances: [{ id: 'other', config: { tag: 'other' } }],
        },
      },
      [plugin],
    )
    await f.modules.boot()
    assert.equal(f.modules.use('transport').tag, 'main')
    assert.deepEqual(f.modules.instances('transport'), ['other'])
    const cfg = f.config()
    cfg.owners = [
      { platform: 'sample', botId: 'transport', userId: 'one' },
      { platform: 'sample', botId: 'transport@other', userId: 'two' },
    ]
    const routes = new Map()
    let applied
    registerConnectionRoutes({
      http: { route: (path, fn) => routes.set(path, fn), readBody: (req) => req.body },
      mods: f.modules,
      adapterRegistry: { connections: () => [] },
      getConfig: f.config,
      setConfig: (next) => {
        const before = cfg.ext
        Object.assign(cfg, next)
        applied = f.modules.reloadOnConfigChange(before, next.ext)
      },
    })
    const remove = (instance) =>
      routes.get('/panel/connect/remove')({ method: 'POST', body: { instance } })
    assert.equal((await remove('transport')).ok, true)
    await applied
    assert.deepEqual(
      cfg.owners.map((row) => row.userId),
      ['two'],
    )
    assert.equal(cfg.ext.transport.token, undefined)
    assert.deepEqual(stopped, ['transport'])
    assert.deepEqual(f.modules.instances('transport'), ['other'])
    assert.equal((await remove('transport@other')).ok, true)
    await applied
    assert.equal(cfg.ext.transport, undefined)
    assert.equal(cfg.modules.transport, undefined)
    assert.deepEqual(cfg.owners, [])
    assert.deepEqual(stopped.sort(), ['transport', 'transport@other'])
  })

  test('添加机器人不写人格绑定，私聊验证后再绑定主人，相同请求与删除均按实例隔离', async (t) => {
    const { listPersonas, savePersona } = await import('../../src/persona/personas.ts')
    const { normalize } = await import('../../src/core/config/index.ts')
    const { boundPersona } = await import('../../src/persona/bindings.ts')
    const plugin = {
      id: 'transport',
      name: 'transport',
      kind: 'adapter',
      reusable: true,
      platforms: ['sample'],
      config: Schema.object({ token: Schema.string().role('secret').required() }),
      apply() {},
    }
    const wildcard = { ...plugin, id: 'multi-protocol', platforms: ['*', 'another'] }
    const f = fixture(t, {}, [plugin, wildcard])
    savePersona('second', { name: '第二人格', body: '独立的测试人格。' })
    const cards = listPersonas()
    assert.ok(cards.length >= 2)
    let cfg = normalize({ enabled: false })
    let writes = 0
    const routes = new Map()
    registerConnectionRoutes({
      http: { route: (path, fn) => routes.set(path, fn), readBody: (req) => req.body },
      mods: f.modules,
      adapterRegistry: { connections: () => [] },
      getConfig: () => cfg,
      setConfig: (next) => {
        cfg = next
        writes++
      },
    })
    const create = (opts) =>
      routes.get('/panel/connect')({
        method: 'POST',
        body: {
          newAccount: true,
          adapterId: 'transport',
          platform: 'sample',
          requestId: '1'.repeat(32),
          settings: { token: 'first' },
          ...opts,
        },
      })
    for (const bad of [
      { setupModel: { provider: 'local', model: 'sample' } },
      { setupModel: { provider: 'broken', model: '' } },
      { adapterId: 'multi-protocol', platform: 'undeclared' },
      { adapterId: 'multi-protocol', platform: 'sample' },
      { platform: 'another' },
      { ownerIds: ['unverified'] },
      { persona: cards[0].id },
      { persona: 'unknown-card' },
      { settings: { token: '' } },
    ]) {
      assert.equal((await create(bad)).ok, false)
      assert.equal(writes, 0)
    }
    const main = await create({})
    assert.deepEqual(cfg.inboundAccess.privateUsers, [])
    assert.equal(cfg.chatModels.pendingBots, undefined)
    assert.notEqual(cfg.model.model, 'sample')
    assert.match(main.instance, /^transport@[0-9a-f-]{36}$/)
    assert.equal(writes, 1)
    assert.deepEqual(cfg.owners, [])
    assert.equal((await create({})).instance, main.instance)
    assert.equal(writes, 1)
    const second = await create({
      requestId: '2'.repeat(32),
      settings: { token: 'second' },
    })
    assert.notEqual(second.instance, main.instance)
    assert.equal(writes, 2)
    assert.equal(cfg.ext.transport.instances[0].config.token, 'first')
    assert.equal(cfg.ext.transport.instances[1].config.token, 'second')
    const role = (botId) => boundPersona(cfg, { platform: 'sample', botId, type: 'private', id: 'a' })
    assert.equal(role(main.instance), cfg.persona.current)
    assert.equal(role(second.instance), cfg.persona.current)
    assert.deepEqual(cfg.owners, [])
    await routes.get('/panel/connect/remove')({ method: 'POST', body: { instance: main.instance } })
    assert.equal(cfg.persona.bindings, undefined)
    assert.deepEqual(cfg.owners, [])
    assert.deepEqual(cfg.inboundAccess.privateUsers, [])
    assert.equal((await create({ adapterId: 'multi-protocol', platform: 'another' })).ok, true)
  })

  test('B站配置与实例登录文件迁移到共享账号目录，重启沿用且备份排除登录态', async (t) => {
    const { normalize, loadConfig, commitConfig } = await import('../../src/core/config/index.ts')
    const { prepareStorage } = await import('../../src/core/store/layout.ts')
    const { migrateBilibiliSessions, accountSessionFile } = await import(
      '../../packages/app/panel/platform/bilibili-session.ts'
    )
    const { accountFile, readSession } = await import('../../packages/modules/bilibili/session.ts')
    const { skipped } = await import('../../packages/app/backup/backup.ts')
    fixture(t)
    prepareStorage()
    const id = 'adapter-bilibili'
    const { writeSession } = await import('../../packages/modules/bilibili/session.ts')
    writeSession(accountSessionFile('existing', '43'), 'saved-cookie')
    const old = commitConfig(
      normalize({
        ext: {
          [id]: {
            selfId: '21',
            cookie: 'base-secret',
            instances: [
              { id: 'second', config: { selfId: '42', cookie: 'other-secret' } },
              { id: 'existing', config: { selfId: '43' } },
            ],
          },
        },
      }),
    )
    const next = migrateBilibiliSessions(old)
    commitConfig(next, old)
    const restored = loadConfig()
    assert.equal(migrateBilibiliSessions(restored), restored)
    assert.doesNotMatch(JSON.stringify(restored.ext[id]), /cookie|secret/)
    assert.equal(readSession(accountFile('21')), 'base-secret')
    assert.equal(readSession(accountFile('42')), 'other-secret')
    assert.equal(readSession(accountFile('43')), 'saved-cookie')
    assert.equal(readSession(accountSessionFile('existing', '43')), undefined)
    assert.equal(readSession(accountSessionFile('second', '21')), undefined)
    assert.ok(
      skipped(
        'modules-data/@aurabot-plugin/adapter-bilibili/instances/second/adapter/adapter-bilibili/42.json',
      ),
    )
    assert.ok(skipped('data/plugins/@aurabot-plugin/bilibili/accounts/42.json'))
    assert.ok(!skipped('modules-data/@aurabot-plugin/adapter-bilibili/settings.json'))
  })

  test('B站扫码从面板建号，凭据留在服务端并绑定到对应实例', async (t) => {
    const { normalize } = await import('../../src/core/config/index.ts')
    const { config } = await import('../../packages/adapters/bilibili/src/plugin.ts')
    const id = 'adapter-bilibili'
    const f = fixture(t, {}, [
      { id, config, platforms: ['bilibili'], kind: 'adapter', reusable: true, apply() {} },
    ])
    let cfg = normalize({ enabled: true })
    f.setConfig(cfg)
    await f.modules.boot()
    let authorize
    const biliScans = qqScanSessions((callbacks) => {
      authorize = callbacks.onSuccess
    })
    t.after(() => biliScans.dispose())
    const routes = new Map()
    registerConnectionRoutes({
      biliScans,
      mods: f.modules,
      adapterRegistry: { connections: () => [] },
      http: { route: (p, fn) => routes.set(p, fn), readBody: (req) => req.body },
      getConfig: () => cfg,
      setConfig: (next) => {
        cfg = next
        f.setConfig(cfg)
      },
    })
    const invoke = (p, body) => routes.get(p)({ method: 'POST', body })
    const requestId = 'a'.repeat(32)
    const scan = (action, ticket) => invoke('/panel/bilibili/scan', { requestId, ticket, action })
    const { ticket } = await scan('start')
    authorize([{ appId: '42', appSecret: 'synthetic-cookie' }])
    await new Promise((resolve) => setImmediate(resolve))
    const status = await scan('status', ticket)
    assert.match(status.instance, /^adapter-bilibili@[0-9a-f-]{36}$/, status.message)
    const { accountFile, readSession } = await import('../../packages/modules/bilibili/session.ts')
    const file = accountFile('42')
    assert.equal(readSession(file), 'synthetic-cookie')
    assert.ok(!JSON.stringify(cfg).includes('synthetic-cookie'))
    assert.equal(cfg.ext[id].instances[0].config.selfId, '42')
    assert.ok(!JSON.stringify(status).includes('synthetic-cookie'))
    assert.ok(!JSON.stringify(await routes.get('/panel/adapters')()).includes('synthetic-cookie'))
    assert.equal((await invoke('/panel/connect/remove', { instance: status.instance })).ok, true)
    assert.equal(readSession(file), 'synthetic-cookie')
  })

  test('扫码授权回调直接启动 AppID 实例，只有上线后才签发绑定码', async (t) => {
    const { normalize } = await import('../../src/core/config/index.ts')
    const id = 'adapter-qq-official'
    const started = []
    const ready = new Map()
    const def = {
      id,
      kind: 'adapter',
      platforms: ['qq'],
      reusable: true,
      config: Schema.object({
        appId: Schema.string().required(),
        clientSecret: Schema.string().required().role('secret'),
      }),
      apply(ctx, settings) {
        started.push([ctx.instanceId, settings.appId])
        ready.set(ctx.instanceId, false)
      },
    }
    const f = fixture(t, {}, [def])
    let cfg = normalize({ enabled: true })
    f.setConfig(cfg)
    await f.modules.boot()
    let sync
    const sessions = []
    const qqScans = qqScanSessions((callbacks, options) => sessions.push({ callbacks, options }))
    t.after(() => qqScans.dispose())
    const routes = new Map()
    registerConnectionRoutes({
      qqScans,
      pairing: { issue: () => ({ code: '123456' }) },
      http: { route: (path, fn) => routes.set(path, fn), readBody: (req) => req.body },
      mods: f.modules,
      adapterRegistry: {
        connections: () =>
          Array.from(ready, ([instance, online]) => ({
            instance,
            id: instance,
            selfId: online ? 'long-openid' : '',
            platform: 'qq',
            status: online ? 'online' : 'connecting',
          })),
      },
      getConfig: () => cfg,
      setConfig: (next) => {
        cfg = next
        f.setConfig(cfg)
        sync = f.modules.sync()
      },
    })
    const call = (path, body) => routes.get(path)({ method: 'POST', body })
    const requestId = '1'.repeat(32)
    const scan = (action, ticket) => call('/panel/qq-official/scan', { action, ticket, requestId })
    const { ticket: old } = await scan('start')
    const { ticket } = await scan('start')
    assert.equal(sessions[0].options.signal.aborted, true)
    const credential = [{ appId: '102131053', appSecret: 'test-secret', userOpenid: 'scanner' }]
    sessions[0].callbacks.onSuccess(credential)
    assert.equal((await scan('status', old)).phase, 'expired')
    const body = {
      newAccount: true,
      adapterId: id,
      platform: 'qq',
      requestId,
      scanTicket: ticket,
    }
    assert.equal((await call('/panel/connect', body)).ok, false)
    sessions[1].callbacks.onSuccess(credential)
    await new Promise((resolve) => setImmediate(resolve))
    await sync
    const state = await scan('status', ticket)
    assert.equal(state.phase, 'authorized')
    const instanceKey = state.instance
    assert.match(instanceKey, /^adapter-qq-official@[0-9a-f-]{36}$/)
    assert.equal(state.appId, '102131053')
    assert.equal(state.instance, instanceKey)
    assert.equal(state.connection, 'connecting')
    assert.deepEqual(started, [[instanceKey, '102131053']])
    assert.equal(cfg.persona.bindings, undefined)
    assert.ok(!JSON.stringify(state).includes('test-secret'))
    assert.equal((await call('/panel/connect', { ...body, requestId: '2'.repeat(32) })).ok, false)
    assert.equal(qqScans.credentials(ticket, requestId), undefined)
    assert.equal(cfg.ext[id].instances[0].config.clientSecret, 'test-secret')
    await scan('cancel', ticket)
    const again = { ...body, phase: 'connect', instanceKey }
    delete again.scanTicket
    assert.equal((await call('/panel/connect', { ...again, phase: 'persona' })).ok, false)
    assert.equal((await call('/panel/connect', again)).instance, instanceKey)
    await sync
    assert.equal((await call('/panel/connect', again)).instance, instanceKey)
    assert.equal(cfg.persona.bindings, undefined)
    assert.equal(started.length, 1)
    const owner = { instance: instanceKey, platform: 'qq', botId: instanceKey, selfId: 'long-openid' }
    assert.equal((await call('/panel/connect/owner', owner)).ok, false)
    ready.set(instanceKey, true)
    assert.equal((await call('/panel/connect/owner', owner)).code, '123456')
    assert.deepEqual(cfg.owners, [])
    assert.equal((await call('/panel/connections', {})).connections[0].appId, '102131053')
    const duplicate = await call('/panel/connect', {
      ...body,
      scanTicket: undefined,
      requestId: '3'.repeat(32),
      settings: { appId: '102131053', clientSecret: 'new-secret' },
    })
    assert.equal(duplicate.ok, true)
    assert.notEqual(duplicate.instance, instanceKey)
    assert.equal(cfg.ext[id].instances.length, 2)
    await sync
  })

  test('reusable 插件：ext.<id>.instances 里的每个实例各跑一遍 apply', async (t) => {
    const f = fixture(t)
    await f.modules.boot()

    const key = '__aurabot_instances_' + randomUUID()
    const s = state(t, f.modules, key)
    f.write('multi', multiModuleSource(key))
    f.setExt({
      multi: { enabled: true, tag: 'base', instances: [{ id: 'second', config: { tag: 'two' } }] },
    })

    await f.modules.sync()

    assert.deepEqual(
      s.get().runs.map((run) => run.tag),
      ['base', 'two'],
      '主实例 + 一个额外实例都要启动',
    )
    assert.deepEqual(f.modules.instances('multi'), ['second'])

    assert.deepEqual([...new Set(s.get().runs.map((run) => run.id))], ['multi'])

    assert.notEqual(s.get().runs[0].dir, s.get().runs[1].dir)

    assert.equal(f.modules.hasRoute('/aurabot/api/ext/multi/who'), true)
    assert.equal(f.modules.hasRoute('/aurabot/api/ext/multi/i/second/who'), true)

    const second = (f.modules.status().find((m) => m.id === 'multi') || {}).instances || []
    assert.equal(second.length, 1)
    assert.equal(second[0].id, 'second')
    assert.equal(second[0].running, 'user')
  })
}
