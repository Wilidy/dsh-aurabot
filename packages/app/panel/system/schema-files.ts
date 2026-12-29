import { DEFAULTS } from '../../../../src/core/config/shape/defaults.ts'
import { existsSync, statSync } from 'node:fs'
import { lstat, mkdir, readdir, realpath, open, link, unlink } from 'node:fs/promises'
import { execFile } from 'node:child_process'
import { dirname, isAbsolute, join } from 'node:path'
import { promisify } from 'node:util'
import { fileLimitBytes } from '../../../../src/core/message/media/limits.ts'
import { randomUUID } from 'node:crypto'
import { dataDir } from '../../../../src/core/store/index.ts'
import { validPickerPath, type SettingsField } from '../../../../src/core/config/shape/schema.ts'

const execFileAsync = promisify(execFile)

function pickInitialDirectory(current: string): string {
  const raw = String(current || '').trim()
  if (!raw || !isAbsolute(raw)) return ''
  try {
    if (existsSync(raw)) {
      const st = statSync(raw)
      return st.isDirectory() ? raw : dirname(raw)
    }
    const parent = dirname(raw)
    if (parent && existsSync(parent) && statSync(parent).isDirectory()) return parent
  } catch {}
  return ''
}

export async function openNativeFileDialog(options: {
  title: string
  directoryOnly: boolean
  filters: string[]
  initialDir: string
}): Promise<
  { ok: true; path?: string; cancelled?: boolean } | { ok: false; fallback: true; message: string }
