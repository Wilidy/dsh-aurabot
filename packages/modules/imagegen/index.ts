import { installImageService } from './service.ts'
import {
  createImageGen,
  drawResultBlocks,
  drawToolMessage,
  imageToolBlock,
  resolveDrawImage,
  isSingleReferenceOnly,
} from './engine.ts'
import { listPaintings, paintingPath, rememberPainting, savePainting } from './paintings.ts'
import { defineTool, str } from '../../../src/tools/index.ts'
import { SIZE_OPTIONS } from './shape.ts'
import { mimeOf } from '../../../src/core/message/media/inspect.ts'
import { drawFormat, gifFrameCount } from './format.ts'
import { permits } from '../../../src/core/config/permissions.ts'
import { registerImageRoutes } from './routes.ts'

function reason(error) {
  if (error?.gifRequestError) return error.message
  if (error?.imageStatus) return `接口返回 HTTP ${error.imageStatus}`
  if (error?.imageNetworkFailure) return error.name === 'TimeoutError' ? '连接超时' : '连接失败'
  const m = String(error?.message || '')
  if (m.includes('不支持参考图')) return '该模型不支持参考图'
  return '生图请求失败'
}

export const name = '生图'
export const usage =
  '绘图默认从二级开放。关闭「只给主人画」后，管理员也可通过聊天单独授权或设置有效期。生成结果会发回发起请求的会话。'

export const version = '2.0.0'

export const description = '生成图片并发送到当前会话'

export const tab = 'imagegen'

