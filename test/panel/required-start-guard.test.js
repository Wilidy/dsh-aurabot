import test from 'node:test'
import assert from 'node:assert/strict'
import { Schema, schemaToSettings } from '../../src/core/config/shape/schema.ts'
import { imageGenSavedFlags, imageGenStartupFields } from '../../src/core/config/shape/imagegen.ts'
import { webUrl } from '../../client/core/ui/web-url.ts'
import { DEFAULTS, normalize } from '../../src/core/config/index.ts'
import { missingRequiredFields } from '../../src/core/module/kernel/settings.ts'
import { registerConfigRoutes } from '../../packages/app/panel/system/config.ts'
import {
  findMissingRequiredFields,
  pluginInstanceValues,
  isFieldValueEmpty,
} from '../../client/tabs/system/required-fields.ts'
import { platformHomepage } from '../../client/core/ui/platform-links.ts'

test('字符串链接只允许无登录凭据的 HTTP 和 HTTPS 地址', () => {
  assert.equal(webUrl('https://example.com/path?a=1#test'), 'https://example.com/path?a=1#test')
  assert.equal(webUrl('http://127.0.0.1:8787'), 'http://127.0.0.1:8787/')
  for (const value of [
    '',
    'text',
    '/path',
    'javascript:alert(1)',
    'file:///tmp/a',
    'https://user:key@example.com',
  ]) {
    assert.equal(webUrl(value), '')
  }
})

test('生图默认停用，旧配置只保留已有密钥且已启用的状态', () => {
  assert.equal(normalize({}).modules.imagegen.enabled, false)
  assert.equal(normalize({ imageGen: { apiKey: 'test' } }).modules.imagegen.enabled, false)
  const imageGen = { enabled: true, apiKey: 'test' }
  assert.equal(normalize({ imageGen }).modules.imagegen.enabled, true)
  const modules = { imagegen: { enabled: false } }
  assert.equal(normalize({ modules, imageGen }).modules.imagegen.enabled, false)
  for (const apiKey of [null, '', '    ', {}, 42]) {
    const cfg = normalize({ modules: { imagegen: { enabled: true } }, imageGen: { apiKey } })
    assert.equal(cfg.modules.imagegen.enabled, false)
  }
})

test('生图 API Key 必填，已保存掩码仅对原地址有效', () => {
  const saved = { baseUrl: 'https://example.com/v1', apiKey: '', apiKeySet: true }
  const missing = (draft) =>
    findMissingRequiredFields(imageGenStartupFields, draft, imageGenSavedFlags(draft, saved))
  assert.equal(imageGenStartupFields[0].type, 'password')
  assert.deepEqual(missing(saved), [])
  assert.deepEqual(missing({ ...saved, apiKey: null }), [{ key: 'apiKey', label: 'API Key' }])
  assert.equal(missing({ ...saved, baseUrl: 'https://other.example' }).length, 1)
  assert.equal(missing({ ...saved, apiKey: '   ' }).length, 1)
  assert.equal(missing({ ...saved, apiKey: 'test' }).length, 0)
})

test('备用配置的密钥可脱敏回显，服务端只信任实际字段值', () => {
  const config = Schema.object({
    key: Schema.string().role('secret').requiredUnless('url', 'token'),
    url: Schema.string(),
    token: Schema.string().role('secret'),
  })
  const settings = schemaToSettings(config)
  const def = { config, settings }
  const saved = { url: 'https://example.org', token: '', tokenSet: true }
  assert.deepEqual(findMissingRequiredFields(settings, saved), [])
  assert.equal(missingRequiredFields(def, saved)[0].key, 'key')
  assert.equal(findMissingRequiredFields(settings, { ...saved, token: null }, saved)[0].key, 'key')
  assert.equal(findMissingRequiredFields(settings, { ...saved, url: ' ' }, saved)[0].key, 'key')
  assert.deepEqual(missingRequiredFields(def, { ...saved, token: 'secret' }), [])
  assert.deepEqual(missingRequiredFields(def, { key: 'secret' }), [])
})

test('平台官网链接映射覆盖常用聊天平台', () => {
  assert.equal(platformHomepage('qq'), 'https://im.qq.com/')
  assert.equal(platformHomepage('telegram'), 'https://telegram.org/')
  assert.equal(platformHomepage('bilibili'), 'https://www.bilibili.com/')
  assert.equal(platformHomepage('yunhu'), 'https://www.yhchat.com/')
  assert.equal(platformHomepage('iirose'), 'https://iirose.com/')
  assert.equal(platformHomepage('satori'), 'https://satori.chat/')
  assert.equal(platformHomepage('unknown-platform'), '')
})

test('必填配置项空值判定与缺失检测（VoxCPM 参考音色场景）', () => {
  const config = Schema.object({
    referenceAudio: Schema.path({ filters: ['.wav', '.mp3'] })
      .required()
      .title('参考音频'),
    transcript: Schema.string().role('textarea').required().title('录音逐字稿（必填）'),
    optionalNote: Schema.string().default('').title('备注'),
  })
  const fields = schemaToSettings(config)
  const def = {
    id: 'tts-voxcpm-modelbest',
    name: 'VoxCPM',
    config,
    settings: fields,
    defaults: { optionalNote: '' },
  }

  assert.deepEqual(
    missingRequiredFields(def, {}).map((f) => f.key),
    ['referenceAudio', 'transcript'],
  )
  assert.deepEqual(
    missingRequiredFields(def, { referenceAudio: 'data/files/ref.wav', transcript: '   ' }).map(
      (f) => f.key,
    ),
    ['transcript'],
  )
  assert.deepEqual(
    missingRequiredFields(def, { referenceAudio: 'data/files/ref.wav', transcript: '你好世界' }),
    [],
  )

  assert.equal(isFieldValueEmpty({ type: 'path' }, ''), true)
  assert.equal(isFieldValueEmpty({ type: 'path' }, 'data/files/ref.wav'), false)
  assert.equal(isFieldValueEmpty({ type: 'password' }, '', true), false)
  assert.equal(isFieldValueEmpty({ type: 'password' }, null, true), true)
  assert.deepEqual(
    findMissingRequiredFields(fields, { referenceAudio: '', transcript: '已填' }).map((f) => f.key),
    ['referenceAudio'],
  )
})

