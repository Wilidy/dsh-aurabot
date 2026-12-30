import { sandboxAdapterId } from '../../src/core/bot/sandbox.ts'

type TabDef = {
  id: string
  label: string
  sidebarLabel?: string
  compactAccount?: string
  accountOrder?: number
  flag?: string
  flagFn?: (cfg: any) => boolean
  flagDefault?: any
  ext?: any
  page?: any
  instance?: string
  navGroup?: string
}
export const TABS: TabDef[] = [
  { id: 'overview', label: '概览' },
  { id: 'global', label: '全局设置' },
  { id: 'manage', label: '管理功能' },
  { id: 'bots', label: '机器人' },
  { id: 'connect', label: '工作区' },
  { id: 'character', label: '人格管理' },
  { id: 'access', label: '权限管理' },
  { id: 'model', label: '模型' },
  { id: 'voice', label: '语音', flag: 'voice.enabled' },
  { id: 'stickers', label: '图库插件', flag: 'stickers.enabled' },
  { id: 'imagegen', label: '画图', flag: 'imageGen.enabled' },
  {
    id: 'video',
    label: '生成视频',
    flagFn: (cfg) => {
      const v = cfg.video || {}
      const p = v.provider || 'local'
      return p === 'local'
        ? Boolean(cfg.local && cfg.local.video)
        : p === 'minimax'
          ? Boolean(v.minimax && v.minimax.apiKeySet)
          : Boolean(v.custom && v.custom.createUrl && v.custom.queryUrl)
    },
  },
  {
    id: 'speakup',
    label: '主动私聊',
    flag: 'modules.purpose.enabled',
    flagDefault: true,
  },
  {
    id: 'meme-wiki',
    label: '梗知识库',
    flag: 'modules.meme-wiki.enabled',
    flagDefault: true,
  },
  {
    id: 'autotelic',
    label: '自主计划',
    flag: 'modules.autotelic.enabled',
    flagDefault: true,
  },
  { id: 'mood', label: '心情', flag: 'modules.mood.enabled' },
  { id: 'memory', label: '记忆', flag: 'memory.enabled' },
  { id: 'local', label: '自定义服务', navGroup: 'services' },
  { id: 'song', label: '翻唱', flag: 'song.enabled' },
  { id: 'browser', label: '浏览器' },
  { id: 'security', label: '安全防护' },
  { id: 'market', label: '插件市场' },
  { id: 'modules', label: '依赖管理' },
  { id: 'backup', label: '备份' },
  { id: 'appearance', label: '外观' },
  { id: 'about', label: '关于' },
  { id: 'logs', label: '日志' },
  { id: 'messages', label: '实时消息' },
  { id: 'database', label: '数据库' },
]

export const TAB_MODS = {
  voice: ['voice'],
  stickers: ['stickers'],
  imagegen: ['imagegen'],
  video: ['video'],
  speakup: ['speakup', 'purpose'],
  'meme-wiki': ['meme-wiki'],
  mood: ['mood'],
  memory: ['memory', 'persona'],
  song: ['song'],
  autotelic: ['autotelic'],
}

const BUILTIN_PAGES = {
  browser: 'browser',
  chat: 'group',
  llm: 'model',
  purpose: 'speakup',
  'meme-wiki': 'meme-wiki',
  logger: 'logs',
  database: 'database',
  voice: 'voice',
  stickers: 'stickers',
  imagegen: 'imagegen',
  video: 'video',
  mood: 'mood',
  memory: 'memory',
  song: 'song',
  autotelic: 'autotelic',
}
export const pluginTab = (id) => BUILTIN_PAGES[id] || 'ext:' + id
export function instanceTab({ moduleId, instance }) {
  return instance ? 'ext:' + moduleId + '@' + instance : pluginTab(moduleId)
}
export function pluginSettingsTab(id, kind, state) {
  if (id === sandboxAdapterId) return 'overview'
  if (kind !== 'adapter' || state.connections?.some((account) => account.instanceId === id))
    return pluginTab(id)
  const first = state.config?.ext?.[id]?.instances?.[0]
  return first?.id ? 'ext:' + id + '@' + first.id : 'new-bot:' + id
}
export const pagePlugin = (tab) =>
  tab.startsWith('ext:')
    ? tab.slice(4)
    : Object.keys(BUILTIN_PAGES).find((id) => BUILTIN_PAGES[id] === tab)
