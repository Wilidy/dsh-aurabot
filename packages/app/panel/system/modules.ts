import { readLocalFile } from '../local-file.ts'
import type { ToolDefinition } from '../../../../src/tools/index.ts'
import { resolveTurnTool } from '../../../../src/core/llm/tool-turn.ts'
import { registerSchemaFiles } from './schema-files.ts'
import { randomUUID } from 'node:crypto'
import { instanceSettings } from '../../../../src/core/config/plugin-settings.ts'
import { moduleDefaults, resetPreview } from './module-defaults.ts'
import { withSessionOwner } from '../../../../src/core/llm/session-turn.ts'
import { ownerId, ownerRoom } from '../../../../src/core/config/owners.ts'
import { roomKey, roomOf, targetOfRoom } from '../../../../src/core/bot/room.ts'
import { API_VERSION, PKG } from '../../../../src/core/module/index.ts'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { instanceKey } from '../../../../src/core/module/loader.ts'
import { configRevision, publicConfig, mergeFromPanel } from '../../../../src/core/config/index.ts'
import { toolInputError } from '../../../../src/tools/input-check.ts'
import {
  matchesPluginFilter,
  supportsPluginFilter,
  validateFilterExpression,
} from '../../../../src/core/module/filter.ts'
import {
  REGISTRY_URL,
  PAGES_URL,
  LOCAL_REGISTRY,
  localMarketAvailable,
} from '../../../../src/core/module/market/community.ts'

