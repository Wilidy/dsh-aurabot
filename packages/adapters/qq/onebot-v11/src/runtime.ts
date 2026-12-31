import { adapterSetupHint } from '../../../../../src/core/bot/adapter/setup-error.ts'
import { emitAdapterMessage } from '../../../../../src/core/message/satori/event.ts'
import type { PluginContext } from '../../../../../src/types/plugin/ctx.ts'
import { gatewayAddress } from './endpoint.ts'
import { oneBotAccountId } from '../../../../../src/core/config/state/onebot.ts'
import type { AdapterSpec } from '../../../../../src/types/adapter/adapter.ts'
import { faceService, stickerService } from '../../../../../src/core/message/media/sticker.ts'
import { Schema } from '../../../../../src/core/config/shape/schema.ts'
import { createOneBotConnection } from './connection.ts'
import { createFaces } from './face/index.ts'
import { stickerSource } from './stickers.ts'
import { createForwardExpansion } from './message/project.ts'
import { recordFile, voiceSource } from './voice.ts'
import { chatNotice, oneBotNotice } from './notices.ts'
import { inboundOf, isMessageEvent } from './inbound.ts'
import type { OneBotBot } from './bot.ts'
import { createWarmup } from './warmup.ts'
import { registerOneBotPanel } from './panel.ts'
import { heartbeatSetting } from '../../../heartbeat.ts'

export interface OneBotRuntimeConfig {
  connectionMode?: 'external' | 'notrainmeow'
  heartbeatSeconds?: number
  expandForwards?: boolean
  imageTransport?: 'auto' | 'path' | 'upload'
  wsUrl?: string
  httpEnabled?: boolean
  httpUrl?: string
  wsToken?: string
  httpToken?: string
  selfId: string
}

export function createOneBotSchema(opts?: { wsDefault?: string; selfIdHint?: string }) {
  return Schema.object({
    connectionMode: Schema.union([
      Schema.const('external').title('外置 OneBot'),
      Schema.const('notrainmeow').title('内置 NotRainMeow'),
    ]).default('external').title('接入方式'),
    selfId: Schema.string()
      .title('机器人 QQ 号')
      .description(opts?.selfIdHint || '填写后会核对网关当前登录的账号。'),
    wsUrl: Schema.string()
      .default(opts?.wsDefault ?? 'ws://127.0.0.1:3001')
      .title('正向 WebSocket 地址')
      .description('Docker 分容器部署时，可将 ws://onebot:3001 中的服务名和端口替换为实际值。'),
    wsToken: Schema.string().role('secret').description('WebSocket 访问令牌'),
    heartbeatSeconds: heartbeatSetting('每隔 1～30 秒检查网关状态，定期复核登录账号。连续两次探测失败会重连，收到离线通知或发现账号不符时立即断开并重新核对。'),
    httpEnabled: Schema.boolean().default(false).description('使用 HTTP 接口'),
    httpUrl: Schema.string()
      .default('http://127.0.0.1:3000')
      .visibleWhen('httpEnabled')
      .title('HTTP 接口地址')
      .description('使用 HTTP 接口时，请填写以 http:// 或 https:// 开头的地址。'),
    httpToken: Schema.string()
      .visibleWhen('httpEnabled')
      .role('secret')
      .description('HTTP 访问令牌'),
    expandForwards: Schema.boolean().default(true).description('展开接收到的合并转发'),
    imageTransport: Schema.union([
      Schema.const('auto').title('自动'),
      Schema.const('path').title('优先发送路径'),
      Schema.const('upload').title('直接上传'),
    ])
      .default('auto')
      .title('本机图片投递方式')
      .description('自动模式下，远程网关直接上传图片，本机网关沿用文件设置。跨容器且未共享目录时可选直接上传。'),
  })
}

export interface OneBotApplyOptions {
  adapterName: string
  mode: 'external' | 'notrainmeow'
  probeOffline?: (signal: AbortSignal) => Promise<string | undefined>
  onAcquire?: (ctx: PluginContext) => void
  onRelease?: (ctx: PluginContext) => void
  prepare?: (
    ctx: PluginContext,
    config: OneBotRuntimeConfig,
    signal?: AbortSignal,
  ) => Promise<{ wsUrl: string; wsToken: string; daemonUrl?: string }>
}

