import { sameWorkspaceFolder } from '../tabs/workspace/folder.ts'
import { canonicalizeConfig, settingsEqual } from '../core/ui/settings-equal.ts'
import { usePageEdits } from '../core/ui/page-edits.ts'
import { askDialog, confirmAction } from '../core/ui/dialog.ts'
import { useState, useEffect, useRef, useCallback, useMemo } from '../core/ui/react.ts'
import { bustPanelGet, clone, copySecretFlags, maskSecretFields, post } from '../core/api/api.ts'
import { getPath, ptrToDots, setPath } from '../core/ui/format.ts'
import { preparingOneBots, type Preparation } from './onebot-preparation.ts'
import { usePanelData } from './use-panel-data.ts'

function useFieldSpotlight() {
  const [spotlight, setSpotlight] = useState(
    null as null | {
      x: number
      y: number
      rx: number
      ry: number
      seq: number
    },
  )
  const spotlightTimer = useRef(null as ReturnType<typeof setTimeout> | null)
  const spotlightSeq = useRef(0)
  useEffect(
    () => () => {
      if (spotlightTimer.current) clearTimeout(spotlightTimer.current)
    },
    [],
  )
  const triggerFieldSpotlight = useCallback((fieldKey?: string) => {
    if (!fieldKey || typeof document === 'undefined') return
    const selector = `.ab-row[data-field-key="${typeof CSS !== 'undefined' && CSS.escape ? CSS.escape(fieldKey) : fieldKey.replace(/"/g, '\\"')}"]`
    const row = document.querySelector(selector) as HTMLElement | null
    if (!row) return
    const rectBefore = row.getBoundingClientRect()
    const inView = rectBefore.top >= 80 && rectBefore.bottom <= window.innerHeight - 40
    if (!inView) row.scrollIntoView({ behavior: 'smooth', block: 'center' })
    const run = () => {
      const rect = row.getBoundingClientRect()
      const x = Math.round(rect.left + rect.width / 2)
      const y = Math.round(rect.top + rect.height / 2)
      const rx = Math.round(Math.max(180, rect.width * 0.58 + 28))
      const ry = Math.round(Math.max(54, rect.height * 0.72 + 24))
      const seq = ++spotlightSeq.current
      row.classList.remove('ab-spotlight-target')
      void row.offsetWidth
      row.classList.add('ab-spotlight-target')
      setSpotlight({ x, y, rx, ry, seq })
      const focusable = row.querySelector('input, textarea, button, select') as HTMLElement | null
      focusable?.focus({ preventScroll: true })
      if (spotlightTimer.current) clearTimeout(spotlightTimer.current)
      spotlightTimer.current = setTimeout(() => {
        row.classList.remove('ab-spotlight-target')
        setSpotlight((current) => (current?.seq === seq ? null : current))
      }, 680)
    }
    setTimeout(run, inView ? 20 : 150)
  }, [])
  return { spotlight, triggerFieldSpotlight }
}

