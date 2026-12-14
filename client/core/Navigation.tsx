import { sandboxAdapterId } from '../../src/core/bot/sandbox.ts'
import { Component, type ReactNode } from 'react'
import { icon as overviewIcon } from '../../packages/app/client.ts'
import { icon as databaseIcon } from '../../packages/modules/database/client.ts'
import { icon as chatIcon } from '../../packages/modules/chat/client.ts'
import { settingsIcon } from '../../packages/app/client.ts'
import { icon as logIcon } from '../../packages/modules/logger/client.ts'
import { LivingEyes } from './ui/brand-mark.ts'
import {
  NAV_ARCHIVE_EVENT,
  SETTINGS_GROUP_NAMES,
  collapsedFor,
  ordered,
  readArchived,
  readKeptVisible,
  environmentReady,
  writeArchived,
} from './nav-order.ts'
import { MoreApps } from './nav-more.ts'
import { attachSidebarResize } from './nav-resize.ts'
import { useNavOrdering } from './nav-drag.ts'
import React, { useState, useEffect, useRef } from './ui/react.ts'
import { useNavMenu } from './nav-menu.ts'
import { WhaleIcon, navIcon } from './ui/icons.ts'
import { Btn, Card, cx } from './ui/ui.ts'

type TabDef = {
  id: string
  label: string
  sidebarLabel?: string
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
  { id: 'archive', label: '收纳箱' },
  { id: 'manage', label: '管理功能' },
  { id: 'bots', label: '机器人' },
  { id: 'connect', label: '工作区' },
  { id: 'character', label: '人格' },
  { id: 'access', label: '会话限制' },
  { id: 'group', label: '聊天', flag: 'group' },
  { id: 'model', label: '模型' },
  { id: 'voice', label: '语音', flag: 'voice.enabled' },
  { id: 'stickers', label: '表情包', flag: 'stickers.enabled' },
  { id: 'imagegen', label: '生图', flag: 'imageGen.enabled' },
  {
    id: 'video',
    label: '视频',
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
    id: 'module-wish',
    label: '模块心愿单',
    flag: 'modules.module-wish.enabled',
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
  { id: 'song', label: '翻唱', flag: 'song.enabled' },
  { id: 'local', label: '自定义服务' },
  { id: 'browser', label: '浏览器' },
  { id: 'security', label: '安全防护' },
  { id: 'market', label: '模块市场' },
  { id: 'modules', label: '已安装' },
  { id: 'backup', label: '备份' },
  { id: 'appearance', label: '外观' },
  { id: 'about', label: '关于' },
  { id: 'logs', label: '日志' },
  { id: 'database', label: '数据库' },
]

const TAB_MODS = {
  voice: ['voice'],
  stickers: ['stickers'],
  imagegen: ['imagegen'],
  video: ['video'],
  speakup: ['speakup', 'purpose'],
  'meme-wiki': ['meme-wiki'],
  'module-wish': ['module-wish'],
  mood: ['mood', 'memory'],
  memory: ['memory', 'persona'],
  song: ['song'],
  autotelic: ['autotelic'],
}

const BUILTIN_PAGES = {
  browser: 'browser',
  chat: 'group',
  persona: 'character',
  llm: 'model',
  purpose: 'speakup',
  'meme-wiki': 'meme-wiki',
  'module-wish': 'module-wish',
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
export function pluginSettingsTab(id, kind, state) {
  if (id === sandboxAdapterId) return 'page:/sandbox'
  if (kind !== 'adapter' || state.connections?.some((account) => account.instanceId === id))
    return pluginTab(id)
  const first = state.config?.ext?.[id]?.instances?.[0]
  return first?.id ? 'ext:' + id + '@' + first.id : 'new-bot:' + id
}
export const pagePlugin = (tab) =>
  tab.startsWith('ext:')
    ? tab.slice(4)
    : Object.keys(BUILTIN_PAGES).find((id) => BUILTIN_PAGES[id] === tab)
export function automaticArchive(tabs, mods, kept: string[]) {
  const visible = new Set(kept)
  const ready = new Set(mods.filter(environmentReady).map((m) => m.id))
  return tabs
    .filter(
      (t) => !t.instance && !t.page && !visible.has(t.id) && ready.has(t.ext || pagePlugin(t.id)),
    )
    .map((t) => t.id)
}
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
    tabs: ['connect', 'access', 'security', 'backup'],
  },
  {
    id: 'services',
    label: '服务插件',
    icon: 'M7 18.5a5 5 0 0 1-.5-10 6.5 6.5 0 0 1 12.4 1.6 4.3 4.3 0 0 1-1.2 8.4z',
    tabs: ['browser', 'ext:ffmpeg', 'voice', 'imagegen', 'video', 'song', 'ext:asr', 'ext:subscriptions', 'local'],
  },
  {
    id: 'platform',
    label: '浏览',
    icon: 'M3.5 6.5h17v11h-17zM10.5 9.8v4.4l3.8-2.2z',
    tabs: [],
  },
  {
    id: 'adapters',
    label: '平台',
    icon: 'M12 16H4a1.5 1.5 0 0 1-1.5-1.5v-9A1.5 1.5 0 0 1 4 4h13a1.5 1.5 0 0 1 1.5 1.5V7 M8.5 16v4 M5.5 20h6 M16 10h4a1.5 1.5 0 0 1 1.5 1.5v8A1.5 1.5 0 0 1 20 21h-4a1.5 1.5 0 0 1-1.5-1.5v-8A1.5 1.5 0 0 1 16 10z',
    tabs: ['bots'],
  },
  {
    id: 'builtin',
    label: '内置插件',
    icon: 'M3 7.5 12 3l9 4.5-9 4.5z M3 12l9 4.5 9-4.5 M3 16.5l9 4.5 9-4.5',
    tabs: [
      'character',
      'group',
      'model',
      'stickers',
      'ext:gallery',
      'memory',
      'mood',
      'speakup',
      'meme-wiki',
      'module-wish',
      'ext:gif-to-grid',
      'autotelic',
    ],
  },
  {
    id: 'market',
    label: '模块',
    icon: 'M4 9.5 5.5 4h13L20 9.5M4 9.5a2.7 2.7 0 0 0 5.3 0 2.7 2.7 0 0 0 5.4 0 2.7 2.7 0 0 0 5.3 0M5.5 12.5V20h13v-7.5M10 20v-4.5h4V20',
    tabs: ['market', 'modules'],
  },
  {
    id: 'plugins',
    label: '普通插件',
    icon: 'M4 7h5V5a2.5 2.5 0 0 1 5 0v2h4v5h1.5a2.5 2.5 0 0 1 0 5H18v4H4v-5h1.5a2.5 2.5 0 0 0 0-5H4z',
    tabs: [],
  },
]

