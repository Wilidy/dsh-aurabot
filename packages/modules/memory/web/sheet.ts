// Clipboard input is plain TSV. Never evaluate formulas or render pasted HTML.
export function parseCells(value: string) {
  // Excel quotes line breaks and tabs inside a cell, and doubles literal quotes.
  // An incomplete quoted row must not spill its contents into the next records.
  if (value.length > 512 * 1024) throw Error('粘贴内容过多，请分批粘贴')
  const text = value.replace(/\r\n?/g, '\n').replace(/\n+$/, '')
  const rows: string[][] = []
  let row: string[] = []
  let pos = 0
  const delimiter = (ch: string) => ch === '\n' || ch === '\t'
  while (pos <= text.length) {
    const start = pos
    let cell = ''
    if (text[pos] === '"') {
      pos++
      while (true) {
        const stop = text.indexOf('"', pos)
        if (stop < 0) throw Error('单元格的引号没有闭合，请检查粘贴内容')
        cell += text.slice(pos, stop)
        pos = stop + 1
        if (text[pos] !== '"') break
        cell += '"'
        pos++
      }
      if (pos < text.length && !delimiter(text[pos])) throw Error('引号后有多余内容，请检查粘贴格式')
    } else {
      while (pos < text.length && !delimiter(text[pos])) pos++
      cell = text.slice(start, pos)
    }
    row.push(cell)
    if (row.length > 4) throw Error('粘贴列过多，请检查粘贴格式')
    if (text[pos++] !== '\t') {
      rows.push(row)
      if (rows.length > 200) throw Error('一次最多粘贴 200 行')
      row = []
    }
  }
  return rows
}

export const labels = { text: '记忆内容', aboutName: '关于谁', importance: '重要度 %', tags: '标签' }
export const keys = Object.keys(labels)
export function sheetRows(items) {
  return items.map((m) => ({
    ...m,
    importance: Math.round((m.importance ?? 0.5) * 100),
    tags: (m.tags || []).join('、'),
    aboutName: m.aboutName || '',
  }))
}

export function pasteCells(rows, cells: string[][], start: number, col: number, room: boolean, create) {
  const copy = rows.slice()
  if (cells.some((c) => c.length + col > (room ? 1 : keys.length)))
    throw Error('粘贴列过多，请按记忆内容、关于谁、重要度、标签的顺序排列')
  if (room && start + cells.length > rows.length) throw Error('请选择已有会话事实')
  for (const [r, values] of cells.entries()) {
    const row = { ...(copy[start + r] || create()) }
    if (row.action) throw Error('请先撤销该行的操作')
    for (const [i, value] of values.entries()) {
      const key = keys[col + i]
      if (key === 'aboutName' && (row.scope === 'group' || row.agreement)) {
        if (value !== row.aboutName) throw Error('群公共记忆或工作约定不能改变归属')
      } else row[key] = key === 'importance' ? value.replace(/[%％]$/, '') : value
    }
    copy[start + r] = row
  }
  return copy
}

export function sheetChanges(base, rows, room: boolean) {
  const byId = new Map<string, any>(base.map((m) => [m.id, m]))
  return rows.flatMap((row) => {
    const { id, version, action } = row
    const old = byId.get(id)
    if (action) return old ? [{ id, version, action }] : []
    const patch: any = {}
    for (const key of room ? ['text'] : [...keys, 'about', 'tier', 'validUntil', 'locked', 'groupRoom']) {
      const v = row[key]
      if (v === undefined || v === old?.[key]) continue
      if (key === 'importance') patch.importance = v === '' ? -1 : Number(v) / 100
      else if (key === 'tags')
        patch.tags = v
          .split(/[,，、;；]/u)
          .map((s) => s.trim())
          .filter(Boolean)
      else patch[key] = v
    }
    if (!room && row.lockChoice !== undefined && Object.keys(patch).length) patch.locked = row.lockChoice
    return !old || Object.keys(patch).length ? [{ id, version, action: old ? 'edit' : 'new', patch }] : []
  })
}
