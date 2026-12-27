import type { Target } from '../../../src/core/pipeline/target.ts'
import { executingPlugin, pluginExecution } from '../../../src/core/module/context/execution.ts'
import { chatPolicy, inChatHistory } from '../../../src/core/module/context/chat-policy.ts'
import { currentBotRef } from '../../../src/core/bot/target-scope.ts'
import { resolveBotRef } from '../../../src/core/bot/ref.ts'
import { accountOwners, isSandboxBot } from '../../../src/core/config/owners.ts'
import { personaScope } from '../../../src/persona/personas.ts'
import { roomKey, roomOf } from '../../../src/core/bot/room.ts'
import type { ChatBinding } from './chat-hub.ts'

export function createChatTimeline({
  current, modules, instances, registry, hubFor, background, ofRoom, routedRoom, owners, all, ownerChat, getConfig,
}) {
  function contactHub(userId?: string) {
    const caller = pluginExecution()
    const bound = current.getStore()
    if (caller?.stopped || bound?.lifetime.aborted) return
    const host = modules?.()
    const key = bound?.key ?? host?.nearestChat?.(caller?.key)
    const binding = bound ?? instances?.().find(row => key ? row.key === key : !host && !row.instance)
    if ((instances && !binding) || binding?.lifetime.aborted) return
    const policy = chatPolicy.getStore()
    if (policy?.chatUuid && policy.chatUuid !== binding?.uuid) return
    const account = bound?.account ?? policy?.account
    const ref = resolveBotRef(currentBotRef()) ?? account ?? roomOf(ownerChat())
    const matches = all().filter(hub => {
      const scope = hub.scope
      if (!scope || isSandboxBot(scope) || owners.get(hub)?.lifetime !== binding?.lifetime) return false
      if (ref && (scope.platform !== ref.platform || scope.botId !== ref.botId)) return false
      const bot = registry.get(scope.botId, scope.platform)
      if (!bot?.selfId) return false
      if (account && (account.selfId !== bot.selfId ||
          account.platform !== scope.platform || account.botId !== scope.botId)) return false
      if (!host?.accepts) return true
      const id = userId || accountOwners(getConfig?.() ?? {}, scope.platform, scope.botId)
        .find(row => (row.role ?? 5) === 5)?.userId
      if (!id) return false
      const target = { ...scope, type: 'private', id }
      const authority = binding?.service?.('session-authority')?.read(scope, { type: 'private', userId: id, channelId: id })
      const input = { bot, target, userId: id, authority }
      return host.accepts(caller?.key, input) && host.accepts(binding?.key, input)
    })
    if (matches.length === 1) return matches[0]
  }
  const day = (offset: number) => {
    const d = new Date(Date.now() - offset * 86400_000)
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
  }
  function journalFor(target: Target) {
    const caller = executingPlugin()
    const key = current.getStore()?.key ?? modules?.().nearestChat(caller?.key)
    const binding = instances?.().find(row => row.key === key)
    const bot = registry.get(target.botId, target.platform)
    if (!binding || !bot?.selfId || caller?.stopped ||
        (current.getStore() && current.getStore().lifetime !== binding.lifetime)) return
    const hub = hubFor(bot, binding)
    if (!hub) return
    const selfId = bot.selfId
    return {
      async readChatLog(day: string) {
        const rows = await hub.readChatLog(day)
        if (caller?.stopped || binding.lifetime.aborted || bot.selfId !== selfId ||
            registry.get(target.botId, target.platform) !== bot) return []
        return rows.filter(row => inChatHistory(row, binding.uuid, !binding.instance) && row.selfId === selfId)
      },
      logChat: hub.logChat,
    }
  }
  function timelineHub(target, selfId, persona) {
    if (!background) return ofRoom(roomKey(target))
    const route = routedRoom(target)
    return route && route.scope.selfId === selfId && route.scope.persona === persona ? route.hub : undefined
  }
  const timeline = {
    enabled: () => true,
    read(target, selfId, persona) {
      const room = roomKey(target)
      const hub = timelineHub(target, selfId, persona)
      if (!hub) return { room, busy: false, revision: 0, messages: [] }
      const binding = owners.get(hub)
      const rows = [1, 0]
        .flatMap((n) => hub.chatLogOf(day(n)))
        .filter(
          (row) =>
            inChatHistory(row, binding?.uuid, !binding?.instance) && row.chatId === room &&
            row.text &&
            !row.forgottenAt &&
            row.selfId === selfId && row.personaId === persona,
        )
      const messages = rows.slice(-40).map((row) => ({
        role: (!row.uid && row.who === 'bot') || row.uid === selfId ? 'assistant' : 'user',
        speaker: row.who === 'bot' ? '' : String(row.who || row.uid || ''),
        text: String(row.text),
        at: Number(row.t) || undefined,
      }))
      return {
        room,
        busy: hub.turnRunning(room),
        revision: hub.chatLogRevision(),
        arrival: hub.roomArrival(room),
        messages,
      }
    },
    async record(target, selfId, persona, line) {
      const room = roomKey(target)
      const write = () =>
        timelineHub(target, selfId, persona)?.logChat(
          room,
          line.role === 'assistant' ? 'bot' : line.speaker,
          line.text,
          line.role === 'assistant' ? selfId : '',
          { at: line.at },
        )
      return Boolean(await (persona ? personaScope.run(persona, write) : write()))
    },
  }
  function instanceSessions() {
    const sessions = new Map<string, Record<string, unknown>>()
    for (const hub of all()) {
      const owner = owners.get(hub)
      if (!owner || sessions.has(owner.uuid)) continue
      sessions.set(owner.uuid, hub.sessions())
    }
    return Object.fromEntries(sessions)
  }
  function canContinue(binding: ChatBinding) {
    const owner = current.getStore()
    return !owner || (!owner.lifetime.aborted && owner.lifetime === binding?.lifetime)
  }
  return { timeline, journalFor, instanceSessions, canContinue, contactHub }
}
