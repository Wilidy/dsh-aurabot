import { isDeepStrictEqual } from 'node:util'
import type { CanvasInstance } from '../../../../src/core/config/canvas/types.ts'
import type { AurabotConfig } from '../../../../src/core/config/shape/defaults.ts'

export function untouchedSettings(fields: { key: string; default?: unknown }[], settings: Record<string, unknown>) {
  return fields.every(f => !Object.hasOwn(settings, f.key) || isDeepStrictEqual(settings[f.key], f.default))
}

export function reconcileGuideRequests(previous: AurabotConfig, next: AurabotConfig) {
  const changed = (key: string) =>
    !isDeepStrictEqual(previous.adapterRanges?.[key], next.adapterRanges?.[key]) ||
    !isDeepStrictEqual(previous.adapterChat?.[key], next.adapterChat?.[key])
  for (const [id, state] of Object.entries(previous.modules ?? {})) {
    if (!state?.instanceBotIds?.length || !next.modules?.[id]) continue
    const { instances: oldRows, ...base } = previous.ext?.[id] ?? {}
    const { instances: newRows, ...updated } = next.ext?.[id] ?? {}
    if (state.baseCreationId && (changed(id) || !isDeepStrictEqual(base, updated) ||
        state.baseEnabled !== next.modules[id].baseEnabled)) delete next.modules[id].baseCreationId
    if (!Array.isArray(oldRows) || !Array.isArray(newRows)) continue
    const previousById = new Map<string, Record<string, unknown>>()
    for (const row of oldRows) if (row?.creationId) previousById.set(row.id, row)
    if (!previousById.size) continue
    for (const row of newRows) {
      const old = previousById.get(row?.id)
      if (!old) continue
      if (changed(id + '@' + row.id) || row.enabled !== old.enabled || !isDeepStrictEqual(row.config, old.config))
        delete row.creationId
      else row.creationId = old.creationId
    }
  }
}

export function cancelSlot(
  slots: CanvasInstance[], reservation: Record<string, unknown>, instance: string,
  requestId: unknown, creationId: unknown, untouched: boolean, bound: boolean,
) {
  if (typeof requestId !== 'string' || !/^[a-f0-9]{32}$/i.test(requestId) || !reservation.id) return 'changed'
  const slot = slots.find(row => row.id === reservation.id)
  if (!slot) return 'absent'
  const key = slot.instance ? slot.moduleId + '@' + slot.instance : slot.moduleId
  if (key !== instance || slot.groupId !== reservation.groupId) return 'changed'
  if (bound) return 'bound'
  if (creationId) return creationId === requestId ? 'remove' : 'changed'
  return slot.enabled === false && untouched ? 'remove' : 'changed'
}
