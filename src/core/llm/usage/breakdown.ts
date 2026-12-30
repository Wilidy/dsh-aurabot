import type { ChatParts } from './context.ts'
import { stripAuraToolPrefix } from '../../../tools/index.ts'
import { roomOf, type Room } from '../../bot/room.ts'
import { count } from './store.ts'

export interface UsageRow {
  account?: string
  cycle?: number
  parts?: ChatParts
  at: number
  module: string
  chat: string
  provider: string
  model: string
  in: number
  out: number
  cached: number
  written?: number
  runs?: number
  task?: string
  id?: string
}

const MODULE_LABELS = {
  chat: '聊天',
  autotelic: '自主计划',
  asr: '语音识别',
  memory: '记忆',
  mood: '心情',
  diary: '空间日记',
  purpose: '目的引擎',
  llm: '模型',
  logger: '日志',
  stickers: '表情包',
  imagegen: '生图',
  bili: '刷 B 站',
  video: '生视频',
  voice: '语音',
  song: '翻唱',
  profile: '改资料',
  contacts: '好友申请',
  'qzone-social': '空间互动',
  browser: '浏览器',
  'meme-wiki': '梗知识库',
  'module-wish': '模块心愿单',
  'gif-to-grid': '图片预处理功能',
  gallery: '图库',
  speakup: '主动搭话',
  bridge: '联动接口',
  'bili-vision': 'B 站看画面',
  persona: '人格生成',
  background: '其他后台任务',
}

export function moduleOfTool(name: unknown): string {
  const n = stripAuraToolPrefix(
    String(name || '')
      .trim()
      .toLowerCase(),
  )
  if (!n) return ''

  const owner = (TOOL_MODULES as Record<string, string>)[n] || n.split('_')[0]
  return MODULE_LABELS[owner] || ''
}

const TOOL_MODULES = {
  draw_image: 'imagegen',
  generate_video: 'video',
  song_cover: 'song',
  send_sticker: 'stickers',
  list_stickers: 'stickers',
  collect_sticker: 'stickers',
  add_sticker: 'stickers',
  edit_sticker: 'stickers',
  delete_sticker: 'stickers',
  set_user_bot: 'owner-commands',
  save_sticker: 'stickers',
  import_stickers: 'stickers',
  lookup_meme: 'meme-wiki',
  search_meme_wiki: 'meme-wiki',
  wish_propose: 'module-wish',
  wish_list: 'module-wish',
  wish_update: 'module-wish',
  wish_approve: 'module-wish',
  wish_reject: 'module-wish',
  gif_to_grid: 'gif-to-grid',
  video_frame: 'gif-to-grid',
  video: 'gif-to-grid',
  video_info: 'gif-to-grid',
  video_zoom: 'gif-to-grid',
  video_subtitle: 'gif-to-grid',
  video_transcribe: 'gif-to-grid',
  video_ocr: 'gif-to-grid',
  read_bilibili_video: 'gif-to-grid',
  autotelic_revisit: 'autotelic',
  gallery_save: 'gallery',
  gallery_list: 'gallery',
  gallery_send: 'gallery',
  gallery_manage: 'gallery',
  persona_supplement: 'persona',
}

