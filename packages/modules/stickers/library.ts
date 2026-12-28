import { existsSync, renameSync } from 'node:fs'
import { createHash } from 'node:crypto'
import type { BotLike } from '../../../src/types/adapter/bot.ts'
import type { PluginContext } from '../../../src/types/plugin/ctx.ts'
import { stickerService, type StickerSource } from '../../../src/core/message/media/sticker.ts'
import type { GifGridResult } from '../gif-to-grid/engine.ts'
import { createStickerStore } from './store.ts'

export type StickerStore = ReturnType<typeof createStickerStore>
type Entry = { store: StickerStore; bot: BotLike; self: string }

export const libraryDir = (platform: string, botId: string, selfId?: string) =>
  createHash('sha256')
    .update(JSON.stringify(selfId ? [platform, botId, selfId] : [platform, botId]))
    .digest('hex')

export function stickerLibraries(ctx: PluginContext) {
  const entries = new Map<string, Entry>()
  function source(bot: BotLike) {
    if (!live(bot, bot.selfId)) return
    const account = ctx
      .get<{ capture(): StickerSource | undefined }>(stickerService(bot.platform, bot.id))
      ?.capture()
    if (!account || account.selfId !== bot.selfId || !account.active()) return
    return account
  }
  const live = (bot: BotLike, self: string) =>
    ctx.scope.isActive &&
    bot.status === 'online' &&
    bot.selfId === self &&
    ctx.bots.get(bot.id, bot.platform) === bot

  function drop(key: string) {
    entries.get(key)?.store.dispose()
    entries.delete(key)
  }

  function of(bot: BotLike): StickerStore {
    if (!ctx.scope.isActive) throw Error('表情库已卸载')
    const self = String(bot.selfId || '')
    const key = JSON.stringify([bot.platform, bot.id])
    const known = entries.get(key)
    if (known && known.bot === bot && known.self === self) return known.store
    drop(key)
    const directory = ctx.dataDir('accounts', libraryDir(bot.platform, bot.id))
    if (self && !existsSync(directory)) {
      const old = ctx.dataDir('accounts', libraryDir(bot.platform, bot.id, self))
      if (existsSync(old)) renameSync(old, directory)
    }
    const store = createStickerStore({
      dsh: ctx.harness,
      generate: ctx.ask,
      grid: (buf) => {
        const service = ctx.get<{ convertBuffer(data: Buffer): Promise<GifGridResult> }>('gif-to-grid')
        if (!service) throw Error('请启用图片预处理功能后重新整理动图')
        return service.convertBuffer(buf)
      },
      getConfig: () => ctx.root.config,
      log: ctx.logger,
      directory,
      source: () => (live(bot, self) ? source(bot) : undefined),
    })
    entries.set(key, { store, bot, self })
    return store
  }

  function pick(botId?: unknown, platform?: unknown, selfId?: unknown): BotLike | undefined {
    if (botId == null && platform == null && selfId == null) {
      const accounts = ctx.bots.list().filter((bot) => bot.selfId)
      return accounts.length === 1 ? accounts[0] : undefined
    }
    if (typeof botId !== 'string' || typeof platform !== 'string' || !botId || !platform)
      return undefined
    const bot = ctx.bots.get(botId, platform)
    return bot?.selfId && (selfId === undefined || bot.selfId === selfId) ? bot : undefined
  }

  function startImport(bot: Pick<BotLike, 'id' | 'platform' | 'selfId'>) {
    const account = pick(bot.id, bot.platform, bot.selfId)
    if (!account || !source(account)?.list)
      return { ok: false, message: '账号已变化或当前平台未提供收藏同步' }
    const store = of(account)
    void store.importFavorites({ deferLabel: true })
    return { ok: true, ...store.importStatus() }
  }

  ctx.on('bot/offline', (bot: BotLike) => {
    for (const [key, entry] of entries) {
      if (entry.bot.platform === bot.platform && entry.bot.id === bot.id && !live(entry.bot, entry.self)) drop(key)
    }
  })
  ctx.on('dispose', () => {
    for (const key of [...entries.keys()]) drop(key)
  })
  // 引导期间可能还没有登录的机器人。只写目标实例的本地库，不上传到 QQ。
  function legacyWriter(botId: string) {
    const store = createStickerStore({
      dsh: ctx.harness, getConfig: () => ctx.root.config, log: ctx.logger,
      directory: ctx.dataDir('accounts', libraryDir('qq', botId)),
    })
    return {
      save: (data: Buffer, name: string, tags: string[]) => {
        if (!ctx.scope.isActive) throw Error('图库插件已停用')
        return store.addFromBuffer(data, { name, tags, from: 'manual', upload: false, deferLabel: true })
      },
      close: store.dispose,
    }
  }
  return { of, pick, source, live, startImport, legacyWriter, stores: () => [...entries.values()].map((entry) => entry.store) }
}
