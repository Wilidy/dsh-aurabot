import { AsyncLocalStorage } from 'node:async_hooks'
import { createHash } from 'node:crypto'
import { readJson, writeJson } from '../../store/index.ts'
import { redact } from '../../support/log/redact.ts'
import type { ModuleRecord } from '../loader.ts'

const sections = {
  browser: 'browser',
  voice: 'voice',
  asr: 'voice',
  imagegen: 'imageGen',
  video: 'video',
  song: 'song',
}
const localSlots = { voice: 'tts', asr: 'asr', imagegen: 'image', video: 'video', song: 'song' }

type Mark = {
  settings: string
  status: 'ready' | 'failed' | 'configured' | 'untested'
  message?: string
}
type Run = { settings: string; sequence: number; applied: number; testing: boolean }
const failure = (error: unknown) =>
  redact(error instanceof Error ? error.message : String(error)).slice(0, 400)

export function serviceHealth(
  live: ReadonlyMap<string, ModuleRecord>,
  getConfig,
  changed = () => {},
  file?: string,
  warn = (_error: unknown) => {},
  frameworkVersion = '',
) {
  const saved = file && readJson(file, {})
  const marks = new Map<string, Mark>(
    Object.entries(saved && typeof saved === 'object' ? saved : {}),
  )
  const runs = new WeakMap<ModuleRecord, Run>()
  const manual = new AsyncLocalStorage<ModuleRecord>()
  function signature(id: string, rec: ModuleRecord) {
    const cfg = getConfig()
    const mod = rec.moduleId ?? id
    const { instances, ...base } = cfg.ext?.[mod] ?? {}
    const instance = rec.instance && instances?.find((row) => row.id === rec.instance)?.config
    return createHash('sha256')
      .update(
        JSON.stringify([
          rec.source,
          rec.source === 'builtin' ? [frameworkVersion, rec.def?.version] : rec.def?.version,
          base,
          instance,
          cfg[sections[mod]],
          cfg.local?.[localSlots[mod]],
          (mod === 'ffmpeg' || localSlots[mod]) && cfg.local?.ffmpegPath,
          mod === 'video' && cfg.local?.videoTimeoutMin,
          mod === 'imagegen' && cfg.ext?.['dsh-image'],
        ]),
      )
      .digest('hex')
  }
  function isService(id: string, rec?: ModuleRecord) {
    return (
      Object.hasOwn(sections, rec?.moduleId ?? id) ||
      rec?.def?.kind === 'service' ||
      ['checkService', 'testService', 'serviceReady'].some(
        (key) => typeof rec?.exports?.[key] === 'function',
      )
    )
  }
  function save(id: string, next: Mark) {
    const old = marks.get(id)
    if (
      old?.settings === next.settings &&
      old.status === next.status &&
      old.message === next.message
    )
      return
    marks.set(id, next)
    if (file) {
      try {
        writeJson(file, Object.fromEntries(marks))
      } catch (error) {
        warn(error)
      }
    }
    changed()
  }
  function initialize(id: string) {
    const rec = live.get(id)
    if (!rec?.exports || !isService(id, rec)) return
    const settings = signature(id, rec)
    if (runs.get(rec)?.settings === settings) return
    runs.set(rec, { settings, sequence: 0, applied: 0, testing: false })
    if (marks.get(id)?.settings === settings) return

    const check = rec.exports.checkService
    if (!check) return save(id, { settings, status: 'untested' })
    try {
      const result = check()
      if (typeof result !== 'boolean') throw Error('本地检查须同步返回布尔值')
      if (!result) throw Error('本地配置或依赖未就绪')
      save(id, { settings, status: 'configured' })
    } catch (error) {
      save(id, { settings, status: 'failed', message: failure(error) })
    }
  }
  function state(id: string) {
    const rec = live.get(id)
    if (!isService(id, rec)) return undefined
    if (!rec) return 'untested'
    if (!rec.exports) return 'testing'
    const settings = signature(id, rec)
    const run = runs.get(rec)
    if (run?.settings === settings && run.testing) return 'testing'
    const mark = marks.get(id)
    return mark?.settings === settings ? mark.status : 'untested'
  }
  function reason(id: string) {
    return state(id) === 'failed' ? marks.get(id)?.message : undefined
  }

  function begin(id: string, rec: ModuleRecord) {
    const run = runs.get(rec)
    if (!run || live.get(id) !== rec || manual.getStore() === rec) return
    const sequence = ++run.sequence
    return (status: Mark['status'], message?: string) => {
      if (live.get(id) !== rec || runs.get(rec) !== run || sequence < run.applied) return
      run.applied = sequence
      save(id, { settings: run.settings, status, ...(message && { message: failure(message) }) })
    }
  }
  async function test(id: string, account?) {
    const rec = live.get(id)
    if (!rec?.exports) return { ok: false, message: '请先启用提供此服务的插件。' }
    initialize(id)
    const run = runs.get(rec)
    const api = rec.exports
    if (!run || (!api.testService && !api.serviceReady))
      return { ok: false, message: '插件未提供手动测试，请通过正常业务调用验证。' }
    if (run.testing) return { ok: false, message: '服务测试进行中。' }
    const finish = begin(id, rec)
    run.testing = true
    changed()
    try {
      const result = await manual.run(rec, () =>
        api.testService ? api.testService(account) : api.serviceReady(),
      )
      if (result === false || result?.ok === false) throw Error(result?.message || '服务未就绪')
      if (live.get(id) !== rec || run.settings !== signature(id, rec) || runs.get(rec) !== run)
        throw Error('服务或配置已变化。')
      finish('ready')
      return { ok: true, message: '服务测试通过。' }
    } catch (error) {
      const message = failure(error)
      finish('failed', message)
      return { ok: false, message }
    } finally {
      run.testing = false
      changed()
    }
  }
  return {
    state,
    reason,
    test,
    initialize,
    begin,
    refresh() {
      for (const id of live.keys()) initialize(id)
    },
  }
}
