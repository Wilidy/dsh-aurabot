import { adapterChatPatch, type AdapterChat } from '../../../src/core/config/adapter-chat.ts'

// Both the adapter editor and the persona list update the same instance key.
// Keep the other reply sections intact, including fields inherited from groups.
export function changeAdapterChat(prev, instance: string, patch: Partial<AdapterChat>) {
  const adapterChat = { ...prev.adapterChat }
  const { chat, group, ...settings } = patch
  const next: AdapterChat = { ...adapterChat[instance] }
  for (const key of Object.keys(patch)) delete next[key]
  Object.assign(next, adapterChatPatch(settings))
  if (group && Object.keys(group).length) next.group = group
  if (chat && Object.keys(chat).length) next.chat = chat
  if (Object.keys(next).length) adapterChat[instance] = next
  else delete adapterChat[instance]
  return { ...prev, adapterChat }
}