> {
  const exts = options.filters
    .filter((item) => item.startsWith('.') && /^\.[a-z0-9]+$/i.test(item))
    .map((item) => item.toLowerCase())
  if (process.platform === 'win32') {
    const psQuote = (s: string) => `'${s.replace(/'/g, "''")}'`
    const lines = [
      '[Console]::OutputEncoding = [System.Text.Encoding]::UTF8',
      'Add-Type -AssemblyName System.Windows.Forms',
      '$owner = New-Object System.Windows.Forms.Form',
      '$owner.TopMost = $true',
      '$owner.StartPosition = [System.Windows.Forms.FormStartPosition]::CenterScreen',
      '$owner.ShowInTaskbar = $false',
      '$owner.WindowState = [System.Windows.Forms.FormWindowState]::Minimized',
      '$owner.Show()',
      '$owner.Activate()',
    ]
    if (options.directoryOnly) {
      lines.push(
        '$dialog = New-Object System.Windows.Forms.FolderBrowserDialog',
        `$dialog.Description = ${psQuote(options.title)}`,
      )
      if (options.initialDir) {
        lines.push(`$dialog.SelectedPath = ${psQuote(options.initialDir)}`)
      }
      lines.push(
        '$result = $dialog.ShowDialog($owner)',
        '$owner.Close()',
        'if ($result -eq [System.Windows.Forms.DialogResult]::OK) { Write-Output $dialog.SelectedPath }',
      )
    } else {
      const filterPattern = exts.length
        ? `支持的文件 (${exts.map((e) => '*' + e).join(';')})|${exts.map((e) => '*' + e).join(';')}|所有文件 (*.*)|*.*`
        : '所有文件 (*.*)|*.*'
      lines.push(
        '$dialog = New-Object System.Windows.Forms.OpenFileDialog',
        `$dialog.Title = ${psQuote(options.title)}`,
        `$dialog.Filter = ${psQuote(filterPattern)}`,
        '$dialog.Multiselect = $false',
      )
      if (options.initialDir) {
        lines.push(`$dialog.InitialDirectory = ${psQuote(options.initialDir)}`)
      }
      lines.push(
        '$result = $dialog.ShowDialog($owner)',
        '$owner.Close()',
        'if ($result -eq [System.Windows.Forms.DialogResult]::OK) { Write-Output $dialog.FileName }',
      )
    }
    try {
      const { stdout } = await execFileAsync(
        'powershell.exe',
        ['-NoProfile', '-NonInteractive', '-STA', '-Command', lines.join('; ')],
        { timeout: 300000, windowsHide: true },
      )
      const picked = String(stdout || '')
        .split(/\r?\n/)
        .map((line) => line.trim())
        .filter(Boolean)
        .pop()
      return picked ? { ok: true, path: picked } : { ok: true, cancelled: true }
    } catch (error) {
      return {
        ok: false,
        fallback: true,
        message: error instanceof Error ? error.message : '无法打开系统文件选择器',
      }
    }
  }

  if (process.platform === 'darwin') {
    const esc = (s: string) => s.replace(/\\/g, '\\\\').replace(/"/g, '\\"')
    const loc = options.initialDir
      ? ` default location POSIX file "${esc(options.initialDir)}"`
      : ''
    const typeClause =
      !options.directoryOnly && exts.length
        ? ` of type {${exts.map((e) => `"${e.slice(1)}"`).join(', ')}}`
        : ''
    const script = options.directoryOnly
      ? `POSIX path of (choose folder with prompt "${esc(options.title)}"${loc})`
      : `POSIX path of (choose file with prompt "${esc(options.title)}"${typeClause}${loc})`
    try {
      const { stdout } = await execFileAsync('osascript', ['-e', script], { timeout: 300000 })
      const picked = String(stdout || '').trim()
      return picked ? { ok: true, path: picked } : { ok: true, cancelled: true }
    } catch (error: any) {
      if (String(error?.stderr || error?.message || '').includes('-128')) {
        return { ok: true, cancelled: true }
      }
      return {
        ok: false,
        fallback: true,
        message: error instanceof Error ? error.message : '无法打开访达选择器',
      }
    }
  }

  if (!process.env.DISPLAY && !process.env.WAYLAND_DISPLAY)
    return { ok: false, fallback: true, message: '当前宿主没有桌面会话' }
  const zenityArgs = options.directoryOnly
    ? ['--file-selection', '--directory', `--title=${options.title}`]
    : ['--file-selection', `--title=${options.title}`]
  if (options.initialDir) zenityArgs.push(`--filename=${options.initialDir}/`)
  if (!options.directoryOnly && exts.length) {
    zenityArgs.push(`--file-filter=${exts.map((e) => '*' + e).join(' ')}`)
  }
  try {
    const { stdout } = await execFileAsync('zenity', zenityArgs, { timeout: 300000 })
    const picked = String(stdout || '').trim()
    return picked ? { ok: true, path: picked } : { ok: true, cancelled: true }
  } catch (error: any) {
    if (error?.code === 1) return { ok: true, cancelled: true }
    try {
      const kdialogArgs = options.directoryOnly
        ? ['--getexistingdirectory', options.initialDir || '.']
        : [
            '--getopenfilename',
            options.initialDir || '.',
            exts.length ? exts.map((e) => '*' + e).join(' ') : '*',
          ]
      const { stdout } = await execFileAsync('kdialog', kdialogArgs, { timeout: 300000 })
      const picked = String(stdout || '').trim()
      return picked ? { ok: true, path: picked } : { ok: true, cancelled: true }
    } catch (kdError: any) {
      if (kdError?.code === 1) return { ok: true, cancelled: true }
      return {
        ok: false,
        fallback: true,
        message: '当前系统未检测到可用的桌面文件选择器',
      }
    }
  }
}

const BUILTIN_PATH_FIELDS: Record<string, SettingsField> = {
  'voice:["voxcpm","referenceAudio"]': {
    key: 'referenceAudio',
    label: '参考音频',
    default: DEFAULTS.voice.voxcpm.referenceAudio,
    type: 'path',
    path: {
      allowCreate: true,
      filters: ['.wav', '.mp3', '.ogg', '.m4a', '.aac', '.flac', '.opus', '.webm'],
    },
  },
}

function fieldAt(fields: SettingsField[], selector: string) {
  const steps = JSON.parse(selector)
  if (!Array.isArray(steps) || !steps.length || steps.length > 64) throw Error('字段路径无效')
  let field = fields.find((f) => f.key === steps[0])
  for (const step of steps.slice(1)) {
    if (step === null) field = field?.item
    else if (typeof step === 'number') field = field?.branches?.[step]
    else field = field?.fields?.find((f) => f.key === step)
  }
  if (field?.type !== 'path') throw Error('未声明文件选择器')
  return field
}

export function registerSchemaFiles(http, mods, getConfig) {
  http.route('/modules/schema-files/native-pick', async (req) => {
    if (req.method !== 'POST') return { ok: false, message: '请使用 POST' }
    const body = (await http.readBody(req)) || {}
    const id = String(body.id || '').trim()
    const fieldSelector = JSON.stringify(Array.isArray(body.field) ? body.field : [])
    const mod = mods.status().find((m) => m.id === id)
    if (!mod) throw Error('插件不存在')
    const builtinKey = `${mod.id}:${fieldSelector}`
    const field = BUILTIN_PATH_FIELDS[builtinKey] ?? fieldAt(mod.settings || [], fieldSelector)
    const filters: string[] = field.path?.filters || []
    const directoryOnly =
      filters.includes('directory') &&
      (body.directory === true || filters.every((f) => f === 'directory'))
    return openNativeFileDialog({
      title: field.label || (directoryOnly ? '选择目录' : '选择文件'),
      directoryOnly,
      filters,
      initialDir: pickInitialDirectory(String(body.current || '')),
    })
  })

  http.route('/modules/schema-files', async (req) => {
    const q = http.query(req)
    const mod = mods.status().find((m) => m.id === q.id)
    if (!mod) throw Error('插件不存在')
    const builtinKey = `${mod.id}:${JSON.stringify(JSON.parse(q.field || '[]'))}`
    const field = BUILTIN_PATH_FIELDS[builtinKey] ?? fieldAt(mod.settings || [], q.field)
    if (
      q.instance &&
      (!/^[\w-]+$/.test(q.instance) || !mod.instances?.some((i) => i.id === q.instance))
    )
      throw Error('实例不存在')
    const home = dataDir('modules-data', mod.id, ...(q.instance ? ['instances', q.instance] : []))
    const root = join(home, 'files')
    const folder = q.dir || ''
    if (folder && !validPickerPath('data/files/' + folder)) throw Error('目录无效')
    await mkdir(home, { recursive: true })
    await mkdir(root).catch((e) => {
      if (e.code !== 'EEXIST') throw e
    })
    let directory = root
    for (const part of ['', ...(folder ? folder.split('/') : [])]) {
      directory = join(directory, part)
      const stat = await lstat(directory)
      if (!stat.isDirectory() || stat.isSymbolicLink()) throw Error('目录无效')
    }
    if ((await realpath(directory)) !== join(await realpath(home), 'files', folder))
      throw Error('目录超出范围')
    const filters = field.path?.filters || []
    const accepts = (name) =>
      !filters.length ||
      filters.includes('file') ||
      filters.some((ext) => ext.startsWith('.') && name.toLowerCase().endsWith(ext.toLowerCase()))
    if (req.method === 'GET') {
      const entries = (await readdir(directory, { withFileTypes: true })).filter(
        (e) =>
          validPickerPath('data/files/' + e.name) &&
          (e.isDirectory() || (e.isFile() && accepts(e.name))),
      )
      return {
        ok: true,
        entries: entries.map((e) => ({ name: e.name, directory: e.isDirectory() })),
      }
    }
    if (req.method !== 'POST' || !field.path?.allowCreate || field.disabled)
      throw Error('此字段不允许创建文件')
    const name = String(q.name || '')
    if (name.includes('/') || !validPickerPath('data/files/' + name)) throw Error('文件名无效')
    if (q.action === 'mkdir') {
      await mkdir(join(directory, name))
      return { ok: true }
    }
    if (q.action !== 'upload' || !accepts(name)) throw Error('不支持此文件类型')
    const limit = fileLimitBytes(getConfig())
    const pending = join(home, '.upload-' + randomUUID())
    const handle = await open(pending, 'wx', 0o600)
    let stored = name
    try {
      let size = 0
      for await (const chunk of req) {
        const bytes = Buffer.from(chunk)
        size += bytes.length
        if (size > limit) throw Error('文件超过大小上限（' + limit / 1048576 + ' MB）')
        await handle.writeFile(bytes)
      }
      if (!size) throw Error('文件为空')
      await handle.close()

      try {
        await link(pending, join(directory, stored))
      } catch (error) {
        if (error.code !== 'EEXIST') throw error
        stored = randomUUID() + '-' + name
        await link(pending, join(directory, stored))
      }
    } finally {
      await handle.close()
      await unlink(pending)
    }
    return { ok: true, path: ['data/files', folder, stored].filter(Boolean).join('/') }
  })
}
