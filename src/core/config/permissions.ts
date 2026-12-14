// The console and the runtime use the same order and the same delegation limits.
export const rankNames = ['黑名单', '普通用户', '熟人', '信任成员', '管理员', '主人']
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
  harness: '完整本机工具与命令',
}
export type Feature = keyof typeof features
export type Permissions = Record<string, Feature[]>
const keys = Object.keys(features) as Feature[]
const minimum: Partial<Record<Feature, number>> = {
  teaching: 4,
  grants: 4,
  management: 4,
  localRead: 4,
  localSend: 4,
  localWrite: 4,
  relay: 5,
  harness: 5,
  planning: 4,
}
const initial = { ...minimum, drawing: 2, media: 3 }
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
        availableFeatures(rank).filter((key) =>
          value === undefined
            ? rank >= (initial[key] ?? 1)
            : Array.isArray(value) && value.includes(key),
        ),
      ]
    }),
  )
}
const defaults = normalizePermissions()
export function permits(cfg: any, rank: number, key: Feature): boolean {
  if (!Number.isInteger(rank) || rank < (minimum[key] ?? 1) || rank > 5) return false
  const id = 'level' + rank
  const values = cfg?.permissions?.[id]
  return (values === undefined ? defaults[id] : Array.isArray(values) ? values : []).includes(key)
}

// Shell access subsumes every file operation. Never expose it as a fallback for a revoked grant.
export const fullHost = (cfg: any) =>
  (['harness', 'localRead', 'localSend', 'localWrite', 'web'] as const).every((key) =>
    permits(cfg, 5, key),
  )

const toolFeatures: Record<string, Feature> = {
  workspace_attachment: 'attachments',
  read_file: 'attachments',
  read_forward: 'attachments',
  workspace_output: 'outputs',
  workspace_environment: 'environment',
  draw_image: 'drawing',
  generate_video: 'media',
  song_cover: 'media',
  grant_user_authority: 'grants',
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
  device_control: 'harness',
}
export function toolFeature(name: string): Feature {
  if (name.startsWith('purpose_')) return 'planning'
  if (name === 'autotelic_run_python' || name === 'autotelic_write_module') return 'harness'
  if (name.startsWith('browser_') || name === 'web_search') return 'web'
  return Object.hasOwn(toolFeatures, name) ? toolFeatures[name] : 'tools'
}
