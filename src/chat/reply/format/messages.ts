import { messageRanges } from '../../../core/message/element/parse.ts'
import { codeRanges, insideCode } from './tool-ranges.ts'

// Proactive private drafts only allow plain text. Omit media and tool syntax.
export const TEXT_MESSAGE_FORMAT =
  '每条纯文字放在 <message> 和 </message> 之间，多条分开写。块外文字不发送。正文中的 &、<、> 用 &amp;、&lt;、&gt;。'

export const MESSAGE_FORMAT =
  '使用 Satori 消息格式。每条要发的话都放在一对 <message> 和 </message> 里。块外内容不投递；块内的纯文字可省略 <text>，按当前会话支持的元素选用标签。图片、文件、视频分别用 <img src="…"/>、<file src="…"/>、<video src="…"/>，可与文字放在同一条里。分两条时写 <message>第一句话</message><message>第二句话</message>。在块内贴代码可直接用 Markdown 围栏和真实换行，围栏内的标签按文字发送。其余正文可用 <br/> 换行，字面的 &、<、> 分别写为 &amp;、&lt;、&gt;。'

export function splitReplyMessages(raw: string, framedOnly = false) {
  const messages: Array<{ body: string; framed: boolean }> = []
  const code = raw.includes('`') || raw.includes('~~~') ? codeRanges(raw) : []
  function legacy(start: number, end: number) {
    if (framedOnly) return
    let cursor = start
    for (const match of raw.slice(start, end).matchAll(/\|{3,}/g)) {
      const index = start + match.index
      if (insideCode(code, index, index + match[0].length)) continue
      add(cursor, index, false)
      cursor = index + match[0].length
    }
    add(cursor, end, false)
  }
  function add(start: number, end: number, framed: boolean) {
    const body = raw.slice(start, end).trim()
    if (body) messages.push({ body, framed })
  }
  let cursor = 0
  if (/<message\b/i.test(raw)) {
    let masked = '',
      offset = 0
    for (const range of code) {
      masked += raw.slice(offset, range.start) + ' '.repeat(range.end - range.start)
      offset = range.end
    }
    masked += raw.slice(offset)

    masked = masked.replace(/<(?:at|reply|sticker|face)[:：][^<>]*>/gi, (tag) =>
      ' '.repeat(tag.length),
    )
    for (const range of messageRanges(masked)) {
      legacy(cursor, range.start)
      add(range.contentStart, range.contentEnd, true)
      cursor = range.end
    }
  }
  legacy(cursor, raw.length)
  return messages
}

export function replyMessageFrames(raw: string): string {
  return splitReplyMessages(raw, true)
    .map((part) => '<message>' + part.body + '</message>')
    .join('')
}
