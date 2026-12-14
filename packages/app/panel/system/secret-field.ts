import { allSecrets, getAt } from '../../../../src/core/config/state/secrets.ts'
import { cloudProviders } from '../../../../src/core/config/state/key-pool.ts'
import type { PluginFields } from '../../../../src/core/config/plugin-settings.ts'

export function panelSecret(cfg, schemas: PluginFields, ref) {
  if (typeof ref?.path === 'string') {
    const path = allSecrets().find((keys) => keys.join('.') === ref.path && keys[0] !== 'bridge')
    if (path) return getAt(cfg, path) ?? ''
  }
  if (typeof ref?.row === 'string' && ref.row) {
    const rows =
      ref.kind === 'image'
        ? cfg.imageGen?.fallbacks
        : ref.kind === 'voice' && cloudProviders.includes(ref.provider)
          ? cfg.voice?.keyPools?.[ref.provider]?.accounts
          : []
    const row = rows?.find((item) => item.id === ref.row)
    if (row) return row.apiKey ?? ''
  }
  if (
    schemas?.get(ref?.module)?.some((field) => field.key === ref.key && field.type === 'password')
  ) {
    const base = cfg.ext?.[ref.module]
    const settings =
      ref.botScope !== undefined
        ? cfg.botOverrides?.[ref.module]?.[ref.botScope]?.config
        : ref.instance
          ? base?.instances?.find((item) => (item.id ?? item.name) === ref.instance)?.config
          : base
    if (settings && Object.hasOwn(settings, ref.key)) return settings[ref.key]
  }
  throw Error('未找到可查看的密码配置项')
}
