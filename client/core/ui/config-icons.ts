// 24 × 24 strokes. Each visible built-in entry has its own silhouette at 18 px.
export const configIcons: Record<string, string> = {
  overview: 'M4 4h6v6H4zM14 4h6v6h-6zM4 14h6v6H4zM14 14h6v6h-6z',
  messages: 'M4 4h16v13H9l-5 4zM8 9h8M8 13h4',
  market: 'M4 8h16l1 12H3zM8 8V7a4 4 0 0 1 8 0v1',
  logs: 'M5 3h14v18H5zM9 8h6m-6 4h6m-6 4h3',
  more: 'M5 12h.3M12 12h.3M19 12h.3',
  manage: 'M4 6l2 2 3-4M12 6h8M4 16l2 2 3-4M12 16h8',
  connect: 'M3 7h18v13H3zM8 7V4h8v3M3 12h18',
  security: 'M12 3l8 3v6q0 5-8 9-8-4-8-9V6zM9 12l2 2 4-4',
  database: 'M4 6a8 3 0 1 0 16 0 8 3 0 1 0-16 0v12a8 3 0 0 0 16 0V6',
  backup: 'M3 4v6h6M3 10a9 9 0 1 1 1 7M12 7v5l3 2',
  character: 'M8 7a4 4 0 1 0 8 0 4 4 0 1 0-8 0M4 21a8 6 0 0 1 16 0',
  access: 'M4 9h16v12H4zM8 9V7a4 4 0 0 1 8 0v2M12 14v2',
  memory: 'M5 4h14v17l-7-5-7 5z',
  mood: 'M3 12a9 9 0 1 0 18 0 9 9 0 1 0-18 0M8 14q4 5 8 0M9 9h.1M15 9h.1',
  stickers: 'M3 4h18v16H3zM4 18l6-7 4 4 3-3 4 5M16 8h.1',
  speakup: 'M3 11l18-8-8 18-3-7zM10 14 21 3',
  appearance: 'M3 12a9 9 0 1 0 18 0 9 9 0 1 0-18 0M12 3v18',
  about: 'M3 12a9 9 0 1 0 18 0 9 9 0 1 0-18 0M12 11v5M12 7.5v.2',
}

// External pages may omit the icon or reuse one. Give those entries distinct small glyphs.
const alternatives = [
  'M4 5h16v14H4zM4 10h16', 'M3 12 12 3l9 9-9 9z',
  'M12 3v18M3 12h18', 'M5 4l15 8-15 8z', 'M5 19 19 5M8 5h11v11',
  'M3 12h4l3-8 4 16 3-8h4', 'M4 7l8-4 8 4-8 4zM4 13l8 4 8-4',
]

export function pageIcons(entries: { id: string; path?: string }[], reserved: string[] = []) {
  const icons = new Map<string, string>()
  const used = new Set([...Object.values(configIcons), ...reserved])
  let index = 0
  let folder = 0
  for (const { id, path } of entries) {
    let icon = typeof path === 'string' && path.length <= 96 && /^M\s*[-+.\d][\d\s.,+achlmqstvze-]*$/i.test(path) ? path : ''
    if (id.startsWith('folder:')) {
      // Keep the folder shape across user groups. A small interior mark distinguishes siblings.
      const mark = folder++
      icon = 'M3 5h7l2 3h9v11H3z' + (mark ? Array.from(mark.toString(4), (digit, i) =>
        'M' + (7 + i * 3) + ' 16v-' + (1 + Number(digit))).join('') : '')
    }
    while (!icon || used.has(icon)) {
      icon = alternatives[index++]
      if (!icon) {
        const n = index - alternatives.length
        // Tiny page mark, one compact stroke per digit of the page index.
        icon = 'M3 4h18v16H3z' + Array.from(n.toString(4), (digit, i) =>
          'M' + (6 + i * 3) + ' 16v-' + (2 + Number(digit) * 2)).join('')
      }
    }
    used.add(icon)
    icons.set(id, icon)
  }
  return icons
}
