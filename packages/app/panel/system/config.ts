import {
  imageGenStartupFields,
  isPluginImageProvider,
} from '../../../../src/core/config/shape/imagegen.ts'
import { missingRequiredFields } from '../../../../src/core/module/kernel/settings.ts'
import { registeredThemes } from '../../../../src/core/config/plugin-themes.ts'
import { pluginPackage } from '../../../../src/core/store/plugin-package.ts'
import { lanFileDirectory } from '../../../../src/core/net/lan-file.ts'
import {
  resetPending,
  cancelReset,
  scheduleReset,
  listHistorySnapshots,
  rollbackPending,
  scheduleRollback,
  cancelRollback,
} from '../../backup/reset.ts'
import { resetModuleBase } from './module-defaults.ts'
import { reconcileGuideRequests } from '../platform/guide-slot.ts'
import { isChannelId } from '../../../../src/core/bot/id.ts'
import { configRevision, mergeFromPanel } from '../../../../src/core/config/index.ts'
import { fileGrants } from '../../../../src/core/config/permissions.ts'
import { readPersona, safeId } from '../../../../src/persona/personas.ts'
import { isAbsolute as absolutePath, dirname as parentPath, resolve as resolvePath } from 'node:path'
import {
  allowNewOwnerChats,
  validInboundAccess,
} from '../../../../src/chat/inbound/filter/global-access.ts'
import { isDeepStrictEqual } from 'node:util'
import { clearReasoningCache, clearVisionCache } from '../../../../src/core/llm/index.ts'