export function usePanelEdits(data: ReturnType<typeof usePanelData>, toast) {
  const {
    st, setSt, draft, setDraft, dirtyRef, draftBaseRef, draftSnapRef, configRevRef, bootRef,
    reload, loadConfigDraft,
  } = data
  const { spotlight, triggerFieldSpotlight } = useFieldSpotlight()
  const [preparation, setPreparation] = useState(null as Preparation | null)
  const [saveConflict, setSaveConflict] = useState('')
  const saveRef = useRef(null)
  const pageEdits = usePageEdits()
  const configDirty = useMemo(() => {
    if (!draft || !draftBaseRef.current) return false
    const modules = st?.modules || []
    const defaults = st?.defaults
    const normDraft = canonicalizeConfig(draft, modules, defaults, draftBaseRef.current)
    const normBase = canonicalizeConfig(
      draftBaseRef.current,
      modules,
      defaults,
      draftBaseRef.current,
    )
    return !settingsEqual(normDraft, normBase)
  }, [draft, st?.modules, st?.defaults])
  const dirty = configDirty || pageEdits.dirty
  dirtyRef.current = dirty
  const setD = (d) => setDraft(d)
  const discardDraft = () => {
    if (savingRef.current) return
    pageEdits.discard()
    if (!configDirty) return
    dirtyRef.current = false
    setSaveConflict('')
    if (draftBaseRef.current) setDraft(clone(draftBaseRef.current))
    loadConfigDraft()
  }
  const undoScope = async (reverse, expiry: number) => {
    if (dirtyRef.current || savingRef.current) return toast('请先处理当前未保存的更改', 'err')
    if (Date.now() > expiry) return toast('撤销已过期', 'err')
    savingRef.current = true
    setSavingPage(true)
    try {
      const result = await post('/save', reverse)
      if (!result.ok) return toast(result.message || '撤销失败', 'err')
      bustPanelGet('/panel/config')
      const fresh = await loadConfigDraft()
      if (!fresh || fresh.ok === false) return toast('已撤销，请刷新后核对设置', 'err')
      toast('已撤销', 'ok')
    } catch {
      toast('请刷新后核对当前设置', 'err')
    } finally {
      savingRef.current = false
      setSavingPage(false)
    }
  }
  const saveImpl = async (override?) => {
    const { allow, commandAllow, ...rest } = clone(override || draft)

    const baseline = draftBaseRef.current || st.config
    const changed = (a, b) => !settingsEqual(a, b)
    const expected: any = {}
    const body: any = {}
    for (const k of Object.keys(rest)) {
      if (k === 'group' || k === 'memory') continue
      if (changed(rest[k], baseline ? baseline[k] : undefined)) body[k] = rest[k]
    }
    // 编辑其他插件时不要回传旧聊天实例的只读快照。
    for (const key of ['modules', 'ext']) {
      if (body[key]) delete body[key].chat
    }
    if (changed(rest.inboundAccess, baseline.inboundAccess))
      expected.inboundAccess = baseline.inboundAccess
    if (changed(rest.chatRooms, baseline.chatRooms)) expected.chatRooms = baseline.chatRooms
    if (changed(rest.adapterChat, baseline.adapterChat)) expected.adapterChat = baseline.adapterChat || {}
    if (changed(allow?.groups, baseline.allow?.groups)) {
      body.allow = { groups: allow.groups }
      expected.groups = baseline.allow.groups
    }
    if (changed(rest.group, baseline.group)) {
      body.group = rest.group
      expected.group = baseline.group
    }
    if (changed(rest.memory, baseline.memory)) body.memory = rest.memory
    if (Object.keys(expected).length) body._groupSettingsBase = expected

    // Limit reversal to the fields this operation owns. Never replay a complete config snapshot.
    const filterChanged = changed(rest.ext?.filter, baseline.ext?.filter)
    const adapterChanged = changed(rest.adapterChat, baseline.adapterChat)
    const scoped = (filterChanged || adapterChanged) && !override && !pageEdits.dirty && bootRef.current?.bootId &&
      configRevRef.current != null && Object.keys(body).every(k => ['adapterChat', 'ext', '_groupSettingsBase'].includes(k)) &&
      Object.keys(body.ext || {}).every(id => !changed(rest.ext[id], baseline.ext?.[id]) || id === 'filter')
    if (scoped) {
      if (body.ext) {
        if (filterChanged) body.ext = { filter: rest.ext.filter }
        else delete body.ext
      }
      body._scopeGuard = { bootId: bootRef.current.bootId, configRevision: configRevRef.current }
    }
    const oldPath = st.workspaceDir || baseline.workspaceDir
    let migration
    if ('workspaceDir' in body) {
      body.workspaceDir = String(body.workspaceDir || '').trim()
      if (!body.workspaceDir || !/^(?:[a-z]:[\\/]|\/)/i.test(body.workspaceDir)) {
        toast('请填写工作区的完整路径。', 'err')
        return false
      }
      if (oldPath && !sameWorkspaceFolder(oldPath, body.workspaceDir)) {
        const preview = await post('/workspace/transfer', { from: oldPath, to: body.workspaceDir, preview: true })
        if (!preview.ok || !preview.to || !preview.sourceReal) {
          toast(preview.moduleOff ? '当前服务不支持迁移预检，请更新 AuraBot 并完整重启 DSH。' :
            preview.message || '未能确认真实路径，工作区未切换。', 'err')
          return false
        }
        body.workspaceDir = preview.to
        const decision = await askDialog({
          title: '确认工作区方向',
          message: [
            preview.linked ? '原路径为链接：' + oldPath : '',
            '原文件夹：' + preview.sourceReal,
            '新文件夹：' + preview.to,
            preview.canCopy ? '复制聊天文件到新文件夹并校验，不建立链接。请先结束正在写入文件的任务。'
              : preview.reason + '，只能切换路径，不复制或删除文件。',
            preview.linked ? '旧链接与原件均会保留。' : '',
          ].filter(Boolean).join('\n'),
          accept: preview.canCopy ? '复制并切换' : '只更改路径',
          discard: preview.canCopy ? '只更改路径' : undefined,
        })
        if (decision.action === 'cancel') return false
        if (preview.canCopy && decision.action === 'accept') {
          toast('正在复制并校验工作区文件…')
          migration = await post('/workspace/transfer', {
            from: oldPath, to: preview.to, sourceReal: preview.sourceReal,
          })
          if (!migration.ok) {
            toast(migration.message, 'err')
            return false
          }
        }
      }
    }
    const cleanup = async () => {
      if (!migration?.receipt || !migration.count) return
      if (await confirmAction('已复制并校验 ' + migration.count + ' 个文件。是否删除 ' + oldPath + ' 下已迁移的原文件？取消会同时保留两份。', {
        title: '迁移已完成', accept: '删除原文件', destructive: true,
      })) {
        const result = await post('/workspace/transfer', { receipt: migration.receipt, confirm: true })
        toast(result.message, result.ok ? 'ok' : 'err')
      }
    }
    bustPanelGet('/panel/config')
    const targets = body.ext ? preparingOneBots(baseline, rest, st.modules?.find(m => m.id === 'adapter-onebot')) : []
    if (targets.length) setPreparation({ targets, saved: false })
    const r = await post('/save', body)
    if (targets.length) {
      const saved = r.ok !== false && (!bootRef.current || !r.bootId || r.bootId === bootRef.current.bootId)
      setPreparation(current => current && saved ? { targets, saved: true } : null)
    }
    if (r.ok === false) {
      if (typeof r.message === 'string' && r.message.indexOf('连不上插件') === 0) {
        toast('保存结果未知：已重新读取插件当前配置，请核对后再决定是否重试。', 'err')
        await loadConfigDraft()
        return false
      }
      if (r.code === 'missing_required_config') triggerFieldSpotlight(r.missingFields?.[0]?.key)
      if (r.code === 'group_settings_conflict') {
        setSaveConflict(r.message)

        await reload()
      }
      toast(r.message || '保存失败', 'err')
      return false
    }
    setSaveConflict('')
    if (r.bootId === undefined) {
      draftBaseRef.current = clone(r.config)
      dirtyRef.current = false
      setSt({ ...r, serverOffset: r.serverTime ? r.serverTime - Date.now() : 0 })
      setDraft(clone(r.config))
      if (!pageEdits.dirty || override) toast(r.message || '保存好了', 'ok')
      await cleanup()
      return true
    }
    if (bootRef.current && r.bootId && r.bootId !== bootRef.current.bootId) {
      toast('插件刚刚重启过：这次保存是否已生效需要重新核对（未保存的草稿已保留）。', 'err')
      await reload()
      await loadConfigDraft()
      return false
    }

    if (r.configRevision != null) configRevRef.current = r.configRevision
    const snap = clone(r.config || draftSnapRef.current || {})
    const committed = (r.committedPaths || []).map(ptrToDots)

    let savedDraft = maskSecretFields(clone(override || draft))
    if (savedDraft._resetModules) {
      for (const id of savedDraft._resetModules) savedDraft.ext[id] = clone(snap.ext?.[id] || {})
      delete savedDraft._resetModules
    }
    for (const dots of committed) savedDraft = setPath(savedDraft, dots, getPath(snap, dots))
    copySecretFlags(savedDraft, snap)
    maskSecretFields(savedDraft)
    draftBaseRef.current = savedDraft

    setDraft((current) => {
      if (current === draft) return clone(savedDraft)
      const next = clone(current)
      if (
        next._resetModules &&
        JSON.stringify(next._resetModules) === JSON.stringify(draft._resetModules)
      )
        delete next._resetModules
      copySecretFlags(next, snap)
      maskSecretFields(next, draft)
      return next
    })
    dirtyRef.current = false
    setSt((prev) =>
      prev
        ? {
            ...prev,
            config: clone(snap),
            ...(body.workspaceDir && {
              workspaceDir: r.workspaceDir || body.workspaceDir,
              workspaceLayout: r.workspaceLayout,
              workspaceReal: r.workspaceReal,
            }),
            ...(r.modules && { modules: r.modules }),
          }
        : prev,
    )
    if (scoped && r.treeRevision != null && r.committedPaths?.length && (!filterChanged || baseline.ext?.filter)) {
      const reverse = {
        ...(filterChanged && { ext: { filter: clone(baseline.ext.filter) } }),
        ...(adapterChanged && { adapterChat: clone(baseline.adapterChat || {}) }),
        _scopeGuard: { bootId: r.bootId, configRevision: r.configRevision, treeRevision: r.treeRevision },
      }
      const expiry = Date.now() + 90_000
      toast(r.message || '保存好了', 'ok', { label: '撤销', run: () => undoScope(reverse, expiry) })
    } else if (!pageEdits.dirty || override) toast(r.message || '保存好了', 'ok')
    await cleanup()
    return true
  }
  const [savedAt, setSavedAt] = useState(0)
  useEffect(() => {
    if (savedAt) {
      const timer = setTimeout(() => setSavedAt(0), 400)
      return () => clearTimeout(timer)
    }
  }, [savedAt])
  const savingRef = useRef(false)
  const [savingPage, setSavingPage] = useState(false)
  const save = async (override?) => {
    if (savingRef.current) return false
    savingRef.current = true
    setSavingPage(true)
    try {
      if ((override || configDirty || !pageEdits.dirty) && !(await saveImpl(override))) return false
      const ok = !override && pageEdits.dirty ? await pageEdits.save() : true
      if (pageEdits.dirty) {
        dirtyRef.current = !ok || !!override
        if (ok && !override) toast('保存成功', 'ok')
      }
      if (ok) setSavedAt(Date.now())
      return ok
    } catch (error) {
      if (pageEdits.dirty) dirtyRef.current = true
      toast('保存失败：' + (error && error.message ? error.message : error), 'err')
      return false
    } finally {
      savingRef.current = false
      setSavingPage(false)
    }
  }
  saveRef.current = save

  const quickToggle = async (path, v) => {
    if (path === 'enabled' && !v) {
      const res = await askDialog({
        title: '确认关闭机器人总开关吗？',
        message: '将停用全部插件，断开平台账号和首页对话，取消定时任务并停止模型调用。再次开启时会按原配置恢复。',
        accept: '确认关闭',
      })
      if (res.action !== 'accept') return
    }
    await save(
      setPath(dirtyRef.current ? draft : clone(draftBaseRef.current || st.config), path, v),
    )
  }

  useEffect(() => {
    const warn = (event) => {
      if (!dirtyRef.current) return
      event.preventDefault()
      event.returnValue = ''
    }
    const onKey = (e) => {
      if (!e.defaultPrevented && (e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's' && dirtyRef.current) {
        e.preventDefault()
        saveRef.current && saveRef.current()
      }
    }
    window.addEventListener('keydown', onKey)
    window.addEventListener('beforeunload', warn)
    return () => {
      window.removeEventListener('keydown', onKey)
      window.removeEventListener('beforeunload', warn)
    }
  }, [])

  return {
    spotlight, triggerFieldSpotlight, pageEdits, configDirty, dirty, setD, discardDraft,
    saveConflict, savedAt, savingPage, savingRef, save, quickToggle,
    preparation, closePreparation: () => setPreparation(null),
  }
}
