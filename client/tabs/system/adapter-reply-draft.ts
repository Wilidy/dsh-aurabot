import { DEFAULT_GROUP_POLICY } from '../../../src/chat/policy/rules/group.ts'
import { defaultInputWait, roomSettingsDiff } from '../../../src/chat/policy/room-settings.ts'
import type { AdapterChat } from '../../../src/core/config/adapter-chat.ts'

const triggerGroup = ['ignoreAtOthers', 'mustMaxPerHour', 'guestQuietFrom', 'guestQuietTo']

export function replyDraft(config, card, values: AdapterChat = {}) {
  const { group, chat } = config
  return {
    group: {
      ...DEFAULT_GROUP_POLICY, ...group,
      minRecentMessages: card?.minRecentMessages ?? DEFAULT_GROUP_POLICY.minRecentMessages,
      activeWindowSec: card?.activeWindowSec ?? DEFAULT_GROUP_POLICY.activeWindowSec,
      ...values.group,
    },
    chat: {
      ...chat, ...values.chat,
      triggers: { ...chat?.triggers, ...values.chat?.triggers },
      inputWait: {
        ...defaultInputWait, ...chat?.inputWait, ...values.chat?.inputWait,
        ...(values.waitMode && { mode: values.waitMode }),
      },
    },
  }
}

export function replyChanges(base, current, next, values: AdapterChat) {
  const edits = roomSettingsDiff(current, next)
  const overrides = roomSettingsDiff(base, next)
  const update = (old, changed, diff) => {
    const result = { ...old }
    for (const key of Object.keys(changed || {})) {
      const value = changed[key]
      if (value && typeof value === 'object' && !Array.isArray(value)) {
        result[key] = update(old?.[key], value, diff?.[key])
        if (!Object.keys(result[key]).length) delete result[key]
      } else if (diff && Object.hasOwn(diff, key)) result[key] = value
      else delete result[key]
    }
    return result
  }
  return {
    group: update(values.group, edits.group, overrides.group),
    chat: update(values.chat, edits.chat, overrides.chat),
  }
}

export function splitReplies(values: AdapterChat) {
  const group = { ...values.group }
  const triggers = {}
  for (const key of triggerGroup) {
    if (Object.hasOwn(group, key)) triggers[key] = group[key]
    delete group[key]
  }
  const { triggers: calls, ...messages } = values.chat || {}
  return { group, triggers, calls, messages }
}
