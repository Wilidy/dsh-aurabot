import MarkdownIt from 'markdown-it'
import { webUrl } from '../../core/ui/web-url.ts'
import React, { useMemo } from '../../core/ui/react.ts'

const markdown = new MarkdownIt({ html: false })
const characters = typeof Intl.Segmenter === 'function' ? new Intl.Segmenter() : null
const limit = 80

function description(source: string) {
  const tokens = markdown.parseInline(source.slice(0, 8192).trim(), {})[0].children || []
  let remaining = limit
  const shorten = (value: string) => {
    let result = ''
    for (const part of characters ? characters.segment(value) : value) {
      if (remaining-- === 0) return result + '…'
      result += typeof part === 'string' ? part : part.segment
    }
    return result
  }

  let cursor = 0
  function inline() {
    const nodes = []
    while (cursor < tokens.length && remaining >= 0) {
      const key = cursor
      const token = tokens[cursor++]
      if (token.nesting === -1) break
      if (token.type === 'image') {
        const src = webUrl(String(token.attrGet('src') ?? ''))
        if (!src.startsWith('https:')) {
          nodes.push(shorten(token.content))
        } else if (remaining-- === 0) {
          nodes.push('…')
        } else {
          nodes.push(
            <img
              key={key}
              src={src}
              alt={token.content}
              loading="lazy"
              referrerPolicy="no-referrer"
            />,
          )
        }
      } else if (token.type === 'link_open') {
        const href = webUrl(String(token.attrGet('href') ?? ''))
        const start = remaining
        const children = inline()
        if (href && start > 0 && remaining < start) {
          nodes.push(
            <a key={key} href={href} target="_blank" rel="noopener noreferrer">
              {children}
            </a>,
          )
        } else nodes.push(...children)
      } else if (token.nesting === 1) {
        const Tag = token.tag
        const children = inline()
        if (Tag === 'strong' || Tag === 'em' || Tag === 's') nodes.push(<Tag key={key}>{children}</Tag>)
        else nodes.push(...children)
      } else if (token.type === 'code_inline') {
        nodes.push(<code key={key}>{shorten(token.content)}</code>)
      } else {
        nodes.push(shorten(token.content || (token.type.endsWith('break') ? ' ' : '')))
      }
    }
    return nodes
  }
  return (
    <p className="ab-desc ab-market-summary">
      {inline()}
    </p>
  )
}

export function MarketDescription({ source }: { source: string }) {
  return useMemo(() => description(source), [source])
}
