export const rankNames = ['受限用户', '普通用户', '创作用户', '表情维护员', '管理员', '主人']
// Owner identity stays unique. Both trusted ranks have the same operational permissions.
export const hasFullAccess = (rank: unknown): rank is 4 | 5 => rank === 4 || rank === 5

export interface FileGrant {
  platform: string
  botId: string
  userId: string
  directory: string
  send: boolean
}
export function fileGrants(raw: unknown): FileGrant[] {
  if (!Array.isArray(raw)) return []
  return raw.flatMap((row) => {
    if (
      !row ||
      !['platform', 'botId', 'userId', 'directory'].every(
        (k) => typeof row[k] === 'string' && row[k].trim() && row[k].trim() !== '*',
      )
    )
      return []
    return [
      {
        platform: row.platform.trim(),
        botId: row.botId.trim(),
        userId: row.userId.trim(),
        directory: row.directory.trim(),
        send: row.send === true,
      },
    ]
  })
}
export const features = {
  chat: '模型聊天',
  commands: '插件指令',
  tools: '通用插件工具',
  web: '网页搜索与浏览',
  attachments: '处理本人附件',
  outputs: '生成工作区文件并发回',
  environment: '运行环境摘要',
  drawing: '绘图',
  video: '视频生成',
  cover: '翻唱',
  planning: '提醒与自主计划',
  teaching: '现场教学',
  grants: '管理用户权限',
  management: '管理指令与群设置',
  localRead: '导入本机文件',
  localSend: '发送本机文件',
  localWrite: '修改本机文本',
  relay: '跨会话发消息',
  delegation: '子智能体委派',
  harness: '完整本机工具与命令',
}
export type Feature = keyof typeof features
export type Permissions = Record<string, Feature[]>
const keys = Object.keys(features) as Feature[]
const minimum: Partial<Record<Feature, number>> = {
  drawing: 2,
  video: 2,
  cover: 2,
  teaching: 4,
  grants: 4,
  management: 4,
  localRead: 4,
  localSend: 4,
  localWrite: 4,
  relay: 4,
  delegation: 4,
  harness: 4,
  planning: 4,
}
export function availableFeatures(rank: number) {
  return keys.filter((key) => rank >= (minimum[key] ?? 1))
}
export function normalizePermissions(raw?: unknown): Permissions {
  return Object.fromEntries(
    rankNames.map((_, rank) => {
      const id = 'level' + rank
      if (hasFullAccess(rank)) return [id, [...keys]]
      const value = raw && typeof raw === 'object' && Object.hasOwn(raw, id) ? raw[id] : undefined
      return [
        id,
        value === undefined
          ? availableFeatures(rank)
          : keys.filter(key => Array.isArray(value) && (value.includes(key) || ((key === 'video' || key === 'cover') && value.includes('media')))),
      ]
    }),
  )
}
const defaults = normalizePermissions()

export function migratePermissions(raw: unknown, version: unknown): Permissions {
  const permissions = normalizePermissions(raw)
  if (version != null || permissions.level2.includes('video') || permissions.level2.includes('cover')) return permissions
  const oldDefaults = Object.keys(defaults).every((id) => {
    const previous = id === 'level2' ? defaults[id].filter((key) => key !== 'video' && key !== 'cover') : defaults[id]
    return permissions[id].length === previous.length && previous.every(key => permissions[id].includes(key))
  })
  if (oldDefaults) permissions.level2 = [...defaults.level2]
  return permissions
}

export function creationNotice(action: '画图' | '生成视频' | '翻唱') {
  return '你现在是一级权限，想要' + action + '需要二级权限，可以问我的主人或四级及以上的管理员是否给你授权。'
}

// Rules are scoped by adapter account. Channel IDs and user IDs are opaque strings.
export const configurable = ['chat', 'commands', 'tools', 'web', 'drawing', 'video', 'cover'] as const
export interface AccessRule {
  platform: string
  botId: string
  userId?: string
  channelId?: string
  feature: typeof configurable[number]
  effect: 'allow' | 'deny'
  expiresAt?: number
}
export const ruleKey = (r: AccessRule) =>
  JSON.stringify([r.platform, r.botId, r.userId, r.channelId, r.feature])

export const validSubjectId = (s: unknown): s is string =>
  typeof s === 'string' && s.length <= 512 && s === s.trim() && !!s && s !== '*' && !/[\p{Cc}]/u.test(s)

