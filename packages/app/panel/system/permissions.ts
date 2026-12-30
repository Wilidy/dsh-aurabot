import { targetText, validTarget } from '../../../../src/core/config/shape/targets.ts'
import { isOwnerOf } from '../../../../src/core/config/owners.ts'
import { isHostOwner } from '../../../../src/core/runtime/host-owner.ts'
import { changeChatList, changeAccess, diagnose } from '../../../../src/core/config/access-policy.ts'
import { accessRules, hasFullAccess } from '../../../../src/core/config/permissions.ts'
import { validInboundAccess } from '../../../../src/chat/inbound/filter/global-access.ts'
import { registerIdentityRoutes } from './identity.ts'
import { changePermissions } from '../../../../src/chat/policy/rules/permission.ts'
import { normalizeCommandOverride } from '../../../../src/core/pipeline/overrides.ts'

export function registerPermissionRoutes({
  http, ctx, adapterRegistry, mods,
  logger,
  pipeline,
  getConfig,
  setConfig,
  bots,
  directory,
}) {
  registerIdentityRoutes(http, directory, () => logger?.child?.('access').info('控制台已修改用户等级或备注'))
  const { route, query, readBody } = http

  route('/permissions/effective', async req => {
    if (!isHostOwner(ctx, req)) return { ok: false, message: '仅控制台所有者可以查看匹配结果' }
    if (req.method !== 'POST' || !/^application\/json(?:\s*;|$)/i.test(req.headers?.['content-type'] || ''))
      return { ok: false, message: '需要 POST JSON 请求' }
    try {
      const { current, channel, userId: sender, test } = await readBody(req)
      const bot = current ? bots.get(current.botId, current.platform) :
        validTarget('channel', channel) && bots.list().find(b => b.platform === channel.platform &&
          b.selfId === channel.selfId && mods.adapterUuid(b.platform, b.id) === channel.adapterId)
      if (!bot || bot.status !== 'online' || bot.selfId !== (current || channel).selfId)
        throw Error('机器人已离线或已更换账号')
      const { platform, id: botId } = bot
      const type = current ? current.type : channel.type
      const id = current ? current.room : channel.channelId
      const guildId = current ? current.guildId : channel.guildId
      const userId = type === 'private' ? id : sender || undefined
      if (!['group','channel','private'].includes(type) || !targetText(id) ||
          (guildId !== undefined && !targetText(guildId)) || (userId !== undefined && !targetText(userId)))
        throw Error('请选择会话并检查用户 ID')
      const subject = { platform, botId, channelId: type === 'private' ? undefined : id, userId }
      const access = userId ? diagnose(getConfig(), directory, subject,
        adapterRegistry.instanceOf(platform, botId) || botId, type) : undefined
      const input = { bot, platform, botId, target: { platform, botId, type, id },
        type, channelId: id, userId, guildId, authority: access?.rank }
      if (test) return { ok: true, ...mods.testScope(input, test) }
      const result = mods.inspectScope(input)
      return { ok: true, ...result, stages: access?.stages, admitted: access?.admitted, role: access?.role,
        chatAllowed: access?.decisions?.find(d => d.feature === 'chat')?.allowed }
    } catch (error) { return { ok: false, message: error.message } }
  })

  route('/permissions/policy', async req => {
    if (!isHostOwner(ctx, req)) return { ok: false, message: '仅控制台所有者可以管理权限' }
    const summary = () => ({
      ok: true, recent: logger?.recent?.(15, {area:'access'}) || [], rules: accessRules(getConfig().accessRules), policies: getConfig().commandPolicies ?? [],
    })
    if (req.method === 'GET') return summary()
    if (req.method !== 'POST' || !/^application\/json(?:\s*;|$)/i.test(req.headers?.['content-type'] || ''))
      return { ok: false, message: '需要 POST JSON 请求' }
    const data = await readBody(req)
    const { platform, botId, userId, channelId, action } = data || {}
    const subject = { platform, botId, userId, channelId }
    const cfg = getConfig()
    try {
      const report = () => {
        const result = diagnose(getConfig(), directory, subject, adapterRegistry.instanceOf(platform, botId) || botId)
        if (mods?.accepts && result.admitted) {
          const kind = channelId ? directory.conversationTargets(platform,botId,true).get('channel:' + channelId)?.kind || 'group' : 'private'
          const target = {platform,botId,type:kind,id:channelId || userId}
          const input = {target, userId, authority:result.rank, bot:bots.get(botId, platform)}
          const allowed = mods.accepts(undefined, input)
          result.stages.push({label:'接入分组过滤器',allowed})
          result.admitted = allowed
        }
        return result
      }
      if (action === 'diagnose') return { ok: true, report: report() }
      if (action === 'level') {
        if (!userId || !platform || !botId || channelId || ![0,1,2,3,4].includes(data.level) ||
            isOwnerOf(cfg,userId,platform,botId)) throw Error('五级主人请通过机器人私聊验证管理')
        report()
        await directory.grantFromConsole({platform,botId,kind:'user',id:userId},data.level)
        logger?.child?.('access').info('控制台已设置用户为 ' + data.level + ' 级')
        return {...summary(), report:report(), message:'用户等级已更新'}
      }
      if (action === 'list') {
        const { kind, block, add } = data
        if (!['private','group'].includes(kind) || typeof block !== 'boolean' || typeof add !== 'boolean')
          throw Error('请选择名单操作')
        const before = report()
        const id = kind === 'group' ? channelId : userId
        if (!id || (kind === 'private' && (block === add) && before.rank === 5))
          throw Error('不能移除主人的访问权限')
        const inboundAccess = changeChatList(cfg.inboundAccess, {platform, botId}, block, kind, id, add)
        if (!validInboundAccess(inboundAccess)) throw Error('无效的名单 ID')
        if (inboundAccess !== cfg.inboundAccess) setConfig({ ...cfg, inboundAccess })
        return { ok: true, report: report(), message: inboundAccess === cfg.inboundAccess ? '名单无需变更' : '名单已更新' }
      }
      if (userId && action !== 'inherit' && hasFullAccess(report().rank)) throw Error('4 级及以上拥有完整权限')
      setConfig(changeAccess(cfg, subject, data))
      return { ...summary(), ...(userId && { report: report() }), message: '已保存权限' }
    } catch (error) { return { ok: false, message: error.message } }
  })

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
      // Only private contacts need a friend-list fallback. Channel names come from the Satori directory.
      if (users) await Promise.all(bots.list().filter(b => b.status === 'online').map(async b => {
        const missing = new Set(exact.filter(r => (r.platform === b.platform || r.platform === '*') &&
          (!r.botId || r.botId === b.id) && !byId.has(keyOf(r))).map(r => r.id))
        if (!missing.size) return
        try {
          for (const row of await b.getFriendList())
            if (missing.has(row.id)) remember(b.platform, b.id, row.id, row.name || row.nick)
        } catch {}
      }))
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
