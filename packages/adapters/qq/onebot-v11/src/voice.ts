import { isAbsolute } from 'node:path'
import type { PluginContext } from '../../../../../src/types/plugin/ctx.ts'
import { pathToFileURL } from 'node:url'
import { prepareQQVoice, qqVoiceData, type ReleaseFile } from '../../voice.ts'
import { fetchImage } from '../../../../../src/core/net/index.ts'
import type { Element } from '../../../../../src/types/core/element.ts'
import type { OneBotBot } from './bot.ts'

export type RecordResolver = (source: string, release: ReleaseFile) => Promise<string>

export async function recordFile(
  ctx: PluginContext,
  source: string,
  mode: 'external' | 'notrainmeow',
  release: ReleaseFile,
) {
  if (!isAbsolute(source) && !/^(?:file:|https?:\/\/|base64:\/\/|data:)/i.test(source))
    return source
  if (mode === 'notrainmeow') return pathToFileURL(await prepareQQVoice(ctx, source, release)).href
  return 'base64://' + (await qqVoiceData(ctx, source))
}

export function voiceSource(bot: OneBotBot, mode: 'external' | 'notrainmeow') {
  return (element: Element, messageId?: string) => ({
    async read() {
      const file = String(element.attrs.file || element.attrs.url || '')
      const info = await bot.internal(
        'get_record',
        { file, out_format: 'wav' },
        mode === 'notrainmeow' ? undefined : { timeoutMs: 30000 },
      )
      const url = info?.base64 ? 'base64://' + info.base64 : info?.file || info?.url
      return fetchImage(url, { maxBytes: 30 * 1048576, timeoutMs: 20000 })
    },
    platformText:
      messageId &&
      (async () => {
        const result = await bot.internal(
          'fetch_ptt_text',
          { message_id: messageId },
          { timeoutMs: 20000 },
        )
        return String(result?.text || '')
      }),
  })
}
