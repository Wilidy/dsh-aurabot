import { lstatSync, readdirSync } from 'node:fs'

export function isV1Work(folder: string, name: string) {
  if (folder === 'imagegen') return /\.(png|jpe?g|gif|webp)$/i.test(name)
  return folder === 'video-out' && /\.mp4$/i.test(name)
}

export function regular(path: string, directory = false) {
  const stat = lstatSync(path, { throwIfNoEntry: false })
  if (!stat) return false
  if (!(directory ? stat.isDirectory() : stat.isFile())) throw Error('V1 数据路径含链接或特殊文件')
  return true
}

export const entries = (dir: string) =>
  regular(dir, true)
    ? readdirSync(dir, { withFileTypes: true }).sort((a, b) =>
        a.name < b.name ? -1 : a.name > b.name ? 1 : 0,
      )
    : []
