import type { Page } from 'puppeteer-core'
import type { BrowserLauncher } from './tools.ts'
import { withNavRetry, captureSnapshot, formatSnapshot } from './snapshot.ts'

export function createSearch(ensurePage: (key: string) => Promise<Page>, service: BrowserLauncher) {
  return async function runSearch(key: string, engine: 'bing' | 'google' | 'moegirl', query: string) {
    const q = String(query || '').trim()
    if (!q) return { ok: false, message: '请输入搜索关键词' }
    const urls = {
      bing: `https://cn.bing.com/search?q=${encodeURIComponent(q)}&ensearch=0`,
      google: `https://www.google.com/search?q=${encodeURIComponent(q)}&hl=zh-CN`,
      moegirl: `https://zh.moegirl.org.cn/index.php?search=${encodeURIComponent(q)}`,
    }
    const waitSelectors = {
      bing: '#b_results li.b_algo, #b_results',
      google: '#search .g, #search a h3, #rso',
      moegirl: '.mw-search-results, #mw-content-text p',
    }
    const page = await ensurePage(key)
    await page.goto(urls[engine], { waitUntil: 'domcontentloaded', timeout: 25_000 })
    await page.waitForSelector(waitSelectors[engine], { timeout: 7_000 }).catch(() => {})
    service.touch?.(page)
    const results = await withNavRetry(() =>
      page.evaluate((eng: string) => {
        const doc = (globalThis as any).document
        const loc = (globalThis as any).location
        const list: Array<{ title: string; url: string; snippet: string }> = []
        if (eng === 'bing') {
          for (const item of Array.from(
            doc.querySelectorAll('#b_results li.b_algo') as any[],
          ).slice(0, 8)) {
            const a = item.querySelector('h2 a')
            const snippet = (item.querySelector('.b_caption p, p')?.textContent || '')
              .replace(/\s+/g, ' ')
              .trim()
            if (a?.textContent)
              list.push({
                title: a.textContent.trim(),
                url: a.href || '',
                snippet: snippet.slice(0, 220),
              })
          }
        } else if (eng === 'google') {
          for (const h3 of Array.from(
            doc.querySelectorAll('#search a h3, #rso a h3') as any[],
          ).slice(0, 8)) {
            const a = h3.closest('a')
            const container = h3.closest('.g, [data-snhf], div[data-hveid]')
            const snippet = (container?.textContent || '')
              .replace(h3.textContent || '', '')
              .replace(/\s+/g, ' ')
              .trim()
            if (a?.href)
              list.push({
                title: (h3.textContent || '').trim(),
                url: a.href,
                snippet: snippet.slice(0, 220),
              })
          }
        } else if (eng === 'moegirl') {
          const items = doc.querySelectorAll('.mw-search-result')
          if (items.length) {
            for (const item of Array.from(items as any[]).slice(0, 8)) {
              const a = item.querySelector('.mw-search-result-heading a')
              const snippet = (item.querySelector('.searchresult')?.textContent || '')
                .replace(/\s+/g, ' ')
                .trim()
              if (a?.textContent)
                list.push({
                  title: a.textContent.trim(),
                  url: a.href || '',
                  snippet: snippet.slice(0, 240),
                })
            }
          } else {
            const heading = doc.querySelector('#firstHeading')?.textContent?.trim() || doc.title
            const paras = Array.from(
              doc.querySelectorAll('#mw-content-text .mw-parser-output > p') as any[],
            )
              .map((p: any) =>
                (p.textContent || '')
                  .replace(/\[\d+\]/g, '')
                  .replace(/\s+/g, ' ')
                  .trim(),
              )
              .filter((t) => t.length > 12)
            if (heading)
              list.push({
                title: heading,
                url: loc.href,
                snippet: paras.slice(0, 2).join(' ').slice(0, 320),
              })
          }
        }
        return list
      }, engine),
    )
    const snapshot = await captureSnapshot(page, 2600, 30)
    return {
      ok: true,
      engine,
      query: q,
      url: snapshot.url,
      title: snapshot.title,
      results,
      message: formatSnapshot(snapshot, results),
    }
  }
}
