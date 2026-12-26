import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { tempV2Dir } from '../helpers/v2-data.js'
import { createFakeDsh } from '../helpers/fake-dsh.js'

test('关闭适配器时社区插件可扫码后发布动态、投稿、发评论、回复楼层和查询视频', async (t) => {
  const root = tempV2Dir(join(tmpdir(), 'aurabot-bilibili-service-'))
  const old = [process.env.AURABOT_DATA_DIR, process.env.AURABOT_WORKSPACE]
  process.env.AURABOT_DATA_DIR = root
  process.env.AURABOT_WORKSPACE = join(root, 'workspace')
  const fake = createFakeDsh({ brain: async () => '' })
  t.after(async () => {
    fake.dispose()
    await new Promise(setImmediate)
    for (const [i, key] of ['AURABOT_DATA_DIR', 'AURABOT_WORKSPACE'].entries()) {
      if (old[i] === undefined) delete process.env[key]
      else process.env[key] = old[i]
    }
  })
  const provider = join(root, 'modules', 'surf-provider')
  mkdirSync(provider, { recursive: true })
  writeFileSync(join(provider, 'package.json'), JSON.stringify({
    name: 'surf-provider', main: 'index.mjs', aurabot: { api: 3 },
  }))
  writeFileSync(join(provider, 'index.mjs'), `
    export function apply(ctx) {
      const { provider, forget, startScan, status } = ctx.createPlatformAccountBackend()
      ctx.provide('bilibili', provider)
      ctx.provide('platform-accounts', { bilibili: () => provider })
      ctx.schema.set('bilibili.accounts', () => ctx.Schema.union(['', ...provider.accounts()].map(uid => ctx.Schema.const(uid))))
      ctx.server.get('/bilibili/accounts', () => ({ok:true, accounts:provider.accounts()}))
      ctx.server.post('/bilibili/accounts/forget', async req => {
        forget((await ctx.server.body(req)).uid)
        return {ok:true}
      })
      ctx.server.post('/bilibili/scan', async req => {
        const {action, ticket, requestId} = await ctx.server.body(req)
        return action === 'start' ? { ticket:startScan(requestId) } : status(ticket)
      })
    }
  `)
  const plugin = join(root, 'modules', 'bili-consumer')
  mkdirSync(plugin, { recursive: true })
  writeFileSync(
    join(plugin, 'package.json'),
    JSON.stringify({
      name: 'bili-consumer',
      main: 'index.mjs',
      aurabot: { api: 3 },
    }),
  )
  writeFileSync(
    join(plugin, 'index.mjs'),
    `
    export const inject = ['bilibili']
    export function apply(ctx) { ctx.provide('consumer', { account: uid => ctx.bilibili.account(uid) }) }
  `,
  )
  writeFileSync(
    join(root, 'config.json'),
    JSON.stringify({
      enabled: true,
      setupDone: true,
      modules: {
        'adapter-bilibili': { enabled: false },
        'bili-consumer': { enabled: true },
        'surf-provider': { enabled: true },
      },
    }),
  )
  const bvid = 'BV1xx411c7mD'
  const parent = '90071992547409937'
  const posts = []
  const api = (data) => Response.json({ code: 0, data })
  t.mock.method(globalThis, 'fetch', async (input, init) => {
    const url = new URL(input)
    if (url.pathname.endsWith('/generate'))
      return api({ url: 'https://example.com/qr', qrcode_key: 'ticket' })
    if (url.pathname.endsWith('/poll'))
      return api({ code: 0, url: 'https://example.com/?DedeUserID=42&SESSDATA=test&bili_jct=csrf' })
    if (url.hostname === 'upos.bilivideo.com') {
      if (url.searchParams.has('uploads')) return Response.json({ OK: 1, upload_id: 'upload-id' })
      if (init.method === 'PUT') return new Response('MULTIPART_PUT_SUCCESS')
      return Response.json({ OK: 1 })
    }
    assert.match(new Headers(init.headers).get('cookie'), /DedeUserID=42/)
    if (url.pathname.endsWith('/nav')) return api({ mid: 42, isLogin: true, uname: 'test' })
    if (url.pathname === '/preupload')
      return Response.json({
        OK: 1,
        auth: 'upload-token',
        biz_id: 77,
        chunk_size: 100,
        endpoint: '//upos.bilivideo.com',
        upos_uri: 'upos://bucket/object.mp4',
      })
    if (url.pathname === '/x/vu/web/add/v3') {
      assert.equal(JSON.parse(init.body).videos[0].cid, 77)
      return api({ aid: 11, bvid })
    }
    if (url.pathname.endsWith('/view')) {
      assert.equal(url.searchParams.get('bvid'), bvid)
      return api({ aid: 11, bvid, title: '测试视频' })
    }
    if (url.pathname.endsWith('/reply/reply')) {
      assert.equal(url.searchParams.get('oid'), '11')
      assert.equal(url.searchParams.get('root'), '101')
      return api({ replies: [{ oid: '11', type: 1, root: '101', parent: '101', rpid: parent }] })
    }
    if (url.pathname === '/x/dynamic/feed/create/dyn') {
      assert.equal(url.searchParams.get('csrf'), 'csrf')
      assert.equal(JSON.parse(init.body).dyn_req.content.contents[0].raw_text, '社区动态')
      return api({ dyn_id_str: '90071992547409939' })
    }
    assert.equal(url.pathname, '/x/v2/reply/add')
    posts.push(Object.fromEntries(init.body))
    return api({ rpid_str: String(800 + posts.length) })
  })
  const app = (await import('../../packages/app/index.ts')).apply(fake.ctx)
  await app.ready
  const call = async (path, body) => (await fake.call('/ext/surf-provider' + path, body)).json()
  const modules = app.modules.status().map((m) => m.id)
  assert.equal(modules.includes('bilibili'), false)
  assert.equal(modules.filter((id) => id === 'platform-accounts').length, 0)
  const options = async () => {
    const result = (await fake.call('/modules/schema-options', { source: 'bilibili.accounts' }, { 'content-type': 'application/json' }, undefined, 'POST')).json()
    assert.equal(result.ok, true, JSON.stringify(result))
    return result.options.map((entry) => entry.value)
  }
  assert.deepEqual(await options(), [''])
  const scan = (body) => call('/bilibili/scan', body)
  const { ticket } = await scan({ action: 'start', requestId: 'a'.repeat(32) })
  assert.ok(ticket)
  let status
  for (let i = 0; i < 100; i++) {
    status = await scan({ action: 'status', ticket })
    if (status.instance || status.phase === 'failed') break
    await delay(50)
  }
  assert.equal(status.instance, '42', JSON.stringify(status))
  assert.doesNotMatch(JSON.stringify(status), /SESSDATA|csrf/)
  assert.deepEqual((await call('/bilibili/accounts')).accounts, ['42'])
  assert.deepEqual(await options(), ['', '42'])
  const shared = app.modules.services.require('platform-accounts')
  assert.deepEqual(shared.bilibili().accounts(), ['42'])
  const account = app.modules.services.require('consumer').account('42')
  assert.deepEqual(await account.dynamics.publish({ text: '社区动态' }), {
    dynamicId: '90071992547409939',
  })
  assert.deepEqual(
    await account.videos.submit({
      file: new Blob(['社区视频']),
      fileName: 'demo.mp4',
      title: '演示',
      tags: ['演示'],
      tid: 122,
      copyright: 1,
    }),
    { aid: '11', bvid },
  )
  assert.deepEqual(await account.comments.create({ bvid, text: '一级' }), { rpid: '801' })
  assert.deepEqual(
    await account.comments.reply({ bvid, rootRpid: '101', parentRpid: parent, text: '楼中楼' }),
    { rpid: '802' },
  )
  await assert.rejects(
    account.comments.reply({ bvid, rootRpid: '101', parentRpid: '999', text: '错误楼层' }),
    /已删除或不可见/,
  )
  assert.equal((await account.internal('getVideoInfo', { bvid })).title, '测试视频')
  assert.deepEqual(
    posts.map(({ oid, root, parent, message, csrf }) => [oid, root, parent, message, csrf]),
    [
      ['11', '0', '0', '一级', 'csrf'],
      ['11', '101', parent, '楼中楼', 'csrf'],
    ],
  )
  assert.equal((await call('/bilibili/accounts/forget', { uid: '42' })).ok, true)
  assert.deepEqual((await call('/bilibili/accounts')).accounts, [])
  assert.deepEqual(await options(), [''])
  await assert.rejects(account.comments.create({ bvid, text: '已退出' }), /重新扫码/)
  assert.equal(
    app.modules.status().find((row) => row.id === 'adapter-bilibili')?.running ?? false,
    false,
  )
})
