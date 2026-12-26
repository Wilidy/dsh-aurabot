import type { Database } from 'minato'
import type { ChannelNickname } from '../../types/plugin/database.ts'
import { importLegacyTables } from './migrations/sqlite.ts'
import type { ConnectedBot } from '../../types/adapter/protocol.ts'
import type { TargetType } from '../../types/core/target.ts'
import { listMembership, type InboundAccess } from '../../chat/inbound/filter/global-access.ts'
import { accountOwners, isOwnerOf, type Owner } from '../config/owners.ts'
import { permits } from '../config/permissions.ts'

export type SubjectKind = 'user' | TargetType
export interface SubjectKey {
  platform: string
  botId: string
  kind: SubjectKind
  id: string
}
interface IdentityRow extends SubjectKey {
  name: string
  alias: string
  nickname: string
  level: number | null
  seen: number
  channelId: string[]
  botReviewed: boolean
  is_bot: boolean
  channelNicknames: ChannelNickname[]
}
type Scope = Pick<SubjectKey, 'platform' | 'botId'>
type Incoming = {
  type: TargetType
  channelId: string
  userId: string
  userName?: string
  memberName?: string
  author?: { isBot?: boolean; name?: string; nick?: string }
  channelName?: string
}
type OwnerConfig = { owners?: Owner[]; inboundAccess?: InboundAccess }

declare module 'minato' {
  interface Tables {
    identity_subject: IdentityRow
  }
}

export const identityModel = {
  platform: 'string',
  botId: 'string',
  kind: 'string',
  id: 'string',
  name: 'string',
  alias: 'string',
  nickname: 'string',
  level: { type: 'integer', nullable: true, initial: null },
  seen: 'double',
  channelId: { type: 'json', initial: [] },
  botReviewed: { type: 'boolean', initial: false },
  is_bot: { type: 'boolean', initial: false },
  channelNicknames: { type: 'json', initial: [] },
} as const
export const identityKeys = ['platform', 'botId', 'kind', 'id'] as const
const keyOf = (key: SubjectKey) => JSON.stringify(identityKeys.map((k) => key[k]))
function normalizeChannelIds(raw: unknown): string[] {
  let source = raw
  if (typeof source === 'string') {
    const trimmed = source.trim()
    if (!trimmed) return []
    try {
      source = JSON.parse(trimmed)
    } catch {
      return []
    }
  }
  if (!Array.isArray(source)) return []
  const out: string[] = []
  const seen = new Set<string>()
  for (const item of source) {
    const id = String(item ?? '').trim()
    if (!id || seen.has(id)) continue
    seen.add(id)
    out.push(id)
  }
  return out
}
function channelLabel(name: unknown, id: string) {
  const text = typeof name === 'string' ? name.trim() : ''
  return text === id ? '' : text
}

function normalizeNicknames(raw: unknown): ChannelNickname[] {
  if (!Array.isArray(raw)) return []
  return raw.filter((item) =>
    (item?.type === 'group' || item?.type === 'channel') &&
    typeof item.channelId === 'string' && item.channelId &&
    typeof item.nickname === 'string' && item.nickname.trim(),
  )
}

type Patch = Partial<Omit<IdentityRow, keyof SubjectKey>>
type Change = { key: SubjectKey; patch: Patch | null }