export function accessRules(raw: unknown, now = Date.now()): AccessRule[] {
  if (!Array.isArray(raw)) return []
  const valid = validSubjectId
  const rules = new Map<string, AccessRule>()
  for (const r of raw) {
    if (!r || !valid(r.platform) || !valid(r.botId) ||
        (r.userId !== undefined && !valid(r.userId)) || (r.channelId !== undefined && !valid(r.channelId)) ||
        (!r.userId && !r.channelId) || !configurable.includes(r.feature) ||
        !['allow', 'deny'].includes(r.effect) ||
        (r.expiresAt !== undefined && (!Number.isSafeInteger(r.expiresAt) || r.expiresAt <= now))) continue
    const key = ruleKey(r)
    if (rules.get(key)?.effect !== 'deny') rules.set(key, {
      platform: r.platform, botId: r.botId, ...(r.userId && { userId: r.userId }),
      ...(r.channelId && { channelId: r.channelId }), feature: r.feature, effect: r.effect,
      ...(r.expiresAt && { expiresAt: r.expiresAt }),
    })
  }
  return [...rules.values()]
}

export function featureDecision(cfg: any, rank: number, key: Feature, target?: any, userId?: string) {
  if (!Number.isInteger(rank) || rank < 0 || rank >= rankNames.length || !Object.hasOwn(features, key))
    return { allowed: false, source: '未知身份或权限' }
  if (hasFullAccess(rank)) return { allowed: true, source: '管理员与主人完整权限' }
  let best: AccessRule | undefined
  let weight = 0
  if (target && userId && rank > 0 && Array.isArray(cfg?.accessRules)) {
    const now = Date.now()
    for (const rule of cfg.accessRules as AccessRule[]) {
      if (rule.feature !== key || rule.platform !== target.platform || rule.botId !== target.botId ||
          (rule.expiresAt != null && rule.expiresAt <= now) || (rule.userId && rule.userId !== userId) ||
          (rule.channelId && (!['group', 'channel'].includes(target.type) || rule.channelId !== target.id))) continue
      const score = (rule.userId ? 2 : 0) + (rule.channelId ? 1 : 0)
      if (score > weight || (score === weight && rule.effect === 'deny')) {
        best = rule
        weight = score
      }
    }
  }
  if (best) return { allowed: best.effect === 'allow', source: ['','频道规则','用户规则','频道内用户规则'][weight], expiresAt: best.expiresAt }
  const id = 'level' + rank
  const values = cfg?.permissions?.[id]
  const set = values === undefined ? defaults[id] : Array.isArray(values) ? values : []
  return { allowed: set.includes(key) || ((key === 'video' || key === 'cover') && set.includes('media')), source: rank + ' 级权限矩阵' }
}

export function permits(cfg: any, rank: number, key: Feature | 'media', target?: any, userId?: string): boolean {
  if (key === 'media') return permits(cfg, rank, 'video', target, userId) && permits(cfg, rank, 'cover', target, userId)
  return featureDecision(cfg, rank, key, target, userId).allowed
}

export function admitsLevelZero(cfg: unknown) {
  return permits(cfg, 0, 'chat') || permits(cfg, 0, 'commands')
}

export const fullHost = (cfg: any, rank = 5) =>
  (['harness', 'localRead', 'localSend', 'localWrite', 'web'] as const).every((key) =>
    permits(cfg, rank, key),
  )

export function permitsTool(cfg: any, rank: number, name: string, target?: any, userId?: string) {
  return permits(cfg, rank, toolFeature(name), target, userId) ||
    (name === 'persona_supplement' && permits(cfg, rank, 'teaching'))
}

const toolFeatures: Record<string, Feature> = {
  workspace_attachment: 'attachments',
  folder_archive: 'localRead',
  folder_checkout: 'localWrite',
  folder_send: 'localSend',
  read_file: 'attachments',
  read_forward: 'attachments',
  read_bilibili_video: 'web',
  workspace_output: 'outputs',
  workspace_environment: 'environment',
  draw_image: 'drawing',
  generate_video: 'video',
  song_cover: 'cover',
  chat_access: 'management',
  chat_authority: 'grants',
  chat_management: 'management',
  chat_attachments: 'attachments',
  access_rules: 'grants',
  grant_user_authority: 'grants',
  inspect_tool_config: 'management',
  group_settings: 'management',
  set_chat_activity: 'management',
  set_chat_effort: 'management',
  manage_proactive_contacts: 'management',
  reset_current_chat: 'management',
  remember_for_owner: 'management',
  qq_group_admin: 'management',
  balance_now: 'management',
  chat_whitelist: 'management',
  chat_blacklist: 'management',
  import_workspace_file: 'localRead',
  send_file: 'localSend',
  edit_local_text: 'localWrite',
  send_message: 'relay',
  task: 'delegation',
  device_control: 'harness',
}
export function toolFeature(name: string): Feature {
  if (name.startsWith('purpose_') || name === 'autotelic_revisit') return 'planning'
  if (name === 'autotelic_run_python' || name === 'autotelic_write_module') return 'harness'
  if (name.startsWith('browser_') || name === 'web_search') return 'web'
  return Object.hasOwn(toolFeatures, name) ? toolFeatures[name] : 'tools'
}
