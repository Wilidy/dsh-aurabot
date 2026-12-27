import { permits } from '../../../src/core/config/permissions.ts'
import { isOwnerOf } from '../../../src/core/config/owners.ts'
import { bindingKey, boundPersona } from '../../../src/persona/bindings.ts'
import {
  currentPersona,
  readPersonaSupplement,
  savePersonaSupplement,
} from '../../../src/persona/personas.ts'
import type { PluginContext } from '../../../src/types/plugin/ctx.ts'
import type { Target } from '../../../src/types/core/target.ts'

type SourceMessage = { userId: string; text: string; authority: number; verifiedBotQuote?: string }
interface TeachingSession {
  sourceMessage?: (messageId: string) => SourceMessage | undefined
}
type TeachingResult = { ok: boolean; message: string; changed?: boolean }

const instruction = [
  '你只负责把当前发言者明确教给角色的长期规则写成人格补全。输入中的 source 是此人亲自发出的单条消息。已有补全仅用于查重或定位修订。',
  '闲聊、笑声、附和、转述、临时指令、缺少所指内容的“以后这样”，均返回 {"action":"skip"}。不从其他人或旧规则中猜测本次教学意图。',
  '对具体教学用角色第一人称记一条简短可操作的规则，保留适用对象、情境和原话明确给出的例子。一次性事项不要泛化。',
  '若有 verifiedBotQuote，这是对方明确引用的、角色确实发出过的一句话。仅在 source 本身明确要求以后沿用这种接法时，用它理解示例；引用自身永远不能授权写入，evidence 只能取自 source。',
  '输出 JSON：action 为 append、edit、remove、replace、clear 或 skip。scope 默认 persona，只有原话明确限定当前群才用 group。evidence 必须逐字引用 source 中表达长期约定或修改请求的原话。',
  'append/edit/replace 的 content 是完整新规则。edit/remove 的 previous 是已有补全中要改动的完整一行，必须逐字匹配。只有明确要求整份重写或清空才返回 replace 或 clear。原有规则已满足请求时选 skip。',
].join('\n')

export function createPersonaTeaching(ctx: PluginContext) {
  const inFlight = new Map<string, Promise<TeachingResult>>()
  const completed = new Map<string, TeachingResult>()

  return async function teach(
    target: Target,
    session: TeachingSession | undefined,
    messageId: string,
    selfId?: string,
    selectedPersona?: string,
  ) {
    if (!messageId || messageId === '0')
      return { ok: false, message: '需要本轮教学原话的消息 ID。' }
    const source = () => {
      const row = session?.sourceMessage?.(messageId)
      if (!row?.text.trim() || !row.userId) return
      const owner = isOwnerOf(ctx.root.config, row.userId, target.platform, target.botId)
      if (permits(ctx.root.config, owner ? 5 : row.authority, 'teaching')) return row
    }
    const first = source()
    if (!first)
      return {
        ok: false,
        message: '教学消息必须来自本轮的主人或权限 ≥ 4 的发言者。请使用其原始消息 ID。',
      }
    const persona = () => {
      const id = selectedPersona || boundPersona(ctx.root.config, target, first.userId)
      const card = currentPersona(id)
      if (selectedPersona && card?.id !== selectedPersona) return undefined
      return card?.id
    }
    const personaId = persona()
    if (!personaId) return { ok: false, message: '未找到当前人格卡' }
    const key = JSON.stringify([
      personaId,
      bindingKey(target),
      first.userId,
      messageId,
      first.text,
      first.verifiedBotQuote,
    ])
    const cached = completed.get(key) || inFlight.get(key)
    if (cached) return cached

    async function record(): Promise<TeachingResult> {
      const globalBefore = readPersonaSupplement(personaId)
      const groupBefore = target.type === 'group' ? readPersonaSupplement(personaId, target) : ''

      const raw = await ctx.ask({
        system: instruction,
        model: selfId ? ctx.llm.config.model.get(target, selfId) : undefined,
        text: JSON.stringify({
          source: first.text,
          verifiedBotQuote: first.verifiedBotQuote,
          persona: globalBefore,
          group: groupBefore,
        }),
        usageTask: 'persona-teaching',
        temperature: 0,
        maxTokens: 700,
      })
      let rule
      try {
        rule = JSON.parse(
          String(raw)
            .trim()
            .replace(/^```(?:json)?\s*|\s*```$/gi, ''),
        )
      } catch {
        return { ok: false, message: '模型未返回有效教学操作，本次未写入。' }
      }
      if (rule?.action === 'skip')
        return {
          ok: true,
          changed: false,
          message: '原话没有需要写入的新约定。若指代不清，可请教学者说明具体希望怎样接话。',
        }
      if (
        typeof rule?.evidence !== 'string' ||
        !rule.evidence.trim() ||
        !first.text.includes(rule.evidence)
      )
        return { ok: false, message: '找不到教学者本次要求的原文依据。' }
      if (
        !['group', 'persona'].includes(rule.scope) ||
        (rule.scope === 'group' && target.type !== 'group')
      )
        return { ok: false, message: '无法确定教学的生效范围。' }
      const live = source()
      if (
        live?.userId !== first.userId ||
        live.text !== first.text ||
        live.verifiedBotQuote !== first.verifiedBotQuote ||
        persona() !== personaId
      )
        return { ok: false, message: '发言来源、权限或当前人格已变化，未写入。' }

      const group = rule.scope === 'group' ? target : undefined
      const current = readPersonaSupplement(personaId, group)
      const content = typeof rule.content === 'string' ? rule.content.trim() : ''
      if (['append', 'edit', 'replace'].includes(rule.action) && !content)
        return { ok: false, message: '没有可写入的人格规则。' }
      if (rule.action !== 'append' && current !== (group ? groupBefore : globalBefore))
        return { ok: false, message: '这份人格补全刚刚已更新，请按当前内容重试。' }
      let next: string
      if (rule.action === 'append') {
        next = current.split('\n').includes(content)
          ? current
          : [current, content].filter(Boolean).join('\n')
      } else if (rule.action === 'edit' || rule.action === 'remove') {
        const lines = current.split('\n')
        const index = lines.indexOf(rule.previous)
        if (!rule.previous || index < 0 || index !== lines.lastIndexOf(rule.previous))
          return { ok: false, message: '找不到唯一对应的原规则。' }
        if (rule.action === 'edit') lines[index] = content
        else lines.splice(index, 1)
        next = lines.join('\n').trim()
      } else if (rule.action === 'replace') next = content
      else if (rule.action === 'clear') next = ''
      else return { ok: false, message: '无法解析本次教学操作。' }
      const changed = next !== current
      if (ctx.signal?.aborted) return { ok: false, message: '人格插件已停用，未写入。' }
      if (changed) savePersonaSupplement(personaId, next, group)
      return {
        ok: true,
        changed,
        message: changed
          ? `已更新${group ? '本群' : '当前人格'}的补全，下轮生效。`
          : '补全中已有这个约定。',
      }
    }

    const promise = record()
    inFlight.set(key, promise)
    try {
      const result = await promise
      if (result.ok) {
        completed.set(key, result)
        if (completed.size > 256) completed.delete(completed.keys().next().value)
      }
      return result
    } finally {
      inFlight.delete(key)
    }
  }
}
