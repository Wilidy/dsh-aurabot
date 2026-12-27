import type { FeedAttachment, FeedPart } from '../../../src/types/core/feed-message.ts'
import type { InboundMessage } from '../../../src/types/adapter/adapter.ts'
import type { Element } from '../../../src/types/core/element.ts'
import { redact } from '../../../src/core/support/log/redact.ts'
import { FACE_TABLE } from '../../adapters/qq/onebot-v11/src/face/table.ts'

const qqFaces = new Map(FACE_TABLE.map(face => [String(face.id), face.name]))
const emoji = new Map(Object.entries({
  太阳: '🌞', 月亮: '🌙', 微笑: '🙂', 惊讶: '😮', 撇嘴: '😕', 色: '😍', 发呆: '😶', 得意: '😎',
  流泪: '😢', 害羞: '😊', 闭嘴: '🤐', 睡: '😴', 大哭: '😭', 尴尬: '😅', 发怒: '😡', 调皮: '😜',
  呲牙: '😁', 难过: '😞', 酷: '😎', 抓狂: '😫', 偷笑: '🤭', 可爱: '🥰', 白眼: '🙄', 傲慢: '😏',
  困: '🥱', 惊恐: '😱', 流汗: '😓', 憨笑: '😄', 疑问: '❓', 嘘: '🤫', 晕: '😵', 敲打: '🔨',
  再见: '👋', 鼓掌: '👏', 坏笑: '😏', 左哼哼: '😤', 右哼哼: '😤', 哈欠: '🥱', 鄙视: '😒',
  委屈: '🥺', 快哭了: '🥹', 阴险: '😈', 亲亲: '😘', 可怜: '🥺', 笑哭: '😂', 捂脸: '🤦', 破涕为笑: '😂',
  玫瑰: '🌹', 凋谢: '🥀', 爱心: '❤️', 心碎: '💔', 蛋糕: '🎂', 炸弹: '💣', 西瓜: '🍉', 咖啡: '☕',
  强: '👍', 弱: '👎', 握手: '🤝', 胜利: '✌️', 抱拳: '🙏', 赞: '👍', 比心: '🫶', 旺柴: '🐶',
}))

const labels = new Map(Object.entries({
  image: '图片', img: '图片', audio: '语音', voice: '语音', video: '视频',
  record: '语音', mface: '表情包', json: '卡片', xml: '卡片',
  file: '文件', face: '表情', sticker: '表情包', quote: '引用', forward: '合并转发',
}))

export function clean(value: string, size = 120) {
  const text = redact(String(value ?? '').slice(0, size + 256))
    .replace(/AB-[a-f0-9]{20}/gi, '***')
    .replace(/(?:data:[^,\s]*;base64,|base64:\/\/)\S*/gi, '[附件]')
  return text.length > size ? text.slice(0, size) + '…' : text
}

type Lookup = (id: string) => { text: string; sender: string } | undefined

export function preview(msg: Pick<InboundMessage, 'elements' | 'content' | 'replyTo'>, platform: string,
  attach: (node: Element) => FeedAttachment | undefined = () => undefined, lookup?: Lookup) {
  const parts: FeedPart[] = []
  let text = '', buffered = ''
  let budget = 96, count = 0
  function flush() {
    if (!buffered) return
    const value = clean(buffered, Math.max(0, 1024 - text.length))
    parts.push(value)
    text += value
    buffered = ''
  }
  function add(part: FeedPart, summary: string) {
    flush()
    parts.push(part)
    text += summary
  }
  function quote(id: string) {
    const row = lookup?.(id)
    add({ kind: 'quote', id, sender: row?.sender, text: row?.text.slice(0, 240) }, '[引用]')
  }
  function visit(nodes: Element[], depth: number) {
    let caption = ''
    for (const node of nodes) {
      if (--budget < 0 || text.length + buffered.length > 1024) return
      const { type, attrs } = node
      const previous = caption
      caption = ''
      if (type === 'text') {
        const value = String(attrs.content ?? '').slice(0, 1280)
        if (!previous || value.trim() !== previous) buffered += value
        continue
      }
      const id = clean(attrs.id ?? '')
      if (type === 'quote' && id) {
        quote(id)
      } else if (type === 'at') {
        const all = !id || id === 'all'
        const name = all ? '全体成员' : clean(attrs.name || id)
        add({ kind: 'at', id, name }, '@' + name + ' ')
      } else if (type === 'face') {
        const name = clean((platform === 'qq' && qqFaces.get(id)) || attrs.name || attrs.raw?.faceText ||
          attrs.text || (id ? '表情 ' + id : '表情')).replace(/^\[|\]$/g, '')
        const label = attrs.resultId == null ? name : name + ' · ' + clean(attrs.resultId, 12)
        add({ kind: 'face', id, name: label, emoji: emoji.get(label) }, '[' + label + ']')
      } else {
        const attachment = count < 12 ? attach(node) : undefined
        const sticker = type === 'sticker' || type === 'mface' || String(attrs.sticker) === 'true'
        if (sticker) caption = String(attrs.alt || attrs.summary || '').trim()
        const label = sticker ? '表情包' : attachment
          ? { image: '图片', audio: '语音', video: '视频' }[attachment.kind] : labels.get(type)
        if (label) {
          const space = (buffered || text) && !/[\s\]]$/.test(buffered || text) ? ' ' : ''
          const token = space + '[' + label + ']'
          if (attachment) {
            add(attachment, token)
            count++
          } else buffered += token
        } else if (type === 'br') buffered += '\n'
        else if (node.children?.length && depth < 6) visit(node.children, depth + 1)
        else buffered += '[消息]'
      }
    }
  }
  if (msg.replyTo && !msg.elements?.some(node => node.type === 'quote')) quote(clean(msg.replyTo))
  if (msg.elements?.length) visit(msg.elements, 0)
  else buffered = msg.content || ''
  flush()
  if (budget < 0) add('…', '…')
  return { text, parts: parts.some(p => typeof p !== 'string') ? parts : undefined }
}
