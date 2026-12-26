import { pluginChange } from '../core/ui/plugin-draft.ts'
import { askDialog } from '../core/ui/dialog.ts'
import { bustPanelGet, post } from '../core/api/api.ts'
import { pluginTab } from '../core/nav.ts'
import {
  imageGenSavedFlags, imageGenStartupFields, isPluginImageProvider,
} from '../../src/core/config/shape/imagegen.ts'
import { findMissingRequiredFields, pluginInstanceValues } from '../tabs/system/required-fields.ts'

export const startupMissing = (mod, instance, values, baseline) => {
  if (mod.id === 'imagegen') {
    if (isPluginImageProvider(values.imageGen.provider)) return []
    return findMissingRequiredFields(
      imageGenStartupFields,
      values.imageGen,
      imageGenSavedFlags(values.imageGen, baseline.imageGen),
    )
  }
  const settings = (config) => {
    const ext = config?.ext?.[mod.id] || {}
    return instance ? pluginInstanceValues(mod, ext, instance) : { ...mod.defaults, ...ext }
  }
  const fields = (mod.settings || []).map(field =>
    field.required && field.hidden ? { ...field, hidden: false } : field)
  return findMissingRequiredFields(fields, settings(values), settings(baseline))
}

export function createPluginActions({ data, edits, toast, go, setGuide, setStartFailure, setTransition }) {
  const { st, setSt, setBoot, draft, setDraft, draftBaseRef, draftSnapRef, configRevRef, bootRef, reload, loadConfigDraft } = data
  const { triggerFieldSpotlight, savingRef, save } = edits
  const cfg = st.config
  const mods = st.modules || []
  const onModuleChange = (result) => {
    if (result.modules)
      setSt((current) => ({
        ...current,
        modules: result.modules,
        config: result.config || current.config,
      }))
    if (result.navigation)
      setBoot((current) =>
        current &&
        current.bootId === result.bootId &&
        result.navigation.navigationRevision >= current.navigationRevision
          ? { ...current, ...result.navigation }
          : current,
      )
  }
  const probeService = async (id: string, account?) => {
    const separator = id.indexOf('@', 1)
    const moduleId = separator < 0 ? id : id.slice(0, separator)
    const instanceId = separator < 0 ? undefined : id.slice(separator + 1)
    const mark = (state) =>
      setSt((current) => ({
        ...current,
        modules: current.modules.map((mod) =>
          mod.id !== moduleId
            ? mod
            : instanceId
              ? {
                  ...mod,
                  instances: mod.instances.map((item) =>
                    item.id === instanceId ? { ...item, serviceState: state } : item,
                  ),
                }
              : { ...mod, serviceState: state },
        ),
      }))
    mark('testing')
    try {
      const result = await post('/modules/service-test', { id, account })
      if (result.modules) onModuleChange(result)
      else mark(result.ok ? 'ready' : 'failed')
      toast(result.message, result.ok ? 'ok' : 'err')
    } catch (error) {
      mark('failed')
      toast(error.message || '检测失败', 'err')
    }
  }
  const reloadAccounts = async () => {
    bustPanelGet('/panel/state')
    bustPanelGet('/panel/config')
    await reload()
    await loadConfigDraft()
  }
  const closeGuide = async (completed: boolean) => {
    setGuide('closed')
    if (completed || cfg.setupGuideDismissed) return
    try {
      const result = await post('/save', { setupGuideDismissed: true })
      if (!result.ok) throw new Error(result.message || '未能保存引导状态')
      await reloadAccounts()
    } catch (error) {
      toast(error.message || '未能保存引导状态', 'err')
    }
  }
  const changePlugin = async (mod, enabled, instance = '') => {
    if (mod?.locked && !instance && !mod.instance && enabled === false)
      throw Error(`${mod.name || mod.id} 是主框架内置核心模块，不允许关闭。`)
    if (savingRef.current) throw Error('配置正在保存，请稍后重试。')
    const targetInstance = instance || mod?.instance || ''
    if (enabled && (mod.id === 'imagegen' || mod.settings?.length)) {
      const baseline = draftBaseRef.current || cfg
      const draftMissing = startupMissing(mod, targetInstance, draft, baseline)
      if (draftMissing.length > 0) {
        const names = draftMissing.map((item) => `「${item.label}」`).join('、')
        const message = `插件启动失败：必填配置项 ${names} 尚未填写，请填写并保存后再启用。`
        setStartFailure({
          modId: mod.id,
          instance: targetInstance,
          message,
          missingKeys: draftMissing.map((item) => item.key),
        })
        toast(message, 'err')
        triggerFieldSpotlight(draftMissing[0].key)
        return null
      }
      const savedMissing = startupMissing(mod, targetInstance, baseline, baseline)
      if (savedMissing.length > 0) {
        const decision = await askDialog({
          title: '保存配置并启用「' + mod.name + '」？',
          message: '必填配置项已填写但尚未保存，需要先保存当前配置后才能启动插件。',
          accept: '保存并启用',
        })
        if (decision.action !== 'accept') return null
        if (!(await save())) return null
      }
    }
    setStartFailure((current) => (current?.modId === mod.id ? null : current))
    savingRef.current = true
    try {
      const change = pluginChange(mod, enabled, draftBaseRef.current || cfg, draft, targetInstance)
      const previous =
        enabled &&
        mod.databaseBackend &&
        mods.find((m) => m.id !== mod.id && m.databaseBackend && m.running)
      if (previous) {
        const decision = await askDialog({
          title: '此服务已由「' + previous.name + '」提供，确定切换？',
          message:
            '将当前数据库的表和数据完整迁入「' +
            mod.name +
            '」，替换目标库原有内容。校验一致后才会停用原驱动。',
          accept: '迁移并切换',
        })
        if (decision.action !== 'accept') return null
      }
      if (enabled && change.hasDraft) {
        const decision = await askDialog({
          title: '启用「' + mod.name + '」？',
          message: '将使用上次保存的配置启动插件。本页草稿会保留，可随时用顶部的「保存设置」提交。',
          accept: '按已保存配置启用',
        })
        if (decision.action !== 'accept') return null
      }
      setTransition({
        id: mod.id,
        instance: targetInstance,
        kind: mod.kind,
        enabled,
      })
      bustPanelGet('/panel/config')
      const result = previous
        ? await post('/modules/switch-database', {
            from: previous.id,
            to: mod.id,
            confirmed: true,
          })
        : await post('/save', change.patch)
      if (!result.ok && result.code === 'missing_required_config') {
        const missing = Array.isArray(result.missingFields) ? result.missingFields : []
        setStartFailure({
          modId: mod.id,
          instance: targetInstance,
          message: result.message || '插件启动失败：存在未填写的必填配置项。',
          missingKeys: missing.map((item) => item.key),
        })
        toast(result.message || '插件启动失败：请先填写必填配置项', 'err')
        if (missing[0]?.key) triggerFieldSpotlight(missing[0].key)
        return null
      }
      if (!result.ok) throw Error(result.message || '未能修改插件状态')
      if (bootRef.current && result.bootId && result.bootId !== bootRef.current.bootId)
        throw Error('控制台已重启，请刷新后核对插件状态。')
      onModuleChange(result)
      const snap = result.config
      if (snap) {
        draftSnapRef.current = snap
        if (result.configRevision != null) configRevRef.current = result.configRevision
        draftBaseRef.current = change.reconcile(draftBaseRef.current || cfg, snap)
        if (previous) draftBaseRef.current.modules[previous.id] = snap.modules[previous.id]
        setDraft((current) => ({
          ...change.reconcile(current, snap),
          ...(previous && {
            modules: {
              ...current.modules,
              [mod.id]: snap.modules[mod.id],
              [previous.id]: snap.modules[previous.id],
            },
          }),
        }))
      }
      const savedModule = result.modules?.find((item) => item.id === mod.id)
      const changed = targetInstance
        ? savedModule?.instances?.find((item) => item.id === targetInstance)
        : savedModule
      if (enabled && changed?.conflictWith) {
        const key = changed.key || changed.id
        const result = await askDialog({
          title: '插件开启失败',
          message: changed.error,
          accept: '配置 ' + key,
          discard: '配置 ' + changed.conflictWith,
        })
        if (result.action === 'accept') go(pluginTab(key))
        if (result.action === 'discard') go(pluginTab(changed.conflictWith))
        throw Error(changed.error)
      }
      return result
    } finally {
      setTransition(null)
      savingRef.current = false
    }
  }
  return { onModuleChange, probeService, reloadAccounts, closeGuide, changePlugin }
}
