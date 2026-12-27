import { groupView } from '../core/canvas.ts'
import React from '../core/ui/react.ts'
import { isLocalSandboxPage } from '../core/ui/page-url.ts'
import { canonicalizeConfig, settingsEqual } from '../core/ui/settings-equal.ts'
import { askDialog } from '../core/ui/dialog.ts'
import { Fragment } from '../core/ui/react.ts'
import { post } from '../core/api/api.ts'
import { getPath } from '../core/ui/format.ts'
import { pluginEnabled, pluginTab, instanceTab, pagePlugin } from '../core/nav.ts'

export function createPanelSidebar({
  data, edits, page, actions, activeTab, folderTree, connectGroups, instanceList, setInstanceList,
  setReserved, transition, toast, go, rename,
}) {
  const { st, draft, draftBaseRef } = data
  const { pageEdits, dirty } = edits
  const { cfg, mods, curTab, pageMod, contributions, folderId, disabledPage, navTabs } = page
  const { reloadAccounts, changePlugin } = actions
  const TAB_KEYS = {
    access: ['inboundAccess'],
    character: ['personaLook'],
    connect: ['workspaceDir'],
    global: [
      'model',
      'chatModels',
      'chatEfforts',
      'modelConfirmed',
      'commandPrefixes',
      'middlewareAfterCommand',
      'github',
      'modelAlerts',
      'owners',
      'ownerLevel',
      'permissions',
      'delegatedFiles',
      'notice',
      'approvalTimeoutSec',
      'approvalViaChat',
      'separateTasks',
      'delegatedTaskMinutes',
      'timeZone',
    ],
    voice: ['voice'],
    stickers: ['stickers'],
    imagegen: ['imageGen'],
    video: ['video', 'local'],
    local: ['local'],
    speakup: ['speakUp', 'ext'],
    autotelic: [],
    mood: ['mood'],
    memory: ['memory'],
    song: ['song'],
    browser: ['browser'],
    security: ['security', 'update'],
  }
  const normalized = dirty ? (() => {

    const base = draftBaseRef.current || cfg
    const modules = st?.modules || []
    const defaults = st?.defaults
    const normDraft = canonicalizeConfig(draft, modules, defaults, base)
    const normBase = canonicalizeConfig(base, modules, defaults, base)
    return { normDraft, normBase }
  })() : null
  const tabDirty = (id) => {
    if (pageEdits.dirty && id === curTab.id) return true
    if (!normalized) return false
    const { normDraft, normBase } = normalized
    if (id === 'model') return !settingsEqual(normDraft.ext?.llm, normBase.ext?.llm)
    if (id === 'connect' && (!settingsEqual(normDraft.files?.dirs, normBase.files?.dirs) ||
        normDraft.files?.folderEnabled !== normBase.files?.folderEnabled)) return true
    if (id === 'security' && normDraft.group?.ownerTools !== normBase.group?.ownerTools) return true
    if (id === 'group') {
      const chatFields = ({ group, files, chatRooms, chat, forward, media }: Record<string, any>) => {
        const { ownerTools, ...policy } = group || {}
        const { dirs, folderEnabled, ...fileOptions } = files || {}
        return [policy, fileOptions, chatRooms, chat, forward, media]
      }
      return !settingsEqual(chatFields(normDraft), chatFields(normBase))
    }
    if (id === 'manage') {
      return !settingsEqual(normDraft.commands || {}, normBase.commands || {})
    }
    if (id === 'meme-wiki' || id.startsWith('ext:')) {
      const k = id === 'meme-wiki' ? id : id.slice(4).split('@')[0]
      if (k === 'ffmpeg' && normDraft.local?.ffmpegPath !== normBase.local?.ffmpegPath) return true
      if (
        k === 'asr' &&
        (!settingsEqual(normDraft.voice?.asr, normBase.voice?.asr) ||
          !settingsEqual(normDraft.voice?.asrApi, normBase.voice?.asrApi))
      ) {
        return true
      }
      return (
        !settingsEqual(normDraft.ext?.[k], normBase.ext?.[k]) ||
        !settingsEqual(normDraft.adapterRanges?.[id.slice(4)], normBase.adapterRanges?.[id.slice(4)]) ||
        !settingsEqual(normDraft.adapterChat?.[id.slice(4)], normBase.adapterChat?.[id.slice(4)])
      )
    }

    if (
      id === 'imagegen' &&
      !settingsEqual((normDraft.ext || {})['dsh-image'], (normBase.ext || {})['dsh-image'])
    )
      return true
    return (TAB_KEYS[id] || []).some((k) => !settingsEqual(normDraft[k], normBase[k]))
  }
  const dirtyIds = (rows) => {
    if (!normalized) return []
    const { normDraft, normBase } = normalized
    return rows.filter(({ moduleId, instance }) => {
      const key = instance ? moduleId + '@' + instance : moduleId
      const config = cfg => {
        const { instances, ...base } = cfg.ext?.[moduleId] || {}
        return instance ? instances?.find(row => row.id === instance) : base
      }
      const tab = pluginTab(moduleId)
      return !settingsEqual(config(normDraft), config(normBase)) ||
        !settingsEqual(normDraft.adapterRanges?.[key], normBase.adapterRanges?.[key]) ||
        !settingsEqual(normDraft.adapterChat?.[key], normBase.adapterChat?.[key]) ||
        (!instance && !tab.startsWith('ext:') && tabDirty(tab))
    }).map(row => row.id)
  }
  const canvas = {
    ...connectGroups({ reloadAccounts, dirtyIds, toast, go, tab: activeTab.current }),
    connect: setReserved, instanceList, setInstanceList,
    labelOf: row => navTabs.find(t => t.id === instanceTab(row))?.navLabel,
    pluginActions: mod => {
      const instance = mod.instance || ''
      const row = folderTree?.instances.find(r => r.moduleId === mod.id && r.instance === instance)
      const running = instance ? mod.instances?.find(i => i.id === instance)?.running : mod.running
      const on = pluginEnabled(mod) && (instance ?
        cfg.ext?.[mod.id]?.instances?.find(i => i.id === instance)?.enabled !== false : mod.baseEnabled !== false)
      return {
        on, running, row, frozen: !!row && frozenGroups.has(row.groupId),
        toggle: () => changePlugin(mod, !on, instance).catch(err => toast(err.message, 'err')),
        reload: () => row && canvas.apply({ type: 'reload', id: row.id }),
        manage: () => setInstanceList(mod.id),
      }
    },
  }
  const currentRow = pageMod && folderTree?.instances.find(r => r.moduleId === pageMod.id && r.instance === (curTab.instance || ''))
  const locationGroup = folderId || currentRow?.groupId
  const pathView = folderTree && locationGroup && locationGroup !== folderTree.rootId && groupView(folderTree, locationGroup)
  const runtimeHint = !pageMod ? ''
    : pathView?.frozen ? (disabledPage ? '请先启用所属分组和当前实例。' : '请先启用所属分组。')
      : disabledPage ? '请先启用当前实例。'
        : !contributions?.running ? '当前实例尚未运行。' : ''
  const pathRows = pathView && (folderId ? pathView.breadcrumbs.slice(0, -1) : pathView.breadcrumbs)
  const tabGroup = (id: string) =>
    canvas.tree?.instances.find(row => row.moduleId === pagePlugin(id) && !row.instance)?.groupId
      ?? canvas.tree?.rootId
  const pairs = [
    [['security', '安全防护'], ['ext:outbound-filter', '输出关键词审查']],
  ].filter(pair => pair.every(([id]) => navTabs.some(t => t.id === id)) &&
    tabGroup(pair[0][0]) === tabGroup(pair[1][0]))
  const sidebarTabs = navTabs.filter(t => !(t.page && isLocalSandboxPage(t.page)) && !t.id.startsWith('folder:') && !pairs.some(pair => pair[1][0] === t.id))
  const relatedTabs = pairs.find(pair => pair.some(([id]) => curTab.id === id))
  const activeSidebarId = relatedTabs?.[0][0]
  const instanceRequest = (mod) => {
    const instance = mod.instance || ''
    const row = canvas.tree?.instances.find(r => r.moduleId === mod.id && r.instance === instance)
    if (!row) {
      canvas.refresh()
      toast('分组已更新，请刷新后再操作', 'err')
      return
    }
    return { id: mod.id, instance, uuid: row.id, revision: canvas.tree.revision }
  }
  async function copyConfiguration(mod) {
    if (dirty) return toast('请先保存或撤销当前更改', 'err')
    const request = instanceRequest(mod)
    if (!request) return
    const result = await post('/modules/instance/copy', request)
    if (!result.ok) return toast(result.message, 'err')
    await reloadAccounts()
    await canvas.locateCopy(mod.id, result.instance)
    await go(instanceTab({ moduleId: mod.id, instance: result.instance }))
    toast('已在原分组复制配置，副本已关闭。请重新填写密钥并核对账号。', 'ok')
  }
  async function removeConfiguration(mod) {
    if (dirty) return toast('请先保存或撤销当前更改', 'err')
    const adapter = mod.kind === 'adapter'
    const name = mod.instance ? mod.id + '@' + mod.instance : mod.id
    const request = instanceRequest(mod)
    if (!request) return
    const row = canvas.tree.instances.find(item => item.id === request.uuid)
    const label = canvas.labelOf(row) || mod.name || name
    const choice = await askDialog({
      title: '删除「' + label + '」的配置？',
      message: adapter
        ? '将断开此机器人，并移除专属于它的主人授权和会话规则。其他配置不受影响。'
        : '将移除此实例，保留已安装的插件和其他配置。',
      accept: '删除配置',
      destructive: true,
    })
    if (choice.action !== 'accept') return
    const result = adapter ? await post('/panel/connect/remove', { instance: name })
      : await post('/modules/instance/remove', request)
    if (!result.ok) return toast(result.message, 'err')
    rename(name, null)
    await reloadAccounts()
    canvas.refresh()
    if (activeTab.current === instanceTab(row)) await go('modules')
    toast(adapter ? '机器人已移除' : '已删除这份配置', 'ok')
  }
  const openPlugin = ({ moduleId, instance }) => {
    const target = instanceTab({ moduleId, instance })
    if (navTabs.some(row => row.id === target)) go(target)
    else toast('当前实例没有独立设置页面', 'err')
  }

  const frozenGroups = new Set<string>()
  if (folderTree) {
    const parents = new Map(folderTree.groups.map(g => [g.id, g]))
    for (const group of folderTree.groups) {
      for (let g = group; g; g = parents.get(g.parentId)) {
        if (!g.enabled) { frozenGroups.add(group.id); break }
      }
    }
  }
  const renderTabMark = (t) => {
    const mod = mods.find((m) => m.id === (t.page?.moduleId || t.ext || pagePlugin(t.id)))
    const instance = mod?.instances?.find((row) => row.id === t.instance)
    const saved = t.instance && cfg.ext?.[mod?.id]?.instances?.find((row) => row.id === t.instance)
    const account =
      mod?.kind === 'adapter' && st.connections?.find((row) => row.instanceId === t.id.slice(4))
    const changing =
      transition?.id === mod?.id &&
      transition &&
      (!transition.instance || transition.instance === t.instance)
    const dot = (status, label) => (
      <i
        className="ab-dot v2-status"
        data-status={status}
        role="img"
        aria-label={label}
        data-hint={label}
      />
    )
    const status = () => {
      if (changing) return dot('pending', transition.enabled ? '正在启动' : '正在停用')
      if (mod) {
        const item = instance || (!t.instance && mod)
        if (item?.startupFailed && item.error && !item.running) return dot('error', item.error)
        if (
          !pluginEnabled(mod) ||
          (!t.instance && mod.baseEnabled === false) ||
          saved?.enabled === false ||
          account?.stage === 'disabled'
        )
          return dot('off', '已停用')
        const placement = folderTree?.instances.find(r => r.moduleId === mod.id && r.instance === (t.instance || ''))
        if (placement && frozenGroups.has(placement.groupId)) return dot('off', '上级分组已停用')
        if (!item) return dot('unknown', '等待实例状态')
        if (item.error) return dot('error', item.error)
        if (account) {
          if (account.status === 'online') return dot('ready', '已连接')
          if (account.stage === 'connecting') return dot('pending', '正在连接')
          return dot('error', account.reason || '未连接')
        }
        if (item.serviceState === 'testing') return dot('pending', '正在检测服务')
        if (item.serviceState === 'failed') return dot('error', item.serviceError || '服务检测失败')
        if (item.running && (item.serviceState === 'configured' || item.serviceState === 'untested'))
          return dot('ready', '运行中，尚未验证服务调用')
        return item.running ? dot('ready', '运行中') : dot('error', '已启用，尚未运行')
      }
      if (!t.flag && !t.flagFn) return null
      const active = t.flagFn ? t.flagFn(cfg) : (getPath(cfg, t.flag) ?? t.flagDefault)
      return active ? dot('ready', '已启用') : dot('off', '已停用')
    }
    return (
      <Fragment>
        {tabDirty(t.id) && <i className="dirty" role="img" aria-label="有未保存的改动" data-hint="有未保存的改动" />}
        {status()}
      </Fragment>
    )
  }
  return {
    canvas, currentRow, pathView, runtimeHint, pathRows, sidebarTabs, relatedTabs, activeSidebarId,
    copyConfiguration, removeConfiguration, openPlugin, renderTabMark,
  }
}
