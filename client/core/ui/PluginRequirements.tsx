import React from './react.ts'
import { Button } from '../../openaffectui/ui/Button.tsx'
import type { Requirement } from '../../../src/core/module/market/requirements.ts'

export function PluginRequirements({ rows, search, disabled = false }: {
  rows?: Requirement[]; search: (query: string) => void; disabled?: boolean
}) {
  if (!rows?.length || !search) return null
  return (
    <div className="ab-market-requirements" data-ui="requirements">
      {rows.map(row =>
        <span key={row.query} data-missing={row.missing || !!row.problem || undefined}>
          {row.missing ? '未安装' : '已安装'}
          <Button variant="plain" type="button" disabled={disabled} onClick={() => search(row.query)}
            title={'在插件市场中搜索 ' + row.query}>{row.label}</Button>
          {row.problem && <small>{row.problem}</small>}
        </span>,
      )}
    </div>
  )
}
