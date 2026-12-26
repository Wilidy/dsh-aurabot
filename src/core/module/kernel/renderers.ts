import { standardMessageElements } from '../../message/satori/satori.ts'
import type { BotLike } from '../../../types/adapter/bot.ts'
import { withAuraToolPrefix } from '../../../tools/index.ts'
import type { ModuleRecord } from '../loader.ts'

const replyTags = new Map([
  ['stickers', ['sticker']],
  ['chat', ['message', 'text', 'img', 'file', 'quote']],
])

export function rendererInfo(
  rec: Pick<ModuleRecord, 'source' | 'moduleId' | 'components' | 'key' | 'def'>,
  bots: readonly BotLike[],
  instanceOf?: (platform: string, id: string) => string | undefined,
) {
  const components = [...new Set(rec.components?.values())]
  const reply = rec.source === 'builtin' ? replyTags.get(rec.moduleId) : undefined
  const imageTool = rec.source === 'builtin' && rec.moduleId === 'imagegen'
    ? withAuraToolPrefix('draw_image')
    : undefined
  if (rec.def.kind !== 'adapter')
    return components.length || reply || imageTool ? { components, reply, imageTool } : undefined

  const standard = new Set<string>()
  const extensions = new Set<string>()
  let reported = false
  for (const bot of bots) {
    if (instanceOf?.(bot.platform, bot.id) !== rec.key) continue
    try {
      for (const name of Object.keys(bot.replyElements ?? {})) extensions.add(name)
    } catch {
    }
    for (const [cap, name] of standardMessageElements) {
      for (const type of ['private', 'group', 'channel'] as const) {
        try {
          const supported = bot.supports(cap, type)
          reported = true
          if (supported) {
            standard.add(name)
            break
          }
        } catch {
        }
      }
    }
  }
  return { components, standard: [...standard], extensions: [...extensions], reported }
}
