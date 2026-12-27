import { clone } from '../api/api.ts'

const ptrToDots = (ptr) =>
  String(ptr || '')
    .split('/')
    .filter(Boolean)
    .map((k) => k.replace(/~1/g, '/').replace(/~0/g, '~'))
    .join('.')

const setPath = (obj, path, value) => {
  const next = clone(obj)
  let cur = next
  const ks = path.split('.')
  for (let i = 0; i < ks.length - 1; i++) cur = cur[ks[i]] = cur[ks[i]] || {}
  cur[ks[ks.length - 1]] = value
  return next
}

export const fmtUsageTokens = (n: number) => n >= 1_000_000 ? Number((n / 1e6).toFixed(2)) + 'M' : fmtTokens(n)

const fmtTokens = (n) => {
  const v = Math.max(0, Math.round(Number(n) || 0))
  const units = ['', 'K', 'M', 'B']
  let unit = 0
  while (unit < units.length - 1 && v >= 1000 ** (unit + 1)) unit++
  let scaled = Number((v / 1000 ** unit).toFixed(2))

  if (scaled >= 1000 && unit < units.length - 1) {
    scaled = Number((scaled / 1000).toFixed(2))
    unit++
  }
  return String(scaled) + units[unit]
}

const chatLabel = (k) => {
  if (!k || k === '（未知）') return '其他后台任务'
  const [kind, id] = String(k).split(':')
  if (kind === 'group') return '群 ' + id
  if (kind === 'private') return '私聊 ' + id
  if (kind === 'system') return '后台 · ' + String(id || '').replace(/^ext-/, '')
  return String(k)
}

const getPath = (obj, path, fallback?) => {
  const v = path.split('.').reduce((o, k) => (o == null ? undefined : o[k]), obj)
  return v === undefined ? fallback : v
}

const pct = (v) => Math.round((Number(v) || 0) * 100)

const timeAgo = (t) => {
  if (!t) return '—'
  const s = Math.round((Date.now() - t) / 1000)
  if (s < 60) return '刚刚'
  if (s < 3600) return Math.floor(s / 60) + ' 分钟前'
  if (s < 86400) return Math.floor(s / 3600) + ' 小时前'
  return new Date(t).toLocaleDateString()
}

const copy = async (text, toast, msg?) => {
  try {
    await navigator.clipboard.writeText(text)
    if (msg) toast(msg, 'ok')
  } catch {
    toast('无法写入剪贴板，请打开原文复制', 'err')
  }
}

const fmtBytes = (n) =>
  n >= 1024 ** 3
    ? (n / 1024 ** 3).toFixed(2) + ' GB'
    : (n / 1024 ** 2).toFixed(n >= 100 * 1024 ** 2 ? 0 : 1) + ' MB'

const fmtDur = (ms) => {
  const sec = Math.max(0, Math.round(ms / 1000))
  return sec >= 60 ? Math.floor(sec / 60) + ' 分 ' + (sec % 60) + ' 秒' : sec + ' 秒'
}

const isChatId = (value) => /^[\w.@:-]{1,64}$/.test(String(value))
const ownerIds = (cfg) => new Set<string>((cfg?.owners || []).map((row) => String(row.userId)))

export {
  isChatId,
  ownerIds,
  ptrToDots,
  setPath,
  fmtTokens,
  chatLabel,
  getPath,
  pct,
  timeAgo,
  copy,
  fmtBytes,
  fmtDur,
}
