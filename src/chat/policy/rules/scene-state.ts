export type SceneKind = 'direct' | 'continue' | 'candidate' | 'ambiguous' | 'background'
export type SceneExpectation = { uid: string; kind: 'image' | 'message' }
export interface SceneInput {
  mid: string
  uid: string
  at: number
  text: string
  replyId?: string
  atIds?: string[]
  called?: boolean
  quotedBot?: boolean
  hasImage?: boolean
  mediaOnly?: boolean
  pendingSceneIds?: string[]
  activeSceneId?: string
  retrySceneId?: string
}

export interface SceneDecision {
  kind: SceneKind
  sceneId: string
  candidates: string[]
  reason: string
  waitMs: number
  duplicate: boolean
  anchored?: boolean
  directFollowup?: boolean
  engagedRun?: number
}

export type Delivery = {
  at: number
  text: string
  participants: string[]
  sceneId?: string
  sourceIds?: string[]
  receipts?: { mid: string; text: string }[]
  messageIds?: string[]
  expect?: SceneExpectation
  mode?: string
}

interface SceneRow {
  at: number
  mid: string
  uid: string
  text: string
  bot: boolean
  targets: string[]
  receipts?: { mid: string; text: string }[]
  ids: string[]
  scene: string
  candidates: string[]
  kind: SceneKind
  batchContext?: boolean
  position: number
}

export interface Scene {
  id: string
  at: number
  lastBotAt?: number
  lastMode?: string
  engagedRun: number
  directBatchAt?: number
  closed?: boolean
  preceding?: { scene: string; until: number }
  people: Set<string>
  expect?: SceneExpectation
}

type Trial = { position: number; gap: number | null; uid: string }
type PendingTrial = { at: number; position: number; scene: string }
export interface Room {
  scenes: Map<string, Scene>
  rows: SceneRow[]
  trials: Trial[]
  pending: Map<string, PendingTrial>
  lastAt: number
}

export const SCENE_LIFETIME = 10 * 60_000
export const ACTIVE_EXCHANGE = 120_000
export const QUIET_COMMENT = 4 * 60_000
export const PACE_HORIZON = 16_000
export const SHARED_CALL_WINDOW = 2000
export const MAX_ROOMS = 256
export const MAX_SCENES = 12
export const MAX_ROWS = 96
const MAX_TRIALS = 256
export const MAX_PEOPLE = 32

export function validIds(ids: string[] = []) {
  return [...new Set(ids.filter((id) => id && id !== '0').map(String))]
}

export function addPeople(scene: Scene, ids: string[]) {
  for (const id of ids) {
    if (!id || id === 'all') continue
    scene.people.delete(id)
    scene.people.add(id)
    if (scene.people.size > MAX_PEOPLE) scene.people.delete(scene.people.values().next().value!)
  }
}

export function sample(room: Room, uid: string, pending: PendingTrial, gap: number | null) {
  room.trials.push({ uid, position: pending.position, gap })
  if (room.trials.length > MAX_TRIALS) room.trials.shift()
}

export function settleQuiet(room: Room, now: number) {
  for (const [uid, pending] of room.pending) {
    if (now - pending.at <= PACE_HORIZON) continue
    sample(room, uid, pending, null)
    room.pending.delete(uid)
  }
}

export function quietPeriod(room: Room, uid: string, position: number, engaged: boolean) {
  const fallback = position > 1 ? 3500 : engaged ? 8500 : 5000
  const group = room.trials.filter((trial) => trial.position === position)
  const person = group.filter((trial) => trial.uid === uid)
  const trials = person.length >= 4 ? person : group.length >= 12 ? group : []
  if (!trials.length) return fallback
  const gaps = trials
    .flatMap((trial) => (trial.gap === null ? [] : [trial.gap]))
    .sort((a, b) => a - b)
  if (gaps.length / trials.length < 0.25) return position === 1 ? 5000 : 3000
  return Math.min(15_000, Math.max(3500, gaps[Math.floor((gaps.length - 1) * 0.8)] + 1000))
}

export function pushRow(room: Room, row: SceneRow) {

  const later = room.rows.findIndex((known) => known.at > row.at)
  if (later < 0) room.rows.push(row)
  else room.rows.splice(later, 0, row)
  if (room.rows.length > MAX_ROWS) room.rows.shift()
}

export function rowById(room: Room, id?: string) {
  if (!id || id === '0') return undefined
  return room.rows.findLast((row) => row.ids.includes(id))
}

export function decision(
  kind: SceneKind,
  reason: string,
  scene?: Scene,
  candidates: string[] = [],
): SceneDecision {
  return { kind, reason, sceneId: scene?.id || '', candidates, waitMs: 0, duplicate: false }
}
