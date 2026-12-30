import type { CloneDefinition, CloneRequest } from '../canvas/clone.ts'
import type { ReusablePolicy } from '../canvas/tree.ts'
import { ownerAuthorizationRevision, ownerScopeHash } from '../owner-authorization.ts'
export { ownerAuthorizationRevision } from '../owner-authorization.ts'
import { editScope } from './scoped-edit.ts'
import { randomUUID } from 'node:crypto'
import { dataDir, readJson, writeJson } from '../../store/index.ts'
import { normalize } from './normalize.ts'
import type { AurabotConfig } from '../shape/defaults.ts'

import { organized } from '../../store/layout.ts'
import { readSettings, writeSettings, cloneCanvasGroup, addCanvasInstance } from './files.ts'

const FILE = () => dataDir('config.json')

const snapshots = new WeakMap<object, Record<string, any>>()
function fromFiles(raw: Record<string, any>) {
  const cfg = normalize(structuredClone(raw))
  snapshots.set(cfg, raw)
  return cfg
}

export function loadConfig(reusable?: ReusablePolicy, defaults?: ReadonlyMap<string, boolean>) {
  if (!organized()) return normalize(readJson(FILE(), {}))
  return fromFiles(readSettings(reusable, defaults && (raw => {
    const config = normalize(structuredClone(raw))
    return new Map(Array.from(defaults, ([id, enabled]) => [id, config.modules[id]?.enabled ?? enabled]))
  })))
}

function withVectorMode(c) {
  const mode = c?.memory?.vector?.mode

  if (!mode || c?.memory?.vector?.modeExplicit !== true) return c
  return { ...c, memory: { ...c.memory, vector: { ...c.memory.vector, mode } } }
}

export function saveConfig(cfg, previous = loadConfig(), reusable?: ReusablePolicy) {
  const input = (() => {
    const hasMode = cfg?.memory?.vector && Object.hasOwn(cfg.memory.vector, 'mode')
    const prevMode = previous?.memory?.vector?.mode
    if (hasMode || !prevMode || previous?.memory?.vector?.modeExplicit !== true) return cfg
    return {
      ...(cfg || {}),
      memory: {
        ...(cfg?.memory || {}),
        vector: { ...(cfg?.memory?.vector || {}), mode: prevMode },
      },
    }
  })()
  const c = normalize(input)

  const scopeHash = ownerScopeHash(c)
  if (scopeHash) {
    const revision =
      previous?.ownerAuthorization?.scopeHash === scopeHash
        ? ownerAuthorizationRevision(previous)
        : ''
    c.ownerAuthorization = { scopeHash, revision: revision || randomUUID() }
  } else delete c.ownerAuthorization
  if (organized())
    return fromFiles(
      writeSettings(withVectorMode(c), withVectorMode(previous), snapshots.get(previous), reusable),
    )
  writeJson(FILE(), withVectorMode(c))
  return c
}

let configRevisionCounter = 0

export function commitNewInstance(...args: Parameters<typeof addCanvasInstance>) {
  const { raw, uuid } = addCanvasInstance(...args)
  const config = fromFiles(raw)
  configRevisionCounter++
  return { uuid, config }
}

export function commitScope(...args: Parameters<typeof editScope>) {
  const { raw, ...result } = editScope(...args)
  const config = result.touched.length ? fromFiles(raw) : undefined
  if (config) configRevisionCounter++
  return { ...result, config }
}

export function commitGroupClone(request: CloneRequest, catalog: ReadonlyMap<string, CloneDefinition>) {
  const result = cloneCanvasGroup(request, catalog)
  if (!result.raw) return { summary: result.summary, config: undefined }
  const config = fromFiles(result.raw)
  configRevisionCounter++
  return { summary: result.summary, config }
}

export function configRevision() {
  return configRevisionCounter
}

export function commitConfig(cfg, previous = loadConfig(), reusable?: ReusablePolicy) {
  const c = saveConfig(cfg, previous, reusable)

  if (previous && JSON.stringify(withVectorMode(c)) === JSON.stringify(withVectorMode(previous))) {

    const saved = snapshots.get(c)
    if (saved) snapshots.set(previous, saved)
    return previous
  }
  configRevisionCounter++
  return c
}
