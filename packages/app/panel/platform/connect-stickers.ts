import { groupState } from '../../../../src/core/module/kernel/groups.ts'
import { canvasTree } from '../../../../src/core/config/state/files.ts'
import { fail, record, type Options } from './connect-account.ts'

export function registerStickerImport({
  http, adapterRegistry, mods, readTree = canvasTree, getConfig, setConfig,
}: Pick<Options, 'http' | 'adapterRegistry' | 'mods' | 'readTree' | 'getConfig' | 'setConfig'>) {
  http.route('/panel/connect/import-favorites', async req => {
    if (req.method !== 'POST') return fail('请使用 POST')
    const { platform, botId, selfId, instance } = record(await http.readBody(req))
    if (platform !== 'qq' || typeof instance !== 'string' || instance.split('@')[0] !== 'adapter-onebot' ||
        typeof botId !== 'string' || !botId || typeof selfId !== 'string' || !selfId)
      return fail('请选择已连接的 OneBot 账号')
    const online = () => getConfig().enabled && adapterRegistry.connections().some(row =>
      row.instance === instance && row.id === botId && row.platform === platform &&
      row.selfId === selfId && row.status === 'online')
    if (!online()) return fail('机器人已离线或切换账号，请重新核对')

    try {
      const tree = readTree()
      const { placement, blocked } = groupState(tree)
      const path = placement.get(instance)?.ancestors ?? []
      const existing = placement.get('stickers')
      if (blocked.has('stickers') || existing?.ancestors.some((id, i) => path[i] !== id))
        return fail('请先确认表情包插件所在的分组已启用，且对当前机器人生效')
      if (getConfig().modules.stickers?.removed) {
        const restored = await mods.setBuiltinInstalled('stickers', true, false)
        if (!restored.ok) return fail(restored.message)
      } else if (!existing && getConfig().canvasInitialized) {
        await mods.addGroupInstance('stickers', tree.rootId, tree.revision)
      }
      const cfg = getConfig()
      const state = cfg.modules.stickers
      if (!state?.enabled || state.baseEnabled === false || !cfg.stickers.enabled) {
        setConfig({
          ...cfg,
          stickers: { ...cfg.stickers, enabled: true },
          modules: { ...cfg.modules, stickers: {
            ...state, enabled: true, ...(state?.baseEnabled === false && { baseEnabled: true }),
          } },
        })
      }
      if (!mods.running('stickers')) await mods.syncSelected(['stickers'])
      if (!online()) return fail('机器人已离线或切换账号，请重新核对')
      const plugin = mods.use('stickers', instance)
      if (!plugin?.startImport) return fail('表情包插件未能启动，请检查插件状态和分组')
      return plugin.startImport({ platform, id: botId, selfId })
    } catch (error) {
      return fail(error.message || '启动表情包导入失败')
    }
  })
}