export function moduleLabel(key: unknown): string {
  const s = String(key || '').trim()
  if (!s) return '其他后台任务'
  if (/^(?:private|group|channel):/.test(s)) return '聊天'
  const background = s.startsWith('system:') || s.endsWith('（后台）') || s.includes('#')
  const raw = background
    ? s
        .replace(/^system:(?:ext-)?/, '')
        .replace(/（后台）$/, '')
        .split(/[:#]/, 1)[0]
    : s
  const id = raw.replace(/([^@])@[^@]*$/, '$1')
  if (id.startsWith('autotelic-')) return MODULE_LABELS.autotelic
  if (['purpose-nudge', 'purpose-score', 'purpose-broker', '目的引擎（追问）'].includes(id))
    return MODULE_LABELS.purpose
  if (id === 'model-ping' || id === '模型测试') return MODULE_LABELS.llm
  if (id === '行为查询') return MODULE_LABELS.logger
  if (id === 'acp-sanitize' || id === 'chat-tools' || id === '聊天工具') return MODULE_LABELS.chat
  if (id === '语音合成') return MODULE_LABELS.voice
  if (id === '视频' || id === 'video-selfview') return MODULE_LABELS.video
  return Object.hasOwn(MODULE_LABELS, id) ? MODULE_LABELS[id] : id || OTHER_BACKGROUND
}

export const OTHER_BACKGROUND = '其他后台任务'
const LEGACY_MODULES = {
  后台任务: OTHER_BACKGROUND,
  后台会话: OTHER_BACKGROUND,
  其它后台: OTHER_BACKGROUND,
  其他后台: OTHER_BACKGROUND,
  '旧数据（未分模块）': OTHER_BACKGROUND,
}

export function moduleOf(row: UsageRow | null | undefined): string {
  const m = String(row?.module || '').trim()
  if (!m) return OTHER_BACKGROUND
  return Object.hasOwn(LEGACY_MODULES, m) ? LEGACY_MODULES[m] : moduleLabel(m)
}

export function totalsOf(rows: UsageRow[]) {
  const t = {
    runs: 0,
    promptTokens: 0,
    completionTokens: 0,
    cachedTokens: 0,
    cacheWriteTokens: 0,
    totalTokens: 0,
    cacheHitRate: null as number | null,
  }
  for (const row of rows) {
    t.runs += count(row.runs) || 1
    t.promptTokens += count(row.in) + count(row.cached) + count(row.written)
    t.completionTokens += count(row.out)
    t.cachedTokens += count(row.cached)
    t.cacheWriteTokens += count(row.written)
  }
  t.totalTokens = t.promptTokens + t.completionTokens
  t.cacheHitRate = t.promptTokens ? t.cachedTokens / t.promptTokens : null
  return t
}
function grouped(rows: UsageRow[], keyOf: (row: UsageRow) => string) {
  const groups = new Map<string, UsageRow[]>()
  for (const r of rows) {
    const key = keyOf(r)
    if (!groups.has(key)) groups.set(key, [])
    groups.get(key).push(r)
  }
  return groups
}

export function groupBy(rows: UsageRow[], keyOf: (row: UsageRow) => string) {
  return [...grouped(rows, keyOf)]
    .map(([key, rs]) => ({ key, ...totalsOf(rs) }))
    .sort((a, b) => b.totalTokens - a.totalTokens || a.key.localeCompare(b.key))
}
const moduleIds = new Map(Object.entries(MODULE_LABELS).map(([id, label]) => [label, id]))

function tokenParts(rows: UsageRow[]) {
  const result = {
    system: 0,
    persona: 0,
    speakers: 0,
    history: 0,
    definitions: 0,
    results: 0,
    tools: 0,
    other: 0,
    unknown: 0,
    output: 0,
  }
  const keys = ['system', 'persona', 'speakers', 'history', 'definitions', 'results', 'tools', 'other'] as const
  for (const row of rows) {
    const input = count(row.in) + count(row.cached) + count(row.written)
    result.output += count(row.out)
    const total = keys.reduce((sum, key) => sum + count(row.parts?.[key]), 0)
    if (!total) {
      result.unknown += input
      continue
    }
    let cumulative = 0
    let allocated = 0
    for (const key of keys) {
      cumulative += count(row.parts?.[key])
      const next = Math.round(input * (cumulative / total))
      result[key] += next - allocated
      allocated = next
    }
  }
  return result
}

export const modelKey = (row: UsageRow) =>
  [row.provider, row.model].filter(Boolean).join(' / ') || '未记录模型'

export type RoomName = (room: Room) => string

function roomDetails(rows: UsageRow[], chat: boolean, nameOf?: RoomName) {
  const groups = grouped(rows, row =>
    /^(group|private|channel):/.test(row.chat) ? row.chat : '')
  return [...groups].map(([key, entries]) => {
    const { runs, totalTokens } = totalsOf(entries)
    const room = roomOf(key)
    const legacy = /^(group|private|channel):([^#]+)$/.exec(key)
    return {
      key, runs, totalTokens,
      parts: chat ? tokenParts(entries) : undefined,
      kind: room?.kind || legacy?.[1] || '',
      id: room?.id || legacy?.[2] || '',
      name: room && nameOf ? nameOf(room) : '',
      platform: room?.platform || '',
      botId: room?.botId || '',
    }
  }).sort((a, b) => b.totalTokens - a.totalTokens || a.key.localeCompare(b.key))
}

function compact(rows: UsageRow[], keyOf: (row: UsageRow) => string) {
  return groupBy(rows, keyOf).map(({ key, runs, totalTokens }) => ({ key, runs, totalTokens }))
}

export function breakdown(rows: UsageRow[], nameOf?: RoomName) {
  const byModule = [...grouped(rows, moduleOf)].map(([key, entries]) => {
    const moduleId = moduleIds.get(key) || key
    const chat = moduleId === 'chat'
    const rooms = roomDetails(entries, chat, nameOf)
    const parts = tokenParts(chat ? [] : entries)
    if (chat) {
      for (const room of rooms) {
        for (const [key, value] of Object.entries(room.parts)) parts[key] += value
      }
    }
    const withRooms = chat || moduleId === 'purpose' || rooms.some(row => row.id)
    return {
      key, moduleId, ...totalsOf(entries),
      details: {
        rooms: withRooms ? rooms : [],
        models: compact(entries, modelKey),
        tasks: entries.some(row => row.task) ? compact(entries, row => row.task || '未细分任务') : [],
        parts,
      },
    }
  }).sort((a, b) => b.totalTokens - a.totalTokens || a.key.localeCompare(b.key))
  const chatParts = byModule.find(row => row.moduleId === 'chat')?.details.parts ?? tokenParts([])
  return { byModule, chatParts }
}
