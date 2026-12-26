import { groupView, isPlatformAdapter } from './canvas.ts'
import { hoverRowEvents, placeRowLight } from './ui/panel-motion.ts'
import { GroupPicker, InstanceList } from './GroupPicker.tsx'
import { GLOBAL_LINK } from './group-order.ts'
import { sandboxAdapterId } from '../../src/core/bot/sandbox.ts'
import { Component, type ReactNode } from 'react'
import { icon as overviewIcon } from '../../packages/app/client.ts'
import { icon as databaseIcon } from '../../packages/modules/database/client.ts'
import { icon as chatIcon } from '../../packages/modules/chat/client.ts'
import { settingsIcon } from '../../packages/app/client.ts'
import { icon as logIcon } from '../../packages/modules/logger/client.ts'
import { BrandMark } from './ui/brand-mark.ts'
import { ordered } from './nav-order.ts'
import { MoreApps } from './nav-more.ts'
import { attachSidebarResize } from './nav-resize.ts'
import { useNavOrdering } from './nav-drag.ts'
import React, { useState, useEffect, useRef } from './ui/react.ts'
import { FieldControl } from '../openaffectui/ui/FieldControl.tsx'
import { DialogSurface } from '../openaffectui/ui/Modal.tsx'
import { Button } from '../openaffectui/ui/Button.tsx'
import { useNavMenu } from './nav-menu.ts'
import { navIcon } from './ui/icons.ts'
import { Btn, Card, cx } from './ui/ui.ts'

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
const TABS: TabDef[] = [
  { id: 'overview', label: '概览' },
  { id: 'global', label: '全局设置' },
  { id: 'manage', label: '管理功能' },
  { id: 'bots', label: '机器人' },
  { id: 'connect', label: '工作区' },
  { id: 'character', label: '人格管理' },
  { id: 'access', label: '会话限制' },
  { id: 'group', label: '聊天', flag: 'group' },
  { id: 'model', label: '模型' },
  { id: 'voice', label: '语音', flag: 'voice.enabled' },
  { id: 'stickers', label: '表情包', flag: 'stickers.enabled' },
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
  { id: 'mood', label: '心情', flag: 'mood.enabled' },
  { id: 'memory', label: '记忆', flag: 'memory.enabled' },
  { id: 'local', label: '自定义服务', navGroup: 'services' },
  { id: 'song', label: '翻唱', flag: 'song.enabled' },
  { id: 'browser', label: '浏览器' },
  { id: 'security', label: '安全防护' },
  { id: 'market', label: '模块市场', sidebarLabel: '插件市场' },
  { id: 'modules', label: '依赖管理' },
  { id: 'backup', label: '备份' },
  { id: 'appearance', label: '外观' },
  { id: 'about', label: '关于' },
  { id: 'logs', label: '日志' },
  { id: 'messages', label: '实时消息' },
  { id: 'database', label: '数据库' },
]

