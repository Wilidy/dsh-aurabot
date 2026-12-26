import type { Page } from 'puppeteer-core'

interface PageSnapshot {
  url: string
  title: string
  scrollY: number
  scrollHeight: number
  text: string
  elements: Array<{
    ref: number
    tag: string
    role: string
    text: string
    href?: string
    type?: string
  }>
}

export function validateHttpUrl(raw: string): string {
  const input = String(raw || '').trim()
  if (!input) throw Error('请提供要打开的网址')
  const candidate = /^https?:\/\//i.test(input) ? input : 'https://' + input
  const parsed = new URL(candidate)
  if (!['http:', 'https:'].includes(parsed.protocol)) throw Error('仅支持 http/https 网址')
  return parsed.href
}

export async function withNavRetry<T>(task: () => Promise<T>, retries = 2): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    try {
      return await task()
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error)
      const transient =
        /Execution context was destroyed|Cannot find context|Frame was detached/i.test(msg)
      if (!transient || attempt >= retries) throw error
      await new Promise((resolve) => setTimeout(resolve, 600))
    }
  }
}

export async function captureSnapshot(
  page: Page,
  maxText = 3200,
  maxElements = 36,
): Promise<PageSnapshot> {
  return withNavRetry(() =>
    page.evaluate(
      (textLimit: number, elemLimit: number) => {
        const doc = (globalThis as any).document
        const win = (globalThis as any).window
        const loc = (globalThis as any).location
        const prev = doc.querySelectorAll('[data-ab-ref]')
        for (const el of prev) el.removeAttribute('data-ab-ref')

        const visible = (el: any): boolean => {
          const rect = el.getBoundingClientRect()
          if (rect.width < 2 || rect.height < 2) return false
          const style = win.getComputedStyle(el)
          return (
            style.visibility !== 'hidden' &&
            style.display !== 'none' &&
            Number(style.opacity || '1') > 0.05
          )
        }

        const selectors =
          'a[href], button, input, textarea, select, [role="button"], [role="link"], [role="textbox"]'
        const nodes = Array.from(doc.querySelectorAll(selectors) as any[])
        const elements: Array<{
          ref: number
          tag: string
          role: string
          text: string
          href?: string
          type?: string
        }> = []
        let ref = 1
        for (const el of nodes) {
          if (elements.length >= elemLimit) break
          if (!visible(el)) continue
          const tag = String(el.tagName || '').toLowerCase()
          const label = (
            el.getAttribute('aria-label') ||
            el.placeholder ||
            (el.textContent || '').replace(/\s+/g, ' ') ||
            (el.type === 'password' ? '' : el.value) ||
            el.getAttribute('title') ||
            ''
          )
            .trim()
            .slice(0, 80)
          if (!label && !['input', 'textarea', 'select'].includes(tag)) continue
          el.setAttribute('data-ab-ref', String(ref))
          elements.push({
            ref,
            tag,
            role: el.getAttribute('role') || tag,
            text: label || `[${tag}]`,
            ...(tag === 'a' && el.href ? { href: String(el.href).slice(0, 180) } : {}),
            ...(tag === 'input' && el.type ? { type: String(el.type) } : {}),
          })
          ref++
        }

        const rawText = (doc.body?.innerText || '')
          .replace(/\r/g, '')
          .replace(/\n{3,}/g, '\n\n')
          .replace(/[ \t]{2,}/g, ' ')
          .trim()
        return {
          url: loc.href,
          title: doc.title || '',
          scrollY: Math.round(win.scrollY || 0),
          scrollHeight: Math.round(
            doc.documentElement?.scrollHeight || doc.body?.scrollHeight || 0,
          ),
          text: rawText.slice(0, textLimit),
          elements,
        }
      },
      maxText,
      maxElements,
    ),
  )
}

export function formatSnapshot(
  snap: PageSnapshot,
  extraResults?: Array<{ title: string; url: string; snippet: string }>,
): string {
  const lines: string[] = [
    `页面标题：${snap.title || '（无标题）'}`,
    `当前地址：${snap.url}`,
    `滚动位置：${snap.scrollY} / ${snap.scrollHeight}px`,
  ]
  if (extraResults?.length) {
    lines.push('', '【搜索结果】')
    for (let i = 0; i < extraResults.length; i++) {
      const r = extraResults[i]
      lines.push(
        `${i + 1}. ${r.title}${r.url ? `\n   链接：${r.url}` : ''}${r.snippet ? `\n   摘要：${r.snippet}` : ''}`,
      )
    }
  }
  if (snap.elements.length) {
    lines.push('', '【可交互元素（可用 ref 编号点击或输入）】')
    for (const el of snap.elements.slice(0, 28)) {
      const extra = el.href ? ` (${el.href})` : el.type ? ` [${el.type}]` : ''
      lines.push(`[${el.ref}] <${el.tag}> ${el.text}${extra}`)
    }
  }
  if (snap.text) {
    lines.push('', '【页面可见正文摘要】', snap.text)
  }
  return lines.join('\n')
}

export function resolveLocator(args: Record<string, unknown>): string {
  const ref = Number(args.ref)
  if (Number.isSafeInteger(ref) && ref > 0) return `[data-ab-ref="${ref}"]`
  const selector = String(args.selector || '').trim()
  if (selector) return selector
  throw Error('请提供目标元素的 ref 编号或 CSS selector')
}
