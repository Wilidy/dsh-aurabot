import type { Element } from '../../../types/core/element.ts'

const entities: Record<string, string> = { amp: '&', quot: '"', apos: "'", lt: '<', gt: '>' }

export function decodeEntities(value: string): string {
  return value.replace(/&(amp|quot|apos|lt|gt|#\d+|#x[\da-f]+);/gi, (original, name: string) => {
    if (!name.startsWith('#')) return entities[name] ?? original
    const code = name[1].toLowerCase() === 'x' ? parseInt(name.slice(2), 16) : Number(name.slice(1))
    return code > 0 && code <= 0x10ffff && !(code >= 0xd800 && code <= 0xdfff)
      ? String.fromCodePoint(code)
      : original
  })
}

type Frame = {
  start: number
  contentStart: number
  type: string
  attrs: Record<string, unknown>
  children: Element[]
}

function finish({ type, attrs, children }: Frame): Element {
  if (
    ['img', 'image', 'audio', 'voice', 'video', 'file'].includes(type) &&
    attrs.src !== undefined
  ) {
    attrs.url = attrs.src
    delete attrs.src
  }
  if (type === 'translatevoice') type = 'translateVoice'
  if (type === 'img') type = 'image'
  if (type === 'audio') type = 'voice'
  if (type === 'text')
    return {
      type,
      attrs: {
        content: String(
          attrs.content ?? children.map((child) => child.attrs.content ?? '').join(''),
        ),
      },
    }
  if (
    type === 'file' &&
    !attrs.url &&
    !attrs.src &&
    children.every((child) => child.type === 'text')
  ) {
    const url = children
      .map((child) => child.attrs.content)
      .join('')
      .trim()
    if (url) return { type, attrs: { ...attrs, url } }
  }
  return children.length ? { type, attrs, children } : { type, attrs }
}

type Discard = (start: number, end: number) => void

export function parse(source: string, accept?: (type: string) => boolean): Element[] {
  return parseElements(source, undefined, undefined, accept)
}

export function discardedElementRanges(source: string, accept?: (type: string) => boolean) {
  const ranges: Array<{ start: number; end: number }> = []
  parseElements(source, (start, end) => ranges.push({ start, end }), undefined, accept)
  return ranges
}

export interface MessageRange {
  start: number
  contentStart: number
  contentEnd: number
  end: number
}

export function messageRanges(source: string): MessageRange[] {
  const ranges: MessageRange[] = []
  parseElements(source, undefined, (range) => ranges.push(range))
  return ranges
}

function parseElements(
  source: string,
  discard?: Discard,
  message?: (range: MessageRange) => void,
  accept?: (type: string) => boolean,
): Element[] {
  const input = String(source ?? '')
  const root: Element[] = []
  const stack: Frame[] = []
  const opening = /<!--|<(\/?)([a-z][\w:-]*)/gi
  const end = /(?:[^'"<>]|"[^"]*"|'[^']*')*>/y
  const attribute = /\s+([\w:-]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>]+)))?/gy
  let ignored: { type: string; depth: number; start: number } | undefined
  let cursor = 0

  const append = (element: Element) => {
    const children = stack.at(-1)?.children ?? root
    if (element.type === 'text') {
      if (!element.attrs.content) return
      const previous = children.at(-1)
      if (previous?.type === 'text') {
        previous.attrs.content += element.attrs.content
        return
      }
    }
    children.push(element)
  }

  for (const match of input.matchAll(opening)) {
    if (match.index < cursor) continue
    if (!ignored)
      append({ type: 'text', attrs: { content: decodeEntities(input.slice(cursor, match.index)) } })
    if (match[0] === '<!--') {
      const close = input.indexOf('-->', match.index + 4)
      if (close < 0) {
        discard?.(stack[0]?.start ?? ignored?.start ?? match.index, input.length)
        return root
      }
      discard?.(match.index, close + 3)
      cursor = close + 3
      continue
    }
    end.lastIndex = match.index + match[0].length
    const tail = end.exec(input)
    if (!tail) {
      discard?.(stack[0]?.start ?? ignored?.start ?? match.index, input.length)
      return root
    }
    cursor = end.lastIndex
    const name = match[2]
    const type = accept?.(name) ? name : name.toLowerCase()
    const closing = Boolean(match[1])
    const body = tail[0].slice(0, -1).trimEnd()
    const empty = body.endsWith('/')
    if (ignored) {
      if (ignored.type === type && closing && !body && --ignored.depth === 0) {
        discard?.(ignored.start, cursor)
        ignored = undefined
      } else if (ignored.type === type && !closing && !empty) ignored.depth++
      continue
    }
    if (closing) {
      if (body) {
        discard?.(match.index, cursor)
        continue
      }
      let index = stack.length - 1
      while (index >= 0 && stack[index].type !== type) index--
      if (index >= 0) {
        const frame = stack[index]
        if (stack[index + 1]) discard?.(stack[index + 1].start, match.index)
        stack.length = index
        if (message && !stack.length && type === 'message' && !Object.keys(frame.attrs).length) {
          message({
            start: frame.start,
            contentStart: frame.contentStart,
            contentEnd: match.index,
            end: cursor,
          })
        }
        append(finish(frame))
      } else discard?.(match.index, cursor)
      continue
    }

    const sourceAttrs = (empty ? body.slice(0, -1) : body).trimEnd()
    const attrs: Record<string, unknown> = Object.create(null)
    let offset = 0
    attribute.lastIndex = 0
    for (let field; (field = attribute.exec(sourceAttrs));) {
      if (field[2] === undefined && field[3] === undefined && field[4] === undefined) {
        if (field[1].startsWith('no-') && field[1].length > 3) attrs[field[1].slice(3)] = false
        else attrs[field[1]] = true
      } else {
        attrs[field[1]] = decodeEntities(field[2] ?? field[3] ?? field[4])
      }
      offset = attribute.lastIndex
    }
    if ((accept && !accept(type)) || offset !== sourceAttrs.length) {
      if (!empty) ignored = { type, depth: 1, start: match.index }
      else discard?.(match.index, cursor)
      continue
    }
    const frame = {
      start: match.index,
      contentStart: cursor,
      type,
      attrs: { ...attrs },
      children: [],
    }
    if (empty && message && !stack.length && type === 'message' && !Object.keys(attrs).length) {
      message({ start: frame.start, contentStart: cursor, contentEnd: cursor, end: cursor })
    }
    if (empty || type === 'br') append(finish(frame))
    else stack.push(frame)
  }

  if (stack.length || ignored) discard?.(stack[0]?.start ?? ignored.start, input.length)
  if (!ignored) append({ type: 'text', attrs: { content: decodeEntities(input.slice(cursor)) } })
  return root
}
