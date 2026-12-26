import { normalize, type Element, type ElementSource } from '../../message/element/element.ts'
import { voiceUrl } from '../../message/element/voice-element.ts'
import { currentSendSession } from '../../bot/send-events.ts'
import type { ModuleRecord } from '../loader.ts'
import type { groupState } from '../kernel/groups.ts'
import { executingPlugin, renderContent, renderingCaller, renderTarget, runPlugin } from './execution.ts'

type Render = (attrs: Record<string, any>, children: Element[], session: any) => unknown
type Entry = {
  owner: ModuleRecord
  render: Render
  filter?: (session: any) => boolean
}
type Options = { singleVoice?: boolean }
type State = ReturnType<typeof groupState>

export function createRenderers(
  state: () => State,
  live: ReadonlyMap<string, ModuleRecord>,
  warn: (message: string) => void,
) {
  const registrations = new Map<string, Set<Entry>>()

  const active = (owner: ModuleRecord) => !owner.stopped && live.get(owner.key) === owner
  function snapshot(owner: ModuleRecord | undefined, session: any, only?: string) {
    if (owner && !active(owner)) throw Error('发送插件已经重新加载')
    const { placement, blocked } = state()
    const path = owner ? placement.get(owner.key)?.ancestors ?? [] : []
    const result = new Map<string, Entry[]>()
    const location = (item: Entry) => placement.get(item.owner.key)
    for (const [tag, entries] of registrations) {
      if (only !== undefined && tag !== only) continue
      const matches = [...entries].filter(item => {
        if (!active(item.owner) || blocked.has(item.owner.key)) return false
        const source = location(item)?.ancestors ?? []
        return source.every((id, i) => path[i] === id) && (!item.filter || item.filter(session))
      })
      matches.sort((a, b) => {
        const left = location(a)
        const right = location(b)
        return (left?.ancestors.length ?? 0) - (right?.ancestors.length ?? 0) ||
          (left?.order ?? 0) - (right?.order ?? 0) ||
          (left?.uuid ?? '').localeCompare(right?.uuid ?? '')
      })
      if (matches.length) result.set(tag, matches)
    }
    return result
  }

  async function transform(
    nodes: Element[], session: any, owner = executingPlugin(), options: Options = {},
  ): Promise<Element[]> {
    const selected = snapshot(owner, session)
    if (options.singleVoice && (nodes.length !== 1 || nodes[0].type !== 'voice' ||
        voiceUrl(nodes[0]) || selected.get('voice')?.length !== 1))
      throw Error('需要一个语音渲染器，当前匹配 ' + (selected.get('voice')?.length ?? 0) + ' 个')
    const permitted = (item: Entry, tag: string) => active(item.owner) &&
      registrations.get(tag)?.has(item) && (!item.filter || item.filter(session))
    const current = () => {
      if (owner && !active(owner)) throw Error('发送插件已经重新加载')
    }
    async function walk(list: Element[], stack: ReadonlySet<string>, depth: number): Promise<Element[]> {
      if (depth > 64) throw Error('消息组件递归超过 64 层')
      const out: Element[] = []
      for (const node of list) {
        current()
        const tag = node.type
        if (tag === 'voice' && voiceUrl(node)) {
          out.push(node)
          continue
        }
        const entries = selected.get(tag)
        if (!entries) {
          if (tag === 'voice') continue
          out.push(node.children?.length ? { ...node, children: await walk(node.children, stack, depth + 1) } : node)
          continue
        }
        if (stack.has(tag)) throw Error('消息组件循环渲染：' + tag)
        const next = new Set(stack).add(tag)
        for (const item of entries) {
          current()
          if (!permitted(item, tag)) continue
          const input = structuredClone(node)
          const view = Object.create(session ?? null)
          view.transform = (source: ElementSource) => walk(normalize(source), next, depth + 1)
          let value
          try {
            value = await runPlugin(item.owner, () => item.render(input.attrs, input.children ?? [], view))
          } catch (error) {
            warn('插件 ' + item.owner.key + ' 渲染 ' + tag + ' 失败：' + String(error))
            continue
          }
          current()
          if (!permitted(item, tag) || value == null) continue
          const produced = normalize(value)
          const rendered = await walk(produced, next, depth + 1)
          if (permitted(item, tag)) out.push(...rendered)
        }
      }
      return out
    }
    const output = await renderContent(() => walk(nodes, new Set(), 0))
    current()
    if (options.singleVoice && (output.length !== 1 || output[0].type !== 'voice' || !voiceUrl(output[0])))
      throw Error('需要且只能返回一段已合成语音')
    return output
  }

  function forPlugin(owner: ModuleRecord, filter?: Entry['filter']) {
    return {
      has(tag: string) {
        return active(owner) && snapshot(owner, currentSendSession() ?? renderTarget() ?? {}, tag).has(tag)
      },
      register(tag: string, render: Render) {
        if (!active(owner)) throw Error('插件已停止')
        if (!/^[\w][\w.:-]*$/.test(tag) || typeof render !== 'function')
          throw Error('渲染器需要合法的标签名和渲染函数')
        const item = { owner, render, filter }
        let entries = registrations.get(tag)
        if (!entries) registrations.set(tag, entries = new Set())
        entries.add(item)
        return () => {
          if (entries.delete(item) && !entries.size) registrations.delete(tag)
        }
      },
      async renderOnly(source: ElementSource, options?: Options) {
        if (!active(owner)) throw Error('插件已停止')
        const session = currentSendSession()
        const target = session?.target
        const virtual = target ? {
          target: { ...target }, platform: target.platform, botId: target.botId,
          channelId: session.channelId, guildId: session.guildId, type: target.type, isPrivate: session.isPrivate,
          selfId: session.bot.selfId, userId: session.userId, authority: session.authority,
        } : structuredClone(renderTarget() ?? {})
        return transform(normalize(source), virtual, renderingCaller() ?? owner, options)
      },
    }
  }
  return {
    transform, forPlugin,
    has: (tag: string, input: unknown) => snapshot(executingPlugin(), input, tag).has(tag),
  }
}
