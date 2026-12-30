import { createHash } from 'node:crypto'
import { existsSync, lstatSync, mkdirSync, readFileSync, realpathSync } from 'node:fs'
import { link, lstat, open, realpath, unlink } from 'node:fs/promises'
import { basename, dirname, isAbsolute, join, normalize, parse, relative, resolve } from 'node:path'
import { writeAtomicText } from '../../../../src/core/store/atomic.ts'
import { defineTool, str } from '../../../../src/tools/index.ts'
import { waitForControl, workHeld } from './work-control.ts'
import { journalPath } from './work-journal.ts'
import type { Task } from './task-state.ts'

type Change = {
  from: string
  to: string
  before: string
  after: string
  identity: string
  backup?: string
  undoPending?: boolean
  status: 'pending' | 'done' | 'undone'
}
const maxBytes = 1024 * 1024
const digest = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex')
const identity = (info) => String(info.dev) + '-' + String(info.ino)

export function workRoot(value: unknown, source: string) {
  if (!value) return
  if (
    typeof value !== 'string' ||
    !isAbsolute(value) ||
    !source?.includes(value) ||
    /^(?:\\\\|\/\/)|[\x00-\x1f\u202a-\u202e\u2066-\u2069]/u.test(value) ||
    value.split(/[\\/]/).includes('..')
  )
    throw Error('工作目录必须是发起人本次消息中指定的绝对路径')
  const before = source.slice(0, source.indexOf(value))
  if ((process.platform === 'win32' && !/^[a-z]:[\\/]/i.test(value)) || /[a-z0-9_./\\:-]$/i.test(before))
    throw Error('工作目录需要与原文中的完整绝对路径一致')
  const root = resolve(value)
  if (root === parse(root).root || relative(realpathSync(root), root) || !lstatSync(root).isDirectory())
    throw Error('请选择普通目录，不能选择根目录或链接')
  // Do not accept a prefix of a deeper path as an authorization for its parent.
  const after = source.slice(source.indexOf(value) + value.length)
  if (after && !/^[\s，。；！：、」』”"'）),;!?]/u.test(after)) throw Error('工作目录需要与原文一致')
  return root
}
// An absolute path can be re-used by another directory between pause and resume.
export function workDirectoryId(root: string) {
  const info = lstatSync(root, { bigint: true })
  if (!info.isDirectory() || relative(root, realpathSync(root))) throw Error('原工作目录已改变，请重新确认')
  return identity(info)
}
function fileIn(t: Task, name: string) {
  if (t.editIdentity && workDirectoryId(t.editRoot) !== t.editIdentity)
    throw Error('原工作目录已改变，未修改文件')
  if (
    !t.editRoot ||
    !name ||
    typeof name !== 'string' ||
    basename(name) !== name ||
    name !== normalize(name) ||
    name.length > 240 ||
    /^[. ]|[. ]$|[<>:"|?*\\/\x00-\x1f\u202a-\u202e\u2066-\u2069]/u.test(name) ||
    /^(?:con|prn|aux|nul|com\d|lpt\d)(?:\.|$)/i.test(name)
  )
    throw Error('仅支持已授权目录中的普通文件名')
  return join(t.editRoot, name)
}

async function inspect(file: string, limit: number) {
  const info = await lstat(file)
  if (!info.isFile() || info.nlink !== 1 || info.size > limit || relative(file, await realpath(file)))
    throw Error('文件过大、已移动或非普通文件')
  const handle = await open(file, 'r')
  try {
    const current = await handle.stat()
    if (identity(info) !== identity(current) || current.size > limit) throw Error('读取期间文件已变动')
    const bytes = await handle.readFile()
    if (bytes.length !== current.size) throw Error('读取期间文件已变动')
    return { identity: identity(current), bytes, hash: digest(bytes) }
  } finally {
    await handle.close()
  }
}
// A control request may arrive between a file read and the final write. In
// that case roll back any provisional link, then re-read after the decision.
class ControlPending extends Error {}

const check = (valid: () => boolean) => {
  if (!valid()) throw Error('任务已结束或授权已改变')
}

// link() fails atomically if the destination exists. Never rename over a later user file.
async function move(file: string, to: string, expected: string, hash: string, valid: () => boolean) {
  check(valid)
  await link(file, to)
  try {
    const a = await lstat(file)
    const b = await lstat(to)
    if (a.nlink !== 2 || !a.isFile() || identity(a) !== expected || identity(b) !== expected)
      throw Error('文件已变化')
    const handle = await open(to, 'r')
    try {
      const current = await handle.stat()
      if (
        identity(current) !== expected ||
        current.size > 32 * maxBytes ||
        digest(await handle.readFile()) !== hash
      )
        throw Error('文件内容已变化')
    } finally {
      await handle.close()
    }
    check(valid)
  } catch (e) {
    if (identity(await lstat(to)) === expected) await unlink(to)
    throw e
  }
  await unlink(file)
}

async function overwrite(file: string, expected: string, hash: string, bytes: Buffer, valid: () => boolean) {
  const handle = await open(file, 'r+')
  try {
    const info = await handle.stat()
    if (
      identity(info) !== expected ||
      info.nlink !== 1 ||
      info.size > maxBytes ||
      digest(await handle.readFile()) !== hash
    )
      throw Error('文件内容或归属已变化')
    check(valid)
    let pos = 0
    while (pos < bytes.length) {
      const { bytesWritten } = await handle.write(bytes, pos, bytes.length - pos, pos)
      if (!bytesWritten) throw Error('写入未完成，已保留备份')
      pos += bytesWritten
    }
    await handle.truncate(bytes.length)
    await handle.sync()
  } finally {
    await handle.close()
  }
}

export function workFiles(file: string, save: () => void) {
  const busy = new Set<string>()
  function journal(t: Task) {
    const path = journalPath(file, t) + '.changes'
    const entries: Change[] = existsSync(path) ? JSON.parse(readFileSync(path, 'utf8')) : []
    const persist = () => {
      mkdirSync(dirname(path), { recursive: true, mode: 0o700 })
      writeAtomicText(path, JSON.stringify(entries), { flush: true, mode: 0o600 })
      t.changesDone = entries.filter((r) => r.status === 'done').length
      save()
    }
    return { entries, persist }
  }
  async function exclusive<T>(t: Task, fn: () => Promise<T>) {
    if (busy.has(t.id)) throw Error('请等待上一项文件操作完成')
    busy.add(t.id)
    try {
      return await fn()
    } finally {
      busy.delete(t.id)
    }
  }
  async function change(t: Task, from: string, to: string, content: unknown, valid: () => boolean) {
    check(valid)
    const { entries, persist } = journal(t)
    if (entries.length >= 500 || entries.some((r) => r.status === 'pending'))
      throw Error('变更已达上限或存在待核实的操作')
    const a = fileIn(t, from)
    const b = fileIn(t, to)
    const edit = a === b
    if (
      edit &&
      (typeof content !== 'string' ||
        !/\.(?:txt|md|csv)$/iu.test(from) ||
        Buffer.byteLength(content) > maxBytes)
    )
      throw Error('替换仅支持 1 MB 以内的 txt、md、csv 文件')
    if (!edit && (existsSync(b) || !relative(a, b))) throw Error('目标文件已存在，请先核对')
    const before = await inspect(a, edit ? maxBytes : 32 * maxBytes)
    const bytes = edit ? Buffer.from(String(content)) : before.bytes
    const item: Change = {
      from,
      to,
      identity: before.identity,
      before: before.hash,
      after: digest(bytes),
      status: 'pending',
    }
    if (edit) {
      item.backup = before.bytes.toString('base64')
      if (entries.reduce((size, e) => size + (e.backup?.length || 0), item.backup.length) > 12 * maxBytes)
        throw Error('此工作已达备份上限，文件未修改')
    }
    check(valid)
    if (edit && item.before === item.after) return false
    entries.push(item)
    persist()
    try {
      if (edit) await overwrite(a, item.identity, item.before, bytes, valid)
      else await move(a, b, item.identity, item.before, valid)
    } catch (error) {
      // If the guard cancelled before any write, do not leave a phantom pending operation.
      const original = await inspect(a, edit ? maxBytes : 32 * maxBytes).catch(() => null)
      if (
        original?.identity === before.identity &&
        original?.hash === item.before &&
        (edit || !existsSync(b))
      ) {
        entries.pop()
        persist()
      } else if (error instanceof ControlPending) {
        throw Error('本次文件变更尚未核实，已停止后续操作')
      }
      throw error
    }
    item.status = 'done'
    persist()
    return true
  }
  async function undo(t: Task, valid: () => boolean) {
    return exclusive(t, async () => {
      check(valid)
      const { entries, persist } = journal(t)
      if (!entries.length) throw Error('没有可自动撤销的文件变更。命令、已发送消息和外部操作不能自动撤销')
      let restored = 0
      for (const item of [...entries].reverse()) {
        if (item.status === 'undone') continue
        const a = fileIn(t, item.from)
        const b = fileIn(t, item.to)
        const edit = a === b
        // A crash may occur after logging intent but before the write, or after
        // undoing the write but before confirming it. Reconcile only the exact
        // original file. An occupied destination or a new inode remains a conflict.
        if ((item.status === 'pending' || item.undoPending) && (edit || !existsSync(b))) {
          const original = await inspect(a, edit ? maxBytes : 32 * maxBytes).catch(() => null)
          if (original?.identity === item.identity && original.hash === item.before) {
            check(valid)
            item.status = 'undone'
            delete item.undoPending
            persist()
            continue
          }
        }
        const current = await inspect(b, edit ? maxBytes : 32 * maxBytes).catch(() => null)
        if (
          !current ||
          current.identity !== item.identity ||
          current.hash !== item.after ||
          (!edit && existsSync(a))
        )
          throw Error(
            '恢复遇到冲突，已恢复 ' + restored + ' 项。文件已变化或原名被占用，未覆盖，请核对 ' + item.to,
          )
        check(valid)
        item.undoPending = true
        persist()
        if (!edit) await move(b, a, item.identity, item.after, valid)
        else {
          const bytes = Buffer.from(item.backup, 'base64')
          if (digest(bytes) !== item.before) throw Error('备份校验失败，未修改原件')
          await overwrite(a, item.identity, item.after, bytes, valid)
        }
        restored++
        delete item.undoPending
        item.status = 'undone'
        persist()
      }
      return restored
    })
  }
  function tool(t: Task, valid: () => boolean, signal: AbortSignal) {
    return defineTool({
      name: 'work_files',
      description:
        '按发起人授权修改指定目录里的文件。rename 同目录批量重命名，pairs 为 [{from,to}]，均用纯文件名。replace 通过 file、content 备份后替换原文。每一步可暂停或撤销。',
      properties: {
        action: { type: 'string', enum: ['rename', 'replace'] },
        pairs: {
          type: 'array',
          items: {
            type: 'object',
            properties: { from: str('原名'), to: str('新名') },
            required: ['from', 'to'],
          },
        },
        file: str('原文件名'),
        content: str('完整新文本'),
      },
      required: ['action'],
      execute: (args) =>
        exclusive(t, async () => {
          const edit = args.action === 'replace'
          const pairs = edit ? [{ from: args.file, to: args.file }] : args.pairs
          if (
            (!edit && args.action !== 'rename') ||
            !Array.isArray(pairs) ||
            !pairs.length ||
            pairs.length > 200
          )
            throw Error('一次处理 1～200 个文件')
          const instruction = t.instruction
          const allowed = () => {
            if (signal.aborted || !valid()) return false
            if (t.instruction !== instruction) throw Error('发起人已修改要求，请核对变更记录再继续')
            if (workHeld(t.child)) throw new ControlPending()
            return true
          }
          let changed = 0
          for (const pair of pairs) {
            if (!edit && pair.from === pair.to) throw Error('新旧文件名相同')
            for (;;) {
              if (!(await waitForControl(t.child, signal))) throw Error('工作已暂停或停止')
              try {
                if (await change(t, pair.from, pair.to, edit ? args.content : undefined, allowed)) changed++
                break
              } catch (error) {
                if (!(error instanceof ControlPending)) throw error
              }
            }
          }
          return {
            ok: true,
            message: changed ? '已完成 ' + changed + ' 项，变更已记录' : '文件内容相同，无需修改',
          }
        }),
    })
  }
  const changes = (t: Task) => journal(t).entries.map(({ from, to, status }) => ({ from, to, status }))
  async function undoChain(tasks: Task[], valid: () => boolean) {
    const leaf = tasks[0]
    if (!leaf || tasks.some((t) => busy.has(t.id))) throw Error('请等待上一项文件操作完成')
    const mutable = tasks.filter((t) => journal(t).entries.some((e) => e.status !== 'undone'))
    if (!mutable.length) throw Error('没有可自动撤销的文件变更。命令、已发送消息和外部操作不能自动撤销')
    let count = 0
    leaf.restoring = true
    save()
    try {
      for (const t of mutable) {
        check(valid)
        count += await undo(t, valid)
      }
      for (const task of tasks) task.restored = Date.now()
      return count
    } catch (e) {
      throw Error((count ? '前序已恢复 ' + count + ' 项。' : '') + e.message)
    } finally {
      delete leaf.restoring
      save()
    }
  }
  return { undo: undoChain, tool, changes, busy: (t: Task) => !!t.restoring || busy.has(t.id) }
}
