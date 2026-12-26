import type { RecordResolver } from './voice.ts'
import { type VoiceResolver } from '../../../../../src/core/message/element/voice-element.ts'

export interface OneBotCall {
  (
    action: string,
    params?: Record<string, unknown>,
    options?: { retries?: number; timeoutMs?: number },
  ): Promise<any>
}

export interface OneBotBotInit {
  expandForwards?: boolean
  imageByPath?: boolean
  call: OneBotCall
  isConnected: () => boolean
  selfId?: string
  id?: string

  speak?: VoiceResolver
  recordFile?: RecordResolver
  log?: { warn: (...args: any[]) => void }
}

export const pokeAttributes = {
  id: '可选。填写目标成员的 QQ 号。私聊只能戳当前对方。群聊省略时戳本条消息的发言人，没有发言人时需指定目标。',
}
