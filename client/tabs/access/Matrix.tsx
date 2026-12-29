import {
  features, hasFullAccess, normalizePermissions, rankNames,
} from '../../../src/core/config/permissions.ts'
import React, { useState, useEffect } from '../../core/ui/react.ts'
import { Button } from '../../openaffectui/ui/Button.tsx'
import { get } from '../../core/api/api.ts'
import { Card } from '../../core/ui/ui.ts'
import { setPath } from '../../core/ui/format.ts'
import styles from './matrix.css'

function usePermissionGesture(editable: boolean) {
  const press = React.useRef(null as null | { x: number; y: number; timer: number })
  const held = React.useRef(0)
  function cancel() {
    if (press.current) window.clearTimeout(press.current.timer)
    press.current = null
  }
  useEffect(() => {
    if (!editable) return
    window.addEventListener('scroll', cancel, true)
    window.addEventListener('blur', cancel)
    return () => {
      cancel()
      window.removeEventListener('scroll', cancel, true)
      window.removeEventListener('blur', cancel)
    }
  }, [editable])
  return (toggle: () => void) => !editable ? {} : {
    onPointerDown(event: React.PointerEvent) {
      cancel()
      if (!event.isPrimary || event.button !== 0) return
      const timer = window.setTimeout(() => {
        press.current = null
        held.current = Date.now()
        toggle()
      }, 550)
      press.current = { x: event.clientX, y: event.clientY, timer }
    },
    onPointerMove(event: React.PointerEvent) {
      const start = press.current
      if (start && Math.hypot(event.clientX - start.x, event.clientY - start.y) > 8) cancel()
    },
    onPointerUp: cancel, onPointerLeave: cancel, onPointerCancel: cancel, onBlur: cancel,
    onContextMenu: (event: React.MouseEvent) => event.preventDefault(),
    onDoubleClick() { if (Date.now() - held.current > 500) toggle() },
    onClick(event: React.MouseEvent) { if (event.detail === 0) toggle() },
  }
}

function PermissionMatrix({ value, editable, onChange }) {
  const gesture = usePermissionGesture(editable)
  const permissions = normalizePermissions(value)
  const ranks = rankNames.map((name, rank) => ({
    rank, name, key: 'level' + rank,
  }))
  return <div className="ab-permission-matrix">
    <table aria-label="分级权限">
      <colgroup><col className="feature-name" /><col span={ranks.length} /></colgroup>
      <thead><tr><th scope="col">功能</th>{ranks.map(({ rank, name }) =>
        <th key={rank} scope="col" title={name}>{rank} 级<small>{name}</small></th>)}</tr></thead>
      <tbody>{Object.entries(features).map(([feature, label]) => <tr key={feature}>
        <th scope="row">{label}</th>
        {ranks.map(({ rank, key }) => {
          const list = permissions[key]
          const checked = list.some(id => id === feature)
          return <td key={rank}>
            <Button variant="plain" type="button" disabled={!editable || hasFullAccess(rank)} aria-pressed={checked}
              aria-label={rank + ' 级 · ' + label} title={label}
              {...gesture(() => onChange(normalizePermissions({ ...permissions,
                [key]: checked ? list.filter(id => id !== feature) : [...list, feature],
              })))}>
              <svg viewBox="0 0 20 20" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
                <path d={checked ? 'M3 10l5 5L17 5' : 'M5 5l10 10M15 5L5 15'} />
              </svg>
            </Button>
          </td>
        })}
      </tr>)}</tbody>
    </table>
  </div>
}

export function Matrix({draft, setDraft}) {
  const [network, setNetwork] = useState(null)
  useEffect(() => { void get('/panel/console-addresses').then(setNetwork) }, [])
  return <>
    <style>{styles}</style>
      <Card
        title="分级权限"
        desc="双击或长按修改 0～3 级权限。4 级管理员与 5 级主人拥有完整操作权限，可访问本机文件、执行命令并授权其他管理员，无需逐次审批。仅向完全信任的人授予 4 级。"
      >
        <PermissionMatrix value={draft.permissions} editable={network?.canEditPermissions}
          onChange={value => setDraft(setPath(draft, 'permissions', value))} />
        {network && !network.canEditPermissions && (
          <div className="ab-muted">当前控制台身份只可查看权限。</div>
        )}
      </Card>
  </>
}
