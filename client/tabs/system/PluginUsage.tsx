import React from '../../core/ui/react.ts'
import { useMemo } from '../../core/ui/react.ts'
import MarkdownIt from 'markdown-it'
import { Card } from '../../core/ui/ui.ts'

const tags = new Set([
  'p',
  'div',
  'ul',
  'ol',
  'li',
  'b',
  'strong',
  'em',
  'i',
  'code',
  'pre',
  'br',
  'h3',
  'h4',
  'a',
  'blockquote',
])
const markdown = new MarkdownIt({ html: false })
function content(source: string) {
  if (!/^\s*<(?:p|div|ul|ol|li|b|strong|em|i|code|pre|br|h3|h4|a|blockquote)\b/i.test(source))
    return (
      <div
        className="ab-plugin-markdown"
        dangerouslySetInnerHTML={{ __html: markdown.render(source) }}
      />
    )

  const template = document.createElement('template')
  template.innerHTML = source
  const render = (node, i) => {
    if (node.nodeType === 3) return node.textContent
    const tag = node.localName
    if (!tags.has(tag)) return null
    const children = Array.from(node.childNodes).map(render)
    if (tag === 'a') {
      try {
        const url = new URL(node.getAttribute('href'))
        if (['http:', 'https:'].includes(url.protocol))
          return (
            <a key={i} href={url.href} target="_blank" rel="noopener noreferrer">
              {children}
            </a>
          )
      } catch {}
      return <span key={i}>{children}</span>
    }
    const Element = tag
    return <Element key={i}>{tag === 'br' ? undefined : children}</Element>
  }
  return Array.from(template.content.childNodes).map(render)
}

export function PluginUsage({ usage, extra = null, go }: { usage: string; extra?: React.ReactNode; go?: (id: string) => unknown }) {
  const body = useMemo(() => content(usage.slice(0, 40000)), [usage])
  return (
    <Card title="使用说明" className="ab-plugin-usage">
      <div onClick={event => {
        if (!go || event.defaultPrevented || event.button !== 0 || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return
        const href = (event.target as HTMLElement).closest('a')?.getAttribute('href')
        if (href !== '?aurabotTab=appearance') return
        event.preventDefault()
        void go('appearance')
      }}>{body}</div>
      {extra}
    </Card>
  )
}