export const pluginEnabled = (mod) => Boolean(mod.enabled)
export const togglePlugin = (mod, enabled) => ({
  modules: { [mod.id]: { enabled } },
})
export const modOn = (st, id) => (st.modules || []).some((m) =>
  m.id === id && m.enabled !== false && m.running)

export const NAV_GROUPS = [
  {
    id: 'home',
    label: '控制台',
    icon: 'M3 10.5 12 3l9 7.5M5.5 9v11.5h13V9M10 20.5v-6h4v6',
    tabs: ['overview', 'manage'],
  },
  {
    id: 'self',
    label: '控制台设置',
    icon: 'M5 4h14a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2z M7 9l3 3-3 3 M13 15h4',
    tabs: ['connect', 'character', 'access', 'security', 'backup'],
  },
  {
    id: 'services',
    label: '服务插件',
    icon: 'M7 18.5a5 5 0 0 1-.5-10 6.5 6.5 0 0 1 12.4 1.6 4.3 4.3 0 0 1-1.2 8.4z',
    tabs: ['browser', 'ext:ffmpeg', 'voice', 'imagegen', 'video', 'song', 'ext:asr', 'ext:subscriptions'],
  },
  {
    id: 'platform',
    label: '浏览',
    icon: 'M3.5 6.5h17v11h-17zM10.5 9.8v4.4l3.8-2.2z',
    tabs: [],
  },
  {
    id: 'builtin',
    label: '内置插件',
    icon: 'M3 7.5 12 3l9 4.5-9 4.5z M3 12l9 4.5 9-4.5 M3 16.5l9 4.5 9-4.5',
    tabs: [
      'ext:persona',
      'group',
      'model',
      'stickers',
      'ext:gallery',
      'memory',
      'mood',
      'speakup',
      'meme-wiki',
      'ext:gif-to-grid',
      'autotelic',
    ],
  },
  {
    id: 'market',
    label: '插件管理',
    icon: 'M4 9.5 5.5 4h13L20 9.5M4 9.5a2.7 2.7 0 0 0 5.3 0 2.7 2.7 0 0 0 5.4 0 2.7 2.7 0 0 0 5.3 0M5.5 12.5V20h13v-7.5M10 20v-4.5h4V20',
    tabs: ['market', 'modules'],
  },
  {
    id: 'plugins',
    label: '社区插件',
    icon: 'M4 7h5V5a2.5 2.5 0 0 1 5 0v2h4v5h1.5a2.5 2.5 0 0 1 0 5H18v4H4v-5h1.5a2.5 2.5 0 0 0 0-5H4z',
    tabs: [],
  },
  {
    id: 'local-plugins',
    label: '本地插件',
    icon: 'M3 6a2 2 0 0 1 2-2h5l2 3h7a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2zM9 10l-3 3 3 3m6-6 3 3-3 3',
    tabs: [],
  },
]

export const navGroupById = (id) => NAV_GROUPS.find((group) => group.id === id)

export const internalFeatures = new Set(['chat-tools', 'image-recovery'])
export const footer = ['appearance', 'about']
const PINNED = ['global', ...footer]
export const navGroupOf = (t) =>
  PINNED.includes(t.id)
    ? undefined
    : NAV_GROUPS.find((g) => g.tabs.includes(t.id)) ||
      navGroupById(t.navGroup) ||
      navGroupById('market')

export function settingsGroupOfTab(tab: TabDef) {
  const id = navGroupOf(tab)?.id
  return (
    {
      builtin: '内置插件',
      services: '服务',
      plugins: '社区插件',
      'local-plugins': '本地插件',
      market: '插件管理',
    }[id] || '控制台'
  )
}