export function apply(ctx, config) {
  const hub = ctx.chat
  const local = ctx.get('local-scripts')
  const memory = ctx.lazy('memory')

  const external = ctx.lazy('dsh-image')
  const providers = ctx.get('image-providers')
  const gen = createImageGen({
    providers,
    getConfig: () => ctx.root.config,
    log: ctx.logger,
    local,
    dsh: ctx.harness,
    upstream: Object.assign(
      (prompt, opts) => (external && external.generate ? external.generate(prompt, opts) : null),

      { ready: () => Boolean(external && external.ready && external.ready()) },
    ),
  })
  installImageService(ctx, gen)
  const acceptsImage = (target) =>
    target && ctx.bots.get(target.botId, target.platform)?.supports('image', target.type)

  registerImageRoutes(ctx, providers)

  const canDraw = () => {
    const c = ctx.root.config.imageGen
    if (String(c?.provider).startsWith('plugin:')) return gen.enabled()
    if (c && c.enabled) return true
    try {
      if (local?.active?.('image')) return true
    } catch (error) {}
    try {
      if (external && external.ready && external.ready()) return true
    } catch (error) {}
    return false
  }

  ctx.on?.('prompt', (content, { chat, target }) => {
    if (chat.kind === 'system' || !acceptsImage(target) || !canDraw()) return content
    const recent = (hub.available ? hub.recentMedia(chat.chatId) : []) || []
    const labeled = content.flatMap((block) => {
      if (block.type !== 'image') return [block]
      const item = recent.find(
        (x) =>
          /^-?[1-9]\d*$/.test(x.messageId || '') &&
          block.name === `qqref-${x.messageId}-${x.imageIndex}`,
      )
      return item
        ? [
            {
              type: 'text',
              text: `【聊天图片 msg:${item.messageId}:${item.imageIndex}，发送者 QQ ${item.userId}】`,
            },
            block,
          ]
        : [block]
    })
    return [
      ...labeled,
      {
        type: 'text',
        text: '画当前人格或与用户的合照时，image 选 self，有对方的照片时将对应消息图片放进 images。局部改图必须实际传入原图，提示词只写改动和「其余保持不变」，不用重新描述画面。新画以请求者指定的人物或作品为准，旁人的图片只是聊天背景，不把其中的人物或外形写进新画。对方要照某张图画或修改它时，优先用目标图旁的 msg 编号；没有编号才用明确指向目标的 quote/last。要改的原图不明确或缺失时，请对方引用它，不能省略参考图生成一张新图来代替。',
      },
    ]
  })
  ctx.toolSummary?.('根据描述生成图片或用已有图片改图，并发送到当前会话。')
  ctx.tool(
    ({ chat, sessionId, target, session }) => {
      const permitted = () => {
        const cfg = ctx.root.config
        if (
          cfg.imageGen.ownerOnly &&
          !ctx.turnFromOwner(sessionId) &&
          !(chat.kind === 'group' && hub.turnDirectFromOwner(sessionId))
        ) return false
        const direct = session?.drawingAuthority
        if (direct != null) return permits(cfg, direct, 'drawing', target, session.drawingUserId || session.userId)
        const ranks = session?.participantRanks
        if (ranks?.length) return ranks.every((rank, i) => permits(cfg, rank, 'drawing', target, session.participantIds?.[i] || session.userId))
        if (session?.platformTurn === false && ctx.turnFromOwner(sessionId)) return permits(cfg, 5, 'drawing')
        return session?.authority == null || permits(cfg, session.authority, 'drawing', target, session.userId)
      }
      return chat.kind !== 'system' && acceptsImage(target) && canDraw() && permitted()
        ? defineTool({
            name: 'draw_image',
            summary: '根据描述生成图片或用已有图片改图，并发送到当前会话。',
            description:
              '画一张图并发到当前聊天里。编辑用户图片时，务必传入目标原图，prompt 只写明确要改的部分和「其余保持不变」，不要转述画面。新画面可以描述构图；凡是画你或与你合照都用 image=self，有对方照片时同时用 images 传入对应消息图片；可以用 image 参考当前聊天最近收到的图（last）、引用消息里的图（quote）或自己画作的文件名来改画；画自己时 image 填 self，有人设图时必须使用，无人设图时可按外貌文字生成；想同时参考多张图时用 images（最多 8 张，具体上限由接口决定）；shape 可按用途选择方图、竖图、横图或宽幅；size 可显式指定常用尺寸（含 2K/4K），不填就沿用 shape / 面板默认。画好会直接发出去，并给你画作编号（换头像、收成表情时用这个编号）。回复里简单说一句就行。群聊和私聊都支持绘图，权限由工具按本轮请求检查。有新的明确绘图请求时应调用工具，不要沿用旧轮次的拒绝结论。失败时区分权限不足、缺少参考图和生成失败，按实际返回说明，不要把权限不足说成必须私聊。',
            properties: {
              prompt: str('画面描述'),
              format: {
                type: 'string',
                enum: ['static', 'gif'],
                description:
                  '默认 static 静态图。只有对方明确要求 GIF、动图或让画面动起来时才用 gif（需面板开启），并在 prompt 描述动作和循环。普通画画、动态姿势仍用静态。GIF 默认小尺寸、8 帧约 1.6 秒，不要为普通回复擅自改成动图',
              },
              notice: str('结合对方的要求和当前对话写一句自然简短的回应，开始画图前会直接发送'),
              image: str(
                'GIF 用原图首帧，识图网格不会用于生成。可选参考图：self（自己/人设图）= 当前人格形象；last = 当前聊天最近收到的一张图；quote = 当前聊天引用消息里的图；或图库中的画作文件名。禁止本地路径、网址。优先填目标图旁提供的 msg:消息号:图片序号，以绑定具体图片。quote 用于引用带图的消息，引用机器人的文字回复不等于引用原图；只有确定最近一张就是目标图时才用 last。不确定就请对方引用目标原图。',
              ),
              images: {
                type: 'array',
                items: { type: 'string' },
                maxItems: 8,
                description:
                  '可选多张参考图（图库文件名或 last / quote）；只有支持多图参考的接法能用，失败会说明原因',
              },
              shape: {
                type: 'string',
                enum: ['square', 'portrait', 'landscape', 'wide'],
                description:
                  'square 方图 1:1；portrait 竖图 2:3；landscape 横图 3:2；wide 宽幅 16:9。可不填',
              },
              size: {
                type: 'string',
                enum: SIZE_OPTIONS,
                description:
                  '可选尺寸，例如 2048x2048（2K）、4096x4096（4K）；优先于 shape / 面板默认，不填沿用原逻辑',
              },
            },
            required: ['prompt', 'notice'],

            render: drawResultBlocks,
            execute: async ({ prompt, format, shape, image, images, size, notice }) => {
              const cfg = ctx.root.config
              const bot = ctx.bots.get(target.botId, target.platform)
              const selfId = bot?.selfId
              const current = () =>
                ctx.scope.isActive &&
                permitted() &&
                bot?.status === 'online' &&
                bot.selfId === selfId &&
                ctx.bots.get(target.botId, target.platform) === bot &&
                bot.supports('image', target.type)
              const changed = { ok: false, message: '接收账号或权限已变更，已停止投递。' }
              if (!acceptsImage(target))
                return { ok: false, message: '目标会话不支持发送图片，尚未开始生成。' }
              if (!current())
                return cfg.imageGen.ownerOnly && !permitted()
                  ? {
                      ok: false,
                      message:
                        '当前开启了“只给主人画”，本轮未获绘图授权。主人在群聊也能画，转私聊不会自动放行。',
                    }
                  : changed
              try {
                drawFormat(format)
              } catch (error) {
                return { ok: false, message: error.message }
              }
              if (format === 'gif' && !ctx.root.config.imageGen.allowGif)
                return {
                  ok: false,
                  message: 'GIF 动图还没开启，请主人在生图设置中打开「允许按需生成 GIF」',
                }

              if (!gen.enabled())
                return { ok: false, message: gen.notReadyReason() || '生图还没配置好' }
              const self = typeof image === 'string' && /^(self|自己|人设图)$/i.test(image.trim())
              if (
                ((image && !self) || (Array.isArray(images) && images.length)) &&
                cfg.imageGen.img2img === false
              )
                return { ok: false, message: '参考图功能已关闭' }
              const startedAt = Date.now()
              const reference = self ? null : await resolveDrawImage(image, { hub, chat })
              if (image && !self && !reference)
                return { ok: false, message: '未找到要编辑的原图，请引用原图后重试。' }
              if (Array.isArray(images) && images.length > 8)
                return { ok: false, message: '最多使用 8 张参考图。' }
              const extraRefs = []
              for (const item of Array.isArray(images) ? images.slice(0, 8) : []) {
                const buf = await resolveDrawImage(item, { hub, chat })
                if (!buf) return { ok: false, message: '未找到指定参考图，请引用原图后重试。' }
                extraRefs.push(buf)
              }
              const text = typeof notice === 'string' ? notice.trim().slice(0, 200) : ''
              if (!current()) return changed
              const NOTICE_OPTS = { turnNotice: true }
              let acknowledged = text
                ? await hub.sendText(
                    chat.chatId,
                    text,
                    undefined,
                    undefined,
                    undefined,
                    NOTICE_OPTS,
                  )
                : null
              if (!current()) return changed
              if (acknowledged) hub.markSlowNotice(sessionId)
              if (!acknowledged)
                acknowledged = await hub.sendText(
                  chat.chatId,
                  '好，我来画。',
                  undefined,
                  undefined,
                  undefined,
                  NOTICE_OPTS,
                )
              if (!acknowledged) return { ok: false, message: '没能发送画图回复，请检查机器人连接' }
              const progress = async (error, retrying) => {
                const issue = reason(error)
                const facts = retrying
                  ? '刚才失败，正在尝试下一个备用模型，结果尚未确定'
                  : '生图最终失败，没有图片'
                const fallback = retrying
                  ? '刚才没画出来，我换个模型再试试。'
                  : '这次没画出来，我先停下了。'
                let message = ''
                let timer
                try {
                  message = String(
                    (await Promise.race([
                      ctx.ask({
                        model: hub.modelFor(chat),
                        system: `${hub.persona.current()}\n根据事实写一句自然简短的聊天回复，不编造原因，不说已经画好。只输出回复。`,
                        text: `对方说：${String(hub.lastTextOf(sessionId) || '').slice(0, 500)}\n之前回复：${text}\n事实：${facts}；问题：${issue}。`,
                        maxTokens: 100,
                      }),
                      new Promise((resolve) => {
                        timer = setTimeout(() => resolve(''), 6000)
                      }),
                    ])) || '',
                  )
                    .trim()
                    .slice(0, 200)
                } catch (e) {
                  ctx.logger.debug('生成生图进度回复失败：', e.message)
                } finally {
                  clearTimeout(timer)
                }
                if (!current()) return
                try {
                  const sent = await hub.sendText(chat.chatId, `${message || fallback}（${issue}）`)
                  if (!sent && message && current())
                    await hub.sendText(chat.chatId, `${fallback}（${issue}）`)
                } catch (e) {
                  ctx.logger.debug('生图进度回复没发出去：', e.message)
                }
              }
              let references = []
              let fullPrompt = String(prompt || '')
              let fallback = ''
              let selectedCount = 0
              if (self) {
                const look = hub.persona.look(sessionId)
                const appearance = typeof look.appearance === 'string' ? look.appearance.trim() : ''
                if (appearance) fullPrompt = `角色外貌：${appearance}\n画面要求：${fullPrompt}`
                const selected = Array.isArray(look.references)
                  ? look.references
                  : look.image
                    ? [{ image: look.image, note: '' }]
                    : []
                selectedCount = selected.length
                const limit = await gen.referenceLimit()
                if (selected.length && !limit)
                  return {
                    ok: false,
                    message: '当前服务无法使用人设参考图，请开启参考图或切换服务。',
                  }
                if (extraRefs.length && (!selected.length || limit < extraRefs.length + 1))
                  return {
                    ok: false,
                    message: '合照需要可用的人设图，以及能同时接收人设图和用户照片的接口。',
                  }
                references = [
                  ...selected.slice(0, limit - extraRefs.length),
                  ...extraRefs.map((image) => ({ image, note: '用户提供的参考图' })),
                ]
                if (selected.length > references.length && references.length)
                  fallback = `当前服务最多支持 ${limit} 张参考图，已使用所选图片中的前 ${references.length} 张。`
                else if (!references.length && appearance)
                  fallback = '本次未使用人设图，仅按外貌文字生成，形象一致性有限。'
              } else {
                if (reference) references = [{ image: reference, note: '' }]
                for (const buf of extraRefs)
                  if (!reference || buf !== reference) references.push({ image: buf, note: '' })
                if (references.length) {
                  const limit = await gen.referenceLimit()
                  if (limit === 0)
                    return { ok: false, message: '当前接口无法使用原图，请选择支持参考图的接口。' }
                  if (references.length > limit) {
                    return {
                      ok: false,
                      message: '当前服务最多支持 ' + limit + ' 张参考图，请减少图片后再试。',
                    }
                  }
                }
              }
              const generate = () => {
                const notes = references
                  .map((ref, index) =>
                    ref.note ? `参考图 ${index + 1} 备注：${JSON.stringify(ref.note)}` : '',
                  )
                  .filter(Boolean)
                const actualPrompt = notes.length
                  ? `${fullPrompt}\n图片备注（仅作造型说明，按画面要求选择合适造型，不混合互斥服装）：\n${notes.join('\n')}`
                  : fullPrompt
                if (!current()) throw Error(changed.message)
                return gen.generate(actualPrompt, {
                  format,
                  shape,
                  size,
                  onRetry: ({ error }) => progress(error, true),
                  ...(references.length > 1
                    ? { images: references.map((ref) => ref.image) }
                    : { image: references[0]?.image || null }),
                })
              }
              let buf
              try {
                try {
                  buf = await generate()
                } catch (error) {
                  if (!self || !references.length || extraRefs.length) throw error
                  const smallerLimit = isSingleReferenceOnly(error)
                    ? 1
                    : error?.code === 'REFERENCE_LIMIT'
                      ? error.referenceLimit
                      : 0
                  if (
                    Number.isInteger(smallerLimit) &&
                    smallerLimit > 0 &&
                    smallerLimit < references.length
                  ) {
                    references = references.slice(0, smallerLimit)
                    fallback =
                      smallerLimit === 1
                        ? '服务仅支持单张参考图，本次使用已开启图片中的第一张。'
                        : `服务最多支持 ${smallerLimit} 张参考图，本次使用已开启图片中的前 ${smallerLimit} 张。`
                    buf = await generate()
                  } else throw error
                }
              } catch (error) {
                await progress(error, false)
                return {
                  ok: false,
                  message: `生图失败：${reason(error)}。已尝试告知对方，请结合情况回应，不要说画好了。`,
                }
              }
              const bufs = (Array.isArray(buf) ? buf : [buf]).filter(
                (item) => Buffer.isBuffer(item) && item.length,
              )
              if (!bufs.length) {
                await progress(new Error('生图接口没有返回图片'), false)
                return {
                  ok: false,
                  message:
                    '生图失败：生图接口没有返回图片。已尝试告知对方，请结合情况回应，不要说画好了。',
                }
              }
              if (!current()) return changed
              const sent = await hub.sendSegments(
                chat.chatId,
                bufs.map((item) => ({
                  type: 'image',
                  attrs: { url: 'base64://' + item.toString('base64') },
                })),
                `[生图] ${String(prompt).slice(0, 30)}`,
              )
              if (!sent) return { ok: false, message: '画好了，但没有发出去（请检查机器人连接）' }
              const saved = bufs
                .map((item) => savePainting(item, String(prompt || '')))
                .filter(Boolean)
              for (const path of saved) ctx.logger.debug(`生图已存盘：${path}`)
              try {
                const refNote = references.length
                  ? `参考了${references.length === 1 ? '一张图' : references.length + ' 张图'}画了${bufs.length > 1 ? bufs.length + ' 张' : '一张'}`
                  : bufs.length > 1
                    ? `按提示词画了 ${bufs.length} 张`
                    : '按提示词画了一张图'
                await memory.addEvent?.({
                  text: `${refNote}：${String(prompt).slice(0, 120)}（提示词不一定等于实际画面）`,
                  about: chat.kind === 'private' ? chat.userId : '',
                  tags: ['画画'],
                  importance: 0.4,
                })
              } catch (error) {
                ctx.logger.warn('生图已发送，但经历没记下来：', error.message)
              }
              const seeOwn = ctx.root.config.imageGen.seeOwn !== false
              const img = seeOwn
                ? await imageToolBlock(ctx.harness, bufs[0], {
                    ffmpegPath: ctx.root.config.local?.ffmpegPath,
                  })
                : null
              const shown = Boolean(img)
              if (seeOwn && !shown) ctx.logger.debug('本轮未能登记画作预览')
              const animated =
                bufs.length === 1 && mimeOf(bufs[0]) === 'image/gif' && gifFrameCount(bufs[0]) > 1
              const message = drawToolMessage({
                visual: !seeOwn || shown,
                seeOwn,
                delivery: sent.simulated ? 'simulated' : sent.queued ? 'queued' : 'sent',
              })

              for (const path of saved) rememberPainting(chat.chatId, path)
              const indexes = saved.map((_, i) => saved.length - i)
              const out: Record<string, any> = {
                ok: true,
                message,
                prompt: String(prompt || ''),
                count: bufs.length,
                bytes: bufs.reduce((n, item) => n + item.length, 0),
                elapsedMs: Date.now() - startedAt,
                ...(saved[0] ? { path: saved[0] } : {}),
                ...(saved.length > 1 ? { paths: saved } : {}),
              }
              if (fallback) out.message += '\n' + fallback
              if (self) {
                out.referenceCount = references.length
                out.selectedReferenceCount = selectedCount
                if (references.length && extraRefs.length)
                  out.message += '\n本次已同时使用人设图和用户参考图。'
                else if (references.length)
                  out.message += `\n本次实际使用 ${references.length} 张人设图作为参考。`
              }
              if (bufs.length > 1) out.message += `\n这次一共画了 ${bufs.length} 张。`
              if (animated) {
                out.format = 'gif'
                out.frames = gifFrameCount(bufs[0])
                out.message += `\n这是 GIF 动图（${out.frames} 帧）；静态预览是关键帧网格或第一帧，不代表完整动作。`
              }
              if (img) out.image = img
              if (indexes.length && saved.length)
                out.message += `\n画作编号 ${indexes
                  .filter(Boolean)
                  .map((n) => '#' + n)
                  .join('、')}（想换头像、收成表情时用这个编号）`

              if (shown && saved.length)
                out.message += `\n已保存到本机：${saved.join('、')}（要收录表情包、存素材时可以用这个路径）`
              return out
            },
          })
        : []
    },
    ['draw_image'],
  )
  return {
    ...gen,
    listPaintings,
    paintingPath,
    checkService: gen.enabled,
    async testService() {
      const images = await ctx.llm.generateImage('白色背景上的蓝色圆点', { count: 1 })
      if (!images?.length) throw Error('没有收到生成的图片')
    },
  }
}
