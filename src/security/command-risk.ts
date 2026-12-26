import { CANVAS_DATA_FOLDER, V2_DATA_FOLDER } from '../core/store/version-root.ts'
import { TOKEN_RE, unquote, baseName, splitSegments, commandIndex } from './shell-words.ts'

const EXEC_RULES = [
  {
    label: '递归删除根目录/盘符',
    re: /\brm\s+-[a-z]*(?:rf|fr)[a-z]*\s+(?:\/|~|\$HOME|[a-zA-Z]:[\\/])(?:\s|$|\*)/i,
  },
  {
    label: '递归删除根目录/盘符',
    re: /\bRemove-Item\b[^\n]*(-Recurse|-r\b)[^\n]*(-Force|-fo\b)?[^\n]*["']?(?:[a-zA-Z]:[\\/]|\/(?:\s|$)|~)/i,
  },
  { label: '递归删除盘符', re: /\b(?:del|erase)\s+(?:\/[a-z]+\s+)*[a-zA-Z]:[\\/]?(\s|$|\*)/i },
  { label: '递归删除目录', re: /\b(?:rd|rmdir)\s+\/[a-z]*s[a-z]*\s+[a-zA-Z]:[\\/]/i },
  { label: '下载后直接执行', re: /(?:curl|wget)\b[^\n|]*\|\s*(?:ba|z|k|da)?sh\b/i },
  {
    label: '下载后直接执行',
    re: /\b(?:iwr|irm|Invoke-WebRequest|Invoke-RestMethod)\b[^\n|]*(?:\||>)[^\n]*(?:iex|Invoke-Expression)\b/i,
  },

  {
    label: '直接写磁盘',
    re: /\bdd\b[^\n]*?\bof=\s*["']?\/dev\/(?:sd[a-z]|hd[a-z]|vd[a-z]|xvd[a-z]|nvme\d|mmcblk\d|md\d|dm-\d|disk\/|mapper\/)/i,
  },
  {
    label: '直接写磁盘',
    re: />\s*\/dev\/(?:sd[a-z]|hd[a-z]|vd[a-z]|xvd[a-z]|nvme\d|mmcblk\d|md\d|dm-\d|disk\/|mapper\/)/i,
  },
  {
    label: '提权/改管理员组',
    re: /\bnet\s+(?:user\s+\S+\s+\S+\s+\/add|localgroup\s+(?:administrators|admin)\b)/i,
  },
  {
    label: '强制改系统目录权限',
    re: /\b(?:takeown|icacls)\s+[^\n]*(?:[a-zA-Z]:\\Windows|\/etc|\/usr|\/bin)\b/i,
  },
  { label: 'chmod 根目录', re: /\bchmod\s+-R\s+777\s+\/(?:\s|$)/i },
  { label: 'forkshell 炸弹', re: /:\s*\(\s*\)\s*\{\s*:\s*\|\s*:\s*&\s*\}/ },
]

const MENTION_WORDS = {
  '清空磁盘/分区': new Set(['mkfs', 'mke2fs', 'fdisk', 'parted', 'diskpart', 'wipefs']),
  '关闭/重启电脑': new Set([
    'shutdown',
    'stop-computer',
    'restart-computer',
    'reboot',
    'halt',
    'poweroff',
  ]),
}

const AURABOT_MODULES_PATH_RE = new RegExp(
  String.raw`plugins-data[\\/]+aurabot[\\/]+(?:(?:v2|${CANVAS_DATA_FOLDER}|${V2_DATA_FOLDER})[\\/]+)?(?:modules(?:-data)?|data[\\/]+(?:modules|plugins|homes|instances))(?:[\\/]|["'\s;]|$)`, 'i',
)
const AURABOT_MODULES_ACTION_RE =
  /\b(?:Remove-Item|Move-Item|Rename-Item|rm|del|erase|rd|rmdir|mv|move|ren|rename)\b/i
const AURABOT_MODULES_DANGER = '删除/移动 Aurabot 模块目录'
function touchesAurabotModules(text) {
  return AURABOT_MODULES_PATH_RE.test(text) && AURABOT_MODULES_ACTION_RE.test(text)
}

const PARTED_READ_ONLY = new Set(['-l', '--list', '-p', 'print', '--pretend'])
const PARTED_WRITE = new Set([
  'mklabel',
  'mkpart',
  'mkpartfs',
  'mkfs',
  'mkswap',
  'rm',
  'resizepart',
  'resize',
  'set',
  'toggle',
  'name',
  'flag',
  'disk_set',
  'disk_toggle',
  'select',
  'rescue',
  'align-check',
])

function mentionHit(cmd, args) {
  const a = args.map((x) => unquote(x).toLowerCase())
  const has = (...xs) => xs.some((x) => a.includes(x))
  if (cmd === 'mkfs' || cmd.startsWith('mkfs.') || cmd === 'mke2fs' || cmd.startsWith('mke2fs.'))
    return '清空磁盘/分区'
  if (cmd === 'fdisk') return has('-l', '--list') ? '' : '清空磁盘/分区'
  if (cmd === 'parted') {
    if (has(...PARTED_READ_ONLY)) {
      if (!a.some((x) => PARTED_WRITE.has(x))) return ''
    }
    return '清空磁盘/分区'
  }
  if (cmd === 'diskpart') return '清空磁盘/分区'
  if (cmd === 'wipefs') {
    const noAct = has('-n', '--no-act')
    const wipe = has('-a', '--all')
    return noAct && !wipe ? '' : '清空磁盘/分区'
  }
  if (MENTION_WORDS['关闭/重启电脑'].has(cmd)) return '关闭/重启电脑'
  if (cmd === 'format' && a.some((x) => /^[a-z]:/.test(x))) return '格式化磁盘'
  if (
    cmd === 'reg' &&
    has('add', 'delete') &&
    a.some((x) => x === 'hklm' || x.startsWith('hklm\\') || x.startsWith('hkey_local_machine'))
  )
    return '改注册表关键项'
  if (cmd === 'vssadmin' && has('delete') && has('shadows')) return '删除卷影副本/引导配置'
  if (cmd === 'wbadmin' && has('delete')) return '删除卷影副本/引导配置'
  if (cmd === 'bcdedit') return '删除卷影副本/引导配置'
  return ''
}

const SHELL_WRAPPERS = new Set([
  'sh',
  'bash',
  'zsh',
  'dash',
  'ksh',
  'ash',
  'fish',
  'busybox',
  'pwsh',
  'powershell',
  'powershell.exe',
  'cmd',
  'cmd.exe',
])
const C_FLAG_RE = /^(?:-[a-z]*c[a-z]*|\/c)$/i
const COMMAND_FLAGS = new Set(['-command', '--command', '/command', '-c', '/c'])

const XARGS_ARG_FLAGS = new Set(['-I', '-n', '-P', '-L', '-s', '-d', '-E', '-a'])
const SSH_ARG_FLAGS = new Set([
  '-p',
  '-i',
  '-l',
  '-o',
  '-F',
  '-J',
  '-L',
  '-R',
  '-D',
  '-W',
  '-b',
  '-c',
  '-E',
  '-e',
  '-m',
  '-O',
  '-Q',
  '-S',
  '-w',
])

function commandSubs(text) {
  const out = []
  const raw = String(text)
  for (let i = 0; i < raw.length; i++) {
    const c = raw[i]
    if (c === '\\') {
      i++
      continue
    }
    if (c === "'") {
      let j = i + 1
      while (j < raw.length && raw[j] !== "'") {
        if (raw[j] === '\\') j++
        j++
      }
      i = j
      continue
    }
    if (c === '`') {
      let j = i + 1
      let buf = ''
      for (; j < raw.length; j++) {
        if (raw[j] === '\\' && j + 1 < raw.length) {
          buf += raw[j + 1]
          j++
          continue
        }
        if (raw[j] === '`') break
        buf += raw[j]
      }
      if (j < raw.length) {
        out.push(buf)
        i = j
      }
      continue
    }
    if (c === '$' && raw[i + 1] === '(') {
      let depth = 1
      let quote = ''
      let j = i + 2
      for (; j < raw.length; j++) {
        const d = raw[j]
        if (quote) {
          if (d === '\\') {
            j++
            continue
          }
          if (d === quote) quote = ''
          continue
        }
        if (d === '"' || d === "'" || d === '`') {
          quote = d
          continue
        }
        if (d === '(') depth++
        else if (d === ')' && --depth === 0) break
      }
      if (depth === 0) {
        out.push(raw.slice(i + 2, j))
        i = j
      }
    }
  }
  return out
}

function skipFlags(args, start, argFlags) {
  let i = start
  while (i < args.length) {
    const a = unquote(args[i])
    if (!a.startsWith('-')) break
    if (argFlags && argFlags.has(a) && i + 1 < args.length) i += 2
    else i++
  }
  return i
}

function scanMentions(text, depth) {
  if (depth > 4) return ''

  for (const sub of commandSubs(text)) {
    const r = scanAll(sub, depth + 1)
    if (r) return r
  }
  for (const seg of splitSegments(text)) {
    const tokens = seg.match(TOKEN_RE) || []
    if (!tokens.length) continue
    const idx = commandIndex(tokens)
    if (idx < 0) continue
    const cmd = baseName(tokens[idx])
    const args = tokens.slice(idx + 1)
    if (SHELL_WRAPPERS.has(cmd)) {
      for (let j = 0; j < args.length; j++) {
        const flag = unquote(args[j]).toLowerCase()
        if (!C_FLAG_RE.test(flag) && !COMMAND_FLAGS.has(flag)) continue
        const payload = args
          .slice(j + 1)
          .map(unquote)
          .join(' ')
        if (payload.trim()) {
          const r = scanAll(payload, depth + 1)
          if (r) return r
        }
        break
      }
    }

    if (cmd === 'eval') {
      const payload = args.map(unquote).join(' ')
      if (payload.trim()) {
        const r = scanAll(payload, depth + 1)
        if (r) return r
      }
    }
    if (cmd === 'xargs') {
      const payload = args
        .slice(skipFlags(args, 0, XARGS_ARG_FLAGS))
        .map(unquote)
        .join(' ')
      if (payload.trim()) {
        const r = scanAll(payload, depth + 1)
        if (r) return r
      }
    }
    if (cmd === 'find') {
      for (let j = 0; j < args.length; j++) {
        const a = unquote(args[j]).toLowerCase()
        if (a !== '-exec' && a !== '-execdir' && a !== '-ok' && a !== '-okdir') continue
        const payload = args
          .slice(j + 1)
          .map(unquote)
          .join(' ')
        if (payload.trim()) {
          const r = scanAll(payload, depth + 1)
          if (r) return r
        }
      }
    }
    if (cmd === 'ssh' || cmd === 'ssh.exe') {
      const hostIdx = skipFlags(args, 0, SSH_ARG_FLAGS)
      const payload = args
        .slice(hostIdx + 1)
        .map(unquote)
        .join(' ')
      if (payload.trim()) {
        const r = scanAll(payload, depth + 1)
        if (r) return r
      }
    }
    const hit = mentionHit(cmd, args)
    if (hit) return hit
  }
  return ''
}

function stripHereStrings(text) {
  const lines = String(text).split('\n')
  const out = []
  let end = ''
  for (const line of lines) {
    if (end) {
      if (line.trim() === end) {
        end = ''
        out.push('')
      }
      continue
    }
    const t = line.trimEnd()
    if (t.endsWith("@'")) {
      end = "'@"
      out.push(line.slice(0, -2))
      continue
    }
    if (t.endsWith('@"')) {
      end = '"@'
      out.push(line.slice(0, -2))
      continue
    }
    out.push(line)
  }
  return end ? null : out.join('\n')
}

const HEREDOC_RE = /<<(-?)\s*(?:'([^']+)'|"([^"]+)"|([A-Za-z_][A-Za-z0-9_]*))/g
function stripHeredocs(text) {
  const lines = String(text).split('\n')
  const out = []
  const queue = []
  for (const line of lines) {
    if (queue.length) {
      const cur = queue[0]
      const cmp = cur.stripTabs ? line.replace(/^\t+/, '') : line
      if (cmp.trim() === cur.tag) {
        queue.shift()
        out.push('')
      }
      continue
    }
    out.push(line)
    HEREDOC_RE.lastIndex = 0
    let m
    while ((m = HEREDOC_RE.exec(line)))
      queue.push({ stripTabs: m[1] === '-', tag: m[2] || m[3] || m[4] })
  }
  return queue.length ? null : out.join('\n')
}

function stripNoise(text) {
  const once = stripHereStrings(String(text))
  if (once === null) return null
  return stripHeredocs(once)
}

const BROAD_MENTION_RULES = [
  { label: '清空磁盘/分区', re: /\b(?:mkfs(?:\.\w+)?|mke2fs|fdisk|parted|diskpart|wipefs)\b/i },
  {
    label: '关闭/重启电脑',
    re: /\b(?:shutdown|Stop-Computer|Restart-Computer|reboot|halt|poweroff)\b/i,
  },
  { label: '格式化磁盘', re: /\bformat\s+[a-zA-Z]:/i },
  { label: '改注册表关键项', re: /\breg\s+(?:add|delete)\s+(?:HKLM|HKEY_LOCAL_MACHINE)\b/i },
  {
    label: '删除卷影副本/引导配置',
    re: /\b(?:vssadmin\s+delete\s+shadows|bcdedit|wbadmin\s+delete)\b/i,
  },
]

function scanAll(text, depth = 0) {
  const stripped = stripNoise(text)
  if (stripped === null) {
    const raw = String(text)
    if (touchesAurabotModules(raw)) return AURABOT_MODULES_DANGER
    for (const rule of EXEC_RULES) if (rule.re.test(raw)) return rule.label
    for (const rule of BROAD_MENTION_RULES) if (rule.re.test(raw)) return rule.label
    return ''
  }
  if (touchesAurabotModules(stripped)) return AURABOT_MODULES_DANGER
  for (const rule of EXEC_RULES) {
    if (rule.re.test(stripped)) return rule.label
  }
  return scanMentions(stripped, depth)
}

export function isDangerousCommand(command) {
  const text = String(command || '')
  if (!text.trim()) return null
  const label = scanAll(text)
  return label ? { label } : null
}
