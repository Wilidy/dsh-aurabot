import { toolSourceFields } from './tool-source.ts'
import { roomKey } from '../bot/room.ts'
import { AsyncLocalStorage } from 'node:async_hooks'
import type { SessionLike } from '../../types/core/session.ts'
import type { Target } from '../../types/core/target.ts'
import type { ToolTurn, TurnTool } from './tool-turn.ts'

export interface SessionPrompt {
  text: string
  system: string
  sessionId: string
  images?: Array<{ data: string; mediaType: string }>
  maxTokens: number
}
interface Scope {
  sessionId: string
  owner: () => boolean
  active: boolean
}
interface Where {
  actors: () => string[]
  sourceMessage: (id: string) => import('../../../packages/sdk/aurabot.js').ToolSourceMessage | undefined
  session: SessionLike
  images?: SessionPrompt['images']
  target: Target
  level: 'full' | 'social'
  sessionId: string
  chat: { kind: SessionLike['type']; chatId: string; userId: string; channelId: string }
}
interface Options {
  isOwner: (session: SessionLike) => boolean
  authority?: (session: SessionLike) => number
  tools: (where: Where, options: { turn: symbol; current: () => boolean }) => TurnTool[]
  generate: (prompt: SessionPrompt & { usageContext: { target: Target } }, tools: ToolTurn) => Promise<string>
}
export interface Dialogue {
  respond(
    session: SessionLike,
    prompt: SessionPrompt,
    active: () => boolean,
    extras?: () => TurnTool[],
    beforeTool?: () => boolean,
  ): Promise<string>
}
const scope = new AsyncLocalStorage<Scope>()
export function sessionOwner(sessionId: string): boolean | undefined {
  const value = scope.getStore()
  if (!value) return undefined
  return value.active && value.sessionId === sessionId && value.owner()
}
export async function withSessionOwner<T>(
  sessionId: string,
  owner: () => boolean,
  run: (live: () => boolean) => Promise<T>,
): Promise<T> {
  const current = { sessionId, owner, active: true }
  try {
    return await scope.run(current, () => run(() => current.active))
  } finally {
    current.active = false
  }
}

export function createDialogue(options: Options): Dialogue {
  return {
    async respond(session, prompt, active, extras = () => [], beforeTool) {
      const { sessionId } = prompt
      const turn = Symbol()
      const owner = () => active() && options.isOwner(session)
      return withSessionOwner(sessionId, owner, (live) =>
        options.generate({ ...prompt, usageContext: { target: session.target } }, {
          active: () => live() && active(),
          beforeTool,
          available: () => {
            if (!live() || !active()) return []
            const target = session.target
            const primary = extras()
            const names = new Set(primary.map((t) => t.name))
            const registered = options.tools({
              sessionId,
              session,
              actors: () => [session.userId],
              sourceMessage: (id) => {
                if (!live() || !active() || !id || id !== session.messageId) return
                const authority = options.authority?.(session) ?? (owner() ? session.authority : 0)
                return {
                  userId: session.userId,
                  authority,
                  ...toolSourceFields(session.elements, session.bot?.selfId),
                }
              },
              target,
              images: prompt.images,
              level: owner() && session.isPrivate ? 'full' : 'social',
              chat: {
                kind: session.type,
                chatId: roomKey(target),
                userId: session.userId,
                channelId: session.channelId,
              },
            }, { turn, current: () => live() && active() })
            return [...primary, ...registered.filter((t) => !names.has(t.name))]
          },
        }),
      )
    },
  }
}
