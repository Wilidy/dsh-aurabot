import { existsSync, readdirSync, unlinkSync } from 'node:fs'
import { join } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import { atomic, child, directory, parse, regularFile } from '../state/disk.ts'
import { bindInstances, checkBindings, emptyTree, upgradeRootPlacement, UUID, type CanvasTree } from './tree.ts'

type Mapping = { id: string; uuid: string; instance?: string }
const sections = ['groups', 'packages', 'instances'] as const
type Section = typeof sections[number]

function readMetadata(path: string) {
  try {
    return parse(path)
  } catch {
    throw Error('无法读取分组记录：' + path)
  }
}

function filename(dir: string, section: Section, id: string, folderOf = directory) {
  if (typeof id !== 'string' || !UUID.test(id)) throw Error('无效的配置 UUID')
  const folder = folderOf(dir, section)
  return section === 'instances'
    ? join(folderOf(folder, id), 'instance.json')
    : join(folder, id + '.json')
}

function records(dir: string, section: Section) {
  const folder = directory(dir, section)
  const result = new Map<string, string>()
  if (!existsSync(folder)) return result
  for (const name of readdirSync(folder)) {
    if (section !== 'instances' && !name.endsWith('.json')) continue
    const id = section === 'instances' ? name : name.slice(0, -5)
    if (!UUID.test(id)) continue
    const path = filename(dir, section, id)
    regularFile(path)
    if (existsSync(path)) result.set(id, path)
  }
  return result
}

export function loadTree(dir: string, entries?: Mapping[], onUpgrade?: () => void): CanvasTree | undefined {
  const path = join(dir, 'root.json')
  regularFile(path)
  if (!existsSync(path)) {
    if (sections.some(key => existsSync(join(dir, key)) && records(dir, key).size))
      throw Error('分组配置缺少 root.json')
    return
  }
  const { format, rootId, revision } = readMetadata(path)
  const read = (key: Section) => Array.from(records(dir, key), ([id, file]) => {
    const row = readMetadata(file)
    if (row.id !== id) throw Error('分组记录与文件名不一致：' + id)
    return row
  })
  const tree = { format, rootId, revision,
    groups: read('groups'), packages: read('packages'), instances: read('instances') }
  if (upgradeRootPlacement(tree)) onUpgrade?.()
  if (entries) checkBindings(tree, entries)
  return tree
}

export function planTree(dir: string, previous: Mapping[], entries: Mapping[], restored?: CanvasTree) {
  const current = loadTree(dir, previous)
  if (restored) checkBindings(restored, entries)
  const next = restored ?? bindInstances(current ?? emptyTree(), entries)
  return { ...next, revision: (current?.revision ?? 0) + 1 }
}

export function persistTree(dir: string, tree: CanvasTree, entries: Mapping[]) {
  checkBindings(tree, entries)
  for (const section of sections) {
    const old = records(dir, section)
    for (const row of tree[section]) {
      const file = old.get(row.id)
      if (!file || !isDeepStrictEqual(parse(file), row)) atomic(filename(dir, section, row.id, child), row)
      old.delete(row.id)
    }
    for (const file of old.values()) unlinkSync(file)
  }
  const { format, revision, rootId } = tree
  atomic(join(dir, 'root.json'), { format, rootId, revision })
}