export function applyOneBotAdapter(
  ctx: PluginContext,
  config: OneBotRuntimeConfig,
  options: OneBotApplyOptions,
) {
  let connection: ReturnType<typeof createOneBotConnection> | undefined
  let daemonUrl = ''
  let loginHint = ''
  let released = false
  const release = () => {
    if (released) return
    released = true
    options.onRelease?.(ctx)
  }
  options.onAcquire?.(ctx)
  const normalizedConfig: Required<
    Pick<OneBotRuntimeConfig, 'wsUrl' | 'wsToken' | 'httpUrl' | 'httpToken' | 'selfId'>
  > &
    OneBotRuntimeConfig = {
    ...config,
    wsUrl: config.wsUrl?.trim() || '',
    wsToken: config.wsToken || '',
    httpUrl: config.httpEnabled ? config.httpUrl?.trim() || '' : '',
    httpToken: config.httpEnabled ? config.httpToken || '' : '',
  }
  let activeConfig = normalizedConfig
  const botId = oneBotAccountId(
    ctx.instanceId,
    ctx.root.config.modules?.[options.adapterName]?.legacyOneBotInstances,
  )
  const warmup = createWarmup(
    () => activeConfig.wsUrl,
    ctx.logger,
    (probe) => ctx.setInterval(probe, 2000, 'OneBot 本机网关预热探测'),
  )
  registerOneBotPanel(
    ctx,
    () => activeConfig,
    () => connection,
    warmup,
    () => ({
      mode: options.mode,
      webuiUrl: daemonUrl,
      loginHint,
    }),
  )
  if (options.mode === 'external' && !normalizedConfig.wsUrl) {
    release()
    return
  }
  const spec: AdapterSpec = {
    platform: 'qq',
    events: [
      'message-created',
      'message-deleted',
      'poke',
      'guild-added',
      'guild-removed',
      'guild-member-added',
      'guild-member-removed',
      'guild-member-updated',
      'guild-request',
      'guild-member-request',
      'friend-request',
      'friend-added',
      'like',
    ],
    name: options.adapterName,
    async connect(_, runtime) {
      let sn = 0
      let generation = 0
      loginHint = ''
      if (options.prepare) {
        runtime.statusChanged?.('正在启动内置协议端并检查本机 QQ 登录状态')
        const prepared = await options.prepare(ctx, normalizedConfig, runtime.signal).catch(error => {
          loginHint = adapterSetupHint(error)
          throw error
        })
        daemonUrl = prepared.daemonUrl || ''
        activeConfig = {
          ...normalizedConfig,
          wsUrl: prepared.wsUrl,
          wsToken: prepared.wsToken,
        }
      } else {
        daemonUrl = ''
        activeConfig = normalizedConfig
      }
      const ready = Promise.withResolvers<OneBotBot>()
      const conn = createOneBotConnection({
        id: botId,
        heartbeatSeconds: activeConfig.heartbeatSeconds,
        expandForwards: activeConfig.expandForwards,
        imageByPath:
          activeConfig.imageTransport === 'upload'
            ? false
            : activeConfig.imageTransport === 'path' ||
              (ctx.root.config.files?.imageByPath !== false &&
                gatewayAddress(activeConfig.httpUrl || activeConfig.wsUrl)?.local === true),
        recordFile: (source, release) => recordFile(ctx, source, options.mode, release),
        endpoint: () => activeConfig,
        expectedAccount: () => activeConfig.selfId || undefined,
        enabled: () => true,
        log: ctx.logger,
        onOnline(bot) {
          generation++
          loginHint = ''
          runtime.statusChanged?.()
          ready.resolve(bot)
        },
        onOffline: (_, reason) => runtime.statusChanged?.(reason),
        onReady: async () => ctx.emit('onebot/ready', ctx.instanceId),
        onState(state, detail) {
          const attempt = ++generation
          if (state === 'disconnected') {
            const fallback = detail || 'QQ 网关连接中断，正在自动重试'
            runtime.statusChanged?.(loginHint || fallback)
            if (options.probeOffline && runtime.signal && !runtime.signal.aborted) {
              void options.probeOffline(runtime.signal).catch(() => '').then(hint => {
                if (attempt !== generation || runtime.signal?.aborted || conn.verified || loginHint === (hint || '')) return
                loginHint = hint || ''
                runtime.statusChanged?.(loginHint || fallback)
              })
            }
          }
          if (state === 'connected') runtime.statusChanged?.(loginHint || '已连接 QQ 网关，正在核对登录账号')
          warmup.state(state, detail)
          ctx.emit('onebot/connection', ctx.instanceId, state, detail)
          if (state === 'stopped')
            ready.reject(new Error(conn.wrongAccount ? '网关登录账号不匹配' : 'OneBot 连接已停止'))
        },
        onEvent(event) {
          if (isMessageEvent(event)) {
            const message = inboundOf(event)
            if (message.elements.some(e => e.type !== 'text' || String(e.attrs.content ?? '').trim()))
              emitAdapterMessage(runtime, { ...message, sn: ++sn })
          }
          else {
            const raw = event as {
              post_type?: string
              notice_type?: string
              tag?: string
              message?: string
            }
            if (raw.post_type === 'notice' && raw.notice_type === 'bot_offline')
              ctx.logger.warn(
                `QQ 账号离线${raw.tag ? '（' + String(raw.tag).slice(0, 100) + '）' : ''}${raw.message ? '：' + String(raw.message).slice(0, 300) : ''}`,
              )
            const notice = oneBotNotice(event, ++sn)
            if (notice) runtime.emitEvent?.(notice.type, notice)
            const chat = chatNotice(event)
            if (chat)
              runtime.emitEvent?.(
                'chat-notice',
                chat.action === 'poke'
                  ? {
                      ...chat,
                      resourceEvent: {
                        name: 'poke',
                        data: {
                          ...chat,
                          user: { id: chat.userId },
                          channel: {
                            id: chat.channelId,
                            type: chat.type === 'private' ? 1 : 0,
                          },
                        },
                      },
                    }
                  : chat,
              )
            runtime.emitEvent?.('onebot', event)
          }
        },
      })
      connection = conn
      const expand = conn.bot.expandForwards
      if (normalizedConfig.expandForwards !== false)
        ctx.on('before-parse', async (draft) => {
          if (
            draft.platform !== 'qq' ||
            draft.botId !== botId ||
            !ctx.root.config.enabled ||
            ctx.root.config.debug ||
            !ctx.chat.canReadMedia(ctx.bots.get(botId, 'qq'), draft)
          )
            return
          draft.elements = await expand(draft.elements, draft.messageId)
        })
      ctx.provide(stickerService('qq', botId), stickerSource(conn))
      ctx.provide(faceService('qq', botId), createFaces({ bot: () => conn.bot, log: ctx.logger }))
      ctx.provide('forward-source/' + JSON.stringify(['qq', botId]), {
        async read(id: string, messageId: string) {
          const [forward] = await createForwardExpansion(conn.bot, true)(
            [{ type: 'forward', attrs: { id }, children: [] }],
            messageId,
          )
          return forward?.children?.[0]?.children?.find((el) => el.type === 'text')?.attrs.content
        },
      })
      ctx.provide('voice-source/' + JSON.stringify(['qq', botId]), {
        open: voiceSource(conn.bot, options.mode),
      })
      const cancel = () => {
        conn.client.stop()
        ready.reject(new Error('OneBot 连接已停止'))
      }
      runtime.signal?.throwIfAborted()
      runtime.signal?.addEventListener('abort', cancel, { once: true })
      try {
        conn.client.start()
        return await ready.promise
      } catch (error) {
        cancel()
        throw error
      } finally {
        runtime.signal?.removeEventListener('abort', cancel)
      }
    },
    async disconnect() {
      connection?.client.stop()
      release()
    },
  }
  const ready = ctx.adapter(spec, normalizedConfig).catch((error) => {
    if (error?.name !== 'AbortError') ctx.logger.warn('OneBot 连接结束', error.message)
  })
  ctx.on('dispose', () => {
    connection?.client.stop()
    release()
  })
  return { ready }
}
