import { tempV2Dir } from '../helpers/v2-data.js'

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, writeFileSync, readFileSync, rmSync, unlinkSync } from 'node:fs'
import { pathToFileURL } from 'node:url'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { cleanupDir } from '../helpers/cleanup.js'

function makeModulesDir(files) {
  const root = tempV2Dir(join(tmpdir(), 'aurabot-single-'))
  const dir = join(root, 'modules')
  mkdirSync(dir, { recursive: true })
  for (const [name, body] of Object.entries(files)) writeFileSync(join(dir, name), body, 'utf8')
  return { root, dir }
}

test('scanUser：认 modules/<id>.js 和 modules/<id>.mjs，忽略下划线与非法文件名', async () => {
  const { root, dir } = makeModulesDir({
    'echo.mjs': 'export default function apply() {}',
    'bv-parse.js': 'export function apply() {}',
    'readme.txt': 'hello',
    '_draft.mjs': 'export default {}',
    '_draft.js': 'export function apply() {}',
    'Bad Name.mjs': 'export default {}',
  })
  process.env.AURABOT_DATA_DIR = root
  try {
    const { scanUser } = await import('../../src/core/module/index.ts')
    const found = scanUser()

    assert.deepEqual(
      found.map((item) => item.id),
      ['bv-parse', 'echo'],
    )
    assert.equal(found[0].single, true)
    assert.equal(found[0].file, join(dir, 'bv-parse.js'))
    assert.equal(found[1].single, true)
    assert.equal(found[1].file, join(dir, 'echo.mjs'))
  } finally {
    delete process.env.AURABOT_DATA_DIR
    cleanupDir(root)
  }
})

test('TypeScript 插件中的枚举和构造器参数属性能在仅支持类型擦除的宿主上加载', async () => {
  const { root, dir } = makeModulesDir({
    'enum.ts': "enum Mode { On = 'on' } class Setting { constructor(public mode: Mode) {} } export const setting = new Setting(Mode.On)",
  })
  const { createImporter } = await import('../../src/core/module/importer.ts')
  const importer = createImporter(dir)
  try {
    const { mod: plugin } = await importer.load({ dir, file: join(dir, 'enum.ts'), single: true })
    assert.equal(plugin.setting.mode, 'on')
  } finally {
    importer.dispose()
    cleanupDir(root)
  }
})

test('单文件 .js 脚本可通过 createImporter + loadDefinition 以 ESM 加载并解析 aurabot', async () => {
  const code = [
    "import { Schema } from 'aurabot'",
    "export const name = '示例脚本'",
    "export const usage = '说明文本'",
    "export const config = Schema.object({ reply: Schema.string().default('hi') })",
    'export function apply(ctx, cfg) { return cfg.reply }',
  ].join('\n')
  const { root, dir } = makeModulesDir({ 'demo-script.js': code })
  process.env.AURABOT_DATA_DIR = root
  try {
    const { createImporter } = await import('../../src/core/module/importer.ts')
    const { loadDefinition } = await import('../../src/core/module/kernel/definition.ts')
    const importer = createImporter(dir)
    try {
      const { def } = await loadDefinition(importer, {
        id: 'demo-script',
        dir,
        file: join(dir, 'demo-script.js'),
      })
      assert.equal(def.name, '示例脚本')
      assert.equal(def.usage, '说明文本')
      assert.equal(typeof def.apply, 'function')
      assert.ok(def.config)
    } finally {
      importer.dispose()
    }
  } finally {
    delete process.env.AURABOT_DATA_DIR
    cleanupDir(root)
  }
})

test('新旧插件导入同一份宿主接口，避免 Schema 和 Bot 出现两份实现', async () => {
  const { root, dir } = makeModulesDir({
    'current.js': "export * as api from 'aurabot'",
    'legacy.js': "export * as api from '@aurabot/plugin-api'",
  })
  const { createImporter } = await import('../../src/core/module/importer.ts')
  const importer = createImporter(dir)
  try {
    const load = (name) => importer.load({ dir, file: join(dir, name), single: true })
    const current = await load('current.js')
    const legacy = await load('legacy.js')
    const host = await import('../../src/core/module/public-api.ts')
    assert.equal(current.mod.api, host)
    assert.equal(legacy.mod.api, host)
  } finally {
    importer.dispose()
    cleanupDir(root)
  }
})

test('升级切换到源码目录后，旧宿主仍用已加载的 SDK，重载后新宿主使用自己的 SDK', async () => {
  const { root, dir } = makeModulesDir({ 'bv-parse.js': "export * as api from 'aurabot'" })
  const importer = readFileSync(new URL('../../src/core/module/importer.ts', import.meta.url), 'utf8')
  const kernels = []
  try {
    for (const ext of ['js', 'ts']) {
      const sdk = join(root, 'public-api.' + ext)
      const entry = join(root, 'importer.' + ext)
      writeFileSync(join(root, 'package.json'), '{"type":"module"}')
      writeFileSync(sdk, 'export const version = "' + ext + '"')
      const code = importer.replace("'./public-api.ts'", "'./public-api." + ext + "'")
        .replace("import { stampOfTarget } from './loader.ts'", "const stampOfTarget = () => 'stamp'")
      const { stripTypeScriptTypes } = await import('node:module')
      writeFileSync(entry, ext === 'js' ? stripTypeScriptTypes(code) : code)
      const { createImporter } = await import(pathToFileURL(entry).href + '?reload=1')
      const api = await import(pathToFileURL(sdk).href)
      kernels.push({ loader: createImporter(dir), api })
      unlinkSync(sdk)
    }
    for (const { loader, api } of kernels) {
      const { mod } = await loader.load({ file: join(dir, 'bv-parse.js'), dir, single: true })
      assert.equal(mod.api, api)
    }
  } finally {
    for (const { loader } of kernels) loader.dispose()
    cleanupDir(root)
  }
})

