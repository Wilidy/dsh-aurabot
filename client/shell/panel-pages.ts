import { sectionForTab } from '../core/nav-sections.ts'
import { pluginTabs } from '../core/plugin-tabs.ts'
import { LocalApi } from '../tabs/system/local/Panel.tsx'
import { Groups } from '../tabs/global/Groups.tsx'
import { displayNameKey } from '../core/canvas.ts'
import React from '../core/ui/react.ts'
import { isLocalSandboxPage } from '../core/ui/page-url.ts'
import { logPages } from '../../packages/modules/logger/web/client.ts'
import { internalFeatures } from '../core/nav.ts'
import { databasePages } from '../../packages/modules/database/web/client.ts'
import { appearancePages } from '../tabs/appearance/client.ts'
import { serviceNotice } from '../core/ui/service-notice.ts'
import { databaseContribution } from '../core/ui/database-status.ts'
import { getPath } from '../core/ui/format.ts'
import {
  pluginEnabled, pluginTab, pagePlugin, NAV_GROUPS, TABS, TAB_MODS, navGroupById, navGroupOf,
} from '../core/nav.ts'
import { isLegacyChat, legacyChatTabs, LegacyChat } from '../tabs/system/LegacyChat.tsx'
import { Access, GlobalAccess } from '../tabs/chat/access.ts'
import { autotelicPages } from '../../packages/modules/autotelic/web/client.ts'
import { workspacePages } from '../tabs/workspace/client.ts'
import {
  adapterAccountName, adapterLabel, adapterNavigation, isAccountEnabled,
} from '../core/ui/bot-account.ts'
import { Bots } from '../tabs/bots/client.ts'
import { purposePages } from '../../packages/modules/purpose/web/client.ts'
import { memeWikiPages } from '../../packages/modules/meme-wiki/web/client.ts'
import { config as videoConfig } from '../../packages/modules/video/config.ts'
import { rootConfigPage } from '../tabs/system/RootConfigForm.tsx'
import { imagePages } from '../../packages/modules/imagegen/web/client.ts'
import { memoryPages } from '../../packages/modules/memory/web/client.ts'
import { modelPages } from '../../packages/modules/llm/web/client.ts'
import { ToolDebug } from '../tabs/manage/ToolDebug.tsx'
import { CommandEditor } from '../tabs/manage/CommandEditor.tsx'
import { ExtPage, Market, Modules } from '../tabs/system/modules.ts'
import { PluginPageFrame } from '../tabs/system/page.ts'
import { moodPages } from '../../packages/modules/mood/web/client.ts'
import { browserPages } from '../../packages/modules/browser/web/client.ts'
import { About, Manage, Overview } from '../tabs/overview/overview.ts'
import { personaPages } from '../../packages/modules/persona/web/client.ts'
import { stickerPages } from '../../packages/modules/stickers/web/client.ts'
import { songPages } from '../../packages/modules/song/web/client.ts'
import { Backup, Security } from '../tabs/system/system.ts'
import { MessageFeed } from '../tabs/system/MessageFeed.tsx'
import { voicePages } from '../../packages/modules/voice/web/client.ts'
import { startupMissing } from './plugin-actions.ts'

const nativePages = {
  global: GlobalAccess,
  messages: MessageFeed,
  overview: Overview,
  manage: Manage,
  bots: Bots,
  ...workspacePages,
  ...personaPages,
  access: Access,
  ...modelPages,
  ...voicePages,
  ...stickerPages,
  ...imagePages,
  video: rootConfigPage(videoConfig, '生成视频'),
  local: LocalApi,
  ...purposePages,
  ...memeWikiPages,
  ...autotelicPages,
  ...moodPages,
  ...memoryPages,
  ...songPages,
  ...browserPages,
  security: Security,
  market: Market,
  modules: Modules,
  ...logPages,
  ...databasePages,
  ...appearancePages,
  about: About,
  backup: Backup,
}