export const navOrder = (g, t) => {
  const i = g.tabs.indexOf(t.id)
  return i >= 0 ? i : g.tabs.length - (g.tabs.includes('logs') ? 1.5 : 0)
}

export const NAV_ALIAS = {
  appearance: '外观 主题 配色',
  global: '主人 称呼 指令前缀 指令处理后继续执行中间件 全局设置 模型 换模型 切换模型 分组 新建分组 添加分组 过滤器 只允许某个群 只在某个群使用',
  overview: '首页 状态 掉线 离线 断线 重连 重新连接',
  manage: '管理功能 功能管理 聊天命令 指令管理 指令配置 别名 权限 冷却 禁用 AI 工具 调试 XML 渲染器 适配器元素',
  bots: '机器人 适配器 平台 在线 多平台 接入 连接 重连 诊断 主人',
  connect: '工作区 会话 文件夹',
  character: '人设 性格 设定 头像 群聊角色 人格卡',
  'character:bindings': '人格分配 分群人格 分组人格 不同人格 适配器绑定 换人格 切换人格 绑定人格 群聊人格 不同群不同人格 如何换人设 按会话分配',
  'ext:server-satori': 'Satori 服务端 server satori server-satori',
  access: '权限管理 分级矩阵 临时授权 权限诊断 受限用户 会话限制 主人 加白名单 添加白名单 白名单怎么加 放行群聊 平台白名单 平台黑名单 权限 群管 改资料',
  group: '聊天 旧版 无效配置',
  model: 'ai 大模型 视觉 思考强度 换模型 切换模型',
  voice: '语音 tts 说话 音色 voxcpm edge 微软',
  'ext:asr': '语音识别 听语音 转文字 asr 语音转文本 魔搭 sensevoice',
  stickers: '图库 表情包 表情库 账号表情库 人格图库 机器人文件夹 表情回应 gif 商城表情 gallery',
  imagegen: '画图 图片 生图',
  video: '视频 生视频 拍视频',
  speakup: '搭话 主动 目的引擎 目的 素材 立目标 小闹钟 追问',
  'meme-wiki': '梗 知识库 黑话 流行语 萌娘百科 cnmeme 拼音 查梗',
  autotelic: '自驱引擎 自主 后台 账本 审计 做梦 立项',
  mood: '心情状态 自定义情绪 心情项 精力 压力 活跃度 满足感',
  memory: '记忆插件 长期记忆 记忆条目 记忆设置 星图 联想 翻一翻 向量 重排 人物墙 人物档案 用户印象 个人印象 画像 小档案 群印象 群聊印象 梗概 时间轴 相处经验 说话方式',
  song: '唱歌 翻唱 rvc 点歌',
  local: '本地接口 sd sovits',
  browser: '浏览器 侧边 侧边栏 ego 共享 独立窗口',
  security: '安全 防护 ssrf 内网 图片 下载 局域网访问 局域网控制台 监听地址 DSH Pocket 局域网密码 输出关键词审查 正则表达式 AI 编写规则 测试出站内容 outbound-filter',
  modules: '扩展 依赖 已安装 自己写 模板',
  market: '模块 市场 插件 社区 下载 安装 群管 空间日记 QQ空间 内容平台 网上冲浪',
  logs: '日志 报错',
  messages: '实时消息 聊天 收发 私聊 群聊 不回消息 不回复 为什么不回 群里不说话 不接话 没反应 生效设置 处理记录 消息详情 没回复 机器人不说话',
  about: '关于 关于我们 版本 许可 鸣谢 开源' +
    ' 环境信息 数据存在哪 数据放在哪 数据在哪里 数据目录 数据文件夹 存储位置',
  backup: '备份 恢复 换电脑 迁移 导入 导出 历史回滚 重置全部数据 框架版本 导入 V1 数据 回退到 V1 版本 降级',
}