test('脚本市场：列出、校验下载、安装与卸载单文件 .js 脚本', async () => {
  const root = tempV2Dir(join(tmpdir(), 'aurabot-script-market-'))
  process.env.AURABOT_DATA_DIR = root
  const scriptBody =
    "import { Schema } from 'aurabot'\nexport const name = 'Ping'\nexport const config = Schema.object({})\nexport function apply() {}\n"
  const bytes = Buffer.from(scriptBody, 'utf8')
  const sha256 = createHash('sha256').update(bytes).digest('hex')
  const commit = 'a'.repeat(40)
  const rawUrl = `https://raw.githubusercontent.com/shangxueink/dsh-aurabot-qq-market-dev-plugins/${commit}/scripts/ping.js`
  const source =
    'https://github.com/shangxueink/dsh-aurabot-qq-market-dev-plugins/blob/main/scripts/ping.js'
  const marketUrl = 'https://example.test/market.json'
  const index = {
    schema: 2,
    generatedAt: '2026-12-09T00:00:00.000Z',
    entries: [],
    scripts: [
      {
        id: 'ping',
        name: 'Ping',
        description: '在线检测脚本',
        version: '1.0.0',
        author: 'shangxueink',
        tags: ['工具'],
        source,
        rawUrl,
        mirror: `artifacts/${sha256}.js`,
        size: bytes.length,
        sha256,
      },
    ],
  }
  try {
    const { createCommunity } = await import('../../src/core/module/market/community.ts')
    let config = { modules: {}, ext: {}, github: {} }
    let synced = false
    const mods = {
      status: () =>
        synced && existsSync(join(root, 'modules', 'ping.js'))
          ? [{ id: 'ping', name: 'Ping', enabled: false }]
          : [],
      sync: async () => {
        synced = true
      },
      stop: () => {},
    }
    const fetcher = async (url) => {
      const href = String(url)
      if (href === marketUrl) return new Response(JSON.stringify(index), { status: 200 })
      if (href.endsWith(`artifacts/${sha256}.js`) || href === rawUrl)
        return new Response(bytes, { status: 200 })
      return new Response('not found', { status: 404 })
    }
    const community = createCommunity({
      mods,
      getConfig: () => config,
      setConfig: (next) => {
        config = next
      },
      log: { info: () => {}, warn: () => {}, error: () => {}, debug: () => {} },
      version: '2.0.0',
      registryUrl: marketUrl,
      fetcher,
      retryMs: 1,
    })
    const listed = await community.listMarketScriptsInfo(true)
    assert.equal(listed.scripts.length, 1)
    assert.equal(listed.scripts[0].installed, false)

    const installed = await community.installScript('ping', sha256)
    assert.equal(installed.ok, true, installed.message)
    assert.ok(existsSync(join(root, 'modules', 'ping.js')))
    assert.equal(config.modules.ping.enabled, false)

    const afterInstall = await community.listMarketScriptsInfo(false)
    assert.equal(afterInstall.scripts[0].managed, true)
    assert.equal(afterInstall.scripts[0].update, false)

    writeFileSync(join(root, 'modules', 'ping.js'), 'export function apply() { return 123 }')
    const changed = (await community.listMarketScriptsInfo()).scripts[0]
    assert.equal(changed.modified, true)
    assert.equal(changed.update, false)
    assert.match((await community.installScript('ping', sha256, sha256)).message, /本地脚本已修改/)
    const removed = await community.removeScript('ping', { purge: true })
    assert.equal(removed.ok, true, removed.message)
    assert.equal(existsSync(join(root, 'modules', 'ping.js')), false)
  } finally {
    delete process.env.AURABOT_DATA_DIR
    cleanupDir(root)
  }
})

test('scanUser：同名 .js 与 .mjs 共存时不重复，优先 .js', async () => {
  const { root, dir } = makeModulesDir({
    'ping.js': 'export function apply() {}',
    'ping.mjs': 'export function apply() {}',
  })
  process.env.AURABOT_DATA_DIR = root
  try {
    const { scanUser } = await import('../../src/core/module/index.ts')
    const found = scanUser()
    assert.deepEqual(
      found.map((item) => item.id),
      ['ping'],
    )
    assert.equal(found[0].file, join(dir, 'ping.js'))
  } finally {
    delete process.env.AURABOT_DATA_DIR
    cleanupDir(root)
  }
})

test('scanUser：文件夹模块和单文件模块可以共存', async () => {
  const { root, dir } = makeModulesDir({ 'quick.mjs': 'export default function apply() {}' })
  mkdirSync(join(dir, 'folder-mod'))
  writeFileSync(join(dir, 'folder-mod', 'index.mjs'), 'export default function apply() {}', 'utf8')
  process.env.AURABOT_DATA_DIR = root
  try {
    const { scanUser } = await import('../../src/core/module/index.ts')
    const ids = scanUser()
      .map((item) => item.id)
      .sort()
    assert.deepEqual(ids, ['folder-mod', 'quick'])
  } finally {
    delete process.env.AURABOT_DATA_DIR
    cleanupDir(root)
  }
})
