import { rootPolicies } from './chat-policy.ts'
import { changedInputs } from '../../support/log/dev-reload.ts'
import { dependencyEntries } from '../dependency-declaration.ts'
import { instanceSettings } from '../../config/plugin-settings.ts'
import { existsSync } from 'node:fs'
import { isSchema, schemaToSettings } from '../../config/shape/schema.ts'
import { readManifest } from '../manifest.ts'
import { join, relative } from 'node:path'
import type { SettingsField } from '../../config/shape/schema.ts'
import { instanceKey, userDir } from '../loader.ts'
import type { ModuleDef, ModuleRecord } from '../loader.ts'
import { settingsProblem, PluginConfigError } from './settings.ts'
import { loadDefinition } from './definition.ts'
import { panelMetadata } from './panel-metadata.ts'
import type { ModuleKernel } from './module-state.ts'
import type { ModuleBindings } from './module-bindings.ts'
import type { ModuleLifecycle } from './module-lifecycle.ts'

export function createModuleReconciler(
  kernel: ModuleKernel,
  bindings: ModuleBindings,
  lifecycle: ModuleLifecycle,
) {
  const {
    getConfig, log, builtinDefs, devDir, scanSources, importer, fields, definitions, live, errors,
    runtime, revisions, bumpNavigation, userSeen, instanceSeen, replacing, report, scopes, modCfg,
    isEnabled, isUserOn, installed, missingService, changes, inspected, installedDefinition,
    instancesOf, hasModule, prepareDef, wanted, clearInstanceSeen,
  } = kernel
  const { drain } = bindings
  const { start, stop, stopModule, startUser } = lifecycle

  async function replaceSource(u, seen, records: ModuleRecord[]) {
    const id = u.id
    const began = Date.now()
    const previous = records[0].def
    const wantedNow = () => !runtime.disposed && wanted(id, [u]) === 'user' && existsSync(u.file)
    let released = false
    let failed = false
    let stamp = importer.stamp(u)
    const activate = async (def: ModuleDef) => {
      for (const rec of records) {
        if (!wantedNow()) return false
        if (
          rec.instance &&
          (!def.reusable ||
            !instancesOf(id).some((item) => item.id === rec.instance && item.enabled))
        )
          continue
        if (
          !(await start(def, 'user', {
            dir: u.dir,
            instance: rec.instance,
            replaces: rec.replaces,
          }))
        )
          return false
      }
      return true
    }
    const release = async () => {
      stopModule(id, { quiet: true })
      await Promise.all(records.map((rec) => drain(rec.key)))
    }
    replacing.add(id)
    try {
      if (u.manifest && !readManifest(u.dir, { id }).manifest) throw Error('package.json 无效')
      const imported = await loadDefinition(importer, u)
      stamp = imported.stamp
      if (!wantedNow() || records.some((rec) => live.get(rec.key) !== rec)) return
      const def = prepareDef(imported.def)
      for (const [name, meta] of dependencyEntries(def.inject))
        if (meta.required && records.some(rec => !scopes.get(rec.key).available.has(name))) throw missingService(name)
      for (const rec of records) {
        const input = instanceSettings(getConfig().ext?.[id], def.settings || [], rec.instance)
        const problem = settingsProblem(def, input)
        if (problem) {
          const scope = rec.instance ? '实例「' + rec.instance + '」' : ''
          throw new PluginConfigError(scope + '新版配置不完整或无效。' + problem)
        }
      }
      released = true
      await release()
      if (!(await activate(def))) {
        const error = records.map((rec) => errors.get(rec.key)).find(Boolean)
        throw Error(error?.message || '启动被中断')
      }
      inspected.set(id, { def, file: u.file, stamp })
      definitions.set(id, def)
      errors.delete(id)
    } catch (error) {
      failed = true
      if (!released) stamp = importer.stamp(u)
      if (released) await release()
      if (!wantedNow()) return
      const restored = !released || (await activate(previous))
      const message = `热重载失败，${restored ? '沿用旧版本' : '旧版本恢复失败'}：${error.message}`
      errors.set(id, { source: 'user', at: Date.now(), message: message.slice(0, 800) })
      bumpNavigation()
      log.warn(`插件 ${id} ${message}`)
    } finally {
      replacing.delete(id)
      if (wantedNow()) {
        const files = new Map<string, string>()
        const latest = importer.stamp(u, files)
        userSeen.set(id, { ...u, stamp, files })
        const paths = seen.files ? changedInputs(seen.files, files) : []
        report(
          id,
          `插件 ${id} 热重载${failed ? '失败' : '完成'}`,
          (paths.length ? paths : [u.file]).map((file) =>
            relative(u.developmentRoot || userDir(), file),
          ),
          began,
          failed,
        )
        if (latest !== stamp) runtime.resyncRequested = true
      }
    }
  }

  let knownPackages = ''
  async function syncPass(selection: Set<string> | null) {
    if (!selection) {
      const next = scanSources()
      const directories = new Set([...next.values()].map((source) => source.dir))
      for (const [id, source] of installed) {
        const candidate = next.get(id)
        if (
          source.localDevelopment &&
          source.manifest &&
          !candidate?.localDevelopment &&
          !directories.has(source.dir) &&
          existsSync(String(source.file)) &&
          existsSync(join(source.dir, 'package.json')) &&
          !readManifest(source.dir).manifest
        ) {
          next.set(id, source)
          continue
        }
        if (
          candidate &&
          candidate.dir !== source.dir &&
          (source.localDevelopment || candidate.localDevelopment)
        ) {
          stopModule(id, { quiet: true, resetSource: true })
          definitions.delete(id)
          for (const key of errors.keys())
            if (key === id || key.startsWith(id + '@')) errors.delete(key)
        }
      }
      for (const id of inspected.keys()) if (!next.has(id)) inspected.delete(id)
      installed.clear()
      for (const [id, source] of next) installed.set(id, source)
      const inventory = JSON.stringify([...next].map(([id, source]) => [id, source.dir]).sort())
      if (inventory !== knownPackages) {
        knownPackages = inventory
        bumpNavigation()
      }
      changes.index()
    }
    const users = isUserOn() ? [...installed.values()] : []
    const ids =
      selection ??
      new Set([
        ...builtinDefs.keys(),
        ...users.map((u) => u.id),
        ...[...live.values()].map((rec) => rec.moduleId),
      ])
    async function reconcile(id: string) {
      if (runtime.disposed || runtime.resyncRequested) return
      const want = wanted(id, users)
      const rec = live.get(id)
      const u = users.find((x) => x.id === id)
      if (!want) {
        if (hasModule(id)) stopModule(id)
        userSeen.delete(id)
        definitions.delete(id)
        const cached = inspected.get(id)
        if (cached && (!u || u.file !== cached.file || importer.stamp(u) !== cached.stamp))
          inspected.delete(id)
        for (const key of errors.keys())
          if ((key === id || key.startsWith(id + '@')) && !errors.get(key)?.conflictWith && !errors.get(key)?.disabledAfterFailure)
            errors.delete(key)
        if (u && isUserOn() && !modCfg(id).removed && !inspected.has(id)) {
          inspected.set(id, { def: panelMetadata(u), file: u.file, stamp: importer.stamp(u) })
        }
        const def = installedDefinition(id, u)
        fields.set(id, (def.settings ?? []) as SettingsField[])
        return
      }
      const prior = userSeen.get(id)
      if (
        want === 'user' &&
        prior &&
        hasModule(id) &&
        (prior.file !== u.file || prior.stamp !== importer.stamp(u))
      ) {
        const records = [...live.values()].filter(
          (item) => item.moduleId === id && item.source === 'user',
        )
        if (records.length) {
          await replaceSource(u, prior, records)
          return
        }
      }
      if (runtime.groups.blocked.has(id) || modCfg(id).baseDisabled || modCfg(id).baseEnabled === false) {
        let def = want === 'builtin' ? builtinDefs.get(id) : definitions.get(id)
        if (want === 'user' && u && (!def || userSeen.get(id)?.stamp !== importer.stamp(u))) {
          try {
            const imported = await loadDefinition(importer, u)
            def = prepareDef(imported.def)
            definitions.set(id, def)
            if (isSchema(def.config)) fields.set(id, schemaToSettings(def.config))
            else if (u.manifest) fields.set(id, u.manifest.settings)
            userSeen.set(id, { ...u, stamp: imported.stamp })
            clearInstanceSeen(id)
          } catch (error) {
            stopModule(id, { quiet: true })
            errors.set(id, {
              source: 'user',
              at: Date.now(),
              message: String(error.message || error),
            })
            return
          }
        }
        if (rec) stop(id, { quiet: true })
        if (!errors.get(id)?.disabledAfterFailure) errors.delete(id)
        await syncInstances(id, users)
        return
      }
      if (errors.get(id)?.disabledAfterFailure) {
        errors.delete(id)
        if (!hasModule(id)) userSeen.delete(id)
      }
      const resumeBase = !rec && [...live.values()].some(item =>
        item.moduleId === id && item.source === want && item.instance)
      if (want === 'builtin') {
        if (rec && rec.source === 'builtin') {
          await syncInstances(id, users)
          return
        }
        if (errors.get(id)?.source === 'builtin' && !rec && !scopes.get(id).dependencies.ready(id)) {
          if (errors.get(id)?.invalidConfig) await syncInstances(id, users)
          return
        }
        if (!resumeBase && hasModule(id)) stopModule(id)
        await start(builtinDefs.get(id), 'builtin')
        await syncInstances(id, users)
        return
      }

      const seen = userSeen.get(id)
      const changed = !seen || seen.file !== u.file || seen.stamp !== importer.stamp(u)
      if (rec && rec.source === 'user' && !changed) {
        await syncInstances(id, users)
        return
      }
      if (resumeBase && !changed && !errors.has(id)) {
        await startUser(u)
        await syncInstances(id, users)
        return
      }
      if (!changed && !scopes.get(id).dependencies.ready(id) && (!rec || rec.fallback)) {
        if (errors.get(id)?.invalidConfig) await syncInstances(id, users)
        return
      }

      if (hasModule(id)) stopModule(id, { quiet: true })
      clearInstanceSeen(id)
      if (seen && changed && !devDir) log.info(`模块「${id}」文件改了，重新加载`)
      const began = Date.now()
      const revision = revisions.get(id) || 0
      const ok = await startUser(u)
      if (runtime.disposed) return
      const current = userSeen.get(id)
      if (devDir && current && current !== seen && (revisions.get(id) || 0) === revision) {
        const files = new Map<string, string>()
        importer.stamp(u, files)
        current.files = files
        if (seen && changed) {
          const paths = seen.files ? changedInputs(seen.files, files) : []
          if (!paths.length) paths.push(u.file)
          const root = u.developmentRoot || userDir()
          report(
            id,
            `插件 ${id} 热重载${ok ? '完成' : '失败'}`,
            paths.map((file) => relative(root, file)),
            began,
            !ok,
          )
        }
      }

      if (runtime.resyncRequested) return
      if ((revisions.get(id) || 0) !== revision) {
        if (errors.get(id)?.invalidConfig) await syncInstances(id, users)
        return
      }

      if (
        !ok &&
        builtinDefs.has(id) &&
        !errors.get(id)?.service &&
        !errors.get(id)?.invalidConfig
      ) {
        await start(builtinDefs.get(id), 'builtin')
        const back = live.get(id)
        if (back) {
          back.fallback = true
          log.warn(`模块「${id}」：你的版本没加载成功，先用内置的`)
        }
      }
      await syncInstances(id, users)
    }

    const parallel: string[] = []
    for (const id of ['hook', 'http']) if (ids.has(id)) await reconcile(id)
    const restoreDefaults: string[] = []
    for (const [key, id] of rootPolicies) {
      if (!builtinDefs.has(key) || (!ids.has(key) && !ids.has(id))) continue
      if (isEnabled(key)) restoreDefaults.push(key)
      else await reconcile(key)
    }
    for (const id of ids) {
      if (id === 'hook' || id === 'http' || rootPolicies.has(id)) continue
      const def = live.get(id)?.def
      if (
        selection &&
        def &&
        def.kind !== 'service' &&
        !dependencyEntries(def.inject).length &&
        installed.has(id)
      )
        parallel.push(id)
      else await reconcile(id)
    }
    await Promise.all(parallel.map(reconcile))
    for (const key of restoreDefaults) await reconcile(key)
    if (selection) return
    for (const id of [...userSeen.keys()])
      if (!users.some((u) => u.id === id)) {
        userSeen.delete(id)
        if (errors.get(id)?.source === 'user') errors.delete(id)
        bumpNavigation()
      }
  }

  async function syncInstances(id, users) {
    const rec = live.get(id)
    const def = rec?.def || definitions.get(id) || builtinDefs.get(id)
    const u = users.find((x) => x.id === id)
    const source = rec?.source ?? wanted(id, users)
    const reusable =
      source === 'user' ? Boolean(def?.reusable ?? u?.manifest?.reusable) : Boolean(def?.reusable)
    const enabledInstances =
      reusable && isEnabled(id) && source ? instancesOf(id).filter((item) => item.enabled) : []
    for (const key of errors.keys()) {
      if (
        key.startsWith(id + '@') &&
        !instancesOf(id).some((item) => item.enabled && instanceKey(id, item.id) === key)
      ) {
        if (
          (!errors.get(key)?.conflictWith && !errors.get(key)?.disabledAfterFailure) ||
          !instancesOf(id).some((item) => instanceKey(id, item.id) === key)
        )
          errors.delete(key)
        instanceSeen.delete(key)
      }
    }

    for (const key of [...live.keys()]) {
      const running = live.get(key)
      if (!running || key === id || running.moduleId !== id) continue
      if (enabledInstances.some((item) => instanceKey(id, item.id) === key)) continue
      stop(key, { quiet: true })
      instanceSeen.delete(key)
      errors.delete(key)
      log.info(`模块「${id}」实例 ${running.instance} 已按配置移除`)
    }

    for (const item of enabledInstances) {
      if (runtime.disposed || runtime.resyncRequested) return
      const key = instanceKey(id, item.id)
      const snapshot = JSON.stringify(
        instanceSettings(getConfig().ext?.[id], fields.get(id) || def?.settings || [], item.id),
      )
      const running = live.get(key)
      if (running && running.source === source && instanceSeen.get(key) === snapshot) continue
      if (
        !running &&
        errors.get(key)?.service &&
        !scopes.get(key).dependencies.ready(key) &&
        instanceSeen.get(key) === snapshot
      )
        continue
      if (running) stop(key, { quiet: true })
      errors.delete(key)
      const started =
        source === 'builtin'
          ? await start(def, 'builtin', { instance: item.id })
          : await startUser(u, item.id)
      if (started || errors.get(key)?.service || errors.get(key)?.invalidConfig) {
        instanceSeen.set(key, snapshot)
      } else if (!errors.has(key)) {
        instanceSeen.delete(key)
      }
    }
  }

  return { syncPass, syncInstances }
}

export type ModuleReconciler = ReturnType<typeof createModuleReconciler>