export function createIdentityDirectory(
  location: () => string,
  config: () => OwnerConfig,
  updateOwners?: (owners: Owner[]) => void,
  authorityChanged?: () => void,
) {
  let db: Database | undefined
  const rows = new Map<string, IdentityRow>()
  const resolving = new Map<string, Promise<void>>()
  const retryAfter = new Map<string, number>()
  let closed = false
  let tail: Promise<unknown> = Promise.resolve()
  type Observation = { scope: Scope; message: Incoming }
  let observing: { queued: Observation[]; done: Promise<void> } | undefined
  function publish(changes: Change[]) {
    for (const { key, patch } of changes) {
      const id = keyOf(key)
      if (!patch) rows.delete(id)
      else {
        const next: IdentityRow = {
          name: '',
          nickname: '',
          alias: '',
          level: null,
          seen: 0,
          channelId: [],
          botReviewed: false,
          is_bot: false,
          channelNicknames: [],
          ...rows.get(id),
          ...key,
          ...patch,
        }
        if (patch.channelId) next.channelId = normalizeChannelIds(next.channelId)
        rows.set(id, next)
      }
    }
  }
  async function attach(service: Database) {
    if (closed) throw Error('身份目录已关闭')
    service.extend('identity_subject', identityModel as any, { primary: [...identityKeys] })
    await service.prepared()
    const migrate = (row: any, tx: Database, version: number) =>
      tx.upsert('identity_subject', [
        {
          platform: row.platform,
          botId: row.botId,
          kind: row.kind,
          id: row.id,
          name: row.name || '',
          alias: row.alias || '',
          nickname: row.nickname || '',
          seen: row.seen || 0,
          level: !version && row.kind === 'user' && row.level > 3 ? 3 : row.level,
          channelId: normalizeChannelIds(row.channelId),
          is_bot: row.is_bot === true || row.is_bot === 1,
          channelNicknames: normalizeNicknames(row.channelNicknames),
        },
      ])
    await importLegacyTables(service, location(), 'identity-subjects', {
      users: migrate,
      channels: migrate,
    })
    await service.withTransaction(async (tx) => {
      for (const binding of config().owners || []) {
        const key = {
          platform: binding.platform,
          botId: binding.botId || '',
          kind: 'user' as const,
          id: binding.userId,
        }
        if (!(await tx.get('identity_subject', key)).length)
          await tx.create('identity_subject', { ...key, channelId: [] })
      }
    })
    const entries = await service.get('identity_subject', {})
    rows.clear()
    for (const entry of entries)
      rows.set(keyOf(entry), {
        ...entry,
        is_bot: Boolean(entry.is_bot),
        channelId: normalizeChannelIds(entry.channelId),
        channelNicknames: normalizeNicknames(entry.channelNicknames),
      })
    db = service
    return () => {
      if (db === service) {
        observing = undefined
        db = undefined
        rows.clear()
        resolving.clear()
        retryAfter.clear()
      }
    }
  }
  function update<T>(
    fn: (change: (key: SubjectKey, patch: Patch | null) => void) => T,
    after?: (result: T) => void,
  ): Promise<T> {
    const service = db
    observing = undefined
    const pending = tail.then(async () => {
      if (!service || service !== db || closed) throw Error('身份数据库未就绪')
      const changes: Change[] = []
      const result = fn((key, patch) => changes.push({ key, patch }))
      if (changes.length)
        await service.withTransaction(async (tx) => {
          for (const { key, patch } of changes) {
            if (patch) await tx.upsert('identity_subject', [{ ...key, ...patch }])
            else await tx.remove('identity_subject', key)
          }
        })
      if (service === db) {
        publish(changes)
        if (changes.some(({ patch }) => !patch || Object.hasOwn(patch, 'level'))) authorityChanged?.()
      }
      after?.(result)
      return result
    })
    tail = pending.catch(() => {})
    return pending
  }
  function flushObservations(queued: Observation[], change: (key: SubjectKey, patch: Patch) => void) {
    const seen = Date.now()
    const pending = new Map<string, { key: SubjectKey; patch: Patch }>()
    function observeRow(key: SubjectKey, name: string, member?: ChannelNickname, bot = false) {
      const token = keyOf(key)
      const current = rows.get(token)
      const patch = pending.get(token)?.patch ?? {}
      if (name && name !== (patch.name ?? current?.name)) patch.name = name
      if (bot && !current?.botReviewed && !current?.is_bot && !owner(key)) patch.is_bot = true
      if (member) {
        const { channelId, type, nickname } = member
        const ids = patch.channelId ?? current?.channelId ?? []
        if (!ids.includes(channelId)) patch.channelId = [...ids, channelId]
        if (nickname) {
          const names = patch.channelNicknames ?? current?.channelNicknames ?? []
          const index = names.findIndex((item) => item.channelId === channelId && item.type === type)
          if (names[index]?.nickname !== nickname) {
            patch.channelNicknames = [...names]
            patch.channelNicknames[index < 0 ? names.length : index] = member
          }
        }
      }
      if (current && seen - current.seen < 60_000 && !Object.keys(patch).length) return
      patch.seen = seen
      pending.set(token, { key, patch })
    }
    for (const { scope, message } of queued) {
      const { userId, channelId, type } = message
      const shared = type === 'group' || type === 'channel'
      const account = message.author?.name || message.author?.nick || message.userName
      const nickname = channelLabel(message.memberName || message.userName, userId)
      observeRow(
        { ...scope, kind: 'user', id: userId },
        channelLabel(account, userId),
        shared && channelId ? { type, channelId, nickname } : undefined,
        message.author?.isBot === true,
      )
      observeRow({ ...scope, kind: type, id: channelId }, channelLabel(message.channelName, channelId))
    }
    for (const { key, patch } of pending.values()) change(key, patch)
  }
  function levels(key: SubjectKey) {
    return [
      rows.get(keyOf(key)),
      ...(key.botId ? [rows.get(keyOf({ ...key, botId: '' }))] : []),
    ].filter((r): r is IdentityRow => r?.level != null)
  }
  function owner(key: SubjectKey) {
    return key.kind === 'user' && (isOwnerOf(config(), key.id, key.platform, key.botId) ||
      accountOwners(config(), key.platform, key.botId).some(row => row.userId === key.id))
  }
  function level(key: SubjectKey): number {
    if (!db || closed || key.kind !== 'user') return 0
    const membership = listMembership(
      config().inboundAccess,
      { platform: key.platform, id: key.botId },
      {
        type: 'private',
        userId: key.id,
        channelId: key.id,
      },
    )
    if (membership === 'blacklisted') return 0
    if (owner(key)) {
      const binding = accountOwners(config(), key.platform, key.botId).find(
        (row) => row.userId === key.id,
      )
      return binding?.role ?? 5
    }
    const rows = levels(key)
    if (rows.some((row) => row.level === 0)) return 0
    const grant = Number(rows.find((row) => row.botId === key.botId)?.level ?? rows[0]?.level ?? 1)
    return grant === 5 ? 4 : grant
  }
  function authority(scope: Scope, message: Incoming) {
    if (
      listMembership(
        config().inboundAccess,
        { platform: scope.platform, id: scope.botId },
        message,
      ) === 'blacklisted'
    )
      return 0
    return level({ ...scope, kind: 'user', id: message.userId })
  }
  function checkRange(value: number | null) {
    if (value !== null && (!Number.isInteger(value) || value < 0 || value > 5))
      throw new Error('权限等级范围是 0 至 5')
  }
  function protectGrant(key: SubjectKey) {
    if (key.kind === 'user' && levels(key).some((row) => Number(row.level) >= 4)) {
      throw Error('已有管理员权限，请通过授权工具或部署者控制台管理')
    }
  }
  function checkLevel(key: SubjectKey, value: number | null) {
    if (key.kind !== 'user') throw Error('只有用户可以设置权限等级')
    checkRange(value)
    protectGrant(key)
    if (owner(key) && value !== null && value !== level(key))
      throw new Error('主人权限由接入配置管理')
  }
  function writeGrant(
    key: SubjectKey,
    value: number,
    change: (key: SubjectKey, patch: Patch) => void,
  ) {
    checkRange(value)
    if (value === 5) throw Error('五级仅限通过机器人私聊验证绑定的唯一主人')
    const owners = config().owners || []
    const binding = accountOwners(config(), key.platform, key.botId).find(
      (row) => row.userId === key.id,
    )
    if (owner(key)) {
      if ((binding?.role ?? 5) === value) return
      if (
        !binding?.botId ||
        !updateOwners ||
        owners.some((row) => row.platform === key.platform && row.userId === key.id && !row.botId)
      )
        throw Error('此账号使用跨实例或内置绑定，请先在机器人设置中管理绑定')
      change(key, { level: value < 4 ? value : null })
      return () =>
        updateOwners(
          value < 4
            ? owners.filter((row) => row !== binding)
            : owners.map((row) => (row === binding ? { ...row, role: 4 as const } : row)),
        )
    } else {
      change(key, { level: value })
    }
  }
  function validateLevel(key: SubjectKey, value: number) {
    checkLevel(key, value)
    if (
      !Number.isInteger(value) ||
      (key.kind === 'user' && !owner(key) && ((!key.botId && value !== 0) || value >= 4))
    ) {
      throw Error('高权限账号需要私聊验证；跨实例规则仅用于封禁')
    }
  }
  return {
    attach,
    validateLevel,
    publish,
    authority,
    level,
    isBot(scope: Scope, id: string) {
      return rows.get(keyOf({ ...scope, kind: 'user', id }))?.is_bot === true
    },
    botUsers(scope: Scope) {
      return [...rows.values()].filter(row => row.kind === 'user' && row.platform === scope.platform &&
        row.botId === scope.botId && row.is_bot).map(({ id, name }) => ({ id, name }))
    },
    inferBot(scope: Scope, id: string) {
      return update(change => {
        const key: SubjectKey = { platform: scope.platform, botId: scope.botId, kind: 'user', id }
        const user = rows.get(keyOf(key))
        if (!user || user.is_bot || user.botReviewed || owner(key) || level(key) !== 1) return false
        change(key, { is_bot: true })
        return true
      })
    },
    markBots(scope: Scope, ids: string[], value: boolean) {
      return update(change => {
        const unique = [...new Set(ids)]
        if (!unique.length || unique.length > 50 || typeof value !== 'boolean') throw Error('请提供 1 到 50 个用户 ID 和机器人标记')
        for (const id of unique) {
          const key: SubjectKey = { ...scope, kind: 'user', id }
          if (!id || !rows.has(keyOf(key)) || (value && owner(key))) throw Error('仅能标记当前实例见过的非主人账号，请先核对用户 ID')
          const current = rows.get(keyOf(key))
          if (current?.is_bot !== value || !current?.botReviewed) change(key, { is_bot: value, botReviewed: true })
        }
        return unique
      })
    },
    displayName(key: SubjectKey) {
      const row = rows.get(keyOf(key))
      return row?.nickname || row?.alias || row?.name || ''
    },
    conversationTargets(platform: string, botId: string, groupsOnly: boolean) {
      const targets = new Map<string, { kind: TargetType; id: string; name: string }>()
      for (const row of rows.values()) {
        if (row.platform !== platform || (botId && row.botId !== botId)) continue
        const { kind, id } = row
        if (kind === 'user' || (groupsOnly && kind === 'private')) continue
        const user = kind === 'private' && rows.get(keyOf({ ...row, kind: 'user' }))
        const name = row.alias || row.name || (user && (user.alias || user.name)) || id
        const key = kind + ':' + id
        if (!targets.has(key) || name !== id) targets.set(key, { kind, id, name })
      }
      return targets
    },
    labelsFor(ids: Set<string>, users: boolean) {
      const found: Array<SubjectKey & { label: string }> = []
      for (const row of rows.values()) {
        if (!ids.has(row.id) || row.kind === 'private' || (row.kind === 'user') !== users) continue
        const { platform, botId, kind, id } = row
        const label = row.nickname || row.alias || row.name
        if (label && label !== id) found.push({ platform, botId, kind, id, label })
      }
      return found
    },
    nickname: (key: SubjectKey) => rows.get(keyOf(key))?.nickname || '',
    channelsOf: (key: Pick<SubjectKey, 'platform' | 'botId' | 'id'>) => [
      ...normalizeChannelIds(rows.get(keyOf({ ...key, kind: 'user' }))?.channelId),
    ],
    setLevel: (key: SubjectKey, value: number) =>
      update((change) => {
        validateLevel(key, value)
        if (!owner(key)) change(key, { level: value })
      }),
    grantFromConsole(key: SubjectKey, value: number) {
      return update(
        (change) => {
          if (key.kind !== 'user' || !key.botId || !Number.isInteger(value))
            throw Error('请选择具体机器人上的用户')
          return writeGrant(key, value, change)
        },
        (apply) => apply?.(),
      )
    },
    setNickname(key: SubjectKey, nickname: string) {
      return update((change) => {
        if (typeof nickname !== 'string' || nickname.length > 128) throw Error('昵称最长 128 字')
        if (!rows.has(keyOf(key))) return false
        change(key, { nickname: nickname.trim() })
        return true
      })
    },
    authorize(
      scope: Scope,
      actor: Incoming,
      userId: string,
      value: number,
      destination: Scope = scope,
    ) {
      if (!destination.platform || !destination.botId) throw Error('请选择目标机器人')
      if (
        typeof userId !== 'string' ||
        !userId.trim() ||
        userId.length > 512 ||
        !Number.isInteger(value)
      )
        throw new Error('请提供有效的用户 ID 和权限等级')
      const key: SubjectKey = { ...destination, kind: 'user', id: userId.trim() }
      return update(
        (change) => {
          const rank = authority(scope, actor)
          if (rank >= 4 && !permits(config(), rank, 'grants')) throw Error('当前等级已关闭下级授权')
          if (rank === 4 && (scope.platform !== destination.platform || scope.botId !== destination.botId))
            throw Error('管理员只能管理当前机器人的用户权限')
          const previous = levels(key)
          const boundRank = owner(key)
            ? (accountOwners(config(), key.platform, key.botId).find((row) => row.userId === key.id)
                ?.role ?? 5)
            : 0
          if (rank !== 5 && (value === 0 || previous.some((row) => row.level === 0)))
            throw Error('只有 5 级主人可以管理黑名单')
          if (
            rank < 4 ||
            boundRank >= rank ||
            previous.some((row) => Math.min(Number(row.level), 4) >= rank) ||
            level(key) >= rank ||
            value >= rank
          )
            throw new Error('管理员仅可为比自己权限低的账号授予低于自己的等级')
          return writeGrant(key, value, change)
        },
        (apply) => apply?.(),
      )
    },
    unblockUser(scope: Scope, actor: Incoming, userId: string) {
      return update((change) => {
        if (authority(scope, actor) !== 5) throw Error('只有 5 级主人可以解除用户封禁')
        const key = { ...scope, kind: 'user' as const, id: userId }
        if (rows.get(keyOf(key))?.level !== 0) return false
        change(key, { level: null })
        return true
      })
    },
    async observeChannelName(scope: Scope, kind: 'group' | 'channel', id: string, value: string) {
      const name = channelLabel(value, id)
      if (!db || !id || !name) return
      const key = { ...scope, kind, id }
      await update((change) => {
        if (rows.get(keyOf(key))?.name !== name) change(key, { name })
      })
    },
    resolveChannelName(bot: ConnectedBot, kind: 'group' | 'channel', id: string) {
      if (!db || closed || !id || bot.status !== 'online' || !bot.getChannel) return
      const key = { platform: bot.platform, botId: bot.id, kind, id }
      const token = keyOf(key)
      const known = () => channelLabel(rows.get(token)?.name, id)
      if (known() || (retryAfter.get(token) ?? 0) > Date.now()) return
      const pending = resolving.get(token)
      if (pending) return pending
      if (bot.supportsApi?.('getChannel') === false) return
      const service = db
      const self = bot.selfId
      const existed = rows.has(token)
      let timer: ReturnType<typeof setTimeout>
      const task = Promise.race([
        Promise.resolve().then(() => bot.getChannel(id, kind)),
        new Promise<null>((resolve) => {
          timer = setTimeout(() => resolve(null), 5000)
          timer.unref()
        }),
      ])
        .then(async (channel) => {
          if (!channel || channel.type === 'direct' || String(channel.id) !== id) return
          const name = channelLabel(channel.name, id)
          if (!name || service !== db || self !== bot.selfId || bot.status !== 'online') return
          await update((change) => {
            if (!known() && (!existed || rows.has(token))) change(key, { name })
          })
        })
        .catch(() => {})
        .finally(() => {
          clearTimeout(timer)
          if (resolving.get(token) !== task) return
          resolving.delete(token)
          if (known()) retryAfter.delete(token)
          else retryAfter.set(token, Date.now() + 300_000)
        })
      resolving.set(token, task)
      return task
    },
    async observe(scope: Scope, message: Incoming) {
      if (!db) return 0
      if (!observing) {
        const queued: Observation[] = []
        const done = update((change) => {
          if (observing?.queued === queued) observing = undefined
          flushObservations(queued, change)
        })
        observing = { queued, done }
      }
      observing.queued.push({ scope, message })
      await observing.done
      return authority(scope, message)
    },
    list(
      table: 'users' | 'channels',
      platform: string,
      botId: string,
      query: string,
      limit: number,
      offset: number,
    ) {
      const matches = [...rows.values()].filter(
        (r) =>
          (r.kind === 'user') === (table === 'users') &&
          (!platform || r.platform === platform) &&
          (!botId || r.botId === botId) &&
          (!query || [r.id, r.name, r.alias].some((v) => v.includes(query))),
      )
      matches.sort((a, b) => {
        for (const k of identityKeys) {
          if (a[k] !== b[k]) return a[k] < b[k] ? -1 : 1
        }
        return 0
      })
      return {
        rows: matches
          .slice(offset, offset + limit)
          .map((r) => ({
            ...r,
            channelId: [...r.channelId],
            channelNicknames: r.channelNicknames.map((entry) => ({ ...entry })),
            owner: owner(r),
            ...(r.kind === 'user' ? { effective: level(r) } : { level: null }),
          })),
        more: matches.length > offset + limit,
      }
    },
    edit(key: SubjectKey, alias: string, value: number | null) {
      return update((change) => {
        checkLevel(key, value)
        if (key.kind === 'user' && value !== null && value >= 4 && !owner(key))
          throw Error('管理员身份需要私聊验证')
        change(key, { alias, level: owner(key) ? null : value })
      })
    },
    remove(key: SubjectKey) {
      return update((change) => {
        protectGrant(key)
        change(key, null)
      })
    },
    close() {
      closed = true
      resolving.clear()
      retryAfter.clear()
      db = undefined
      rows.clear()
    },
  }
}
export type IdentityDirectory = ReturnType<typeof createIdentityDirectory>
