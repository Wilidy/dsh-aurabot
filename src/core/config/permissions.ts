export const rankNames = ['黑名单', '普通用户', '创作用户', '表情维护员', '管理员', '主人']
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
  media: '视频与翻唱',
  planning: '提醒与自主计划',
  teaching: '现场教学',
  grants: '管理下级权限',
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
  media: 2,
  teaching: 4,
  grants: 4,
  management: 4,
  localRead: 4,
  localSend: 4,
  localWrite: 4,
  relay: 5,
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
      const value = raw && typeof raw === 'object' && Object.hasOwn(raw, id) ? raw[id] : undefined
      return [
        id,
        value === undefined
          ? availableFeatures(rank).filter(key => rank !== 4 || key !== 'harness')
          : keys.filter(key => Array.isArray(value) && value.includes(key)),
      ]
    }),
  )
}
const defaults = normalizePermissions()

export function migratePermissions(raw: unknown, version: unknown): Permissions {
  const permissions = normalizePermissions(raw)
  if (version == null || Number(version) < 3) {
    for (const level of [permissions.level4, permissions.level5]) {
      if (level.includes('tools') && !level.includes('delegation')) level.push('delegation')
    }
  }
  if (version != null || permissions.level2.includes('media')) return permissions
  const oldDefaults = Object.keys(defaults).every((id) => {
    const previous = id === 'level2' ? defaults[id].filter((key) => key !== 'media') : defaults[id]
    return permissions[id].length === previous.length && previous.every(key => permissions[id].includes(key))
  })
  if (oldDefaults) permissions.level2 = [...defaults.level2]
  return permissions
}

export function creationNotice(action: '画图' | '生成视频' | '翻唱') {
  return '你现在是一级权限，想要' + action + '需要二级权限，可以问我的主人或四级及以上的管理员是否给你授权。'
}

export function permits(cfg: any, rank: number, key: Feature): boolean {
  if (!Number.isInteger(rank) || rank < 0 || rank >= rankNames.length || !Object.hasOwn(features, key)) return false
  const id = 'level' + rank
  const values = cfg?.permissions?.[id]
  return (values === undefined ? defaults[id] : Array.isArray(values) ? values : []).includes(key)
}

export function admitsLevelZero(cfg: unknown) {
  return permits(cfg, 0, 'chat') || permits(cfg, 0, 'commands')
}

export const fullHost = (cfg: any, rank = 5) =>
  (['harness', 'localRead', 'localSend', 'localWrite', 'web'] as const).every((key) =>
    permits(cfg, rank, key),
  )

export function permitsTool(cfg: any, rank: number, name: string) {
  return permits(cfg, rank, toolFeature(name)) ||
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
  generate_video: 'media',
  song_cover: 'media',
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
