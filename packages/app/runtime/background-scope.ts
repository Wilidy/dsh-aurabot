import { acceptsInbound } from '../../../src/chat/inbound/filter/global-access.ts'
import { inRange } from '../../../src/core/bot/adapter-range.ts'
import { roomKey } from '../../../src/core/bot/room.ts'
import { isSandboxBot } from '../../../src/core/config/owners.ts'
import { backgroundTurn, chatPolicy } from '../../../src/core/module/context/chat-policy.ts'
import { executingPlugin, withRenderTarget } from '../../../src/core/module/context/execution.ts'
import { captureTarget } from '../../../src/core/bot/target-scope.ts'
import { boundPersona } from '../../../src/persona/bindings.ts'
import { personaScope, safeId } from '../../../src/persona/personas.ts'
import { assertTarget, type Target } from '../../../src/core/pipeline/target.ts'
import type { ChatBinding } from './chat-engine.ts'
import { withChatSettings } from '../../modules/chat/context/settings.ts'

type RevisitOrigin = { chat: string; senders: string[] }

export function createBackgroundScope({ registry, modules, getConfig, current }) {
  return function resolve(target: Target, origin?: RevisitOrigin) {
    try { assertTarget(target) } catch { return }
    if (isSandboxBot(target)) return
    const caller = executingPlugin()
    if (origin && (caller?.moduleId !== 'autotelic' || !origin.chat ||
        !Array.isArray(origin.senders) || !origin.senders.length || origin.senders.some(id => !id))) return
    const bot = registry.get(target.botId, target.platform)
    if (!bot?.selfId || isSandboxBot(bot)) return
    const selfId = bot.selfId
    const room = roomKey(target)
    const bound: ChatBinding | undefined = caller?.moduleId === 'purpose' ? undefined : current.getStore()
    const senders = origin ? [...new Set(origin.senders)] : [target.type === 'private' ? target.id : '']
    function lookup() {
      const cfg = getConfig()
      const host = modules()
      if (!host || !cfg.enabled || caller?.stopped || bound?.lifetime.aborted ||
          bot.status !== 'online' || bot.selfId !== selfId || registry.get(target.botId, target.platform) !== bot ||
          roomKey(target) !== room || !inRange(cfg.adapterRanges?.[target.botId], target.type, target.id)) return
      const key = origin?.chat ?? bound?.key ?? host.nearestChat(caller?.key)
      const binding: ChatBinding = host.chatInstances().find(item => item.key === key)
      if (!binding?.policy || binding.lifetime.aborted || (bound && bound.lifetime !== binding.lifetime)) return
      const adapter = binding.adapterUuid?.(target.platform, target.botId)
      if (!adapter) return
      const actors = senders.map(userId => {
        const actor = { type: target.type, channelId: target.id, userId }
        const authority = userId ? binding.service('session-authority')?.read(target, actor) : undefined
        return { ...actor, bot, target, authority }
      })
      const policies = actors.map(input => withRenderTarget(input, () => {
        if (!acceptsInbound(cfg.inboundAccess, bot, input) ||
            !host.accepts(caller?.key, input) || !host.accepts(binding.key, input)) return
        return binding.policy!(input)
      }))
      const policy = policies[0]
      if (!policy || policy.modelInstance === null || policies.some(item => item?.signature !== policy.signature)) return
      const persona = safeId(policy.personaId || boundPersona(cfg, target) || 'dafeiyu')
      const identity = JSON.stringify([binding.uuid, adapter, selfId, room, persona])
      return { binding, policy, input: actors[0], scope: { chat: key, identity, persona, selfId } }
    }
    const selected = lookup()
    if (!selected) return
    const { binding, policy, input, scope } = selected
    const namespace = JSON.stringify([caller?.key, scope.identity])
    const valid = () => {
      if (binding.lifetime.aborted) return false
      const next = lookup()
      return next?.binding.lifetime === binding.lifetime && next.scope.identity === scope.identity
    }
    return {
      binding, bot, scope, valid,
      run<T>(work: () => T) {
        const invoke = () => chatPolicy.run(policy, () => personaScope.run(scope.persona, work))
        const fresh = () => captureTarget(target).run(invoke)
        return backgroundTurn.run({ namespace, room, persona: scope.persona, current: valid }, () =>
          withRenderTarget(input, () => withChatSettings(room, fresh)))
      },
    }
  }
}
