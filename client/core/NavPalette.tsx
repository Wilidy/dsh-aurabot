import React from './ui/react.ts'
import { FieldControl } from '../openaffectui/ui/FieldControl.tsx'
import { DialogSurface } from '../openaffectui/ui/Modal.tsx'
import { Button } from '../openaffectui/ui/Button.tsx'
import { personaBindingRoute } from './console-view.ts'
import { NAV_ALIAS } from './nav-tabs.ts'
import { groupPlugins } from './canvas.ts'
import { adapterSearchAlias } from './ui/adapter-label.ts'

export function NavPalette({ tabs, tree, mods = [], plugin, select, sorting, palette, search, query, setQuery, paletteIndex, setPaletteIndex }) {
  const needle = query.trim().toLowerCase(),
    bindings = needle && tabs.some(t => t.id === 'character') && !tabs.some(t => t.id === personaBindingRoute)
      ? [{ id: personaBindingRoute, label: '人格管理 · 适配器绑定' }] : [],
    results = [...bindings, ...tabs, ...(tree?.groups || []).filter(row => row.parentId).map(row => ({
      id: 'folder:' + row.id, label: row.label, navLabel: row.label,
    }))].filter((t) => {
      if (!needle) return !t.pluginTabs || t.pluginTabs.primary === t.id
      return [
        t.id === 'about' ? '关于 AuraBot' : t.label,
        t.navLabel,
        t.pluginTabs?.primary === t.id ? t.pluginTabs.title : '',
        t.pluginTabs?.options.find(option => option.value === t.id)?.label,
        t.id,
        t.ext && adapterSearchAlias(t.ext),
        NAV_ALIAS[t.id] || (t.ext && NAV_ALIAS[t.ext]),
        ...(plugin(t)?.settings || []).map((field) => field.label || field.title),
      ]
        .join(' ')
        .toLowerCase()
        .includes(needle)
    })
  if (needle && tree?.instances && mods.length) {
    const configured = new Set(tree.instances.map(row => row.moduleId))
    const missing = mods.filter(m => m.configured === false && !configured.has(m.id))
    const available = new Set(missing.map(m => m.id))
    for (const row of groupPlugins(tree, missing, needle)) {
      if (available.has(row.id) && !row.reason)
        results.push({ id: 'add-plugin:' + row.id, addPlugin: row.id, label: '添加配置 · ' + row.name })
    }
  }
  return (
    <DialogSurface
      elementRef={palette}
      className="v2-palette"
      aria-label="查找功能"
      onClick={(e) => {
        if (e.target !== e.currentTarget) return
        const r = e.currentTarget.getBoundingClientRect()
        if (
          e.clientX < r.left ||
          e.clientX > r.right ||
          e.clientY < r.top ||
          e.clientY > r.bottom
        )
          palette.current.close()
      }}
      onKeyDown={(e) => {
        if (e.key === 'Escape') {
          e.preventDefault()
          e.stopPropagation()
          palette.current.close()
        }
      }}
    >
      <FieldControl
        type="search"
        elementRef={search}
        value={query}
        placeholder="查找页面或操作"
        onChange={(e) => {
          setQuery(e.target.value)
          setPaletteIndex(0)
        }}
        onKeyDown={(e) => {
          if (e.key === 'ArrowDown' && results.length) {
            e.preventDefault()
            setPaletteIndex((i) => (i + 1) % results.length)
          } else if (e.key === 'ArrowUp' && results.length) {
            e.preventDefault()
            setPaletteIndex((i) => (i - 1 + results.length) % results.length)
          } else if (e.key === 'Enter' && results[paletteIndex]) {
            e.preventDefault()
            select(results[paletteIndex])
          }
        }}
        data-empty={(query ?? '') === '' || undefined}
      />
      <Button variant="plain" type="button" className="v2-cancel-search" onClick={() => palette.current.close()}>
        取消搜索
      </Button>
      {results.map((t, idx) => (
        <Button variant="plain"
          key={t.id}
          data-active={idx === paletteIndex || undefined}
          onMouseEnter={() => setPaletteIndex(idx)}
          onClick={() => select(t)}
        >
          {t.id === 'about' ? '关于 AuraBot' : t.pluginTabs?.primary === t.id && t.pluginTabs.title.includes(needle)
            ? t.pluginTabs.title : t.navLabel || t.label}
        </Button>
      ))}
      {'恢复侧栏默认顺序'.includes(needle) && (
        <Button variant="plain"
          onClick={() => {
            sorting.reset()
            palette.current.close()
          }}
        >
          恢复侧栏默认顺序
        </Button>
      )}
    </DialogSurface>
  )
}