export function registerConfigRoutes({
  listener = undefined,
  versionBusy = () => false,
  bootId,
  resetError = '',
  archiveSessions,
  resumeSessions,
  restart = undefined,
  http,
  waitPlugins = async () => {},
  getConfig,
  setConfig,
  mods,
  log,
  hub,
  overview,
  connections,
}) {
  const { route, readBody } = http

  let archiving = false
  let restarting = false
  const dataBusy = () => archiving || restarting || resetPending() || rollbackPending()
  route('/data/reset', async (req, res) => {
    if (req.method === 'GET')
      return { ok: true, bootId, pending: resetPending(), restarting, resetError }
    if (req.method !== 'POST') return { ok: false, message: '请使用 POST' }
    const body = await readBody(req)
    if (restarting) return { ok: true, bootId, pending: true, restarting }
    if (versionBusy()) return { ok: false, message: '正在更换框架版本，暂时无法变更数据。' }
    if (archiving) return { ok: false, message: '正在归档 Harness 会话，请稍候' }
    if (body?.cancel === true) {
      cancelReset()
      resumeSessions()
      resetError = ''
      log.info('已取消数据重置')
    } else {
      if (body?.confirmation !== '重置全部数据') return { ok: false, message: '请输入完整确认文字' }
      archiving = true
      try {
        await archiveSessions()
        scheduleReset(body.backup !== false)
      } catch (error) {
        if (!resetPending()) resumeSessions()
        return { ok: false, message: '重置前准备失败：' + error.message }
      } finally {
        archiving = false
      }
      resetError = ''
      if (restart) {
        restarting = true
        let started = false
        const run = () => {
          if (started) return
          started = true
          Promise.resolve()
            .then(restart)
            .catch((error) => {
              restarting = false
              resetError = String(error?.message || error)
              log.error('重载 AuraBot 失败：' + resetError)
            })
        }
        res.once('finish', run)
        res.once('close', run)
      }
      log.info(restarting ? '已确认重置，正在重新加载 AuraBot' : '已预约重置全部数据')
    }
    return { ok: true, bootId, pending: resetPending(), restarting }
  })

  route('/data/history', async () => ({
    ok: true,
    bootId,
    pending: rollbackPending(),
    restarting,
    snapshots: listHistorySnapshots(),
  }))

  route('/data/rollback', async (req, res) => {
    if (req.method !== 'POST') return { ok: false, message: '请使用 POST' }
    const body = await readBody(req)
    if (restarting) return { ok: true, bootId, pending: true, restarting }
    if (versionBusy()) return { ok: false, message: '正在更换框架版本，暂时无法变更数据。' }
    if (archiving) return { ok: false, message: '正在归档 Harness 会话，请稍候' }
    if (body?.cancel === true) {
      cancelRollback()
      resumeSessions()
      log.info('已取消历史回滚')
      return { ok: true, bootId, pending: rollbackPending(), restarting }
    }
    const snapshotId = String(body?.snapshotId || '').trim()
    if (!snapshotId) return { ok: false, message: '请选择要恢复的历史快照' }
    archiving = true
    try {
      await archiveSessions()
      scheduleRollback(snapshotId)
    } catch (error) {
      if (!rollbackPending()) resumeSessions()
      return { ok: false, message: '准备历史回滚失败：' + error.message }
    } finally {
      archiving = false
    }
    if (restart) {
      restarting = true
      let started = false
      const run = () => {
        if (started) return
        started = true
        Promise.resolve()
          .then(restart)
          .catch((error) => {
            restarting = false
            resetError = String(error?.message || error)
            log.error('历史回滚重载 AuraBot 失败：' + resetError)
          })
      }
      res.once('finish', run)
      res.once('close', run)
    }
    log.info(
      restarting
        ? `已确认回滚到 ${snapshotId}，正在重新加载 AuraBot`
        : `已预约回滚到 ${snapshotId}`,
    )
    return { ok: true, bootId, pending: rollbackPending(), restarting }
  })

  const pointerGet = (obj, pointer) =>
    String(pointer || '')
      .split('/')
      .slice(1)
      .map((s) => s.replace(/~1/g, '/').replace(/~0/g, '~'))
      .reduce((o, k) => (o && typeof o === 'object' ? o[k] : undefined), obj)

  const pointerPaths = (v, prefix = '') => {
    if (prefix && (Array.isArray(v) || v === null || typeof v !== 'object')) return [prefix]
    if (!v || typeof v !== 'object' || Array.isArray(v)) return prefix ? [prefix] : []
    const keys = Object.keys(v)
    if (!keys.length) return prefix ? [prefix] : []
    return keys.flatMap((k) =>
      pointerPaths(v[k], prefix + '/' + k.replace(/~/g, '~0').replace(/\//g, '~1')),
    )
  }

  const saveEnvelope = (body) => ({
    bootId,
    configRevision: configRevision(),
    committedPaths: [],
    unchangedPaths: [],
    ...body,
  })

  route('/panel/console-addresses', (req) => ({
    ...listener?.status(), canEditPermissions: listener?.canEditPermissions?.(req) === true,
  }))
  route('/panel/lan-console', async (req) => ({ entry: (await listener?.detect(req)) ?? null }))
  route('/panel/pocket-installation', async () => ({
    pocket: (await listener?.pocketInstallation()) ?? null,
  }))
  route('/panel/pocket-enable', (req) => listener.enablePocket(req))
  route('/save', async (req) => {
    const body = await readBody(req)
    const assistant = Object.hasOwn(body, '_assistantRevision')
    if (assistant && (Object.hasOwn(body.modules ?? {}, 'filter') || Object.hasOwn(body.ext ?? {}, 'filter')))
      return saveEnvelope({ ok: false, message: '分组过滤器仅可在 WebUI 中设置。' })
    for (const key of ['delegateAdminHost', 'subagentBackground', 'taskStrategy', 'permissionVersion']) delete body[key]
    for (const key of ['permissions', 'delegatedFiles', 'timeZone']) {
      if (!Object.hasOwn(body, key)) continue
      if (isDeepStrictEqual(body[key], getConfig()[key])) delete body[key]
      else if (assistant || !listener?.canEditPermissions?.(req))
        return saveEnvelope({ ok: false, message: '只有主人可以在控制台修改权限或时区。' })
    }
    if (Object.hasOwn(body, 'delegatedFiles')) {
      const grants = fileGrants(body.delegatedFiles)
      if (
        !Array.isArray(body.delegatedFiles) ||
        grants.length !== body.delegatedFiles.length ||
        grants.some(
          ({ directory: d }) =>
            !absolutePath(d) ||
            /^(?:\\\\|\/\/)/.test(d) ||
            parentPath(resolvePath(d)) === resolvePath(d),
        )
      )
        return saveEnvelope({
          ok: false,
          message:
            '请填写平台、机器人实例、管理员 ID 和本机子目录的完整路径，不允许根目录或网络共享。',
        })
    }
    if (Object.hasOwn(body, 'runtimeProfiles') || Object.hasOwn(body, 'botOverrides'))
      return saveEnvelope({ ok: false, code: 'retired_settings', message: '运行方案和按账号覆盖已移除，请刷新页面后使用分组配置。' })
    if (Object.hasOwn(body, '_assistantRevision')) {
      if (body._assistantRevision !== configRevision())
        return saveEnvelope({ ok: false, message: '配置已变更，请重新询问以取得当前设置。' })
      delete body._assistantRevision
    }
    try {
      for (const id of [
        ...Object.keys(body.ext || {}),
        ...Object.keys(body.modules || {}),
      ])
        pluginPackage(id)
    } catch (error) {
      return saveEnvelope({ ok: false, code: 'invalid_plugin_name', message: error.message })
    }
    if (body.modules) {
      const statuses = mods.status()
      for (const [id, patch] of Object.entries<any>(body.modules)) {
        const mod = statuses.find((m) => m.id === id)
        if (
          (mod?.locked || mods.isCoreModule?.(id)) &&
          (patch?.enabled === false || patch?.removed === true)
        ) {
          return saveEnvelope({
            ok: false,
            code: 'core_module_locked',
            message: `${mod?.name || id} 是主框架内置核心模块，不允许关闭。`,
          })
        }
      }
      const drivers = statuses.filter((m) => m.databaseBackend)
      const active = drivers.find((m) => m.running)
      if (
        active &&
        drivers.some(
          (m) => m.id !== active.id && body.modules[m.id]?.enabled === true && !m.running,
        )
      ) {
        return saveEnvelope({ ok: false, message: '请从目标数据库插件确认迁移并切换驱动。' })
      }
    }
    if (Array.isArray(body?.owners)) {
      const known = getConfig().owners
      for (const row of body.owners) {
        if (!row?.userId?.trim?.() || !row.platform)
          return saveEnvelope({ ok: false, message: '请选择机器人并填写主人 ID' })
        const bound = known.find(
          (old) =>
            old.platform === row.platform && old.botId === row.botId && old.userId === row.userId,
        )
        if (!bound || (row.role != null && row.role !== bound.role))
          return saveEnvelope({
            ok: false,
            message: '请在机器人页面生成验证码，并使用对应账号私聊绑定。',
          })
        row.role = bound.role
      }
    }
    if (body.consoleNetwork?.host && body.consoleNetwork.host !== '127.0.0.1')
      return saveEnvelope({
        ok: false,
        message: 'AuraBot 插件服务固定监听 127.0.0.1，请刷新设置页面。',
      })

    if (body?.memory && Object.hasOwn(body.memory, 'passiveGroups') ||
        body?.group && ['moduleOnlyGroups', 'disabledGroups'].some(key => Object.hasOwn(body.group, key)))
      return saveEnvelope({ ok: false, code: 'obsolete_group_settings',
        message: '此版本已统一使用会话限制，请刷新页面后修改名单。' })
    for (const ids of [
      ...(body?._groupSettingsBase?.groups ? [body?.allow?.groups] : []),
    ]) {
      if (ids !== undefined && (!Array.isArray(ids) || ids.some((id) => !isChannelId(String(id)))))
        return saveEnvelope({
          ok: false,
          code: 'invalid_group_ids',
          message: '请填写有效的群或频道 ID。',
        })
    }
    if (body && Object.hasOwn(body, 'memberFilter'))
      return saveEnvelope({
        ok: false,
        code: 'obsolete_member_filter',
        message: '请在会话限制的「平台黑名单」中修改不回应名单。',
      })
    if (body && Object.hasOwn(body, 'inboundAccess') && !validInboundAccess(body.inboundAccess))
      return saveEnvelope({
        ok: false,
        code: 'invalid_inbound_access',
        message: '请为每条消息过滤规则填写有效的平台、机器人和目标 ID。',
      })
    const directory = body?.security?.lanFileDirectory
    if (
      directory !== undefined &&
      (typeof directory !== 'string' || (directory.trim() && !lanFileDirectory(directory.trim())))
    )
      return saveEnvelope({
        ok: false,
        message: '请填写内网静态文件目录的完整 URL，包含内网 IP、端口（如有）和目录名。',
      })
    const expected = body?._groupSettingsBase
    if (body) delete body._groupSettingsBase
    if (body?.adapterChat && expected && Object.hasOwn(expected, 'adapterChat') &&
        !isDeepStrictEqual(expected.adapterChat, getConfig().adapterChat ?? {}))
      return saveEnvelope({
        ok: false, code: 'group_settings_conflict',
        message: '其他窗口已修改机器人的对话设置。请读取最新设置后重试。',
      })
    if (
      body?.inboundAccess &&
      expected &&
      Object.hasOwn(expected, 'inboundAccess') &&
      !isDeepStrictEqual(expected.inboundAccess, getConfig().inboundAccess)
    )
      return saveEnvelope({
        ok: false,
        code: 'group_settings_conflict',
        message: '会话名单已在别处更新。请先读取最新设置，再应用本次修改。',
      })
    if (
      expected &&
      ((Object.hasOwn(expected, 'chatRooms') &&
        !isDeepStrictEqual(expected.chatRooms, getConfig().chatRooms)) ||
        (Object.hasOwn(expected, 'groups') &&
          !isDeepStrictEqual(expected.groups, getConfig().allow.groups)) ||
        (Object.hasOwn(expected, 'group') &&
          !isDeepStrictEqual(expected.group, getConfig().group)))
    )
      return saveEnvelope({
        ok: false,
        code: 'group_settings_conflict',
        message:
          '群设置已在别处修改，本次没有保存。请记下要保留的改动，再点「读取最新设置」放弃草稿。',
      })
    const before = getConfig()

    let base = before
    if (body._resetModules !== undefined) {
      if (!Array.isArray(body._resetModules))
        return saveEnvelope({ ok: false, message: '插件列表无效' })
      const modules = mods.status()
      for (const id of body._resetModules) {
        const mod = modules.find((m) => m.id === id)
        if (!mod) return saveEnvelope({ ok: false, message: '找不到要恢复的插件' })
        base = resetModuleBase(base, mod)
      }
      delete body._resetModules
    }
    const submittedPaths = pointerPaths(body).filter((p) => !p.startsWith('/chatRooms/'))
    if (Object.hasOwn(body, 'chatRooms') && !submittedPaths.includes('/chatRooms'))
      submittedPaths.push('/chatRooms')
    const next = mergeFromPanel(base, body, mods?.fields)
    if (Object.hasOwn(body, 'owners'))
      next.inboundAccess = allowNewOwnerChats(next.inboundAccess, next.owners, base.owners)
    try {
      mods.normalizeSettings?.(base.ext, next.ext, body?.ext)
      if (body.adapterChat) {
        for (const [key, { personaId }] of Object.entries(next.adapterChat)) {
          if (!personaId || base.adapterChat?.[key]?.personaId === personaId) continue
          if (safeId(personaId) !== personaId || !readPersona(personaId))
            return saveEnvelope({ ok: false, message: '所选人格卡已失效，请重新选择。' })
        }
      }
      if (body.ext?.filter || body.modules?.filter) {
        const activeRules = (cfg: typeof before) => {
          const filters = new Map<string, unknown>()
          const master = cfg.modules?.filter
          if (master?.enabled && !master.removed) {
            const settings = cfg.ext?.filter
            if (!master.baseDisabled && master.baseEnabled !== false) filters.set('', settings?.rule)
            if (Array.isArray(settings?.instances))
              for (const row of settings.instances)
                if (row?.enabled !== false) filters.set(row?.id || row?.name, row?.config?.rule)
          }
          return filters
        }
        const old = activeRules(before)
        for (const [id, rule] of activeRules(next))
          if (!old.has(id) || !isDeepStrictEqual(old.get(id), rule)) mods.validateFilter?.(rule)
      }
    } catch (error) {
      return saveEnvelope({
        ok: false,
        code: 'invalid_plugin_settings',
        message: String(error.message || error),
      })
    }
    const serverSettings = (cfg: typeof before) => ({
      module: { enabled: false, useBuiltin: false, ...cfg.modules?.['server-satori'] },
      config: cfg.ext?.['server-satori'],
    })
    const serverChanged = !isDeepStrictEqual(serverSettings(before), serverSettings(next))
    if (serverChanged && (assistant || !listener?.canEditPermissions?.(req)))
      return saveEnvelope({ ok: false, message: '只有主人可以在控制台设置 Satori 服务端。' })
    const imageModuleEnabled = body.modules?.imagegen?.enabled ?? base.modules?.imagegen?.enabled
    if (
      body.modules?.imagegen?.enabled === true ||
      (body.imageGen && (imageModuleEnabled || next.imageGen.enabled))
    ) {
      const missing = missingRequiredFields(
        {
          id: 'imagegen',
          settings: isPluginImageProvider(next.imageGen.provider) ? [] : imageGenStartupFields,
        },
        next.imageGen,
      )
      if (missing.length)
        return saveEnvelope({
          ok: false,
          code: 'missing_required_config',
          moduleId: 'imagegen',
          missingFields: missing,
          message: '请填写并保存生图服务的 API Key 后再启用。',
        })
    }
    const activations: { id: string; instance?: string }[] = []
    if (body.modules && mods.missingRequired) {
      const statuses = mods.status()
      for (const [id, patch] of Object.entries<any>(body.modules)) {
        if (patch?.enabled !== true || patch.baseEnabled === false) continue
        const mod = statuses.find((m) => m.id === id)
        if (
          mod?.kind === 'adapter' &&
          Array.isArray(next.ext?.[id]?.instances) &&
          next.ext[id].instances.length > 0
        )
          continue
        if (base.modules?.[id]?.enabled === false || base.modules?.[id]?.baseEnabled === false)
          activations.push({ id })
        const missing = mods.missingRequired(id, next.ext?.[id] ?? {})
        if (missing.length) {
          return saveEnvelope({
            ok: false,
            code: 'missing_required_config',
            moduleId: id,
            missingFields: missing,
            message: `插件启动失败：必填配置项「${missing.map((f) => f.label).join('」「')}」未填写，无法启动。`,
          })
        }
      }
    }
    if (body.ext && mods.missingRequired) {
      for (const [id, extPatch] of Object.entries<any>(body.ext)) {
        if (!Array.isArray(extPatch?.instances)) continue
        const prevInstances = Array.isArray(base.ext?.[id]?.instances) ? base.ext[id].instances : []
        const nextInstances = Array.isArray(next.ext?.[id]?.instances) ? next.ext[id].instances : []
        for (const inst of nextInstances) {
          const instId = inst?.id ?? inst?.name
          if (!instId || inst.enabled === false) continue
          const prev = prevInstances.find((row) => (row?.id ?? row?.name) === instId)
          if (prev && prev.enabled !== false) continue
          activations.push({ id, instance: String(instId) })
          const missing = mods.missingRequired(id, next.ext?.[id] ?? {}, String(instId))
          if (missing.length) {
            return saveEnvelope({
              ok: false,
              code: 'missing_required_config',
              moduleId: id,
              instance: String(instId),
              missingFields: missing,
              message: `插件启动失败：必填配置项「${missing.map((f) => f.label).join('」「')}」未填写，无法启动。`,
            })
          }
        }
      }
    }
    reconcileGuideRequests(before, next)
    setConfig(next)
    await waitPlugins()
    if (activations.length && mods.disableFailedStarts?.(activations)) await waitPlugins()
    const committed = getConfig()

    const committedPaths = []
    const unchangedPaths = []
    for (const p of submittedPaths) {
      if (isDeepStrictEqual(pointerGet(getConfig(), p), pointerGet(before, p)))
        unchangedPaths.push(p)
      else committedPaths.push(p)
    }

    const saveReceipt = () => ({
      bootId,
      configRevision: configRevision(),
      committedPaths,
      unchangedPaths,
    })

    const changedModel =
      before.model.provider !== getConfig().model.provider ||
      before.model.model !== getConfig().model.model
    if (changedModel) {
      clearReasoningCache()
      clearVisionCache()
    }
    log.info(
      `设置已保存｜总开关 ${getConfig().enabled ? '开' : '关'}｜调试日志 ${getConfig().ext?.logger?.debug === true ? '开' : '关'}`,
    )
    if (committed.enabled) mods.testEnabledServices?.(before, committed)

    let debugNote = ''
    if (getConfig().enabled && getConfig().debug) {
      try {
        const d = await hub.ensureDebugSession()
        debugNote = d.created ? '，调试会话已建好' : ''
      } catch (error) {
        log.debug('建调试会话失败：', error.message)
      }
    }
    return {
      ...(await overview()),
      ...saveReceipt(),
      ...((body.modules || before.enabled !== committed.enabled) && {
        navigation: {
          ...mods.summarizeModules?.(),
          pages: mods.pages(),
          themes: registeredThemes(mods.services),
        },
      }),
      message: '保存好了' + debugNote,
    }
  })
  return dataBusy
}