test('后端 /save 在必填配置项未填写时直接拦截启用，不修改配置也不尝试加载插件', async () => {
  const routes = new Map()
  let savedCount = 0
  let syncCount = 0
  let currentConfig = {
    ...structuredClone(DEFAULTS),
    modules: { 'tts-voxcpm-modelbest': { enabled: false } },
    ext: { 'tts-voxcpm-modelbest': { referenceAudio: '', transcript: '' } },
  }
  const fields = schemaToSettings(
    Schema.object({
      referenceAudio: Schema.path().required().title('参考音频'),
      transcript: Schema.string().required().title('录音逐字稿（必填）'),
    }),
  )
  const def = {
    id: 'tts-voxcpm-modelbest',
    name: 'VoxCPM 参考音色语音',
    settings: fields,
    defaults: {},
  }

  registerConfigRoutes({
    bootId: 'boot-test',
    archiveSessions: async () => {},
    resumeSessions: () => {},
    http: {
      route: (path, handler) => routes.set(path, handler),
      readBody: async (req) => req.body,
    },
    getConfig: () => currentConfig,
    setConfig: (next) => {
      savedCount++
      currentConfig = next
    },
    mods: {
      status: () => [{ id: def.id, name: def.name, kind: 'module' }],
      fields: new Map([[def.id, fields]]),
      missingRequired: (id, input) =>
        id === def.id ? missingRequiredFields(def, input || {}) : [],
      sync: async () => {
        syncCount++
      },
      pages: () => [],
      services: {},
    },
    log: { info() {}, warn() {}, error() {}, debug() {} },
    hub: {},
    overview: async () => ({ ok: true, config: currentConfig }),
    connections: {},
  })

  const save = routes.get('/save')
  for (const body of [
    { modules: { 'server-satori': { enabled: true } } },
    { ext: { 'server-satori': { token: 'unauthorized-update' } } },
  ]) {
    const denied = await save({ body })
    assert.equal(denied.ok, false)
    assert.match(denied.message, /主人.*Satori/)
  }
  for (const body of [
    { modules: { imagegen: { enabled: true } } },
    { imageGen: { enabled: true, apiKey: '  ', apiKeySet: true } },
    { modules: { imagegen: { enabled: true } }, imageGen: { apiKey: null } },
  ]) {
    const rejected = await save({ body })
    assert.equal(rejected.code, 'missing_required_config')
    assert.equal(rejected.moduleId, 'imagegen')
    assert.equal(rejected.missingFields[0].key, 'apiKey')
  }
  const blocked = await save({ body: { modules: { 'tts-voxcpm-modelbest': { enabled: true } } } })
  assert.equal(blocked.ok, false)
  assert.equal(blocked.code, 'missing_required_config')
  assert.deepEqual(
    blocked.missingFields.map((f) => f.key),
    ['referenceAudio', 'transcript'],
  )
  assert.match(blocked.message, /参考音频/)
  assert.match(blocked.message, /录音逐字稿/)
  assert.equal(savedCount, 0, '被拦截时不得写入配置')
  assert.equal(syncCount, 0, '被拦截时不得调用 mods.sync 加载插件')
  assert.equal(currentConfig.modules['tts-voxcpm-modelbest'].enabled, false)
  const enable = { modules: { imagegen: { enabled: true } } }
  assert.equal(
    (await save({ body: { imageGen: { apiKey: 'test', baseUrl: 'https://example.org' } } })).ok,
    true,
  )
  assert.equal((await save({ body: enable })).ok, true)
  assert.equal(currentConfig.modules.imagegen.enabled, true)
  for (const imageGen of [{ apiKey: null }, { baseUrl: 'https://other.example' }]) {
    assert.equal((await save({ body: { imageGen } })).code, 'missing_required_config')
    assert.equal(currentConfig.imageGen.apiKey, 'test')
  }
})

test('副本启动校验与内核使用相同快照，主实例的密钥标记不会传给副本', () => {
  const def = {
    settings: [
      { key: 'mode', type: 'string' },
      { key: 'token', type: 'password', required: true, when: { mode: 'remote' } },
    ],
    defaults: { mode: 'local' },
  }
  const ext = {
    mode: 'remote', tokenSet: true,
    instances: [
      { id: 'legacy', config: {} },
      { id: 'copy', detached: true, config: {} },
      { id: 'saved', detached: true, config: { mode: 'remote', tokenSet: true, token: '' } },
    ],
  }
  const missing = id => findMissingRequiredFields(def.settings, pluginInstanceValues(def, ext, id))
  assert.deepEqual(missing('legacy'), missingRequiredFields(def, ext, 'legacy'))
  assert.equal(missing('legacy')[0].key, 'token')
  assert.deepEqual(missing('copy'), [])
  assert.deepEqual(missing('saved'), [])
})