export function resolvePanelPage({
  data, folderTree, tab, navTabId, personaId, commandEditName, debugRoute, startFailure, aliases, overviewMode,
}) {
  const { st, draft, boot, defaultsRef, draftBaseRef } = data
  const cfg = st.config
  const enabledAccounts = (st.connections || []).filter(isAccountEnabled)
  const rows = enabledAccounts
  const online = rows.filter((row) => row.stage === 'connected')
  const conn = online.length > 0
  const status = !cfg.enabled
    ? { cls: '', text: '休息中（总开关关着）' }
    : !conn
      ? { cls: 'err', text: '没有机器人在线' }
      : { cls: 'ok', text: '在线' }
  const mods = (st.modules || []).filter(mod => mod.id !== 'chat')

  const hasBuiltinPage = (id) =>
    TABS.some((t) => t.id === id) || Object.values(TAB_MODS).some((ids) => ids.includes(id))

  const hasUi = (m) =>
    !hasBuiltinPage(m.id) && (m.panel || (m.hasUser && m.settings?.some((field) => !field.hidden)))

  const tabOf = (m) => {
    if (navGroupById(m.navGroup) || NAV_GROUPS.some((group) => group.tabs.includes('ext:' + m.id)))
      return ''
    return m.tab
  }
  const accounts = new Map<string, { nickname?: string; selfId?: string; appId?: string }>(
    (st.connections || []).map((row) => [row.instanceId, row]),
  )
  const baseAccountName = (id) =>
    adapterAccountName(
      accounts.get(id),
      draft.ext?.[id]?.appId || draft.ext?.[id]?.selfId,
      '未连接',
    )
  const pluginGroup = (m) => {
    const kind = m.navigationKind || m.kind
    if (kind === 'adapter') return 'builtin'
    if (m.localDevelopment) return 'local-plugins'
    if (m.community || !m.builtin) return 'plugins'
    if (kind === 'service') return 'services'
    return m.navGroup || (m.builtin ? 'builtin' : 'plugins')
  }
  const paired = pluginTabs(mods, folderTree)
  const extTabs = mods
    .filter(
      (m) => pluginTab(m.id).startsWith('ext:') &&
        (paired.has(pluginTab(m.id)) ||
          (!internalFeatures.has(m.id) && m.configured !== false && !m.baseDisabled)),
    )
    .map((m) => ({
      id: 'ext:' + m.id,
      label: m.kind === 'adapter' ? adapterLabel(m) + ' · ' + baseAccountName(m.id) : m.name,
      ...(m.kind === 'adapter'
          ? adapterNavigation(
              adapterLabel(m),
              accounts.get(m.id),
              draft.ext?.[m.id]?.appId || draft.ext?.[m.id]?.selfId,
              baseAccountName(m.id),
            )
          : {}),
      ext: m.id,
      navGroup: pluginGroup(m),
      flag: m.flag ? `ext.${m.id}.${m.flag}` : '',
      flagDefault: getPath(m.defaults || {}, m.flag || ''),
    }))
  const instanceTabs = mods.flatMap((m) => {
    if (internalFeatures.has(m.id)) return []
    const instances = draft.ext?.[m.id]?.instances || []
    const isAdapter = m.kind === 'adapter'
    const names = instances.map((item, index) => {
      if (!isAdapter) return item.label || (/^[0-9a-f-]{36}$/i.test(item.id) ? '实例 ' + (index + 1) : item.id)
      const account = accounts.get(m.id + '@' + item.id)
      const customId =
        /^(?:bot-(?:[0-9a-f]{8}|[0-9a-f]{32})|(?:bot-)?[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12})$/i.test(
          item.id,
        )
          ? ''
          : item.id
      return adapterAccountName(
        account,
        item.config?.appId || item.config?.selfId,
        customId || '机器人 ' + (index + 1),
      )
    })
    const baseName = isAdapter && accounts.has(m.id) ? baseAccountName(m.id) : undefined
    const prefix = isAdapter ? adapterLabel(m) : m.name
    return instances.map((item, index) => {
      const name = names[index]
      const suffix =
        name === baseName || names.indexOf(name) !== names.lastIndexOf(name)
          ? '（实例 ' + (index + 1) + '）'
          : ''
      return {
        id: 'ext:' + m.id + '@' + item.id,
        ext: m.id,
        instance: item.id,
        label: prefix + ' · ' + name + suffix,
        navGroup: pluginGroup(m),
        ...(isAdapter
          ? adapterNavigation(
              prefix,
              accounts.get(m.id + '@' + item.id),
              item.config?.appId || item.config?.selfId,
              name,
              suffix ? index + 1 : undefined,
            )
          : {}),
      }
    })
  })
  const tabs = TABS.filter((t) => !pagePlugin(t.id) || mods.some((m) => m.id === pagePlugin(t.id) && m.configured !== false && !m.baseDisabled))
  tabs.splice(
    tabs.findIndex((t) => t.id === 'logs'),
    0,
    ...extTabs,
    ...instanceTabs,
    ...legacyChatTabs(cfg, folderTree, navTabId),
  )
  const sandboxPage = boot.pages?.find(isLocalSandboxPage)
  const sandboxUrl = sandboxPage?.url
  const pageTabs = (boot.pages || [])
    .filter((p) => !isLocalSandboxPage(p) &&
      mods.some(
        (m) =>
          m.id === p.moduleId && (m.running || m.instances?.some((instance) => instance.running)),
      ),
    )
    .map((p) => ({
      id: 'page:' + p.path,
      label: p.name,
      page: p,
      navGroup: 'platform',
    }))
  tabs.splice(
    tabs.findIndex((t) => t.id === 'logs'),
    0,
    ...pageTabs,
  )
  const folderId = tab.startsWith('folder:') ? tab.slice(7) : ''
  if (folderId) tabs.push({ id: tab, label: folderTree?.groups.find(g => g.id === folderId)?.label || '分组' })
  const curTab = tabs.find((t) => t.id === navTabId) || tabs[0]
  const pageId = commandEditName || debugRoute || personaId ? tab : curTab.id
  const pageMod = mods.find(
    (m) => m.id === (curTab.page?.moduleId || curTab.ext || pagePlugin(curTab.id)),
  )
  const baseFieldDefaults = {
    ...defaultsRef.current,
    ext: Object.fromEntries(mods.map((m) => [m.id, m.defaults])),
  }
  const contributions = curTab.instance
    ? pageMod?.instances?.find((row) => row.id === curTab.instance)
    : databaseContribution(pageMod, mods)
  const notice = serviceNotice(contributions)
  const pageConnection =
    pageMod?.kind === 'adapter' &&
    st.connections?.find((row) => row.instanceId === curTab.id.slice(4))
  const selectedInstance =
    curTab.instance && cfg.ext?.[pageMod?.id]?.instances?.find((row) => row.id === curTab.instance)
  const disabledPage =
    pageMod &&
    (!pluginEnabled(pageMod) ||
      (!curTab.instance && pageMod.baseEnabled === false) ||
      selectedInstance?.enabled === false)
  const activeStartFailure = (() => {
    if (!startFailure || !pageMod || startFailure.modId !== pageMod.id) return null
    if ((startFailure.instance || '') !== (curTab.instance || '')) return null
    if (!disabledPage) return null
    if (pageMod.id === 'imagegen' || pageMod.settings?.length) {
      const missing = startupMissing(pageMod, curTab.instance, draft, draftBaseRef.current || cfg)
      if (!missing.length) return null
    }
    return startFailure
  })()
  const topStartupFailure =
    activeStartFailure?.message ||
    (contributions?.startupFailed && !contributions.running && !contributions.conflictWith && contributions.error
      ? '插件启动失败。' + contributions.error : '') ||
    (!disabledPage && contributions?.configError
      ? '插件启动失败。' + contributions.configError
      : !disabledPage &&
          curTab.id !== 'database' &&
          contributions?.serviceState === 'failed' &&
          !contributions?.running
        ? '插件启动失败。' + (contributions.serviceError || contributions.error || '')
        : '')
  const routeOf = (id) => pageTabs.find((t) => t.page.moduleId === id)
  const navTabs = tabs.map((t) => {
    const id = displayNameKey(t, t.ext || pagePlugin(t.id))
    const alias = Object.hasOwn(aliases, id) && aliases[id].trim()
    const pair = paired.get(t.id)
    const label = pair?.options.find(option => option.value === t.id)?.label
    const title = alias || label || (t.ext && routeOf(t.ext) ? t.label + '设置' : t.label)
    return {
      ...t,
      pluginTabs: pair,
      ...(alias ? { compactAccount: undefined, accountOrder: undefined } : {}),
      pageTitle: title,
      navLabel: alias || t.sidebarLabel || title,
      renamed: !!alias,
    }
  })
  const selected = navTabs.find((t) => t.id === curTab.id)!
  const pageTitle = commandEditName
    ? '指令管理 · ' + commandEditName
    : debugRoute
      ? '工具调试 · ' + debugRoute[3]
      : selected.pageTitle
  const adapterTitle = pageMod?.kind === 'adapter' && !selected.renamed && pageTitle.split(' · ')
  const featuredPage = ['overview', 'appearance', 'about'].includes(pageId)
  const ambient = pageId === 'overview' && overviewMode === 'ambient'
  const showCrumbTitle = curTab.page || ['overview', 'market'].includes(pageId)
  const group = sectionForTab(selected.id) || (
    (selected.page && !isLocalSandboxPage(selected.page)) ||
    ['overview', 'global', 'messages', 'logs'].includes(selected.id)
      ? { label: '工作台' }
      : navGroupOf(selected))
  const voiceExtensions =
    curTab.id === 'voice' ? mods.filter((m) => hasUi(m) && tabOf(m) === 'voice') : []
  const PageView: React.ComponentType<any> = isLegacyChat(curTab.id) ? LegacyChat
    : folderId ? Groups
    : debugRoute
      ? ToolDebug
      : commandEditName
        ? CommandEditor
        : curTab.page
          ? PluginPageFrame
          : curTab.ext
            ? ExtPage
            : nativePages[curTab.id] || Overview

  return {
    cfg, enabledAccounts, rows, online, status, mods, hasUi, tabOf, sandboxUrl, folderId,
    curTab, pageId, personaId, pageMod, baseFieldDefaults, contributions, notice, pageConnection, selectedInstance,
    disabledPage, topStartupFailure, navTabs, selected, pageTitle, adapterTitle, featuredPage, ambient,
    showCrumbTitle, group, voiceExtensions, PageView,
  }
}
