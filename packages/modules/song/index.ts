import { createPythonRuntime } from '../../../src/core/runtime/python/index.ts'
import { withActiveBot } from '../../../src/core/module/context/bot-scope.ts'
import { readFileSync } from 'node:fs'
import { creationNotice, permits } from '../../../src/core/config/permissions.ts'
import { resolve as probePath } from 'node:path'
import { ROOT } from '../../../src/core/support/util/root.ts'
import { canDelegate } from '../../../src/chat/policy/rules/delegation.ts'
import { createHash } from 'node:crypto'
import { createSongStudio } from './studio/studio.ts'
import { destination, type SongDestination } from './destination.ts'
import { installSongPanel } from './panel.ts'
import { cleanFailLine, failPrompt } from './feedback.ts'
import { parseSingRequest } from './audio/command.ts'

export { config } from './config.ts'
export { cleanFailLine, failPrompt }
export const name = '翻唱'
export const usage =
  '先检查翻唱环境，再导入有权使用的 **RVC 音色模型**。准备就绪后，可在支持语音的平台点歌；开启插件指令后也可发送 `/sing 歌名`。\n\n' +
  '**硬件与部署说明**：完整安装本地翻唱环境约需 **8 GB** 磁盘空间，且推理运行至少需要 **4 GB 以上空余显存**（注意是实际可用空余显存，而非显卡标称总容量——例如 4 GB 独显在系统与其他软件渲染占用后往往仅剩约 2.5 GB，不足以运行）。建议 **8 GB 及以上显存**再考虑本地部署；否则推荐使用第三方 API，或不部署本地翻唱、仅使用语音点歌功能。因此翻唱插件默认保持关闭。'
export const version = '2.0.0'
export const description = '点歌、制作翻唱并将语音发送到发起会话'
export const tab = 'song'

export function nudgeMoodAfterSong(mood, title, chatId) {
  mood?.nudge?.(8, '唱完了「' + title + '」', chatId)
}

