import { legacyOneBot, oneBotModule } from './onebot.ts'
import { isDeepStrictEqual } from 'node:util'
import { isObj, type RawConfig } from './shared.ts'

export function migrateOneBot(config: RawConfig) {
  const modules = isObj(config.modules) ? config.modules : {}
  const ext = isObj(config.ext) ? config.ext : {}
  if (!Object.hasOwn(modules, legacyOneBot) && !Object.hasOwn(ext, legacyOneBot)) return false
  const nonempty = (value: unknown) => isObj(value) && Object.keys(value).length > 0
  const oldSettings = ext[legacyOneBot]
  const current = ext[oneBotModule]
  const oldState = isObj(modules[legacyOneBot]) ? modules[legacyOneBot] : {}
  const newState = isObj(modules[oneBotModule]) ? modules[oneBotModule] : {}
  if ((nonempty(oldSettings) && nonempty(current) && !isDeepStrictEqual(oldSettings, current)) ||
      Object.keys(oldState).some((k) => Object.hasOwn(newState, k) && !isDeepStrictEqual(oldState[k], newState[k])))
    throw Error('新旧 OneBot 配置冲突，已保留两份原配置。请核对 adapter-qq-onebot-v11 和 adapter-onebot 的账号、地址与实例设置。')
  const useLegacyIdentity = nonempty(oldSettings) || !nonempty(current)
  const state = useLegacyIdentity ? { ...newState, ...oldState } : { ...newState }
  const settings = nonempty(oldSettings) ? oldSettings : (current ?? oldSettings)
  const instances = new Set<string>()
  if (!state.baseDisabled) instances.add(oneBotModule)
  if (isObj(settings) && Array.isArray(settings.instances)) {
    for (const item of settings.instances) {
      const id = item?.id ?? item?.name
      if (typeof id === 'string' && id) instances.add(oneBotModule + '@' + id)
    }
  }
  const rename = (key: string) =>
    key.split('@')[0] === legacyOneBot ? oneBotModule + key.slice(legacyOneBot.length) : key
  for (const field of ['adapterRanges', 'adapterChat']) {
    const ranges = config[field]
    if (!isObj(ranges)) continue
    const moved = { ...ranges }
    for (const key of Object.keys(ranges)) {
      const target = rename(key)
      if (target === key) continue
      if (Object.hasOwn(ranges, target) && !isDeepStrictEqual(ranges[target], ranges[key]))
        throw Error(field === 'adapterRanges'
          ? `新旧 OneBot 实例 ${target} 的收信范围冲突，请核对私聊和频道设置`
          : `新旧 OneBot 实例 ${target} 的对话设置冲突，请核对模型和人格`)
      moved[target] = ranges[key]
      delete moved[key]
    }
    config[field] = moved
  }
  if (Array.isArray(state.instanceBotIds))
    state.instanceBotIds = state.instanceBotIds
      .filter((key): key is string => typeof key === 'string')
      .map(rename)
  if (useLegacyIdentity)
    state.legacyOneBotInstances = [...instances]
  modules[oneBotModule] = state
  if (settings !== undefined) ext[oneBotModule] = settings
  delete modules[legacyOneBot]
  delete ext[legacyOneBot]
  config.modules = modules
  config.ext = ext
  return true
}
