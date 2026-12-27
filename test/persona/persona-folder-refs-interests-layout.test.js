import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { existsSync, mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { cleanupDir } from '../helpers/cleanup.js'
import { dataDir } from '../../src/core/store/index.ts'
import {
  parsePersonaFrontMatter,
  serializePersonaFrontMatter,
  parseImportedPersonaMarkdown,
} from '../../src/persona/frontmatter.ts'
import {
  listPersonas,
  readPersona,
  savePersona,
  deletePersona,
  aurabotSystemPrompt,
  currentPersonaText,
} from '../../src/persona/personas.ts'
import {
  readLook,
  githubRawImageUrl,
  importReferenceImages,
} from '../../src/persona/persona-look.ts'
import { registerPersonaRoutes } from '../../packages/app/panel/agent/personas.ts'
import { createCommunity } from '../../src/core/module/market/community.ts'
import { apply as applyPersonaModule } from '../../packages/modules/persona/index.ts'

const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=',
  'base64',
)
const PNG_2 = Buffer.concat([PNG, Buffer.from([1, 2, 3])])

test('#90 & #92: 独立文件夹人格存储、内置默认完整人设与自动播种人设图，系统协议独立于人设', () => {
  const root = mkdtempSync(join(tmpdir(), 'aurabot-persona-folder-'))
  const prev = process.env.AURABOT_DATA_DIR
  process.env.AURABOT_DATA_DIR = root
  try {
    const list = listPersonas()
    const ids = list.map((p) => p.id).sort()
    assert.ok(ids.includes('dafeiyu'), '应包含内置大肥鱼')
    assert.ok(existsSync(dataDir('personas', 'dafeiyu', 'dafeiyu.md')))
    assert.ok(!existsSync(dataDir('personas', 'xiaohui', 'xiaohui.md')))
    assert.ok(!existsSync(dataDir('personas', 'alice', 'alice.md')))
    const dafeiyuLook = readLook('dafeiyu')
    assert.equal(dafeiyuLook.images.length, 3, '默认头像及两张人设图应自动注册')
    for (const id of ids) {
      const card = readPersona(id)
      assert.ok(card.body.length > 2000, `${id} 应为完整版人设`)
      assert.doesNotMatch(
        card.body,
        /\b(?:qq_save_sticker|aura-tool-[a-z_]+|send_message)\b/,
        `${id} 不应写死内部工具名`,
      )
      assert.doesNotMatch(
        card.body,
        /<(?:voice|message|sticker|quote|at)\b/i,
        `${id} 不应包含平台 XML 协议标签`,
      )
      assert.doesNotMatch(card.body, /\|\|\|/, `${id} 不应包含旧分条标记`)
    }
    const sys = aurabotSystemPrompt()
    assert.match(sys, /<message>/)
    assert.match(sys, /<voice>/)
    assert.match(sys, /<message forward>/)
    assert.match(sys, /引用和提及由你逐条独立决定/)
    assert.match(sys, /<message> 内开头写 <quote id="本轮消息ID"\/>/)
    assert.match(sys, /<at id="用户ID"\/>/)
    assert.ok(sys.includes('<message><at id="用户ID"/> 🎉</message>'))
    assert.match(sys, /禁止用纯文本 @数字、@昵称/)
    assert.match(sys, /<file src=/)
    assert.match(sys, /半角斜杠 \//)
    assert.doesNotMatch(sys, /\[沉默\]/)
    savePersona('temp-folder', { name: '临时', body: '临时正文' })
    assert.ok(existsSync(dataDir('personas', 'temp-folder', 'temp-folder.md')))
    deletePersona('temp-folder')
    assert.equal(existsSync(dataDir('personas', 'temp-folder')), false)
  } finally {
    if (prev === undefined) delete process.env.AURABOT_DATA_DIR
    else process.env.AURABOT_DATA_DIR = prev
    cleanupDir(root)
  }
})

test('#91: referenceImages Front Matter 解析、序列化与导入自动下载人设图', async () => {
  const root = mkdtempSync(join(tmpdir(), 'aurabot-persona-refs-'))
  const prev = process.env.AURABOT_DATA_DIR
  process.env.AURABOT_DATA_DIR = root
  try {
    const url1 =
      'https://github.com/aureth-labs/dsh-aurabot/blob/v2/data/personas/dafeiyu/deepseek.webp'
    const url2 = 'https://example.com/char/portrait.png'
    const md = serializePersonaFrontMatter({
      id: 'refcard',
      name: '测试人设',
      description: '带人设图',
      tags: ['测试'],
      wakeWords: ['测试君'],
      interests: ['游戏'],
      referenceImages: [url1, url2],
      body: '你是测试人设。',
    })
    assert.match(
      md,
      /referenceImages: \["https:\/\/github\.com\/.*deepseek\.webp", "https:\/\/example\.com\/char\/portrait\.png"\]/,
    )
    const parsed = parsePersonaFrontMatter('refcard', md)
    assert.deepEqual(parsed.referenceImages, [url1, url2])
    const imported = parseImportedPersonaMarkdown('refcard.md', md)
    assert.equal(imported.ok, true)
    if (imported.ok) assert.deepEqual(imported.referenceImages, [url1, url2])

    assert.equal(
      githubRawImageUrl(url1),
      'https://raw.githubusercontent.com/aureth-labs/dsh-aurabot/v2/data/personas/dafeiyu/deepseek.webp',
    )

    savePersona('refcard', {
      name: '测试人设',
      referenceImages: [url1, url2],
      body: '你是测试人设。',
    })
    const requested = []
    const result = await importReferenceImages(
      'refcard',
      [url1, url2, 'https://example.com/broken.png'],
      {
        mirrors: { proxyEnabled: false },
        fetcher: async (u) => {
          requested.push(String(u))
          if (String(u).includes('deepseek.webp')) return new Response(PNG)
          if (String(u).includes('portrait.png')) return new Response(PNG_2)
          return new Response('not found', { status: 404 })
        },
      },
    )
    assert.equal(result.imported, 2)
    assert.equal(result.failed.length, 1)
    assert.equal(result.look.images.length, 2)
    assert.ok(requested.some((u) => u.startsWith('https://raw.githubusercontent.com/')))

    const second = await importReferenceImages('refcard', [url1], {
      mirrors: { proxyEnabled: false },
      fetcher: async () => new Response(PNG),
    })
    assert.equal(second.imported, 0)
    assert.equal(second.skipped, 1)
    assert.equal(second.look.images.length, 2)

    const sha256 = createHash('sha256').update(md).digest('hex')
    const rawUrl =
      'https://raw.githubusercontent.com/tester/cards/' + 'b'.repeat(40) + '/refcard.md'
    const card = {
      id: 'market-ref',
      name: '市场测试',
      sha256,
      size: Buffer.byteLength(md),
      source: 'https://github.com/tester/cards/blob/main/refcard.md',
      rawUrl,
      referenceImages: [url1],
    }
    const registryUrl = 'https://example.org/market.json'
    let cfg = { persona: { current: 'dafeiyu' }, github: { proxyEnabled: false } }
    const community = createCommunity({
      registryUrl,
      getConfig: () => cfg,
      httpTransport: () => ({
        mirrors: { proxyEnabled: false },
        fetcher: async (u) => {
          if (String(u) === registryUrl) {
            return Response.json({
              schema: 2,
              generatedAt: '2026-12-08T08:00:00.000Z',
              entries: [],
              personas: [card],
            })
          }
          if (String(u) === rawUrl) return new Response(md)
          if (String(u).includes('deepseek.webp')) return new Response(PNG)
          if (String(u).includes('portrait.png')) return new Response(PNG_2)
          return new Response('', { status: 404 })
        },
      }),
    })
    const routes = new Map()
    registerPersonaRoutes({
      http: {
        route: (path, fn) => routes.set(path, fn),
        query: (req) => req,
        readBody: (req) => req,
      },
      community,
      bridge: { refresh() {} },
      hub: { busy: () => false },
      log: { info() {}, warn() {} },
      getConfig: () => cfg,
      setConfig: (next) => {
        cfg = next
      },
    })
    const installRes = await routes.get('/persona/market/install')({ method: 'POST', ...card })
    assert.equal(installRes.ok, true)
    assert.equal(installRes.lookImport.imported, 2)
    assert.equal(readLook('market-ref').images.length, 2)
  } finally {
    if (prev === undefined) delete process.env.AURABOT_DATA_DIR
    else process.env.AURABOT_DATA_DIR = prev
    cleanupDir(root)
  }
})

test('#93: 人格兴趣进入回复提示，群聊长期规则通过普通人格补全维护', async () => {
  const root = mkdtempSync(join(tmpdir(), 'aurabot-persona-tool-'))
  const prev = process.env.AURABOT_DATA_DIR
  process.env.AURABOT_DATA_DIR = root
  try {
    savePersona('tester', { name: '小测', interests: ['猫', '游戏'], body: '你是小测。' })
    let registeredFactory = null
    let registeredNames = null
    applyPersonaModule({
      chat: { providePolicy(value) { assert.deepEqual(value, { personaId: null }) } },
      prompt: { section() {} },
      root: { config: { persona: { current: 'tester', bindings: [] } } },
      provide() {},
      tool(factory, names) {
        registeredFactory = factory
        registeredNames = names
      },
    })
    assert.ok(registeredNames.includes('persona_supplement'))
    const tools = registeredFactory({
      target: { type: 'group', platform: 'qq', botId: 'b1', id: 'g1' },
    })
    assert.ok(tools.some((tool) => tool.name === 'aura-tool-persona_supplement'))
    assert.ok(!tools.some((tool) => tool.name === 'aura-tool-persona_edit_interests'))
    assert.match(currentPersonaText('tester'), /猫、游戏/)
  } finally {
    if (prev === undefined) delete process.env.AURABOT_DATA_DIR
    else process.env.AURABOT_DATA_DIR = prev
    cleanupDir(root)
  }
})

test('#94: 插件详情页在说明和配置项之前展示开关、能力、状态，不再插入适配器覆盖和逐插件过滤器', () => {
  const panel = readFileSync(new URL('../../client/shell/Panel.tsx', import.meta.url), 'utf8')
  const src = readFileSync(new URL('../../client/shell/PanelContent.tsx', import.meta.url), 'utf8')
  assert.match(panel, /<PanelContent\b/)
  assert.match(src, /const pluginControls = [^\n]+=> \(\s*<PluginControls\b/)
  assert.doesNotMatch(panel + '\n' + src, /PluginFilterCard|pluginFilters|AdapterScopeStrip/)
  const sections = [
    ['标题', /className="ab-view-heading"/],
    ['开关', /pluginControls\(pageMod, pageTitle, curTab\.instance\)/],
    ['已注册指令与工具', /className="ab-capabilities"/],
    ['停用提示', /插件已停用。配置可以先保存，启用后生效。/],
    ['启动失败提示', /\{topStartupFailure\}/],
    ['服务提示', /\{notice.text\}/],
    ['使用说明', /curTab.id !== 'database' && usage\}/],
    ['配置项', /<PageView\b/],
  ]
  let previous = -1
  for (const [name, pattern] of sections) {
    const index = src.search(pattern)
    assert.notEqual(index, -1, '缺少' + name)
    assert.ok(index > previous, name + '的展示顺序有误')
    previous = index
  }
})

test('数据库和插件表单的说明紧贴配置，状态和启动入口先展示', () => {
  const db = readFileSync(new URL('../../packages/modules/database/web/Panel.tsx', import.meta.url), 'utf8')
  assert.match(db, /插件已启用，服务已经就绪。[^]*?<\/p>\s*\{usage\}\s*<Seg/)
  const ext = readFileSync(new URL('../../client/tabs/system/ExtensionPage.tsx', import.meta.url), 'utf8')
  assert.match(ext, /<ConflictNotice[^>]*\/>\s*\{usage\}\s*<Card title="实例配置"/)
  assert.match(ext, /ab-page-launch[^]*?最近的报错[^]*?<PluginUsage usage=\{m\.usage\} go=\{go\} \/> : usage\}\s*\{visible\.length/)
})