export function apply(ctx) {
  const python = createPythonRuntime(ctx)
  const local = ctx.get('local-scripts')
  const settings = () => ({ ...ctx.root.config.song, ...ctx.config })
  const studio = createSongStudio({
    timers: ctx,
    getConfig: () => ({ song: settings() }),
    log: ctx.logger,
    workDir: ctx.dataDir('songs'),
    python: () => python,
    ffmpeg: () => ctx.ffmpeg,
    local,
    renderer: () => ctx.get('song-renderer'),
    async say({ destination: delivery, chatId, title, why }) {
      if (!delivery.current()) return
      const key = 'fail:' + createHash('sha256').update(chatId).digest('hex').slice(0, 16)
      const bot = ctx.bots.get(delivery.target.botId, delivery.target.platform)
      if (!bot) return
      const line = cleanFailLine(
        await ctx.think(bot, delivery.target, failPrompt(title, why), {
          title: '翻唱失败',
          key,
          noTools: true,
          timeoutMs: 30_000,
        }),
      )
      if (!line) throw Error('模型未生成失败提示')
      await delivery.text(line)
    },
    async onSung(title, chatId, delivery: SongDestination) {
      const target = delivery.target
      const text = '应邀唱了《' + title + '》'
      const room = delivery.scope || chatId
      nudgeMoodAfterSong(ctx.get('mood'), title, room)
      await ctx
        .get('memory')
        ?.addEvent?.({
          text,
          tags: ['唱歌'],
          about: target.type === 'private' ? target.id : '',
          chatId: room,
          importance: 0.5,
        })
      ctx.emit('song/sung', { target, title, chatId })
    },
  })
  ctx.on('dispose', () => {
    studio.dispose()
  })
  const request = (
    options,
    target,
    permitted,
    actor = target?.type === 'private' ? target.id : '',
  ) => {
    if (!target) return { ok: false, message: '缺少接收会话' }
    const delivery = destination(
      ctx,
      target,
      () => ctx.scope.isActive && settings().enabled && permitted(),
    )
    if (delivery) {
      const timeline = ctx.get('room-timeline')
      delivery.actor = actor
      delivery.persona = ctx.get('persona')?.current()?.id || ''
      delivery.scope = timeline?.enabled()
        ? timeline.read(
            target,
            ctx.bots.get(target.botId, target.platform).selfId,
            delivery.persona,
          ).room
        : ''
    }
    return delivery
      ? withActiveBot(target, () => studio.request({ ...options, destination: delivery, chatId: delivery.room }))
      : { ok: false, message: '当前会话未开放点歌、尚未上线或不支持语音' }
  }

  function canSing(target, userId: string) {
    if (!userId) return false
    const bot = { platform: target.platform, id: target.botId }
    const authority = ctx.services.get('identity-directory')?.level({
      kind: 'user',
      id: userId,
      platform: target.platform,
      botId: target.botId,
    })
    if (!permits(ctx.root.config, authority, 'cover', target, userId)) return false
    if (!settings().ownerOnly || authority >= 4) return true
    return canDelegate(ctx.root.config, { type: target.type, userId, bot, authority }, 'sing')
  }

  ctx.toolSummary?.('使用已配置的音色翻唱歌曲。')
  ctx.tool(
    ({ target, chat, actors }) => {
      if (
        !target ||
        !settings().enabled ||
        !ctx.bots.get(target.botId, target.platform)?.supports('voice', target.type)
      )
        return []
      const senders = actors?.() || []
      const users = senders.length ? senders : [chat?.userId]
      const permitted = () => users.every((id) => canSing(target, id))
      if (!permitted() || !withActiveBot(target, () => studio.configured())) return []
      return ctx.defineTool({
        name: 'song_cover',
        summary: '使用已配置的音色翻唱歌曲。',
        description:
          '仅在对方点歌或邀唱时制作翻唱，做好后发到当前会话。歌名可带指定的歌手，清唱可选 acapella。指定片段时填写起点和时长。成功排队后才能答应已开始制作。',
        properties: {
          song: { type: 'string', description: '歌名和指定歌手' },
          pitch: { type: 'integer', description: '明确要求升降调时填写半音数' },
          acapella: { type: 'boolean', description: '仅保留人声' },
          start_sec: { type: 'integer', description: '开始秒数' },
          duration_sec: { type: 'integer', description: '片段时长（秒）' },
        },
        required: ['song'],
        execute({ song, pitch, acapella, start_sec, duration_sec }) {
          return request(
            { song, pitch, acapella, startSec: start_sec, durationSec: duration_sec },
            target,
            permitted,
            chat?.userId,
          )
        },
      })
    },
    ['song_cover'],
  )

  ctx
    .command('sing <song:text>')
    .alias('唱', '点歌', '翻唱')
    .action(async ({ session, rawArgs: args }) => {
      const input = parseSingRequest(args)
      if (input.error || !input.song) return session.send(input.error || '请输入歌名')
      if (session.authority === 1 && !permits(ctx.root.config, 1, 'cover', session.target, session.userId)) return session.send(creationNotice('翻唱'))
      const permitted = () =>
        permits(ctx.root.config, session.authority, 'cover', session.target, session.userId) && canSing(session.target, session.userId)
      if (!permitted()) return session.send('当前等级或插件设置未允许翻唱，请联系主人检查权限。')
      const result = request(input, session.target, permitted, session.userId)
      return session.send(result.message)
    })
  installSongPanel(ctx, studio, request)
  const service = {
    ...studio,
    request: ({ target, ...options }) => request(options, target, () => true),
  }
  ctx.provide('sing', service)
  return {
    ...service,
    checkService: studio.configured,
    async testService() {
      const file = probePath(ROOT, 'data/assets/service-probe.wav')
      const output = await studio.convertSpeech(file)
      if (!output || !readFileSync(output).length) throw Error('换声服务没有返回音频文件。')
    },
  }
}