const navGroupById = (id) => NAV_GROUPS.find((group) => group.id === id)

export const internalFeatures = new Set(['chat-tools', 'image-recovery', sandboxAdapterId])
const footer = ['appearance', 'about']
const PINNED = ['global', 'archive', ...footer]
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
      adapters: '平台',
      plugins: '插件',
      market: '插件',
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
  archive: '收纳箱 归档 隐藏 插件 移出',
  overview: '首页 状态',
  manage: '管理功能 功能管理 聊天命令 指令管理 指令配置 别名 权限 冷却 禁用 AI 工具 调试',
  bots: '机器人 适配器 平台 在线 多平台 接入 连接 重连 诊断 主人',
  connect: '工作区 会话 文件夹',
  character: '人设 性格 设定 头像',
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
  'module-wish': '心愿单 脚本 插件 开发 主人私聊 审核 同意 data/modules',
  autotelic: '自驱 自主 后台 账本 审计 做梦 立项',
  mood: '心情',
  memory: '记忆 星图 联想 翻一翻 向量 重排 人物 画像 小档案 群印象 梗概 时间轴 相处经验 说话方式',
  song: '唱歌 翻唱 rvc 点歌',
  local: '本地 接口 sd sovits',
  browser: '浏览器 侧边 侧边栏 ego 共享 独立窗口',
  security: '安全 防护 ssrf 内网 图片 下载',
  modules: '扩展 自己写 模板 安全模式',
  market: '模块 市场 插件 社区 下载 安装 群管',
  logs: '日志 报错',
  about: '关于 关于我们 版本 许可 鸣谢 开源',
  backup: '备份 恢复 换电脑 迁移 导入 导出',
}

const groupKeys = {
  内置插件: 'builtin',
  插件: 'plugins',
  平台: 'adapters',
  控制台: 'self',
  服务: 'services',
}

