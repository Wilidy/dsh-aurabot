import { emitAdapterMessage } from '../../../../src/core/message/satori/event.ts'
import { setTimeout as delay } from 'node:timers/promises'
import { createHash, randomUUID } from 'node:crypto'
import { Schema } from '../../../../src/core/config/shape/schema.ts'
import { h } from '../../../../src/core/message/element/element.ts'
import { YunhuBot, defaultMediaProxy, nativeClient, yunhuElements } from './bot.ts'
import { fallback, mediaBlob, subscribe } from '../../messaging.ts'
import type { PluginContext } from '../../../../src/types/plugin/ctx.ts'

export const name = 'adapter-yunhu'
export const usage =
  '填写云湖机器人 Token，选择 WebSocket 或 Webhook 接收消息。使用 Webhook 时，为每个账号设置独立的回调路径。'
export const kind = 'adapter'
export const reusable = true
export const reloadOnConfig = true
export const config = Schema.object({
  token: Schema.string().required().role('secret'),
  type: Schema.union(['websocket', 'webhook']).default('websocket'),
  path: Schema.string().default('/yunhu').description('Webhook 接收路径，每个账号分别设置'),
  webhookKey: Schema.string().role('secret').description('Webhook 模式在回调地址附上 ?key=此密钥'),
  serverPath: Schema.string().default('wss://ws.jwzhd.com/subscribe'),
  endpoint: Schema.string().default('https://chat-go.jwzhd.com/open-apis/v1'),
  mixedMediaFormat: Schema.union(['html-webproxy', 'html', 'markdown'])
    .default('html-webproxy')
    .description('图文混合消息格式'),
  HTML_max_width: Schema.number()
    .min(0)
    .max(100)
    .default(30)
    .description('HTML 图片最大宽度（百分比）'),
  enableStream: Schema.boolean().default(false).description('流式发送文本'),
  streamDuration: Schema.number().min(1).max(10).default(2).description('流式发送时长（秒）'),
  maxRetries: Schema.natural()
    .min(1)
    .max(10)
    .default(3)
    .description('读取机器人资料的最大尝试次数'),
  endpointweb: Schema.string()
    .default('https://chat-web-go.jwzhd.com/v1')
    .description('云湖 Web API 地址'),
  resourceEndpoint: Schema.string().default('https://chat-img.jwznb.com/'),
  resourceVideoEndpoint: Schema.string().default('https://chat-video1.jwznb.com/'),
  resourceAudioEndpoint: Schema.string().default('https://chat-audio1.jwznb.com/'),
  resourceFileEndpoint: Schema.string().default('https://chat-file.jwznb.com/'),
  externalMediaProxyBaseUrl: Schema.string()
    .default(defaultMediaProxy)
    .description('A2UI 音频资源代理'),
  audioBackgroundColor: Schema.string()
    .role('color')
    .default('#800080')
    .description('原生音频转视频上传时的背景色'),
  uploadTimeout: Schema.number().default(120),
})
export async function apply(ctx: PluginContext, cfg) {
  if (!cfg.token) return
  cfg = { ...cfg, externalMediaProxyBaseUrl: cfg.externalMediaProxyBaseUrl ?? defaultMediaProxy }
  const controller = new AbortController()
  ctx.on('dispose', () => controller.abort())
  let signal = controller.signal
  const deadline = () => AbortSignal.any([signal, AbortSignal.timeout(cfg.uploadTimeout * 1000)])
  async function api(path: string, body?: any) {
    const url = new URL(cfg.endpoint.replace(/\/$/, '') + '/' + path)
    url.searchParams.set('token', cfg.token)
    const form = body instanceof FormData
    const res = await fetch(url, {
      method: body ? 'POST' : 'GET',
      headers: body && !form ? { 'content-type': 'application/json' } : {},
      body: form ? body : JSON.stringify(body),
      redirect: 'error',
      signal: deadline(),
    })
    const data = (await res.json()) as { code: number; data: any }
    if (!res.ok || data.code !== 1) throw Error('云湖 API ' + path + ' 失败 (' + data.code + ')')
    return data.data
  }
  await ctx.adapter(
    {
      name,
      platform: 'yunhu',
      async connect(_, runtime) {
        signal = runtime.signal
          ? AbortSignal.any([controller.signal, runtime.signal])
          : controller.signal
        let self
        for (let attempt = 1; ; attempt++) {
          try {
            self = await api('bot/info')
            break
          } catch (error) {
            if (!(error instanceof TypeError) || attempt >= (cfg.maxRetries || 3)) throw error
            await delay(500 * attempt, undefined, { signal })
          }
        }
        if (!self?.botId) throw Error('云湖未返回机器人 ID')
        const bot = new YunhuBot(
          'yunhu',
          ctx.instanceId,
          String(self.botId),
          self.nickname,
          ['text', 'at', 'image', 'voice', 'file', 'video', 'button', 'quote'],
          async (id, direct, elements, options) => {
            direct ||= id.startsWith('private:')
            const recvId = id.replace(direct ? /^private:/ : /^group:/, '')
            let parentId = options?.replyTo
            let last
            async function send(contentType: string, content: object) {
              last = await api('bot/send', {
                recvId,
                recvType: direct ? 'user' : 'group',
                contentType,
                content,
                ...(parentId && { parentId }),
              })
              parentId = undefined
            }
            const mixed =
              elements.some((e) => e.type === 'image' || e.type === 'img') &&
              elements.some((e) => e.type === 'text') &&
              elements.every((e) => ['text', 'img', 'image'].includes(e.type))
            const markdown = cfg.mixedMediaFormat === 'markdown'
            const escapeHtml = (value: string) =>
              value
                .replaceAll('&', '&amp;')
                .replaceAll('"', '&quot;')
                .replaceAll('<', '&lt;')
                .replaceAll('>', '&gt;')
            let text = ''
            async function flush() {
              if (!text) return
              if (mixed) await send(markdown ? 'markdown' : 'html', { text })
              else if (!cfg.enableStream) await send('text', { text })
              else {
                const result = await client.native.sendStreamMessage({
                  recvId,
                  recvType: direct ? 'user' : 'group',
                  contentType: 'text',
                  content: { text },
                  parentId,
                })
                if (result.code !== 1) throw Error('云湖流式发送失败')
                last = result.data
                parentId = undefined
              }
              text = ''
            }
            for (const e of elements) {
              if (Object.hasOwn(bot.replyElements, e.type)) {
                await flush()
                const body = fallback(e)
                if (e.type === 'yunhu:a2ui') {
                  for (const line of body.trim().split(/\r?\n/)) {
                    const frame = JSON.parse(line)
                    if (!frame || typeof frame !== 'object' || Array.isArray(frame))
                      throw Error('云湖 A2UI 需要逐行 JSON 对象')
                  }
                }
                await send(e.type.slice(6), { text: body })
                continue
              }
              if (e.type === 'button') {
                const actions = { action: 3, link: 1, input: 2 }
                const kind = String(e.attrs.type)
                if (!Object.hasOwn(actions, kind)) throw Error('未知的云湖按钮类型')
                const label = e.children?.map(fallback).join('') || String(e.attrs.text || '确认')
                const button = {
                  text: label,
                  actionType: actions[kind],
                  ...(kind === 'link' ? { url: e.attrs.href } : { value: e.attrs.text || label }),
                }
                await send('text', { text: text || label, buttons: [[button]] })
                text = ''
                continue
              }
              if (e.type === 'quote') {
                parentId = String(e.attrs.id)
                continue
              }
              if (e.type === 'at') {
                await flush()
                const at = String(e.attrs.id || 'all')
                await send('text', { text: '@' + (e.attrs.name || at), at: [at] })
                continue
              }
              if (e.type === 'file' || e.type === 'video') {
                await flush()
                const file = await client
                  .uploader(e.type)
                  .uploadGetKey(e.attrs.url || e.attrs.src || e.attrs.file, e.attrs.name)
                await send(e.type, {
                  [e.type + 'Key']: file.key,
                  ...(e.type === 'file' && { fileName: file.fileName }),
                })
                continue
              }
              const image = e.type === 'image' || e.type === 'img'
              if (image && e.attrs.yunhuImageKey && (!mixed || !e.attrs.url)) {
                await flush()
                await send('image', { imageKey: e.attrs.yunhuImageKey })
                continue
              }
              if (!image && !['audio', 'voice'].includes(e.type)) {
                text +=
                  mixed && !markdown
                    ? escapeHtml(fallback(e)).replaceAll('\n', '<br>')
                    : fallback(e)
                continue
              }
              const src = String(e.attrs.url || e.attrs.src || e.attrs.file || '')
              if (!src) {
                text +=
                  mixed && !markdown
                    ? escapeHtml(fallback(e)).replaceAll('\n', '<br>')
                    : fallback(e)
                continue
              }
              if (!mixed) await flush()
              let media = src
              if (image || !/^https?:\/\//i.test(src)) {
                const blob = await mediaBlob(src, deadline(), image ? 'image' : 'audio')
                const ext =
                  { 'audio/mpeg': 'mp3', 'audio/mp4': 'm4a', 'image/jpeg': 'jpg' }[blob.type] ||
                  blob.type.split('/')[1]?.replace(/[^a-z0-9]/gi, '') ||
                  'bin'
                const form = new FormData()
                form.append(image ? 'image' : 'file', blob, 'media.' + ext)
                const uploaded = await api(image ? 'image/upload' : 'file/upload', form)
                if (image && !mixed) {
                  await send('image', { imageKey: uploaded.imageKey })
                  continue
                }
                const hash = createHash('md5')
                  .update(Buffer.from(await blob.arrayBuffer()))
                  .digest('hex')
                const proxy = new URL(cfg.externalMediaProxyBaseUrl)
                const original = new URL(
                  hash + '.' + ext,
                  image ? cfg.resourceEndpoint : cfg.resourceFileEndpoint,
                ).href
                proxy.searchParams.set('url', original)
                media = proxy.href
                if (image) {
                  const src = cfg.mixedMediaFormat === 'html' ? original : proxy.href
                  const tag =
                    '<img src="' +
                    escapeHtml(src) +
                    '" style="max-width:' +
                    cfg.HTML_max_width +
                    '%">'
                  text += markdown
                    ? '![](' + src.replaceAll(')', '%29') + ')'
                    : cfg.mixedMediaFormat === 'html'
                      ? tag
                      : '<a href="' + escapeHtml(src) + '">' + tag + '</a>'
                  continue
                }
              }
              const surfaceId = randomUUID()
              const frames = [
                {
                  createSurface: {
                    surfaceId,
                    catalogId: 'https://a2ui.org/specification/v0_9/basic_catalog.json',
                    sendDataModel: true,
                  },
                },
                {
                  updateComponents: {
                    surfaceId,
                    components: [
                      { id: 'root', component: 'Column', children: ['player'] },
                      { id: 'player', component: 'AudioPlayer', url: media, description: '语音' },
                    ],
                  },
                },
              ]
              await send('a2ui', {
                text: frames
                  .map(
                    (f) =>
                      '\x60\x60\x60json\n' +
                      JSON.stringify({ version: 'v0.9', ...f }) +
                      '\n\x60\x60\x60',
                  )
                  .join('\n\n'),
              })
            }
            await flush()
            return { id: last?.messageInfo?.msgId }
          },
        )
        const client = nativeClient(bot, cfg, deadline, runtime)
        bot.native = client.native
        function dispatch(event) {
          const type = event.header?.eventType
          if (!['message.receive.normal', 'message.receive.instruction'].includes(type)) {
            const kinds = {
              'bot.followed': 'friend-added',
              'bot.unfollowed': 'friend-deleted',
              'group.join': 'guild-member-added',
              'group.leave': 'guild-member-removed',
              'bot.shortcut.menu': 'interaction/button',
              'button.report.inline': 'interaction/button',
            }
            const data = event.event
            if (kinds[type] && data) {
              const channel = String(
                data.chatId || data.groupId || data.userId || data.senderId || '',
              )
              runtime.emitEvent?.(kinds[type], {
                user: {
                  id: String(data.userId || data.senderId || ''),
                  name: data.nickname,
                  avatar: data.avatarUrl,
                },
                channel: { id: channel },
                ...(data.chatType === 'group' && { guild: { id: channel } }),
                ...(kinds[type] === 'interaction/button' && {
                  button: { id: String(data.buttonId ?? data.menuId) },
                }),
                ...(data.msgId && { message: { id: String(data.msgId) } }),
                raw: data,
              })
            }
            return
          }
          const { sender, message, chat } = event.event || {}
          if (!message?.content || !sender?.senderId || String(sender.senderId) === bot.selfId)
            return
          const direct = message.chatType === 'bot'
          if (!direct && !chat?.chatId) return
          const channelId = String(direct ? sender.senderId : chat.chatId)
          const notice = {
            raw: event.event,
            user: { id: String(sender.senderId), name: sender.senderNickname },
            channel: { id: channelId },
            guild: direct ? undefined : { id: channelId },
            message: { id: String(message.msgId) },
          }
          if (message.contentType === 'tip' && message.content.text?.includes('添加为群管理员')) {
            runtime.emitEvent?.('guild-role-updated', notice)
            return
          }
          const elements = yunhuElements(message, client.proxy)
          if (message.commandName) {
            const name = '/' + message.commandName
            if (!elements[0]?.attrs.content?.startsWith(name)) elements.unshift(h.text(name + ' '))
            runtime.emitEvent?.('interaction/command', {
              ...notice,
              command: { name: message.commandName, form: message.content.formJson },
            })
          }
          if (message.parentId) elements.unshift(h.quote(message.parentId))
          if (!elements.length) return
          emitAdapterMessage(runtime, {
            type: direct ? 'private' : 'group',
            channelId: String(direct ? sender.senderId : chat.chatId),
            userId: String(sender.senderId),
            userName: sender.senderNickname,
            messageId: message.msgId,
            timestamp: message.sendTime,
            raw: event,
            elements,
          })
        }
        if (cfg.type === 'webhook') {
          if (!cfg.webhookKey || !cfg.path?.startsWith('/'))
            throw Error('请填写 Webhook 路径和回调密钥')
          const remove = ctx.server.post(
            cfg.path,
            async (req, res) => {
              if (ctx.server.query(req).key !== cfg.webhookKey)
                return ctx.server.send(res, 403, { code: 403 })
              dispatch(await ctx.server.body(req))
              return { code: 0, message: 'success' }
            },
            { access: null },
          )
          signal.addEventListener('abort', remove, { once: true })
        } else {
          await subscribe(
            signal,
            bot,
            () => {
              const url = new URL(cfg.serverPath)
              url.searchParams.set('token', cfg.token)
              return url.href
            },
            (_, ready) => ready(),
            (raw) =>
              dispatch(JSON.parse(typeof raw === 'string' ? raw : Buffer.from(raw).toString())),
            reason => runtime.statusChanged?.(reason),
          )
        }
        return bot
      },
      async disconnect() {
        controller.abort()
      },
    },
    cfg,
  )
}
