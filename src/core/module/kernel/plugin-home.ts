import { instanceHome, instanceUuid } from '../../store/instance-data.ts'
import {
  existsSync,
  mkdirSync,
  realpathSync,
  symlinkSync,
  readlinkSync,
  lstatSync,
  unlinkSync,
} from 'node:fs'
import { basename, join, relative, resolve } from 'node:path'
import { organized, storageRoot } from '../../store/layout.ts'
import { BUILTIN_DIR } from '../loader.ts'
import type { ModuleRecord } from '../loader.ts'
import { dataDir, pluginDataDir } from '../../store/index.ts'

export function createPluginHome(id: string, source: string, rec: ModuleRecord) {
  const suffix = rec.instance ? [id, 'instances', rec.instance] : [id]
  const profile = storageRoot()
  const uuid = instanceUuid(profile, id, rec.instance)
  let home: string
  const pluginHome = () => {
    if (home) return home
    const root = uuid ? instanceHome(profile, id, uuid) : dataDir('module-homes', ...suffix)
    if (!uuid) mkdirSync(root, { recursive: true })
    const link = (path: string, destination: string) => {
      const oldRoot = storageRoot()
      const target = relative(oldRoot, destination).split(/[\\/]/)
      if (
        organized() &&
        target[0] === 'data' &&
        ['plugins', 'modules'].includes(target[1]) &&
        lstatSync(path, { throwIfNoEntry: false })?.isSymbolicLink()
      ) {
        const old = join(
          oldRoot,
          target[1] === 'plugins' ? 'modules-data' : 'modules',
          ...target.slice(2),
        )
        const previousData = join(oldRoot, 'data/plugins', ...suffix)
        const priorLayout = join(oldRoot, 'modules-data', ...suffix)
        const localData = join(oldRoot, 'data/plugins', '@local', ...suffix)
        const actual = resolve(readlinkSync(path))
        if (
          actual !== resolve(destination) &&
          (actual === old ||
            actual === previousData ||
            actual === priorLayout ||
            actual === localData)
        )
          unlinkSync(path)
      }
      if (!existsSync(path))
        symlinkSync(destination, path, process.platform === 'win32' ? 'junction' : 'dir')
      if (realpathSync(path) !== realpathSync(destination)) throw Error('插件目录映射不一致')
    }
    if (!uuid) {
      const legacy = pluginDataDir(id, rec.instance)
      mkdirSync(legacy, { recursive: true })
      link(join(root, 'data'), legacy)
    }

    const assets = join(rec.dir || join(BUILTIN_DIR, id), 'dist')
    const dist = join(root, 'dist')
    if (source === 'user' && lstatSync(dist, { throwIfNoEntry: false })?.isSymbolicLink()) {
      const previous = resolve(root, readlinkSync(dist))
      if (basename(previous) === 'dist' && previous !== resolve(assets)) unlinkSync(dist)
    }
    if (existsSync(assets)) link(dist, assets)
    return (home = root)
  }
  return { suffix, uuid, pluginHome }
}