const readFolded = (): string[] => {
  const defaults = ['self']
  try {
    const saved = JSON.parse(localStorage.getItem('aurabot.nav-folded') || 'null')
    return Array.isArray(saved) ? saved : defaults
  } catch {
    return defaults
  }
}

function revealNavEntry(scroll: HTMLElement, active: HTMLElement, collapsed: boolean) {
  const group = active.closest('.v2-group')
  const row = collapsed && group ? group.querySelector<HTMLElement>('.v2-group-head') : active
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
  rename,
  add,
  remove,
  toast,
  mood = '',
}: any) {
  const root = useRef(null),
    drawer = useRef(null),
    launcher = useRef(null),
    palette = useRef(null),
    search = useRef(null)
  const [query, setQuery] = useState(''),
    [folded, setFolded] = useState(readFolded)
  const [archived, setArchivedState] = useState(readArchived)
  const [kept, setKept] = useState(readKeptVisible)
  const archivedSet = new Set([...archived, ...automaticArchive(tabs, mods, kept)])
  useEffect(() => {
    const syncArchived = () => {
      setArchivedState(readArchived())
      setKept(readKeptVisible())
    }
    window.addEventListener(NAV_ARCHIVE_EVENT, syncArchived)
    return () => window.removeEventListener(NAV_ARCHIVE_EVENT, syncArchived)
  }, [])

  const [manual, setManualState] = useState(() => {
    try {
      return localStorage.getItem('aurabot.nav-stowed') === '1' ? true : null
    } catch {
      return null
    }
  })
  const setManual = (value: boolean | null) => {
    setManualState(value)
    try {
      if (value === true) localStorage.setItem('aurabot.nav-stowed', '1')
      else localStorage.removeItem('aurabot.nav-stowed')
    } catch {}
  }
  const [narrow, setNarrow] = useState(() => window.matchMedia('(max-width:640px)').matches)
  const [context, setContext] = useState('')
  const collapsed = collapsedFor(false, narrow, manual)
  const [openDrawer, setDrawer] = useState(false)
  const dock = (open: boolean) => {
    setManual(open ? null : true)
  }
  React.useLayoutEffect(() => {
    if (!tour) return
    const showMenu = ['entries', 'global', 'footer'].includes(tour)
    if (!narrow) {
      setManualState(false)
      return
    }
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
  const plugin = (t) => {
    const mod = mods.find((m) => m.id === (t.ext || t.page?.moduleId || pagePlugin(t.id)))
    return (
      mod && {
        ...mod,
        instance: t.instance,
        tab: t.ext ? t.id : pluginTab(mod.id),
      }
    )
  }
  const menu = useNavMenu({ select, rename, add, remove, toast })
  const byId = new Map<string, any>(tabs.map((t) => [t.id, t] as const))
  const groups = [...SETTINGS_GROUP_NAMES]
  const pages = tabs.filter((t) => t.page && t.id !== 'page:/sandbox').map((t) => t.id)
  const primaryWorkbench = ['overview', 'global', 'archive']
  const moreWorkbench = ['page:/sandbox', 'database', 'logs', ...pages]
  const workbench = [...primaryWorkbench, ...moreWorkbench].filter((id) => byId.has(id))
  const defaults: Record<string, string[]> = { groups, workbench }
  groups.forEach((g) => (defaults[g] = []))
  let archivedTotal = 0
  for (const t of tabs) {
    if (defaults.workbench.includes(t.id) || footer.includes(t.id)) continue
    const group = settingsGroupOfTab(t)
    defaults[group].push(t.id)
    if (archivedSet.has(t.id)) archivedTotal++
  }
  const services = defaults['服务']
  if (services.includes('song') && services.includes('ext:asr')) {
    services.splice(services.indexOf('ext:asr'), 1)
    services.splice(services.indexOf('song') + 1, 0, 'ext:asr')
  }
  const sorting = useNavOrdering(root, defaults)
  const archiveEntry = (id: string) => {
    writeArchived([...archived, id])
  }
  const arrange = (scope) => ordered(sorting.order, scope, defaults[scope])

  const visibleGroups = arrange('groups')
    .map((group) => ({ group, ids: arrange(group).filter((id) => !archivedSet.has(id)) }))
    .filter(({ ids }) => ids.length > 0)
  const activeGroup = visibleGroups.find(({ ids }) => ids.includes(cur.id))?.group
  const activeKey = activeGroup && groupKeys[activeGroup]
  React.useLayoutEffect(() => {
    if (activeKey) openGroup(activeKey)
  }, [cur.id, activeKey])
  const openPalette = () => {
    setQuery('')
    palette.current?.showModal()
    search.current?.focus()
  }
  useEffect(() => {
    const key = (e) => {
      if ((e.ctrlKey || e.metaKey || e.altKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault()
        e.stopImmediatePropagation()
        openPalette()
      }
      if (e.ctrlKey && e.key === '\\' && !narrow) {
        e.preventDefault()
        dock(collapsed)
      }
    }
    window.addEventListener('keydown', key, true)
    return () => window.removeEventListener('keydown', key, true)
  }, [collapsed, narrow])
  const [bars, setBars] = useState({})

  const revealPending = useRef(false)
  React.useLayoutEffect(() => {
    revealPending.current = (!narrow || openDrawer) && !tour
  }, [cur.id, activeKey, narrow, collapsed, openDrawer, tour])
  React.useLayoutEffect(() => {
    const el = root.current
    if (!el) return
    const scroll = el.querySelector('.v2-nav-scroll')
    const update = () => {
      const next = {}
      for (const region of ['workbench', 'settings']) {
        const area = el.querySelector('[data-region="' + region + '"]'),
          active =
            area?.querySelector('[data-active-more]') || area?.querySelector('[aria-current=page]')
        if (revealPending.current && active && revealNavEntry(scroll, active, collapsed))
          revealPending.current = false
        if (active && !active.closest('[inert]') && active.offsetHeight)
          next[region] = {
            height: active.offsetHeight,
            transform:
              'translateY(' +
              (active.getBoundingClientRect().top - area.getBoundingClientRect().top) +
              'px)',
            opacity: 1,
          }
      }
      setBars((previous) => (JSON.stringify(previous) === JSON.stringify(next) ? previous : next))
    }
    update()
    const observer = new ResizeObserver(update)
    observer.observe(el)
    el.querySelectorAll('.v2-group').forEach((group) => observer.observe(group))
    return () => observer.disconnect()
  }, [cur.id, narrow, collapsed, folded, openDrawer, sorting.order, tabs, archived, tour])
  const icons = {
    overview: '◉',
    'page:/sandbox': '◌',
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
    appearance: 'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18zM12 3v18M12 8h5.5M12 12h7M12 16h5.5',
    about: 'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18zM12 11v5.5M12 7.6v.1',
    overview: overviewIcon,
    global: settingsIcon,
    archive:
      'M3.5 4h17a.5.5 0 0 1 .5.5v3H3v-3a.5.5 0 0 1 .5-.5zM4.5 7.5h15l-1 11.5a1.5 1.5 0 0 1-1.5 1.5H7A1.5 1.5 0 0 1 5.5 19L4.5 7.5zM9.5 12h5',
    group: chatIcon,
    logs: logIcon,
    database: databaseIcon,
  }
  const isEntry = (id) =>
    Boolean(byId.get(id)?.page) || ['database', 'logs', 'archive'].includes(id)
  const grip = (
    <span className="v2-grip" aria-hidden>
      ⠿
    </span>
  )
  const archiveBoxIcon =
    'M3.5 4h17a.5.5 0 0 1 .5.5v3H3v-3a.5.5 0 0 1 .5-.5zM4.5 7.5h15l-1 11.5a1.5 1.5 0 0 1-1.5 1.5H7A1.5 1.5 0 0 1 5.5 19L4.5 7.5zM9.5 12h5'
  const item = (id, scope?) => {
    const t = byId.get(id) as any
    if (!t) return null
    const m = plugin(t),
      label = t.navLabel || t.label,
      community = m?.community || (!m?.builtin && m?.id?.includes('/'))
    const path = t.page?.icon?.startsWith('M')
      ? t.page.icon
      : m?.sidebarIcon || workbenchIcons[id] || (!icons[id] && overviewIcon)
    const archivable = Boolean(scope && groups.includes(scope))
    return (
      <div
        key={id}
        className={cx('v2-item', archivable && 'v2-has-archive')}
        {...(scope ? sorting.bindings(scope, id) : {})}
      >
        <button
          type="button"
          data-tab={id}
          title={t.pageTitle || label}
          aria-label={label}
          aria-current={cur.id === id ? 'page' : undefined}
          onContextMenu={menu.events(t, m, Boolean(t.page)).onContextMenu}
          onClick={() => select(t)}
        >
          {(!scope || scope === 'workbench') && (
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
          <span className="v2-label v2-nav-name"><span>{label}</span></span>
          {id === 'archive' && archivedTotal > 0 && (
            <small className="v2-archive-count">{archivedTotal}</small>
          )}
          {community && <small className="v2-community">社区</small>}
          {!archivable && !isEntry(id) && mark(t)}
        </button>
        {archivable ? (
          <button
            type="button"
            className="v2-archive-grip"
            title="点击归档到收纳箱，按住上下拖动排序"
            aria-label={'归档或拖动 ' + label}
            onClick={(e) => {
              e.stopPropagation()
              archiveEntry(id)
            }}
          >
            {navIcon(archiveBoxIcon)}
          </button>
        ) : (
          scope && grip
        )}
        {archivable && !isEntry(id) && mark(t)}
      </div>
    )
  }
  const orderedApps = arrange('workbench')
  const topWorkbenchIds = primaryWorkbench.filter((id) => byId.has(id))
  const moreItems = orderedApps.filter((id) => !topWorkbenchIds.includes(id))
  const moreIconPath =
    'M4 5.5A1.5 1.5 0 0 1 5.5 4h4A1.5 1.5 0 0 1 11 5.5v4A1.5 1.5 0 0 1 9.5 11h-4A1.5 1.5 0 0 1 4 9.5zM13 5.5A1.5 1.5 0 0 1 14.5 4h4A1.5 1.5 0 0 1 20 5.5v4a1.5 1.5 0 0 1-1.5 1.5h-4A1.5 1.5 0 0 1 13 9.5zM4 14.5A1.5 1.5 0 0 1 5.5 13h4a1.5 1.5 0 0 1 1.5 1.5v4A1.5 1.5 0 0 1 9.5 20h-4A1.5 1.5 0 0 1 4 18.5zM13 14.5a1.5 1.5 0 0 1 1.5-1.5h4a1.5 1.5 0 0 1 1.5 1.5v4a1.5 1.5 0 0 1-1.5 1.5h-4a1.5 1.5 0 0 1-1.5-1.5z'
  const resetMenu = (scope) =>
    context === scope && (
      <button
        type="button"
        data-nosort
        className="v2-reset"
        onClick={() => {
          sorting.reset(scope)
          setContext('')
        }}
      >
        恢复本组默认顺序
      </button>
    )
  const toggleContext = (e, scope) => {
    e.preventDefault()
    setContext(context === scope ? '' : scope)
  }
  const indicator = (region) => (
    <i className="v2-indicator" style={bars[region] || { opacity: 0 }} aria-hidden />
  )
  const contents = (
    <nav
      className="v2-nav"
      aria-label="功能导航"
      ref={root}
      data-collapsed={collapsed || undefined}
      data-invalid={sorting.drag?.valid === false || undefined}
    >
      <header>
        <button
          type="button"
          className="v2-brand-btn"
          title={narrow ? '关闭导航' : '返回概览'}
          aria-label={narrow ? '关闭导航' : '返回概览'}
          onClick={() => (narrow ? drawer.current.close() : go('overview'))}
        >
          <LivingEyes size={34} mood={mood} />
        </button>
        <b>
          AuraBot
          {onlineLabel && <small>{onlineLabel}</small>}
        </b>
        {!narrow && (
          <button
            type="button"
            className="v2-sidebar-toggle"
            title={collapsed ? '展开侧边栏（Ctrl \\）' : '收起侧边栏（Ctrl \\）'}
            aria-label={collapsed ? '展开侧边栏' : '收起侧边栏'}
            aria-expanded={!collapsed}
            onClick={() => dock(collapsed)}
          >
            {navIcon(
              'M4 5.5A1.5 1.5 0 0 1 5.5 4h13A1.5 1.5 0 0 1 20 5.5v13a1.5 1.5 0 0 1-1.5 1.5h-13A1.5 1.5 0 0 1 4 18.5zM9.5 4v16',
            )}
          </button>
        )}
      </header>
      <button
        type="button"
        className="v2-search"
        title="查找功能（Ctrl K）"
        aria-label="查找功能"
        onClick={openPalette}
      >
        {navIcon('M10.5 4a6.5 6.5 0 1 0 0 13 6.5 6.5 0 0 0 0-13zM20 20l-4.8-4.8')}
        <span>查找页面或插件</span>
        <kbd>Ctrl K</kbd>
      </button>
      <div className="v2-nav-scroll">
        <section data-region="workbench">
          {indicator('workbench')}
          <h3 onContextMenu={(e) => toggleContext(e, 'workbench')}>工作台</h3>
          {resetMenu('workbench')}
          {topWorkbenchIds.map((id) => item(id, 'workbench'))}
          {moreItems.length > 0 && (
            <MoreApps
              label="更多"
              onExpand={collapsed ? () => dock(true) : undefined}
              icon={navIcon(moreIconPath)}
              active={moreItems.includes(cur.id)}
              route={cur.id}
            >
              {moreItems.map((id) => item(id))}
            </MoreApps>
          )}
        </section>
        <section data-region="settings" hidden={!visibleGroups.length}>
          {indicator('settings')}
          <h3>设置</h3>
          {visibleGroups.map(({ group: g, ids }) => {
            const key = groupKeys[g]
            const open = !folded.includes(key)
            return (
              <section
                key={g}
                className="v2-group"
                data-group={g}
                {...sorting.bindings('groups', g)}
              >
                <div className="v2-group-head">
                  <button
                    type="button"
                    title={g}
                    aria-expanded={open}
                    onContextMenu={(e) => toggleContext(e, g)}
                    onClick={() => {
                      if (collapsed) {
                        dock(true)
                        openGroup(key)
                      } else {
                        toggle(key)
                      }
                    }}
                  >
                    <span className="v2-symbol" aria-hidden>
                      {navIcon(NAV_GROUPS.find((group) => group.id === key)?.icon)}
                    </span>
                    <b className="v2-label">{g}</b>
                    <small aria-hidden>{navIcon('M9.5 6.5 15 12l-5.5 5.5')}</small>
                  </button>
                  {grip}
                </div>
                {resetMenu(g)}
                <div
                  className="v2-group-body"
                  data-open={open || undefined}
                  ref={(el) => {
                    if (el) el.inert = !open
                  }}
                >
                  <div>{ids.map((id) => item(id, g))}</div>
                </div>
              </section>
            )
          })}
        </section>
      </div>
      <footer>
        {runtimeStatus}
        <div className="v2-foot-actions">
          {item('appearance')}
          {item('about')}
        </div>
      </footer>
      {menu.content}
    </nav>
  )
  const needle = query.trim().toLowerCase(),
    results = tabs.filter((t) =>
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
      {narrow ? (
        <React.Fragment>
          <div className="v2-mobilebar">
            <button
              type="button"
              ref={launcher}
              className="v2-launch"
              aria-label="打开导航"
              onClick={() => {
                if (tour) drawer.current.show()
                else drawer.current.showModal()
                setDrawer(true)
              }}
            >
              {navIcon('M4 7h16M4 12h16M4 17h10')}
            </button>
            <span className="v2-mobilebar-brand" aria-hidden>
              <LivingEyes size={26} mood={mood} />
            </span>
            <b>AuraBot</b>
          </div>
          <dialog
            ref={drawer}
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
              setDrawer(false)
              launcher.current?.focus()
            }}
          >
            {contents}
            <SidebarResize mobile />
          </dialog>
        </React.Fragment>
      ) : (
        <>
          {contents}
          {!collapsed && <SidebarResize mobile={false} />}
        </>
      )}
      <span className="v2-sr" aria-live="polite">
        {sorting.announcement}
      </span>
      <dialog
        ref={palette}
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
        <input
          type="search"
          ref={search}
          value={query}
          placeholder="查找页面或操作"
          onChange={(e) => setQuery(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && results[0]) select(results[0])
          }}
          data-empty={(query ?? '') === '' || undefined}
        />
        <button type="button" className="v2-cancel-search" onClick={() => palette.current.close()}>
          取消搜索
        </button>
        {results.map((t) => (
          <button key={t.id} onClick={() => select(t)}>
            {t.id === 'about' ? '关于 AuraBot' : t.navLabel || t.label}
            {archivedSet.has(t.id) && <small className="ab-muted"> · 收纳箱</small>}
          </button>
        ))}
        {'恢复侧栏默认顺序'.includes(needle) && (
          <button
            onClick={() => {
              sorting.reset()
              palette.current.close()
            }}
          >
            恢复侧栏默认顺序
          </button>
        )}
      </dialog>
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
