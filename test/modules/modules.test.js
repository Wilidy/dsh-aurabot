import { registerLoadingTests } from './modules-loading.cases.js'
import { tempV2Dir } from '../helpers/v2-data.js'
import { fileURLToPath } from 'node:url'
import { buildWav } from '../../src/core/message/media/wav.ts'
import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { writeFileSync, mkdirSync, readFileSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { startMockOneBot } from '../helpers/mock-onebot.js'
import { createFakeDsh } from '../helpers/fake-dsh.js'
import { dataDir as storeDir } from '../../src/core/store/index.ts'
import { rowsOf } from '../helpers/chatlog.mjs'

const OWNER = '10000001'
const BOT = '20000002'
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
async function until(fn, ms = 10000) {
  const t = Date.now()
  while (Date.now() - t < ms) {
    const v = await fn()
    if (v) return v
    await sleep(50)
  }
  throw new Error('等不到条件成立：' + String(fn))
}

let mock, fake, api, dataDir
const modDir = (id) => storeDir('modules', id)
function writeMod(id, code) {
  mkdirSync(modDir(id), { recursive: true })
  writeFileSync(
    join(modDir(id), 'package.json'),
    JSON.stringify({
      name: id,
      version: '1.0.0',
      type: 'module',
      main: 'index.mjs',
      aurabot: { api: 3 },
    }),
  )
  writeFileSync(join(modDir(id), 'index.mjs'), code)
}
const echoCode = (pong) => `
import { Schema } from 'aurabot'
export const name = '回声'
export const Config = Schema.object({ greet: Schema.string().default('你好'), secret: Schema.string().role('secret') })
export function apply(ctx, config) {
  ctx.on('chat/message', async msg => { if (msg.text !== 'ping') return false; await ctx.chat.deliver(msg.chatId, '<message>${pong}</message>'); return true })
  ctx.on('reply', text => text.replace('在呢', '在呢～'))
  ctx.command('echo <value:text>').alias('回声').action(({ session }, value) => session.send('echo: ' + value))
  ctx.tool(() => ctx.defineTool({ name: 'echo_tool', description: '回声', execute: async () => ({ ok: true }) }), ['echo_tool'])
  ctx.rule(() => '你会说回声')
  ctx.rule('\\uFEFF---\\r\\nname: hidden-example\\r\\n---\\r\\n# 测试规则\\r\\n\\r\\n示例正文')
  ctx.rule('---\\n---\\n空文件头正文\\n---\\n保留分隔线')
  ctx.rule('撤销的规则')()
  ctx.server.get('/hi', () => ({ ok: true, hi: config.greet }))
  return { shout: s => String(s).toUpperCase() }
}`
const senderCode = `
import { writeFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'
import { h } from 'aurabot'
export function apply(ctx) {
  const bot = () => ctx.bots.get('adapter-onebot', 'qq')
  const source = (name, bytes) => { const path = ctx.dataDir(name); writeFileSync(path, bytes); return pathToFileURL(path).href }
  const attachment = h.file(source('a.txt', '模块发的文件'), 'a.txt')
  ctx.server.get('/file', async () => ({ ok: true, result: await bot().sendPrivateMessage('10000001', [attachment]) }))
  ctx.server.get('/file-group', async () => ({ ok: true, result: await bot().sendMessage('777', [attachment]) }))
  ctx.server.get('/voice', async () => ({ ok: true, result: await bot().sendPrivateMessage('10000001', [h.voice(source('tone.wav', Buffer.from('${buildWav(
    Array.from({ length: 4800 }, (_, i) => Math.round(8000 * Math.sin(i * 0.1))),
    24000,
  ).toString('base64')}', 'base64')))]) }))
}`
const sentTo = (id) =>
  mock.calls
    .filter((c) => c.action === 'send_private_msg' && String(c.params.user_id) === String(id))
    .map((c) =>
      Array.isArray(c.params.message)
        ? c.params.message.map((s) => s.data.text || '').join('')
        : c.params.message,
    )
const priv = (t) => ({
  message_type: 'private',
  sub_type: 'friend',
  user_id: Number(OWNER),
  message_id: Math.floor(Math.random() * 1e6),
  sender: { user_id: Number(OWNER), nickname: 'xiaoming' },
  message: [{ type: 'text', data: { text: t } }],
})
const mod = async (id) => (await fake.call('/modules')).json().list.find((m) => m.id === id)

async function brain({ text }) {
  if (text.includes('联动测试')) return '收到联动'
  if (text.includes('[附加背景]')) return '钩子收到|||第二条'
  if (text.includes('强制回')) return '群里收到'
  if (text.includes('在吗')) return '在呢'
  return '嗯'
}

before(async () => {
  dataDir = tempV2Dir(join(tmpdir(), 'aurabot-mod-'))
  process.env.AURABOT_DATA_DIR = dataDir
  process.env.AURABOT_WORKSPACE = join(dataDir, 'ws')
  mock = await startMockOneBot({ selfId: BOT })
  writeFileSync(
    join(dataDir, 'config.json'),
    JSON.stringify({
      enabled: true,
      setupDone: true,
      owners: [{ platform: 'qq', botId: 'adapter-onebot', userId: String(OWNER) }],
      inboundAccess: {
        privateUsers: [{ platform: 'qq', botId: 'adapter-onebot', id: OWNER }],
        groups: [{ platform: 'qq', botId: 'adapter-onebot', id: '777' }],
      },
      group: { interjectChance: 0 },
      ext: {
        'adapter-onebot': {
          selfId: BOT,
          httpEnabled: true,
          httpUrl: mock.httpUrl,
          wsUrl: mock.wsUrl,
          httpToken: mock.token,
          wsToken: mock.token,
        },
      },
      voice: { engine: 'windows', autoChance: 0 },
      stickers: { autoChance: 0 },
      chat: { triggers: { poke: true } },
      bili: { enabled: true },
      modules: {
        ...Object.fromEntries(
          [
            'echo',
            'mood',
            'flagged',
            'switchy',
            'plain',
            'sender',
            'reloady',
            'video',
            'multi',
            'hooks-demo',
            'weather',
            'reply-demo',
            'delete-keep',
            'delete-purge',
          ].map((id) => [id, { enabled: true }]),
        ),
        'adapter-onebot': { enabled: true, instanceBotIds: ['adapter-onebot'] },
        asr: { enabled: false },
      },
      files: { enabled: true, maxMB: 5, dirs: [dataDir] },
    }),
  )
  writeMod('echo', echoCode('pong'))
  const flagCode = (field) =>
    `import { Schema } from 'aurabot'; export const Config = Schema.object({ ${field} }); export function apply() {}`
  writeMod('flagged', flagCode('enabled: Schema.boolean(), loggedIn: Schema.boolean()'))
  writeMod('switchy', flagCode('enabled: Schema.boolean()'))
  writeMod('plain', flagCode('city: Schema.string()'))
  writeMod('sender', senderCode)

  mkdirSync(modDir('reloady'), { recursive: true })
  writeFileSync(
    join(modDir('reloady'), 'package.json'),
    JSON.stringify({
      name: 'reloady',
      version: '1.0.0',
      type: 'module',
      main: 'index.mjs',
      aurabot: { displayName: '重载测试', api: 3, reloadOnConfig: true },
    }),
  )
  writeFileSync(
    join(modDir('reloady'), 'index.mjs'),
    `
export const name = 'reloady'
export function apply(_ctx, config) {
  globalThis.__reloadyStarts = (globalThis.__reloadyStarts || 0) + 1
  globalThis.__reloadyGreet = (config && config.greet) || null
}
`,
  )
  writeMod(
    'video',
    `export function apply(ctx) {
    ctx.server.get('/video/test-history', () => ({ ok: true, mine: true }))
    ctx.command('video-probe').action(() => { globalThis.__wrote = (globalThis.__wrote || 0) + 1; return 'ok' })
  }`,
  )
  fake = createFakeDsh({
    brain: async (args) =>
      (await brain(args))
        .split('|||')
        .map((line) => '<message>' + line + '</message>')
        .join(''),
  })
  const host = await import('../../packages/app/index.ts')
  api = host.apply(fake.ctx)
  await api.ready
  await fake.call('/bots/reconnect', { instance: 'adapter-onebot' })
  await until(() => mock.connected() > 0)
})

after(async () => {
  await fake?.dispose()
  await mock?.close()
})

registerLoadingTests({ mod, until, sleep, priv, sentTo, OWNER, writeMod, echoCode, BOT, modDir }, {
  get fake() { return fake },
  get mock() { return mock },
  get api() { return api }
})

test('模拟测试不写真实聊天流水：不会凭空产生 10001 人物记忆', async () => {
  const rows = () => {
    return rowsOf(dataDir).filter((row) =>
      JSON.stringify(row).includes('private:10001#qq/adapter-onebot'),
    )
  }
  assert.deepEqual(rows(), [], '测试开始前不应有 10001 流水')
  await fake.call('/modules/simulate', {
    as: 'other',
    kind: 'private',
    text: 'ping',
    reply: '<message>在呢</message>',
  })
  await sleep(80)
  assert.deepEqual(rows(), [], '模拟测试不能写进真实聊天流水')
})

test('只看 API.md 从零写出来的模块（查天气）能直接加载：命令、工具、设置都挂上了', async () => {
  writeMod('weather', readFileSync(new URL('../fixtures/weather/index.mjs', import.meta.url)))
  const m = await until(async () => {
    const x = await mod('weather')
    return x?.running === 'user' ? x : null
  }, 15000)
  assert.deepEqual(m.commands, ['天气'])
  assert.deepEqual(m.tools, ['aura-tool-weather_now'])
  assert.equal(m.settings.length, 3)
  assert.equal(api.getConfig().ext.weather.city, '北京', '默认值写进了配置')
  assert.match(fake.variables.get('aurabot_rules_private')(), /你会查天气/)
})

test('api.reply 在群里以引用回复发出；api.isOwner 认得主人', async () => {
  writeMod(
    'reply-demo',
    `export function apply(ctx) {
    ctx.middleware(async (session, next) => session.content === '引用我' ? session.send([ctx.h.quote(session.messageId), ctx.h.text(ctx.accessOf(session) === 'owner' ? '主人好' : '你好')]) : next())
  }`,
  )
  await until(async () => (await mod('reply-demo'))?.running === 'user')
  mock.push({
    message_type: 'group',
    sub_type: 'normal',
    group_id: 777,
    user_id: 123456,
    message_id: 4242,
    sender: { user_id: 123456, nickname: '群友', card: '群友', role: 'member' },
    message: [{ type: 'text', data: { text: '引用我' } }],
  })
  const c = await until(() =>
    mock.calls.find(
      (x) =>
        x.action === 'send_group_msg' &&
        Array.isArray(x.params.message) &&
        x.params.message.some((s) => s.data?.text === '你好'),
    ),
  )
  assert.ok(c.params.message.some((s) => s.type === 'reply' && String(s.data.id) === '4242'))
})

function fakePng(w, h, salt = 0) {
  const b = Buffer.alloc(64 + salt)
  b[0] = 0x89
  b[1] = 0x50
  b[2] = 0x4e
  b[3] = 0x47
  b.writeUInt32BE(w, 16)
  b.writeUInt32BE(h, 20)
  b[40] = salt
  return b
}

test('接入引导补回缺失的表情包配置，启用后只导入核对过的账号，停用后可再次启用', async () => {
  const path = '/panel/connect/import-favorites'
  const account = { platform: 'qq', instance: 'adapter-onebot', botId: 'adapter-onebot', selfId: BOT }
  const cfg = structuredClone(api.getConfig())
  delete cfg.modules.stickers
  delete cfg.ext.stickers
  cfg.stickers.enabled = false
  cfg.stickers.maxLibrary = 88
  api.setConfig(cfg)
  await api.modules.syncSelected(['stickers'])
  assert.equal(api.modules.running('stickers'), null)
  assert.equal((await fake.call(path, { ...account, selfId: 'wrong' })).json().ok, false)
  assert.ok(!api.getConfig().modules.stickers)
  const scope = '?botId=adapter-onebot&platform=qq&selfId=' + BOT
  mock.state.favorites = ['base64://' + fakePng(170, 170, 4).toString('base64')]
  for (let i = 0; i < 2; i++) {
    if (i) {
      const next = structuredClone(api.getConfig())
      next.modules.stickers.enabled = false
      api.setConfig(next)
      await api.modules.syncSelected(['stickers'])
    }
    const r = (await fake.call(path, account)).json()
    assert.equal(r.ok, true, r.message)
    assert.ok(r.id)
    assert.equal(api.getConfig().stickers.enabled, true)
    assert.equal(api.getConfig().stickers.maxLibrary, 88)
    assert.equal((await mod('stickers')).running, 'builtin')
    const result = await until(async () => {
      const list = (await fake.call('/stickers' + scope)).json()
      return list.batch?.id === r.id && !list.batch.running && list
    })
    assert.equal(result.total, 1, result.batch.message)
    assert.equal(result.batch.added, 1 - i)
    assert.equal(result.batch.existed, i)
    if (i) await fake.call('/sticker/delete' + scope, { md5: result.items[0].md5, remote: false })
  }
})

test('#3 表情：从 平台收藏导入（已有的跳过、不再往 QQ 里加一遍）；主人让她存刚发的那张', async () => {
  const fav = [fakePng(200, 200, 1), fakePng(200, 200, 2)].map(
    (b) => 'base64://' + b.toString('base64'),
  )
  mock.state.favorites = fav
  const adds = mock.calls.filter((c) => c.action === 'add_custom_face').length
  const r = (
    await fake.call('/sticker/import-favorites?botId=adapter-onebot&platform=qq&selfId=' + BOT, {})
  ).json()
  assert.equal(r.ok, true, r.message)
  assert.equal(r.added, 2)
  assert.equal(
    (
      await fake.call(
        '/sticker/import-favorites?botId=adapter-onebot&platform=qq&selfId=' + BOT,
        {},
      )
    ).json().existed,
    2,
    '第二次全是已有的',
  )
  assert.equal(
    mock.calls.filter((c) => c.action === 'add_custom_face').length,
    adds,
    '没往 平台收藏里重复加',
  )
  const lib = (await fake.call('/stickers?botId=adapter-onebot&platform=qq&selfId=' + BOT)).json()
    .items
  assert.equal(lib.filter((i) => i.from === 'chat').length, 2)

  const png = fakePng(180, 180, 7)
  mock.push(priv('看这个'))
  mock.push({
    message_type: 'private',
    sub_type: 'friend',
    user_id: Number(OWNER),
    message_id: 777,
    sender: { user_id: Number(OWNER), nickname: 'xiaoming' },
    message: [
      {
        type: 'image',
        data: { file: 'base64://' + png.toString('base64'), sub_type: 1, summary: '[动画表情]' },
      },
    ],
  })
  await sleep(500)
  const t = (
    await fake.call('/modules/tool', {
      as: 'owner',
      kind: 'private',
      name: 'save_sticker',
      args: { name: '测试表情' },
    })
  ).json()
  assert.equal(t.ok, true, t.message)
  assert.match(t.result.message, /存好了|已经有这张/)
  const other = (
    await fake.call('/modules/tool', {
      as: 'other',
      kind: 'private',
      name: 'save_sticker',
      args: {},
    })
  ).json()
  assert.ok(!other.ok || other.result.ok === false, '别人让她存不行')
})

test('#1 重新连接：等结果再回话，连上了就说连上了', async () => {
  const r = (await fake.call('/bots/reconnect', { instance: 'adapter-onebot' })).json()
  assert.equal(r.ok, true, r.message)
  assert.equal(r.message, '连上了')
  assert.equal((await fake.call('/state')).json().problem, '')
})

test('#52 模块 API：h.file 发本机文件（私聊 / 群）', async () => {
  const p = (await fake.call('/ext/sender/file')).json()
  assert.equal(p.ok, true)
  const fileFor = (action, key, id) =>
    mock
      .sent(action)
      .filter((call) => String(call.params[key]) === id)
      .flatMap((call) => (Array.isArray(call.params.message) ? call.params.message : []))
      .findLast((part) => part.type === 'file')
  const privateFile = fileFor('send_private_msg', 'user_id', OWNER)
  assert.equal(privateFile?.data.name, 'a.txt')
  assert.equal(readFileSync(fileURLToPath(privateFile.data.file), 'utf8'), '模块发的文件')
  const g = (await fake.call('/ext/sender/file-group')).json()
  assert.equal(g.ok, true, JSON.stringify(g))
  assert.equal(fileFor('send_group_msg', 'group_id', '777')?.data.file, privateFile.data.file)
})

test('#52 模块 API：h.voice 把音频文件当语音条发', async () => {
  const response = (await fake.call('/ext/sender/voice')).json()
  assert.equal(response.ok, true, JSON.stringify(response))
  const call = mock
    .sent('send_private_msg')
    .filter(
      (c) =>
        Array.isArray(c.params.message) &&
        c.params.message.some((s) => s.type === 'record' && Boolean(s.data.file)),
    )
    .at(-1)
  assert.ok(call, '语音条发出去了')
})

test('模块状态带标签状态点：有 enabled 设置使用对应状态，其余模块不显示（#166）', async () => {
  assert.equal((await mod('flagged')).flag, 'enabled')
  assert.equal((await mod('switchy')).flag, 'enabled')
  assert.equal((await mod('plain')).flag, '')
})

test('删除自己写的模块：源码归档到 .trash，默认保留数据和设置', async () => {
  writeMod(
    'delete-keep',
    `export function apply(api) {
    api.server.get('/alive', async () => ({ ok: true }))
  }`,
  )
  await until(async () => (await mod('delete-keep'))?.running === 'user')
  const data = storeDir('modules-data', 'delete-keep')
  mkdirSync(data, { recursive: true })
  writeFileSync(join(data, 'state.json'), '{}')
  await fake.call('/save', { ext: { 'delete-keep': { keep: 'yes' } } })

  const r = (await fake.call('/modules/remove', { id: 'delete-keep' })).json()
  assert.equal(r.ok, true, r.message)
  assert.match(r.archive, /^modules\/\.trash\/delete-keep-/)
  assert.equal(existsSync(modDir('delete-keep')), false, '模块目录已移走')
  assert.equal(existsSync(join(data, 'state.json')), true, '数据默认保留')
  assert.equal(api.getConfig().ext['delete-keep'].keep, 'yes', '设置默认保留')
  assert.equal(await mod('delete-keep'), undefined, '状态列表里不再有它')
})

test('删除模块 purge：模块数据和设置一起清掉', async () => {
  writeMod('delete-purge', `export function apply() {}`)
  await until(async () => (await mod('delete-purge'))?.running === 'user')
  const data = storeDir('modules-data', 'delete-purge')
  mkdirSync(data, { recursive: true })
  writeFileSync(join(data, 'state.json'), '{}')
  await fake.call('/save', {
    modules: { 'delete-purge': { enabled: true } },
    ext: { 'delete-purge': { x: 1 } },
  })

  const r = (await fake.call('/modules/remove', { id: 'delete-purge', purge: true })).json()
  assert.equal(r.ok, true, r.message)
  assert.equal(existsSync(modDir('delete-purge')), false)
  assert.equal(existsSync(data), false, 'modules-data 已清掉')
  assert.equal(api.getConfig().ext['delete-purge'], undefined)
  assert.equal(api.getConfig().modules['delete-purge'], undefined)
})

test('删除内置模块的用户副本：删掉后自动回到内置版本', async () => {
  const before = await mod('video')
  assert.equal(before.builtin, true)
  assert.equal(before.hasUser, true)
  const r = (await fake.call('/modules/remove', { id: 'video' })).json()
  assert.equal(r.ok, true, r.message)
  assert.equal(existsSync(modDir('video')), false, '用户副本目录已移走')
  const after = await until(async () => {
    const m = await mod('video')
    return m?.running === 'builtin' ? m : null
  })
  assert.equal(after.builtin, true)
  assert.equal(after.hasUser, false)
})

test('删除模块接口拒绝路径穿越和非法 id', async () => {
  const r = (await fake.call('/modules/remove', { id: '../evil' })).json()
  assert.equal(r.ok, false)
  assert.match(r.message, /id 不对/)
})