export function registerModuleRoutes({
  http,
  mods,
  getConfig,
  community,
  setConfig,
  log,
  openFolder,
  hub,
  pipeline,
  bots,
}) {
  const { route, query, readBody, send } = http

  registerSchemaFiles(http, mods, getConfig)
  route('/modules/schema-options', async (req) => {
    if (
      req.method !== 'POST' ||
      !/^application\/json(?:\s*;|$)/i.test(req.headers?.['content-type'] || '')
    )
      return { ok: false, message: '请使用 POST JSON 请求' }
    const { source, draft = {} } = await readBody(req)
    if (typeof source !== 'string' || !draft || typeof draft !== 'object' || Array.isArray(draft))
      return { ok: false, message: '无效的候选项请求' }
    try {
      return { ok: true, options: await mods.schemaOptions(source, draft) }
    } catch (error) {
      return { ok: false, message: error.message }
    }
  })

  route('/modules/tool-catalog', () => ({
    ok: true,
    tools: mods.toolCatalog(),
    accounts: (bots?.list() || [])
      .filter((b) => b.status === 'online')
      .map(({ platform, id, selfId }) => ({ platform, botId: id, selfId })),
  }))
  route('/modules', async () => ({
    ok: true,
    dir: mods.dir(),
    safeMode: getConfig().safeMode,
    apiVersion: API_VERSION,
    list: mods.status(),
    prompt: mods.promptFor(''),
  }))
  route('/modules/switch-database', async (req) => {
    if (req.method !== 'POST') return { ok: false, message: '请使用 POST' }
    const { from, to, confirmed } = await readBody(req)
    if (confirmed !== true) return { ok: false, message: '请确认迁移数据库。' }
    const before = getConfig()
    await mods.switchDatabase(from, to)
    mods.testEnabledServices?.(before, getConfig())
    return {
      ok: true,
      config: publicConfig(getConfig(), mods.fields),
      configRevision: configRevision(),
      modules: mods.status(),
    }
  })
  if (process.env.AURABOT_DEV === '1')
    route('/modules/hmr', () => ({ ok: true, ...mods.reloadDiagnostics() }))
  route('/modules/service-health', async (req, res) => {
    const after = Number(query(req).after ?? -1)
    const controller = new AbortController()
    const close = () => controller.abort()
    res.once?.('close', close)
    try {
      return {
        ok: true,
        ...(await mods.healthUpdates(after, controller.signal)),
      }
    } finally {
      res.off?.('close', close)
    }
  })
  route('/modules/service-test', async (req) => {
    if (req.method !== 'POST') return { ok: false, message: '请使用 POST' }
    const { id, account } = await readBody(req)
    const result = await mods.testService(id, account)
    return { ...result, modules: mods.status() }
  })
  route('/modules/instance/copy', async (req) => {
    if (req.method !== 'POST') return { ok: false, message: '请使用 POST' }
    const { id, instance } = await readBody(req)
    const mod = mods.status().find((m) => m.id === id)
    if (!mod?.reusable) return { ok: false, message: '该插件不支持复制配置。' }
    const cfg = getConfig()
    const old = cfg.ext[id] || {}
    const rows = old.instances || []
    if (instance && !rows.some((row) => row.id === instance))
      return { ok: false, message: '原实例已移除' }
    const key = 'copy-' + randomUUID().slice(0, 8)
    const config = structuredClone({
      ...mod.defaults,
      ...instanceSettings(old, mod.settings, instance),
    })
    const modules = { ...cfg.modules }
    if (mod.kind === 'adapter') {
      const currentMod = cfg.modules?.[id] || {}
      const botIds = new Set<string>(
        Array.isArray(currentMod.instanceBotIds) ? currentMod.instanceBotIds : [],
      )
      if (!currentMod.baseDisabled) botIds.add(id)
      botIds.add(instanceKey(id, key))
      modules[id] = { ...currentMod, instanceBotIds: [...botIds] }
    }
    setConfig({
      ...cfg,
      modules,
      ext: {
        ...cfg.ext,
        [id]: {
          ...old,
          instances: [...rows, { id: key, enabled: false, config }],
        },
      },
    })
    return { ok: true, instance: key }
  })
  route('/modules/community', async (req) => {
    try {
      return {
        ok: true,
        ...(await community.list({ force: query(req).force === '1' })),
      }
    } catch (error) {
      return { ok: false, message: error.message, list: [] }
    }
  })
  route('/modules/scripts/market', async (req) => {
    try {
      return {
        ok: true,
        ...(await community.listMarketScriptsInfo(query(req).force === '1')),
      }
    } catch (error) {
      return { ok: false, message: error.message, scripts: [] }
    }
  })
  route('/modules/scripts/market/preview', async (req) => {
    try {
      const q = query(req)
      return {
        ok: true,
        ...(await community.scriptFile(String(q.id || ''), String(q.sha256 || ''))),
      }
    } catch (error) {
      return { ok: false, message: error.message }
    }
  })
  route('/modules/scripts/import', async (req) => {
    const { filename, raw } = await readLocalFile(req, http.readRaw, /\.m?js$/i)
    return community.importScript(filename, raw)
  })
  route('/modules/scripts/market/install', async (req) => {
    if (req.method !== 'POST') return { ok: false, message: '请使用 POST' }
    const b = await readBody(req)
    return {
      ...((await community.installScript(String(b.id || ''), String(b.sha256 || ''))) as Record<
        string,
        any
      >),
      modules: mods.status(),
    }
  })
  route('/modules/scripts/market/remove', async (req) => {
    if (req.method !== 'POST') return { ok: false, message: '请使用 POST' }
    const b = await readBody(req)
    return {
      ...((await community.removeScript(String(b.id || ''), {
        purge: b.purge === true,
      })) as Record<string, any>),
      modules: mods.status(),
    }
  })
  route('/modules/builtins', () => ({
    ok: true,
    list: mods.builtinInventory(),
  }))
  route('/modules/builtins/install-state', async (req) => {
    if (req.method !== 'POST') return { ok: false, message: '请使用 POST' }
    const { id, installed, purge } = await readBody(req)
    if (typeof installed !== 'boolean') return { ok: false, message: '安装状态无效' }
    return {
      ...(await mods.setBuiltinInstalled(id, installed, purge === true)),
      modules: mods.status(),
    }
  })
  route('/modules/tutorial', async () => {
    try {
      return {
        ok: true,
        text: readFileSync(join(PKG, 'sdk', 'API.md'), 'utf8'),
      }
    } catch (error) {
      return { ok: false, message: '教程文件不见了' }
    }
  })
  route('/modules/community/progress', async () => ({
    ok: true,
    progress: community.progress(),
  }))
  route('/modules/community/update-many', async (req) => {
    if (req.method !== 'POST') return { ok: false, message: '请使用 POST' }
    return community.updateMany((await readBody(req)).items)
  })
  route('/modules/community/versions', async (req) => ({
    ok: true,
    versions: await community.versions(String((await readBody(req)).id || '')),
  }))
  route('/modules/community/install', async (req) => {
    const b = await readBody(req)
    return {
      ...((await community.install(String(b.id || ''), {
        confirmReplace: b.confirmReplace === true,
        version: b.version,
        from: b.from,
      })) as Record<string, any>),
      modules: mods.status(),
    }
  })
  route('/modules/community/remove', async (req) => {
    const b = await readBody(req)
    return {
      ...((await community.remove(String(b.id || ''), {
        purge: b.purge === true,
      })) as Record<string, any>),
      modules: mods.status(),
    }
  })
  route('/modules/remove', async (req) => {
    const b = await readBody(req)
    return {
      ...(await mods.remove(String(b.id || ''), { purge: b.purge === true })),
      list: mods.status(),
    }
  })

  route('/panel/market/registry', async (req) => {
    if (String(req?.method || 'GET').toUpperCase() === 'POST') {
      const b = await readBody(req)
      const u = String(b.registryUrl ?? '')
        .trim()
        .slice(0, 1000)
        .replace(/\/+$/, '')
      if (u === LOCAL_REGISTRY && !localMarketAvailable())
        return { ok: false, message: '尚未生成本机开发市场' }
      if (u && u !== LOCAL_REGISTRY && !/^https?:\/\//i.test(u))
        return {
          ok: false,
          message: '要填 http(s):// 开头的完整地址，如 https://example.com/registry/index.json',
        }
      setConfig(mergeFromPanel(getConfig(), { ext: { market: { registryUrl: u } } }))
      log.info(`面板已保存模块市场地址｜${u || '（留空，回到内置 GitHub 索引）'}`)
      return {
        ok: true,
        registryUrl: community.registryUrl(),
        message: '已保存市场设置',
      }
    }
    return {
      ok: true,
      registryUrl: community.registryUrl(),
      default: REGISTRY_URL,
      sources: [
        {
          id: 'github',
          label: 'GitHub 官方源',
          url: REGISTRY_URL,
          note: '默认；海外直连，国内偶尔慢',
        },
        {
          id: 'pages',
          label: 'GitHub Pages',
          url: PAGES_URL,
          note: '市场构建发布的同版索引',
        },
        ...(localMarketAvailable()
          ? [{ id: 'local', label: '本机开发市场', url: LOCAL_REGISTRY }]
          : []),
        {
          id: 'custom',
          label: '自定义',
          url: '',
          note: '自建索引 / ghproxy 中转 / 内网部署',
        },
      ],
    }
  })
  route('/modules/default-settings', async (req) => {
    const { id } = await readBody(req)
    const mod = mods.status().find((m) => m.id === id)
    return mod
      ? {
          ok: true,
          ...moduleDefaults(mod, getConfig()),
          preview: resetPreview(mod, getConfig(), mods.fields),
        }
      : { ok: false, message: '找不到这个插件' }
  })
  route('/modules/reload', async (req) => {
    const id = String((await readBody(req)).id || '')
    if (!id) {
      await mods.sync()
      return { ok: true, message: '检查过了', list: mods.status() }
    }
    const m = await mods.reload(id)
    return {
      ok: Boolean(m && !m.error),
      message: m?.error ? '加载失败：' + m.error : '重新加载好了',
      list: mods.status(),
    }
  })
  route('/modules/create', async (req) => {
    const b = await readBody(req)
    const r = mods.create(String(b.id || '').trim(), String(b.name || '').trim())
    if (r.ok) await mods.sync()
    return {
      ...r,
      list: mods.status(),
      prompt: r.ok ? mods.promptFor(String(b.id).trim()) : '',
    }
  })
  route('/modules/prompt', async (req) => ({
    ok: true,
    prompt: mods.promptFor(String(query(req).id || '')),
  }))
  route('/modules/open', async (req) => {
    const id = String(query(req).id || '')
    return openFolder(id ? join(mods.dir(), id) : mods.dir())
  })

  const simScope = () => roomOf(ownerRoom(getConfig())) ?? { platform: 'sandbox', botId: 'sim' }
  const simChat = (b, bot = null) => {
    const scope = bot ? { platform: bot.platform, botId: bot.id } : simScope()
    const configured = bot
      ? getConfig().owners?.find(
          (o) => o.platform === bot.platform && (!o.botId || o.botId === bot.id),
        )?.userId
      : ownerId(getConfig())
    const owner = b.as !== 'other' && !!configured
    const userId = owner ? configured : '10001'
    const group = b.kind === 'group'
    const groupId = String(b.groupId || getConfig().allow.groups[0] || '10002')
    return {
      owner,
      userId,
      chat: group
        ? {
            chatId: roomKey({ ...scope, type: 'group', id: groupId }),
            kind: 'group',
            groupId,
            userId,
          }
        : {
            chatId: roomKey({ ...scope, type: 'private', id: userId }),
            kind: 'private',
            userId,
          },
    }
  }

  const sentLines = (sent) =>
    sent.map((s) => ({
      chatId: s.chatId,
      note: s.note,
      text: s.message.some((part) => part.type === 'text')
        ? s.message
            .map((part) =>
              part.type === 'text'
                ? part.attrs.content
                : part.type === 'quote'
                  ? ''
                  : `[${part.type}]`,
            )
            .join('')
        : s.note,
    }))
  route('/modules/simulate', async (req) => {
    const b = await readBody(req)
    const { owner, userId, chat } = simChat(b)
    const text = String(b.text || '')
    const steps = []
    const msg = {
      ...chat,
      nickname: owner ? getConfig().ownerName || '主人' : '路人',
      role: '',
      messageId: 'sim',
      text,
      mentioned: Boolean(b.mentioned),
      replyId: '',
      images: [],
      stickers: [],
      records: [],
      forwards: [],
      raw: { simulated: true },
    }
    const { sent } = await hub.capture(
      async () => {
        if (text) {
          const cmd = pipeline.resolve(text)
          if (cmd) {
            steps.push(
              `这是指令 /${cmd.name}${cmd.module ? '（模块「' + cmd.module + '」）' : ''}，需要 ${cmd.authority} 级；模拟里不执行，请在沙盒里试`,
            )
          } else if (await mods.claim('chat/message', msg)) {
            steps.push('有模块接管了这条消息，她不会再回')
          } else {
            steps.push('没有模块接管，这条会交给她（模拟里不会真的让她想）')
          }
        }
        if (b.reply) {
          const items = await hub.deliver(chat.chatId, String(b.reply), {
            simulate: true,
          })
          steps.push(
            items ? `她的回复经过模块改写后拆成 ${items.length} 条` : '她的回复被模块拦下了，不发',
          )
        }
      },
      { simulate: true },
    )
    return { ok: true, steps, sent: sentLines(sent) }
  })
  async function simulatedTools(input) {
    const bot = input.botId && bots?.get(input.botId, input.platform)
    if (
      input.botId &&
      (!input.platform ||
        bot?.status !== 'online' ||
        bot.platform !== input.platform ||
        (input.selfId && bot.selfId !== input.selfId))
    )
      return null
    const { owner, userId, chat } = simChat(input, bot)
    const target = targetOfRoom(chat.chatId)
    const selfId = bot?.selfId || (target && bots?.get(target.botId, target.platform)?.selfId)
    const sessionId = 'sim-' + randomUUID()
    const session = {
      userId,
      platform: target?.platform,
      type: target?.type,
      channelId: target?.id,
      selfId,
      get authority() {
        if (!target) return 0
        const rank =
          mods.services
            .get('session-authority')
            ?.read(
              { platform: target.platform, botId: target.botId },
              { type: target.type, channelId: target.id, userId },
            ) ?? 0
        return owner ? rank : Math.min(rank, 1)
      },
    }
    const fromOwner = () => session.authority === 5
    const level = fromOwner() && chat.kind === 'private' ? 'full' : 'social'
    const tools = await withSessionOwner(sessionId, fromOwner, async () =>
      mods.buildTools(
        {
          chat,
          target,
          level,
          sessionId,
          session,
          actors: () => [userId],
          selfId,
          images: [],
        },
        false,
        (rec) =>
          (!input.instance || rec.key === input.instance) &&
          (!supportsPluginFilter(rec.source === 'builtin', rec.def.filter) ||
            matchesPluginFilter(getConfig().pluginFilters?.[rec.moduleId], session)),
      ),
    )
    return {
      level,
      tools,
      sessionId,
      fromOwner,
      authority: session.authority,
      target,
      scopeKey: JSON.stringify([chat.chatId, userId, selfId, session.authority]),
    }
  }

  route('/modules/tools', async (req) => {
    const context = await simulatedTools(query(req))
    if (!context) return { ok: false, message: '机器人已离线或账号已变更，请重新选择。' }
    const { level, tools, authority, target, scopeKey } = context
    return {
      ok: true,
      authority,
      target,
      scopeKey,
      level,
      list: tools.map((t) => ({
        name: t.name,
        description: t.description,
        parameters: t.parameters,
      })),
    }
  })
  route('/modules/tool', async (req) => {
    if (req.method !== 'POST') return { ok: false, message: '请使用 POST 请求' }
    const b = await readBody(req)
    if (!b || typeof b.name !== 'string' || !b.name.trim())
      return { ok: false, message: '请选择工具。' }
    const context = await simulatedTools(b)
    if (!context) return { ok: false, message: '机器人已离线或账号已变更，请重新选择。' }
    if (b.scopeKey !== undefined && context.scopeKey !== b.scopeKey)
      return { ok: false, message: '目标会话或权限已变化，请刷新工具后重试。' }
    const { tools, sessionId, fromOwner } = context
    const tool = resolveTurnTool<ToolDefinition>(tools, b.name)
    if (!tool) return { ok: false, message: `这个场合没有 ${b.name} 这个工具` }
    const args = b.args === undefined ? {} : b.args
    const problem = toolInputError(args, b.instance ? tool.parameters : undefined)
    if (problem) return { ok: false, message: problem }
    try {
      const { result, sent } = await hub.capture(
        () => withSessionOwner(sessionId, fromOwner, () => tool.execute(args, {})),
        { simulate: true },
      )
      return { ok: true, result, sent: sentLines(sent) }
    } catch (error) {
      return { ok: false, message: error instanceof Error ? error.message : '工具执行失败。' }
    }
  })
  route('/modules/panel', async (req, res) => {
    const src = mods.panelSource(String(query(req).id || ''))
    if (src === null) return send(res, 404, '')
    send(res, 200, src, 'text/javascript; charset=utf-8')
  })
  route('/panel/plugin-filter/generate', async (req) => {
    if (req.method !== 'POST') return { ok: false, message: '请使用 POST 请求' }
    const body = await readBody(req)
    const prompt = String(body?.prompt ?? '').trim()
    if (!prompt) return { ok: false, message: '请先输入过滤需求描述' }
    const llm = mods.services.get('llm') as
      | {
          generate?: (opts: { system?: string; text: string }) => Promise<string>
        }
      | undefined
    if (!llm || typeof llm.generate !== 'function') {
      return {
        ok: false,
        message: '当前尚未就绪可用的对话模型，请先在「模型」中配置模型',
      }
    }
    const system = [
      '你是 AuraBot 插件过滤规则生成器。根据用户的自然语言需求，仅输出一条合法的 JavaScript 布尔表达式（不要输出 if 关键字、不要输出代码块、不要输出任何解释或多余文字）。',
      '可用变量（均为 session 字段）：',
      '- session.isDirect：布尔值，true 表示私聊，false 表示群聊/频道',
      '- session.guildId：字符串，当前群组 ID（私聊时为空字符串）',
      '- session.channelId：字符串，当前频道/会话 ID（群聊时通常等于群组 ID）',
      '- session.userId：字符串，发送者用户 ID',
      '- session.selfId：字符串，当前机器人自身 ID',
      '- session.platform：字符串，平台名（如 onebot、qq、telegram、sandbox）',
      '- session.authority：数字 0~5（0 封禁，1 普通用户，2 熟人，3 信任成员，4 管理员，5 主人）。全局分级权限还会限制可用工具与指令。',
      '允许的语法：&&、||、!、===、!==、>=、<=、>、<、小括号、字符串/数字/布尔字面量、字面量数组 .includes(...)，以及字符串 .includes(...) / .startsWith(...) / .endsWith(...)。',
      '逻辑约定：表达式返回 true 表示放行并触发插件，返回 false 表示拦截不触发。',
      '示例 1：仅主人可用 -> session.authority >= 5',
      "示例 2：在群 123 能触发，群 234 不能触发，群 456 里的用户 A 不能触发，其他人都可以触发 -> session.guildId !== '234' && !(session.guildId === '456' && session.userId === 'A')",
      "示例 3：只在群 1001 和群 1002 触发 -> ['1001', '1002'].includes(session.guildId)",
    ].join('\n')
    try {
      const raw = await llm.generate({ system, text: prompt })
      const checked = validateFilterExpression(raw)
      if (checked.ok === false) {
        return {
          ok: false,
          message: `生成的规则未能通过校验（${checked.error}），请换种更具体的描述重试`,
        }
      }
      return { ok: true, prompt, expression: checked.expression }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      return { ok: false, message: `生成过滤规则失败：${message}` }
    }
  })
}
