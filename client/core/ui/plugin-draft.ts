import { sectionsByPlugin } from '../../../src/core/config/plugin-sections.ts'

import { settingsEqual as same } from './settings-equal.ts'

export function pluginChange(mod, enabled, baseline, draft, instance = '') {
  const id = mod.id
  const sections = mod.builtin ? sectionsByPlugin[id] || [] : []
  const independent = Boolean(mod.reusable && (instance || mod.kind === 'adapter' ||
    baseline.ext?.[id]?.instances?.length || typeof baseline.modules?.[id]?.baseEnabled === 'boolean'))
  if (independent && instance) {
    const baseExt = baseline.ext?.[id] || {}
    const baseInstances = Array.isArray(baseExt.instances) ? baseExt.instances : []
    const nextInstances = baseInstances.map((row) =>
      row.id === instance ? { ...row, enabled } : row,
    )
    const baseMod = baseline.modules?.[id] || {}
    const needEnableModule = enabled && (baseMod.enabled ?? mod.enabled) === false
    const hasDraft = !same(
      draft.ext?.[id]?.instances?.find((row) => row.id === instance)?.config,
      baseInstances.find((row) => row.id === instance)?.config,
    )
    const patch: Record<string, any> = {
      ext: { [id]: { instances: nextInstances } },
    }
    if (needEnableModule) {
      patch.modules = {
        [id]: {
          enabled: true,
          ...(baseMod.baseDisabled ? {} : { baseEnabled: false }),
        },
      }
    }
    return {
      patch,
      hasDraft: Boolean(hasDraft),
      reconcile(current, saved) {
        const savedRows = Array.isArray(saved.ext?.[id]?.instances) ? saved.ext[id].instances : []
        const savedRow = savedRows.find((row) => row.id === instance)
        const curExt = current.ext?.[id] || {}
        const curRows = Array.isArray(curExt.instances) ? curExt.instances : []
        return {
          ...current,
          ...(saved.modules?.[id]
            ? {
                modules: {
                  ...current.modules,
                  [id]: {
                    ...current.modules?.[id],
                    enabled: saved.modules[id].enabled,
                    ...(saved.modules[id].baseEnabled !== undefined
                      ? { baseEnabled: saved.modules[id].baseEnabled }
                      : {}),
                  },
                },
              }
            : {}),
          ext: {
            ...current.ext,
            [id]: {
              ...curExt,
              instances: curRows.map((row) =>
                row.id === instance && savedRow ? { ...row, enabled: savedRow.enabled } : row,
              ),
            },
          },
        }
      },
    }
  }
  if (independent && !instance) {
    const baseInstances = Array.isArray(baseline.ext?.[id]?.instances)
      ? baseline.ext[id].instances
      : []
    const hasSubInstances = baseInstances.length > 0
    const modulePatch = hasSubInstances
      ? enabled
        ? { enabled: true, baseEnabled: true }
        : { baseEnabled: false }
      : { enabled, baseEnabled: enabled }
    const hasDraft = draft._resetModules?.includes(id) || !same(draft.ext?.[id], baseline.ext?.[id]) ||
      sections.some(key => !same(draft[key], baseline[key]))
    return {
      patch: { modules: { [id]: modulePatch } },
      hasDraft: Boolean(hasDraft),
      reconcile(current, saved) {
        return {
          ...current,
          modules: {
            ...current.modules,
            [id]: {
              ...current.modules?.[id],
              enabled: saved.modules[id].enabled,
              baseEnabled: saved.modules[id].baseEnabled,
            },
          },
        }
      },
    }
  }
  const hasDraft =
    draft._resetModules?.includes(id) ||
    !same(draft.ext?.[id], baseline.ext?.[id]) ||
    sections.some((key) => !same(draft[key], baseline[key]))
  return {
    patch: { modules: { [id]: { enabled } } },
    hasDraft: Boolean(hasDraft),
    reconcile(current, saved) {
      return {
        ...current,
        ...(id === 'mood' && saved.mood && { mood: { ...current.mood, enabled: saved.mood.enabled } }),
        modules: {
          ...current.modules,
          [id]: {
            ...current.modules?.[id],
            enabled: saved.modules[id].enabled,
          },
        },
      }
    },
  }
}
