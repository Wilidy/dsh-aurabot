import { registerIdentityRoutes } from './identity.ts'
import { changePermissions } from '../../../../src/chat/policy/rules/permission.ts'
import { normalizeCommandOverride } from '../../../../src/core/pipeline/overrides.ts'

export function registerPermissionRoutes({
  http,
  logger,
  pipeline,
  getConfig,
  setConfig,
  bots,
  directory,
}) {
  registerIdentityRoutes(http, directory)
  const { route, query, readBody } = http

  route('/logs', async (req) => {
    const q = query(req)
    return {
      ok: true,
      entries: logger.recent(Number(q.limit) || 300, {
        level: (q.level || '') as never,
        area: q.area || '',
      }),
    }
  })

  route('/persona/targets', async (req) => {
    const { platform, botId, groupsOnly } = query(req)
    const rows = directory.conversationTargets(platform, botId || '', groupsOnly === '1')
    const online = bots
      .list()
      .filter((b) => b.platform === platform && (!botId || b.id === botId) && b.status === 'online')
    await Promise.all(
      online.map(async (b) => {
        const [friends, guilds] = await Promise.all([
          groupsOnly === '1' ? [] : b.getFriendList().catch(() => []),
          b.getGuildList().catch(() => []),
        ])
        for (const f of friends) {
          const key = 'private:' + f.id
          const known = rows.get(key)
          if (!known || known.name === f.id)
            rows.set(key, { kind: 'private', id: f.id, name: f.name || f.id })
        }
        const put = (id, name) => {
          const key = rows.has('channel:' + id) ? 'channel:' + id : 'group:' + id
          const known = rows.get(key)
          rows.set(key, { kind: known?.kind || 'group', id, name: known?.name && known.name !== id ? known.name : name || id })
        }
        if (b.protocol === 'onebot' || b.protocol === 'onebot-v11') {
          for (const g of guilds) put(g.id, g.name)
          return
        }
        for (let i = 0; i < guilds.length; i += 4) {
          const batch = guilds.slice(i, i + 4)
          const channels = await Promise.all(batch.map(g => b.getChannelList(g.id).catch(() => [])))
          batch.forEach((g, index) => {
            const texts = channels[index].filter(c => c.type === 'text')
            if (!texts.length) put(g.id, g.name)
            for (const c of texts) put(c.id, c.name || (c.id === g.id ? g.name : ''))
          })
        }
      }),
    )
    return { ok: true, rows: [...rows.values()] }
  })
  route('/commands', async () => ({ ok: true, list: pipeline.list() }))
  route('/commands/save', async (req) => {
    if (
      req.method !== 'POST' ||
      !/^application\/json(?:\s*;|$)/i.test(String(req.headers?.['content-type'] || ''))
    )
      return { ok: false, message: '指令设置需要 POST JSON 请求' }
    const body = (await readBody(req)) || {}
    const name = String(body.name || '').trim()
    if (!name) return { ok: false, message: '缺少指令名称' }
    const cur = getConfig()
    const nextCommands = { ...(cur.commands || {}) }
    if (body.reset === true || body.override === null) {
      delete nextCommands[name]
    } else {
      const normalized = normalizeCommandOverride(body.override)
      if (normalized) nextCommands[name] = normalized
      else delete nextCommands[name]
    }
    setConfig({ ...cur, commands: nextCommands })
    return { ok: true, list: pipeline.list(), commands: getConfig().commands }
  })
  route('/permissions/subject', async (req) => {
    if (
      req.method !== 'POST' ||
      !/^application\/json(?:\s*;|$)/i.test(String(req.headers?.['content-type'] || ''))
    )
      return { ok: false, message: '权限修改需要 POST JSON 请求' }
    const body = await readBody(req)
    if (body?.kind !== 'group') return { ok: false, message: '仅支持群聊设置' }
    const result = changePermissions(getConfig(), body || {}, pipeline.list())
    if (!result.ok) return result
    setConfig(result.config)
    return { ok: true }
  })
  route('/permissions/access-names', async () => {
    const access = getConfig().inboundAccess || {}
    const names: Record<string, string> = {}
    const resolve = async (
      users: boolean,
      rules: Array<{ platform: string; botId?: string; id: string }>,
    ) => {
      const byId = new Map<string, Set<string>>()
      const remember = (platform: string, botId: string, id: string, label: string) => {
        if (!label || label === id) return
        for (const [source, scope] of [
          [platform, botId],
          [platform, ''],
          ['*', ''],
        ]) {
          const key = JSON.stringify([users, source, scope, id])
          if (!byId.has(key)) byId.set(key, new Set())
          byId.get(key).add(label)
        }
      }
      const keyOf = (rule) => JSON.stringify([users, rule.platform, rule.botId || '', rule.id])
      const exact = rules.filter((r) => !r.id.includes('*'))
      if (!exact.length) return
      const wanted = new Set(exact.map((rule) => rule.id))
      for (const row of directory.labelsFor(wanted, users))
        remember(row.platform, row.botId, row.id, row.label)
      const online = bots.list().filter((bot) => bot.status === 'online')
      await Promise.all(
        online.map(async (bot) => {
          const missing = exact.filter(
            (r) =>
              (r.platform === bot.platform || (r.platform === '*' && online.length === 1)) &&
              (!r.botId || r.botId === bot.id) &&
              !byId.has(keyOf(r)),
          )
          if (!missing.length) return
          const ids = new Set(missing.map((r) => r.id))
          try {
            const contacts = users ? await bot.getFriendList() : await bot.getGuildList()
            for (const row of contacts)
              if (ids.has(row.id)) remember(bot.platform, bot.id, row.id, row.name || row.nick)
          } catch {
          }
        }),
      )
      for (const rule of exact) {
        const key = keyOf(rule)
        const found = byId.get(key)
        if (found?.size === 1) names[key] = [...found][0]
      }
    }
    await Promise.all([
      resolve(true, [...(access.privateUsers || []), ...(access.blockedUsers || [])]),
      resolve(false, [...(access.groups || []), ...(access.blockedGroups || [])]),
    ])
    return { ok: true, names }
  })
}