const TAB_MODS = {
  voice: ['voice'],
  stickers: ['stickers'],
  imagegen: ['imagegen'],
  video: ['video'],
  speakup: ['speakup', 'purpose'],
  'meme-wiki': ['meme-wiki'],
  mood: ['mood', 'memory'],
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
const modOn = (st, id) => (st.modules || []).some((m) => m.id === id && m.running)

const NAV_GROUPS = [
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

const navGroupById = (id) => NAV_GROUPS.find((group) => group.id === id)

export const internalFeatures = new Set(['chat-tools', 'image-recovery'])
const footer = ['appearance', 'about']
const PINNED = ['global', ...footer]
const navGroupOf = (t) =>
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

const navOrder = (g, t) => {
  const i = g.tabs.indexOf(t.id)
  return i >= 0 ? i : g.tabs.length - (g.tabs.includes('logs') ? 1.5 : 0)
}

const NAV_ALIAS = {
  appearance: '外观 主题 配色',
  global: '主人 称呼 指令前缀 指令处理后继续执行中间件 全局设置 重置全部数据 回退到 V1 版本 降级',
  overview: '首页 状态',
  manage: '管理功能 功能管理 聊天命令 指令管理 指令配置 别名 权限 冷却 禁用 AI 工具 调试 XML 渲染器 适配器元素',
  bots: '机器人 适配器 平台 在线 多平台 接入 连接 重连 诊断 主人',
  connect: '工作区 会话 文件夹',
  character: '人设 性格 设定 头像 群聊角色 人格分配',
  'ext:server-satori': 'Satori 服务端 server satori server-satori',
  access: '会话限制 主人 平台白名单 平台黑名单 权限 群管 改资料',
  group:
    '群聊 发言 白名单 仅模块 主动 窗口 插话 旁听 静默 合并 不回应 不理 屏蔽 黑名单 通用设置 继续回应 回复方式 权限与限制',
  model: 'ai 大模型 视觉 思考强度',
  voice: '语音 tts 说话 音色 voxcpm edge 微软',
  'ext:asr': '语音识别 听语音 转文字 asr 语音转文本 魔搭 sensevoice',
  stickers: '表情 表情回应 gif 商城表情',
  imagegen: '画图 图片',
  video: '视频 生视频 拍视频',
  speakup: '搭话 主动 目的引擎 目的 素材 立目标 小闹钟 追问',
  'meme-wiki': '梗 知识库 黑话 流行语 萌娘百科 cnmeme 拼音 查梗',
  autotelic: '自驱 自主 后台 账本 审计 做梦 立项',
  mood: '心情',
  memory: '记忆 星图 联想 翻一翻 向量 重排 人物 画像 小档案 群印象 梗概 时间轴 相处经验 说话方式',
  song: '唱歌 翻唱 rvc 点歌',
  local: '本地 接口 sd sovits',
  browser: '浏览器 侧边 侧边栏 ego 共享 独立窗口',
  security: '安全 防护 ssrf 内网 图片 下载',
  modules: '扩展 依赖 自己写 模板',
  market: '模块 市场 插件 社区 下载 安装 群管',
  logs: '日志 报错',
  messages: '实时消息 聊天 收发 私聊 群聊',
  about: '关于 关于我们 版本 许可 鸣谢 开源',
  backup: '备份 恢复 换电脑 迁移 导入 导出',
}

const readFolded = (): string[] => {
  const defaults = ['canvas-root']
  try {
    const saved = JSON.parse(localStorage.getItem('aurabot.nav-folded') || 'null')
    return Array.isArray(saved) ? saved : defaults
  } catch {
    return defaults
  }
}

function revealNavEntry(scroll: HTMLElement, row: HTMLElement) {
  if (!row?.offsetHeight || !scroll?.clientHeight) return false
  const target = row.getBoundingClientRect()
  const body = row.closest<HTMLElement>('.v2-group-body')

  if (body && (body.inert || target.bottom > body.getBoundingClientRect().bottom + 1)) return false
  const bounds = scroll.getBoundingClientRect()
  const gap = Math.min(16, Math.max(0, scroll.clientHeight - row.offsetHeight))
  if (target.top < bounds.top) scroll.scrollTop -= Math.ceil(bounds.top - target.top) + gap
  else if (target.bottom > bounds.bottom)
    scroll.scrollTop += Math.ceil(target.bottom - bounds.bottom) + gap
  return true
}

function NavBranch({ open, children }: { open: boolean; children: ReactNode }) {
  return <div className="v2-group-body ab-nav-branch" data-open={open || undefined} inert={!open || undefined}>
    {children}
  </div>
}

function SidebarResize({ mobile }: { mobile: boolean }) {
  const ref = useRef(null as HTMLDivElement | null)
  React.useLayoutEffect(() => attachSidebarResize(ref.current!, mobile), [mobile])
  return (
    <div
      ref={ref}
      className="v2-nav-resize"
      role="separator"
      aria-label="调整侧边栏宽度"
      aria-orientation="vertical"
      tabIndex={0}
      title="拖动调整宽度，双击恢复默认。也可使用左右方向键"
    />
  )
}

function NavBar({
  tour,
  tabs,
  cur,
  go,
  mark,
  runtimeStatus = null,
  onlineLabel,
  mods = [],
  canvas,
  rename,
  add,
  remove,
}: any) {
  const root = useRef(null),
    drawer = useRef(null),
    launcher = useRef(null),
    palette = useRef(null),
    search = useRef(null)
  const [query, setQuery] = useState(''),
    [folded, setFolded] = useState(readFolded)
  const [narrow, setNarrow] = useState(() => window.matchMedia('(max-width:640px)').matches)
  const [context, setContext] = useState('')
  const [openDrawer, setDrawer] = useState(false)
  React.useLayoutEffect(() => {
    if (!tour) return
    const showMenu = ['global', 'footer'].includes(tour)
    if (!narrow) return
    if (showMenu) {
      drawer.current?.show()
      setDrawer(true)
    } else drawer.current?.close()
    return () => drawer.current?.close()
  }, [tour, narrow])
  useEffect(() => {
    const media = window.matchMedia('(max-width:640px)')
    const update = () => {
      setNarrow(media.matches)
      drawer.current?.close()
      setDrawer(false)
    }
    media.addEventListener('change', update)
    return () => media.removeEventListener('change', update)
  }, [])
  const toggle = (id) =>
    setFolded((prev) => {
      const next = prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]
      try {
        localStorage.setItem('aurabot.nav-folded', JSON.stringify(next))
      } catch {}
      return next
    })
  const openGroup = (id) =>
    setFolded((prev) => {
      if (!prev.includes(id)) return prev
      const next = prev.filter((x) => x !== id)
      try {
        localStorage.setItem('aurabot.nav-folded', JSON.stringify(next))
      } catch {}
      return next
    })
  const select = (t) => {
    go(t.id)
    drawer.current?.close()
    palette.current?.close()
    setQuery('')
    setContext('')
  }
  const byModule = React.useMemo(() => new Map<string, any>(mods.map(m => [m.id, m])), [mods])
  const plugin = (t) => {
    const mod = byModule.get(t.ext || t.page?.moduleId || pagePlugin(t.id))
    return (
      mod && {
        ...mod,
        instance: t.instance,
        tab: t.ext ? t.id : pluginTab(mod.id),
      }
    )
  }
  const menu = useNavMenu({ select, rename, add, remove, canvas })
  const byId = new Map<string, any>(tabs.map((t) => [t.id, t] as const))
  const tree = canvas?.tree
  const mapped = new Map<string, any>(tree?.instances.map(row => [instanceTab(row), row]) || [])
  const pages = tabs.filter((t) => t.page && t.id !== 'page:/sandbox').map((t) => t.id)
  const primaryWorkbench = ['overview', 'global']
  const moreWorkbench = ['messages', 'database', ...pages]
  const workbench = [...primaryWorkbench, ...moreWorkbench, 'logs'].filter((id) => byId.has(id))
  const defaults: Record<string, string[]> = { workbench, 控制台: [] }
  const managementTabs: string[] = []
  const rootTabs = new Set<string>()
  for (const t of tabs) {
    if (t.id === 'bots' || defaults.workbench.includes(t.id) || footer.includes(t.id)) continue
    const entry = mapped.get(t.id)
    if (entry) {
      if (entry.groupId === tree.rootId) rootTabs.add(t.id)
      continue
    }
    const group = settingsGroupOfTab(t)
    if (t.ext || (group !== '控制台' && group !== '插件管理')) rootTabs.add(t.id)
    else if (group === '插件管理') managementTabs.push(t.id)
    else defaults['控制台'].push(t.id)
  }
  defaults['控制台'].push(...managementTabs, 'canvas-root')
  const sorting = useNavOrdering(root, defaults, canvas, openGroup)
  const { index } = sorting
  const arrange = (scope) => ordered(sorting.order, scope, defaults[scope])

  const activeConfig = cur.id === 'global' || cur.id.startsWith('folder:') || mapped.has(cur.id) || rootTabs.has(cur.id)
  React.useLayoutEffect(() => {
    if (activeConfig) openGroup('canvas-root')
    const id = canvas?.selected || mapped.get(cur.id)?.id
    if (id && index) for (const parent of index.ancestors(id)) openGroup(parent)
  }, [cur.id, activeConfig, tree?.revision])
  const openPalette = () => {
    setQuery('')
    setPaletteIndex(0)
    palette.current?.showModal()
    search.current?.focus()
  }
  useEffect(() => {
    if (tour) return
    const key = (e) => {
      if ((e.ctrlKey || e.metaKey || e.altKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault()
        e.stopImmediatePropagation()
        openPalette()
      }
    }
    window.addEventListener('keydown', key, true)
    return () => window.removeEventListener('keydown', key, true)
  }, [tour])
  const [paletteIndex, setPaletteIndex] = useState(0)
  const revealPending = useRef(false)
  React.useLayoutEffect(() => {
    revealPending.current = (!narrow || openDrawer) && !tour
  }, [cur.id, activeConfig, tree?.revision, narrow, openDrawer, tour])
  React.useLayoutEffect(() => {
    const el = root.current
    if (!el) return
    const scroll = el.querySelector('.v2-nav-scroll')
    const update = () => {
      if (!scroll) return
      const active = scroll.querySelector('[data-active-more]') || scroll.querySelector('[aria-current=page]')
      if (active && revealPending.current && revealNavEntry(scroll, active)) revealPending.current = false
      const row = active?.closest('.v2-group-head, .canvas-entries .v2-item') || active
      placeRowLight(scroll, row?.offsetHeight && !row.closest('[inert]') ? row : null, 'v2-indicator')
      const foot = el.querySelector('.v2-foot-actions')
      if (foot) placeRowLight(foot, foot.querySelector('[aria-current=page]'), 'v2-indicator')
    }
    update()
    const observer = new ResizeObserver(update)
    observer.observe(el)
    el.querySelectorAll('.v2-group,.ab-nav-branch').forEach((group) => observer.observe(group))
    return () => observer.disconnect()
  }, [cur.id, activeConfig, tree?.revision, narrow, folded, openDrawer, sorting.order, tabs, tour])
  const icons = {
    overview: '◉',
    'page:/webqq': '◍',
    logs: '≡',
    appearance: '◐',
    about: 'ⓘ',
    内置插件: '☷',
    插件: '◇',
    服务: '☁',
    平台: '▣',
    控制台: '⌘',
  }
  const workbenchIcons = {
    manage: 'M9 3h6l.5 3 2 1L20 6l2 5-2 2v2l1 2-4 4-3-2h-4l-3 2-4-4 1-3v-2L2 10l2-4 3 1 2-1zM15 12a3 3 0 1 0-6 0 3 3 0 1 0 6 0',
    connect: 'M2 7l10-5 10 5-10 5zM2 12l10 5 10-5M2 17l10 5 10-5',
    access: 'M4 4h16v16H4zM7 8h10M7 12h10M7 16h6',
    security: 'M12 2l9 4v6q0 7-9 10-9-3-9-10V6zM9 12l2 2 4-4',
    backup: 'M3 6a9 4 0 1 0 18 0 9 4 0 1 0-18 0v12a9 4 0 1 0 18 0V6M3 12a9 4 0 1 0 18 0',
    market: 'M4 7h5V5a2.5 2.5 0 0 1 5 0v2h4v5h1.5a2.5 2.5 0 0 1 0 5H18v4H4v-5h1.5a2.5 2.5 0 0 0 0-5H4z',
    modules: 'M12 2v13m-5-5 5 5 5-5M3 15v5h18v-5',
    appearance: 'M12 2a10 10 0 0 0 0 20c4 0 1-4 2-6s8 1 8-5c0-5-5-9-10-9ZM7 10a1 1 0 1 0 0 .1M12 7a1 1 0 1 0 0 .1M17 10a1 1 0 1 0 0 .1',
    about: 'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18zM12 11v5.5M12 7.6v.1',
    overview: 'M3 3h7v7H3zM14 3h7v7h-7zM3 14h7v7H3zM14 14h7v7h-7z',
    global: settingsIcon,
    group: chatIcon,
    logs: logIcon,
    messages: 'M5 4h14a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H9l-5 3v-3a2 2 0 0 1-1-2V6a2 2 0 0 1 2-2zM7 9h10M7 13h6',
    database: databaseIcon,
  }
  const isEntry = (id) =>
    Boolean(byId.get(id)?.page) || ['messages', 'database', 'logs'].includes(id)
  const grip = (
    <span className="v2-grip" aria-hidden>
      <svg width="12" height="18" viewBox="0 0 12 18" fill="currentColor">
        {[3, 9, 15].map(y => <g key={y}><circle cx="3" cy={y} r="1.45" /><circle cx="9" cy={y} r="1.45" /></g>)}
      </svg>
    </span>
  )
  const item = (id, scope?) => {
    const t = byId.get(id) as any
    if (!t) return null
    const m = plugin(t),
      label = t.navLabel || t.label,
      community = m?.community || (!m?.builtin && m?.id?.includes('/'))
    const path = t.page?.icon?.startsWith('M')
      ? t.page.icon
      : m?.sidebarIcon || workbenchIcons[id] || (!icons[id] && overviewIcon)
    const row = mapped.get(id)
    const binding = id === 'global' && tree ? sorting.bindings('canvas', GLOBAL_LINK) : row ? sorting.bindings('canvas', row.id)
      : scope ? sorting.bindings(scope, id) : {}
    return (
      <div
        key={id}
        className="v2-item"
        {...binding}
        data-canvas-list={row || id === 'global' ? scope : undefined}
      >
        <Button variant="plain"
          type="button"
          data-tab={id}
          title={t.pageTitle || label}
          aria-label={label}
          aria-current={cur.id === id ? 'page' : undefined}
          onContextMenu={menu.contextMenu(id === 'global' && tree ? { ...t, folder: tree.groups.find(g => g.id === tree.rootId) } :
            t, m, Boolean(t.page))}
          onClick={() => select(t)}
        >
          {(isEntry(id) || (!row && id !== 'global' && !rootTabs.has(id))) && (
            <span className="v2-symbol" aria-hidden>
              {path ? (
                <svg
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth={1.6}
                  strokeLinejoin="round"
                  strokeLinecap="round"
                >
                  <path d={path} />
                </svg>
              ) : (
                icons[id]
              )}
            </span>
          )}
          <span className="v2-label v2-nav-name"><span>{t.compactAccount || label}</span></span>
          {t.accountOrder && <small className="v2-instance-index" aria-hidden="true">#{t.accountOrder}</small>}
          {m?.localDevelopment ? (
            <small className="v2-community">开发</small>
          ) : community && <small className="v2-community">社区</small>}
          {!isEntry(id) && mark(t)}
        </Button>
        {scope && !row && !(tree && id === 'global') && grip}
      </div>
    )
  }
  const folder = (group, depth: number, paused: boolean) => {
    const key = group.id
    const open = !folded.includes(key)
    const suspended = paused || !group.enabled
    const children = index.children.get(key)
    const binding = sorting.bindings('canvas', key)
    const after = binding['data-insert'] === 'after'
    return (
      <section key={key} className="v2-group v2-folder" data-folder={key}
        data-insert={after ? 'after' : undefined} data-deep={depth >= 2 || undefined}
        data-paused={suspended || undefined} style={{ paddingLeft: depth && depth < 3 ? 9 : 0 }}>
        <div className="v2-group-head" {...binding} data-canvas-list={group.parentId}
          data-insert={after ? undefined : binding['data-insert']}>
          <Button variant="plain" type="button" className="v2-folder-toggle" data-nosort aria-expanded={open}
            aria-label={(open ? '折叠 ' : '展开 ') + group.label}
            onClick={() => toggle(key)}>
            {navIcon('M9 5l7 7-7 7')}
          </Button>
          <Button variant="plain" type="button" className="v2-folder-link" title={group.label} data-tab={'folder:' + key}
            aria-current={cur.id === 'folder:' + key ? 'page' : undefined}
            onContextMenu={menu.contextMenu({ id: 'folder:' + key, folder: group }, null)}
            onClick={() => select({ id: 'folder:' + key })}>
            <span className="v2-symbol" aria-hidden>{navIcon('M3 6a2 2 0 0 1 2-2h5l2 3h7a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z')}</span>
            <b className="v2-label">{group.label}</b>
            {suspended && <i className="ab-dot v2-status" data-status="off"
              aria-label={group.enabled ? '上级分组已停用' : '分组已停用'} role="img" />}
          </Button>
        </div>
        <NavBranch open={open}><div className="v2-folder-body">
          {children.map(row => {
            if ('parentId' in row) return folder(row, depth + 1, suspended)
            const tab = instanceTab(row)
            if (internalFeatures.has(row.moduleId)) return null
            if (byId.has(tab)) return item(tab, key)
            return null
          })}
        </div></NavBranch>
      </section>
    )
  }
  const orderedApps = arrange('workbench')
  const topWorkbenchIds = ['overview', 'messages'].filter(id => byId.has(id))
  const rootOpen = !folded.includes('canvas-root')
  const consoleItems = arrange('控制台')
  const moreItems = orderedApps.filter((id) => id !== 'messages' && moreWorkbench.includes(id))
  const moreIconPath =
    'M4 5.5A1.5 1.5 0 0 1 5.5 4h4A1.5 1.5 0 0 1 11 5.5v4A1.5 1.5 0 0 1 9.5 11h-4A1.5 1.5 0 0 1 4 9.5zM13 5.5A1.5 1.5 0 0 1 14.5 4h4A1.5 1.5 0 0 1 20 5.5v4a1.5 1.5 0 0 1-1.5 1.5h-4A1.5 1.5 0 0 1 13 9.5zM4 14.5A1.5 1.5 0 0 1 5.5 13h4a1.5 1.5 0 0 1 1.5 1.5v4A1.5 1.5 0 0 1 9.5 20h-4A1.5 1.5 0 0 1 4 18.5zM13 14.5a1.5 1.5 0 0 1 1.5-1.5h4a1.5 1.5 0 0 1 1.5 1.5v4a1.5 1.5 0 0 1-1.5 1.5h-4a1.5 1.5 0 0 1-1.5-1.5z'
  const resetMenu = (scope) =>
    context === scope && (
      <Button variant="plain"
        type="button"
        data-nosort
        className="v2-reset"
        onClick={() => {
          sorting.reset(scope)
          setContext('')
        }}
      >
        恢复本组默认顺序
      </Button>
    )
  const toggleContext = (e, scope) => {
    e.preventDefault()
    setContext(context === scope ? '' : scope)
  }
  const contents = (
    <nav
      className="v2-nav"
      aria-label="功能导航"
      ref={root}
      data-dragging={sorting.drag ? '' : undefined}
      data-invalid={sorting.drag?.valid === false || undefined}
    >
      <header>
        <Button variant="plain"
          type="button"
          className="v2-brand-btn"
          title={narrow ? '关闭导航' : '返回概览'}
          aria-label={narrow ? '关闭导航' : '返回概览'}
          onClick={() => (narrow ? drawer.current.close() : go('overview'))}
        >
          <BrandMark size={34} />
        </Button>
        <b>
          AuraBot
          <small title={onlineLabel}>Canvas</small>
        </b>
        {runtimeStatus}
      </header>
      <Button variant="plain"
        type="button"
        className="v2-search"
        title="查找功能（Ctrl K）"
        aria-label="查找功能"
        onClick={openPalette}
      >
        {navIcon('M10.5 4a6.5 6.5 0 1 0 0 13 6.5 6.5 0 0 0 0-13zM20 20l-4.8-4.8')}
        <span>查找页面或插件</span>
        <kbd>Ctrl K</kbd>
      </Button>
      <div className="v2-nav-scroll" {...hoverRowEvents}>
        <i className="ab-hover-track" aria-hidden="true" />
        <i className="v2-indicator" aria-hidden="true" />
        <section data-region="workbench">
          <h3 className="v2-sr" onContextMenu={(e) => toggleContext(e, 'workbench')}>工作台</h3>
          {resetMenu('workbench')}
          {topWorkbenchIds.map((id) => item(id, 'workbench'))}
          {moreItems.length === 1 ? item(moreItems[0]) : moreItems.length > 1 && (
            <MoreApps
              label="更多"
              icon={navIcon(moreIconPath)}
              active={moreItems.includes(cur.id)}
              route={cur.id}
            >
              {moreItems.map((id) => item(id))}
            </MoreApps>
          )}
          {item('logs')}
        </section>
        <section data-region="settings">
          <hr onContextMenu={(e) => toggleContext(e, '控制台')} />
          {resetMenu('控制台')}
          {consoleItems.map(id => id !== 'canvas-root' ? item(id, '控制台') : (
            <React.Fragment key={id}>
              <div className="v2-item canvas-root-link" {...sorting.bindings('控制台', id)}>
                <Button variant="plain" type="button" aria-expanded={rootOpen} title="插件配置"
                  onClick={() => toggle(id)}>
                  <span className="v2-symbol" aria-hidden>{navIcon('M5 4h14a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2z M3 9h18 M8 9v11')}</span>
                  <span className="v2-label">插件配置</span>
                  <span className="ab-branch-chevron" data-nosort="" aria-hidden>{navIcon('M6 9l6 6 6-6')}</span>
                </Button>
                {grip}
              </div>
              <NavBranch open={rootOpen}><div className="canvas-entries">
                {!tree && item('global')}
                {tree && index.children.get(tree.rootId).map(row => {
                  if (row.id === GLOBAL_LINK) return item('global', tree.rootId)
                  if ('parentId' in row) return folder(row, 0, false)
                  const tab = instanceTab(row)
                  return rootTabs.has(tab) ? item(tab, tree.rootId) : null
                })}
                {[...rootTabs].filter(tab => !mapped.has(tab)).map(tab => item(tab))}
              </div></NavBranch>
            </React.Fragment>
          ))}
        </section>
      </div>
      <footer>
        <div className="v2-foot-actions" {...hoverRowEvents}>
          <i className="ab-hover-track" aria-hidden="true" />
          <i className="v2-indicator" aria-hidden="true" />
          {item('appearance')}
          {item('about')}
        </div>
      </footer>
    </nav>
  )
  const needle = query.trim().toLowerCase(),
    results = [...tabs, ...(tree?.groups || []).filter(row => row.parentId).map(row => ({
      id: 'folder:' + row.id, label: row.label, navLabel: row.label,
    }))].filter((t) =>
      [
        t.id === 'about' ? '关于 AuraBot' : t.label,
        t.navLabel,
        t.id,
        NAV_ALIAS[t.id],
        ...(plugin(t)?.settings || []).map((field) => field.label || field.title),
      ]
        .join(' ')
        .toLowerCase()
        .includes(needle),
    )
  return (
    <React.Fragment>
      {tree && canvas.instanceList && <InstanceList canvas={canvas} select={select} tabOf={instanceTab} />}
      {tree && canvas.picker && <GroupPicker canvas={canvas} mods={mods}
        onAdded={async (group, row) => {
          openGroup(group)
          if (!row) return
          drawer.current?.close()
          const added = mods.find(m => m.id === row.moduleId)
          if (isPlatformAdapter(added) &&
              !groupView(tree, group).frozen && canvas.connect) {
            canvas.connect(row)
            return
          }
          await go(instanceTab(row))
        }} />}
      {narrow ? (
        <React.Fragment>
          <div className="v2-mobilebar">
            <Button variant="plain"
              type="button"
              buttonRef={launcher}
              className="v2-launch"
              aria-label="打开导航"
              onClick={() => {
                if (tour) drawer.current.show()
                else drawer.current.showModal()
                setDrawer(true)
              }}
            >
              {navIcon('M4 7h16M4 12h16M4 17h10')}
            </Button>
            <span className="v2-mobilebar-brand" aria-hidden>
              <BrandMark size={26} />
            </span>
            <b>AuraBot</b>
          </div>
          <DialogSurface
            elementRef={drawer}
            className="v2-drawer"
            data-tour-preview={tour || undefined}
            aria-label="功能菜单"
            onKeyDown={(e) => {
              if (tour || e.key !== 'Tab') return
              const focusable = Array.from(
                e.currentTarget.querySelectorAll(
                  'button:not(:disabled),input,a[href],[tabindex="0"]',
                ),
              ).filter(
                (el: HTMLElement) => el.getClientRects().length && !el.closest('[inert]'),
              ) as HTMLElement[]
              const first = focusable[0],
                last = focusable[focusable.length - 1]
              if (e.shiftKey && document.activeElement === first) {
                e.preventDefault()
                last?.focus()
              } else if (!e.shiftKey && document.activeElement === last) {
                e.preventDefault()
                first?.focus()
              }
            }}
            onClose={() => {
              menu.close()
              setDrawer(false)
              launcher.current?.focus()
            }}
          >
            {contents}
            {menu.content}
            <SidebarResize mobile />
          </DialogSurface>
        </React.Fragment>
      ) : (
        <>
          {contents}
          {menu.content}
          <SidebarResize mobile={false} />
        </>
      )}
      <span className="v2-sr" aria-live="polite">
        {sorting.announcement}
      </span>
      <DialogSurface
        elementRef={palette}
        className="v2-palette"
        aria-label="查找功能"
        onClick={(e) => {
          if (e.target !== e.currentTarget) return
          const r = e.currentTarget.getBoundingClientRect()
          if (
            e.clientX < r.left ||
            e.clientX > r.right ||
            e.clientY < r.top ||
            e.clientY > r.bottom
          )
            palette.current.close()
        }}
        onKeyDown={(e) => {
          if (e.key === 'Escape') {
            e.preventDefault()
            e.stopPropagation()
            palette.current.close()
          }
        }}
      >
        <FieldControl
          type="search"
          elementRef={search}
          value={query}
          placeholder="查找页面或操作"
          onChange={(e) => {
            setQuery(e.target.value)
            setPaletteIndex(0)
          }}
          onKeyDown={(e) => {
            if (e.key === 'ArrowDown' && results.length) {
              e.preventDefault()
              setPaletteIndex((i) => (i + 1) % results.length)
            } else if (e.key === 'ArrowUp' && results.length) {
              e.preventDefault()
              setPaletteIndex((i) => (i - 1 + results.length) % results.length)
            } else if (e.key === 'Enter' && results[paletteIndex]) {
              e.preventDefault()
              select(results[paletteIndex])
            }
          }}
          data-empty={(query ?? '') === '' || undefined}
        />
        <Button variant="plain" type="button" className="v2-cancel-search" onClick={() => palette.current.close()}>
          取消搜索
        </Button>
        {results.map((t, idx) => (
          <Button variant="plain"
            key={t.id}
            data-active={idx === paletteIndex || undefined}
            onMouseEnter={() => setPaletteIndex(idx)}
            onClick={() => select(t)}
          >
            {t.id === 'about' ? '关于 AuraBot' : t.navLabel || t.label}
          </Button>
        ))}
        {'恢复侧栏默认顺序'.includes(needle) && (
          <Button variant="plain"
            onClick={() => {
              sorting.reset()
              palette.current.close()
            }}
          >
            恢复侧栏默认顺序
          </Button>
        )}
      </DialogSurface>
    </React.Fragment>
  )
}

function ModOff({ name }) {
  return (
    <Card title={name}>
      <div className="ab-muted ab-small">
        {'「' + name + '」模块关着，这部分用不了。要用的话去「扩展」页把它打开。'}
      </div>
    </Card>
  )
}

class TabBoundary extends Component<
  { children?: ReactNode; onHome?: () => void },
  { error: Error | null }
> {
  constructor(p) {
    super(p)
    this.state = { error: null }
  }
  static getDerivedStateFromError(error) {
    return { error }
  }
  componentDidCatch(error) {
    try {
      localStorage.setItem('aurabot.tab', 'overview')
    } catch (e) {}
  }
  render() {
    if (!this.state.error) return this.props.children
    return (
      <Card title="这一页出错了">
        <div className="ab-note err">
          {String((this.state.error && this.state.error.message) || this.state.error)}
        </div>
        <div className="ab-small ab-muted" style={{ margin: '8px 0' }}>
          别的页面不受影响。把这段报错截图发给作者就行。
        </div>
        <div className="ab-flex">
          <Btn small kind="primary" onClick={() => this.props.onHome && this.props.onHome()}>
            回到概览
          </Btn>
          <Btn small kind="ghost" onClick={() => this.setState({ error: null })}>
            再试一次
          </Btn>
        </div>
      </Card>
    )
  }
}

class PanelBoundary extends Component<{ children?: ReactNode }, { error: Error | null }> {
  constructor(p) {
    super(p)
    this.state = { error: null }
  }
  static getDerivedStateFromError(error) {
    return { error }
  }
  render() {
    return this.state.error ? (
      <div className="ab-note err">
        {'这个模块的面板出错了：' +
          String((this.state.error && this.state.error.message) || this.state.error)}
      </div>
    ) : (
      this.props.children
    )
  }
}

export {
  TABS,
  TAB_MODS,
  modOn,
  NAV_GROUPS,
  navGroupById,
  navGroupOf,
  navOrder,
  NAV_ALIAS,
  NavBar,
  ModOff,
  TabBoundary,
  PanelBoundary,
}
