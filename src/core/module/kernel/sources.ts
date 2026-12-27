import { frameworkDefaults, visiblePluginDefaults } from '../../config/plugin-sections.ts'
import { sandboxAdapterId } from '../../bot/sandbox.ts'
import { sep } from 'node:path'
import { packageName, type ReusablePolicy } from '../../config/canvas/tree.ts'
import { developmentPlugins, linkedRepository } from '../dev-repositories.ts'
import { scanUser, userDir, type ModuleDef, type UserModule } from '../loader.ts'
import { panelMetadata } from './panel-metadata.ts'

export function pluginSources(builtins: ReadonlyMap<string, ModuleDef>) {
  const devDir = process.env.AURABOT_DEV === '1' && process.env.AURABOT_DEV_PLUGINS
  const roots = devDir ? [userDir(), devDir] : [userDir()]
  const linked = devDir ? linkedRepository(process.env.AURABOT_DEV_REPOSITORY || '') : undefined
  if (linked && !linked.modules.startsWith(devDir + sep)) roots.push(linked.modules)
  function scanSources() {
    const selected = new Map<string, UserModule>(scanUser().map(source => [source.id, source]))
    if (!devDir) return selected
    for (const source of developmentPlugins(devDir, linked)) {
      const previous = selected.get(source.id)
      if (builtins.has(source.id) || previous?.localDevelopment) continue
      selected.set(source.id, { ...source, localDevelopment: true, hasInstalledCopy: !!previous })
    }
    return selected
  }
  return { devDir, roots, scanSources }
}

export function restorePolicy(builtins: ModuleDef[]): ReusablePolicy {
  const flags = new Map(builtins.map(def => [packageName(def.id), def.reusable === true]))
  let sources: Map<string, UserModule> | undefined
  return id => {
    const key = packageName(id)
    if (flags.has(key)) return flags.get(key)
    sources ??= pluginSources(new Map(builtins.map(def => [def.id, def]))).scanSources()
    const matches = [...sources.values()].filter(source => packageName(source.id) === key)
    if (!matches.length) return undefined
    const allowsCopies = matches.every(source => panelMetadata(source).reusable === true)
    flags.set(key, allowsCopies)
    return allowsCopies
  }
}

const initialPlugins = new Set([
  ...visiblePluginDefaults,
  'hook', 'logger', 'database-sqlite', 'database', 'subscriptions', 'http', 'browser', 'ffmpeg',
  'voice', 'imagegen', 'asr', 'outbound-filter', sandboxAdapterId,
  'autotelic', 'gif-to-grid', 'meme-wiki', 'video', 'song',
])

const initiallyOff = new Set(['imagegen', 'video', 'song', 'meme-wiki'])

export function frameworkDefault(id: string, builtin?: ModuleDef) {
  return !!builtin && frameworkDefaults.has(id)
}

export function defaultSwitch(id: string, builtin?: ModuleDef) {
  return !!builtin && (builtin.kind !== 'adapter' || id === sandboxAdapterId) &&
    !['filter', 'server-satori'].includes(id) && !initiallyOff.has(id)
}

export function initialSwitches(definitions: ModuleDef[]) {
  return new Map(definitions.filter(def => initialPlugins.has(def.id)).map(def => [def.id, !initiallyOff.has(def.id)]))
}
