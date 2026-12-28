import type { StickerSource } from '../../../../../src/core/message/media/sticker.ts'
import { elementBytes } from '../../../../../src/core/net/index.ts'
import type { createOneBotConnection } from './connection.ts'

export function stickerSource(connection: ReturnType<typeof createOneBotConnection>) {
  return {
    capture(): StickerSource | undefined {
      if (!connection.verified) return
      const bot = connection.bot
      const identity = connection.login
      const selfId = bot.selfId
      const active = () =>
        connection.verified &&
        connection.login === identity &&
        bot.status === 'online' &&
        bot.selfId === selfId
      async function call(action: string, params: Record<string, unknown>) {
        if (!active()) throw Error('表情来源账号已下线')
        const result = await connection.client.call(action, params, {
          retries: 0,
          timeoutMs: 30000,
        })
        if (!active()) throw Error('表情来源账号已改变')
        return result as Record<string, any>
      }
      return {
        selfId,
        active,
        read: (el, maxBytes, options) =>
          elementBytes(
            {
              attrs: {
                url: String(el.attrs.url || el.attrs.src || '').replace(
                  /^data:image\/[\w.+-]+;base64,/i,
                  'base64://',
                ),
                file: String(el.attrs.file || el.attrs.url || el.attrs.src || ''),
                fileId: String(el.attrs.fileId || el.attrs.file_id || ''),
              },
            },
            { internal: (action, params) => call(action, params ?? {}) as any },
            {
              maxBytes,
              allowLocal: true,
              allowGatewayLocal: true,
              timeoutMs: 15000,
              cache: options?.cache,
            },
          ),
        add: async (path) =>
          String((await call('add_custom_face', { file: path }))?.emoji_id ?? ''),
        rename: async (id, name) => {
          await call('modify_custom_face', { emoji_id: id, desc: name.slice(0, 20) })
        },
        remove: async (id) => {
          const result: unknown = await call('delete_custom_face', { emoji_id: id })
          if (result === false || (result && typeof result === 'object' && (
            ('ok' in result && result.ok === false) || ('success' in result && result.success === false) ||
            ('status' in result && result.status === 'failed')
          ))) throw Error('平台拒绝删除收藏')
        },
        async list(limit) {
          const result = await call('fetch_custom_face', { count: limit })
          return (Array.isArray(result) ? result : (result?.data ?? []))
            .flatMap((x) => {
              const url = typeof x === 'string' ? x : x?.url || x?.file || x?.path
              if (typeof url !== 'string' || !url) return []
              const raw = x?.emoji_id
              const emojiId = typeof raw === 'string' || Number.isSafeInteger(raw) ? String(raw).trim() : ''
              return [emojiId && emojiId !== '0' ? { url, emojiId } : url]
            })
        },
        attributes(item) {
          const old = item.market as
            { emojiId?: string; packageId?: number; key?: string } | undefined
          return old?.emojiId
            ? {
                'qq:emoji': old.emojiId,
                'qq:pack': String(old.packageId || ''),
                'qq:key': old.key || '',
              }
            : {}
        },
      }
    },
  }
}
