import { groupPath, ruleSummary, scopedValues } from '../../../src/core/config/canvas/scope.ts'
import { Btn } from '../../core/ui/ui.ts'
import { FlowNumber } from '../../core/ui/CountText.tsx'
import styles from './panel.css'
import React, { useEffect, useRef, useState } from '../../core/ui/react.ts'
import { Button } from '../../openaffectui/ui/Button.tsx'
import { ActionStrip } from '../../core/ui/ActionStrip.tsx'
import { ActionIcon } from '../../core/ui/ActionIcon.tsx'
import { Pending, RetryNotice } from '../../core/ui/ui.ts'
import { creationActions, groupView, groupRegistrations } from '../../core/canvas.ts'
import { moveMenuFocus } from '../../core/ui/menu-focus.ts'
import { accountServicePreview, rendererGroups } from '../manage/renderers.ts'

function EmptyGroupArt() {
  return (
    <svg
      className="ab-canvas-empty-art"
      width="124"
      height="82"
      viewBox="0 0 124 82"
      fill="none"
      aria-hidden="true"
    >
      <ellipse cx="62" cy="44" rx="46" ry="22" stroke="var(--acc)" strokeOpacity=".26" strokeWidth="1.2" strokeDasharray="3 4" />
      <ellipse cx="62" cy="44" rx="34" ry="13" transform="rotate(-14 62 44)" stroke="var(--eye)" strokeOpacity=".42" strokeWidth="1.2" />
      <path
        d="M28 24h18l5 5h29a5 5 0 0 1 5 5v24a5 5 0 0 1-5 5H28a5 5 0 0 1-5-5V29a5 5 0 0 1 5-5Z"
        fill="var(--surface)"
        stroke="var(--acc)"
        strokeWidth="1.5"
        strokeLinejoin="round"
      />
      <path d="M23 35h62" stroke="var(--acc)" strokeOpacity=".25" strokeWidth="1.2" />
      <path
        d="M54 49c-7.5-4.5-10.5-12-5-15.5 4.2-2.6 8.8 1.4 10.6 7.2 1.8-5.8 6.4-9.8 10.6-7.2 5.5 3.5 2.5 11-5 15.5 4.8 1.7 6.8 6 3.5 8.8-3 2.5-7.4-.2-9.1-5.2-1.7 5-6.1 7.7-9.1 5.2-3.3-2.8-1.3-7.1 3.5-8.8Z"
        fill="var(--acc-wash)"
        stroke="var(--acc)"
        strokeWidth="1.4"
        strokeLinejoin="round"
      />
      <circle cx="59.6" cy="47.5" r="2.2" fill="var(--eye)" />
      <path d="M98 15l1.6 4.4 4.4 1.6-4.4 1.6L98 27l-1.6-4.4-4.4-1.6 4.4-1.6L98 15Z" fill="var(--eye)" />
      <path d="M19 16l1 2.6 2.6 1-2.6 1-1 2.6-1-2.6-2.6-1 2.6-1 1-2.6Z" fill="var(--acc)" fillOpacity=".65" />
      <circle cx="105" cy="56" r="2" fill="var(--acc)" fillOpacity=".5" />
    </svg>
  )
}

function AddMenu({ canvas, id }) {
  const box = useRef(null)
  const timer = useRef(null)
  const [open, setOpen] = useState(false)
  const clear = () => clearTimeout(timer.current)
  const close = () => { clear(); setOpen(false) }
  useEffect(() => {
    const outside = e => { if (!box.current?.contains(e.target)) close() }
    const escape = e => {
      if (e.key !== 'Escape' || !open) return
      close()
      box.current?.querySelector('button')?.focus()
    }
    document.addEventListener('pointerdown', outside, true)
    document.addEventListener('keydown', escape)
    return () => {
      clear()
      document.removeEventListener('pointerdown', outside, true)
      document.removeEventListener('keydown', escape)
    }
  }, [open])
  return <div className="ab-canvas-add" ref={box}
    onBlur={e => { if (!e.currentTarget.contains(e.relatedTarget)) close() }}
    onPointerEnter={e => {
      clear()
      if (!open && !canvas.busy && e.pointerType === 'mouse') timer.current = setTimeout(() => setOpen(true), 180)
    }}
    onPointerLeave={e => {
      clear()
      if (e.pointerType === 'mouse') timer.current = setTimeout(close, 240)
    }}>
    <ActionIcon icon="add" label="添加配置" disabled={canvas.busy || !id} aria-expanded={open} aria-haspopup="menu"
      onClick={event => {
        clear()
        setOpen(true)
        if (!event.detail) requestAnimationFrame(() => box.current?.querySelector('[role="menuitem"]')?.focus())
      }} />
    {open && id && <div className="ab-reset-options" role="menu" aria-label="添加到当前分组"
      onKeyDown={event => moveMenuFocus(event, event.currentTarget)}>
      {creationActions(canvas, id).map(({ label, run }) =>
        <Button variant="plain" key={label} role="menuitem" type="button" disabled={canvas.busy} onClick={() => { close(); void run() }}>
          {label}
        </Button>)}
    </div>}
  </div>
}

export function GroupActions({ canvas, root }) {
  const { tree, busy, selected, apply } = canvas
  const row = tree?.groups.find(group => group.id === (root ? tree.rootId : selected))
  if (!root && !row?.parentId) return null
  if (root && canvas.error) return <span role="alert">{canvas.error}
    <ActionIcon icon="refresh" label="重试读取分组" onClick={canvas.refresh} />
  </span>
  const id = row?.id
  if (root) return <AddMenu canvas={canvas} id={id} />
  const empty = canvas.empty(id)
  const frozen = groupView(tree, id).frozen
  return <ActionStrip key={id} label="分组操作">
      <ActionIcon icon="power" label={row.enabled ? '停用分组' : '启用分组'} aria-pressed={row.enabled}
        disabled={busy} onClick={() => apply({ type: 'update', id, enabled: !row.enabled })} />
      <ActionIcon icon="refresh" label="重载分组" disabled={busy || frozen}
        title={frozen ? '分组运行时可重载' : undefined}
        onClick={() => apply({ type: 'reload', id })} />
      <ActionIcon icon="rename" label="重命名分组" disabled={busy} onClick={() => canvas.renameGroup(row)} />
      <ActionIcon icon="copy" label="复制分组" disabled={busy} onClick={() => apply({ type: 'copy', id })} />
      <ActionIcon icon="remove" label="删除分组" disabled={busy || !empty}
        title={empty ? undefined : '请先移出组内项目'} onClick={() => canvas.removeGroup(row)} />
      <div className="ab-desktop-add"><AddMenu canvas={canvas} id={id} /></div>
      <div className="ab-mobile-add">
        {creationActions(canvas, id).map(({ label, icon, run }) =>
          <ActionIcon key={icon} icon={icon} label={label} disabled={busy} onClick={run} />)}
      </div>
  </ActionStrip>
}

function GroupScope({ canvas, group, openPlugin, cfg }) {
  const { tree } = canvas
  const path = new Set(groupPath(tree, group.id))
  const filters = tree.instances.filter(row => row.moduleId === 'filter' && path.has(row.groupId))
  const direct = filters.filter(row => row.groupId === group.id)
  const simple = !group.sharedRoot && direct.length <= 1 && direct[0]?.enabled !== false
  const original = scopedValues(cfg, direct[0])?.rule
  const active = direct.filter(row => row.enabled !== false)
  const title = !active.length ? '沿用上级范围' : active.length === 1 ? ruleSummary(scopedValues(cfg, active[0])?.rule) :
    active.length + ' 个过滤器同时生效'
  const inherited = filters.filter(row => row.groupId !== group.id && row.enabled !== false)
  return <div className="ab-scope-line ab-group-range">
    <div><span>应用范围 · {title}</span>
      {inherited.length > 0 && <small className="ab-muted">上级条件 · {inherited.map(r => ruleSummary(scopedValues(cfg, r)?.rule)).join(' 且 ')}</small>}
      {active.length !== direct.length && <small className="ab-muted">已停用 {direct.length - active.length} 个过滤器</small>}
    </div>
    {simple && <Btn small disabled={canvas.busy} onClick={() => canvas.openScope({ group, filterRow: direct[0], original })}>
      {direct.length ? '编辑范围' : '设置范围'}</Btn>}
    {!simple && direct.length === 1 && <Btn small onClick={() => openPlugin(direct[0])}>查看过滤器</Btn>}
  </div>
}

export function Groups({ st, canvas, openPlugin }) {
  const { tree, selected, error, busy, refresh, show } = canvas
  if (error) return <RetryNotice message={error} retry={refresh} />
  if (!tree) return <Pending label="正在读取分组" />
  const view = groupView(tree, selected)
  if (view.current.id !== selected || !view.current.parentId)
    return <p>分组已不存在。<Button variant="plain" onClick={() => show(tree.rootId)}>返回全局设置</Button></p>
  const stats = groupRegistrations(view.children, st.modules || [])
  const groupCount = view.children.filter(row => 'parentId' in row).length
  const instanceCount = view.children.length - groupCount
  return <div className="ab-grid ab-canvas-detail" aria-busy={busy}>
    <style>{styles}</style>
    {view.frozen && <p role="status" className="ab-note">{view.current.enabled
      ? '上级分组已停用，本组暂停运行。' : '分组已停用。'} 组内配置和开关已保留。</p>}
    <section className="ab-card ab-canvas-section" aria-label="组内项目">
      <header className="ab-canvas-section-head">
        <div>
          <h3>组内项目{busy && <small role="status" className="ab-muted"> · 正在同步…</small>}</h3>
          <p className="ab-desc"><FlowNumber value={groupCount} /> 个子分组 · <FlowNumber value={instanceCount} /> 份插件配置{view.current.sharedRoot && ' · 与全局设置共享服务、聊天策略和渲染器'}</p>
        </div>
      </header>
      <GroupScope canvas={canvas} group={view.current} openPlugin={openPlugin} cfg={st.config} />
      {!view.children.length ? (
        <div className="ab-canvas-empty">
          <EmptyGroupArt />
          <div className="ab-empty-actions">
            {creationActions(canvas, selected).map(({ label, run }) =>
              <Button variant="plain" className="ab-btn" key={label} type="button" disabled={busy} onClick={run}>{label}</Button>)}
          </div>
        </div>
      ) : (
        <div className="ab-canvas-list">{view.children.map(row => {
          const group = 'parentId' in row
          const item = !group && stats.entries.get(row.id)
          const label = group ? row.label : canvas.labelOf(row) || item.label
          const paused = view.frozen || row.enabled === false
          const stateKind = view.frozen || row.enabled === false
            ? 'off'
            : group
              ? 'group'
              : item.status
                ? 'ok'
                : 'idle'
          const stateText = row.enabled === false
            ? '已停用'
            : view.frozen
              ? '已暂停'
              : group
                ? '子分组'
                : item.status
                  ? '运行中'
                  : '未运行'
          return <div key={row.id} className="ab-canvas-row" data-paused={paused}>
            <Button variant="plain" className="ab-canvas-name" type="button"
              onClick={() => group ? show(row.id) : openPlugin(row)}>
              <span className="ab-canvas-kind" aria-hidden="true">{group ? '▸' : '·'}</span>
              <span className="ab-canvas-text" data-overflow-label="">{label}</span>
            </Button>
            <small className="ab-canvas-badge" data-state={stateKind}>{stateText}</small>
          </div>
        })}</div>
      )}
    </section>
    <section className="ab-card ab-canvas-section" aria-label="本组注册信息">
      <header className="ab-canvas-section-head">
        <div>
          <h3>本组注册信息</h3>
          <p className="ab-desc">仅统计本组直接运行实例注册的能力，不含子分组与停用项。</p>
        </div>
      </header>
      <dl className="ab-canvas-metrics">
        <div><dt>指令</dt><dd>{stats.commands}</dd></div>
        <div><dt>工具</dt><dd>{stats.tools}</dd></div>
        <div><dt>服务</dt><dd>{stats.services}</dd></div>
        <div><dt>XML 渲染器</dt><dd>{stats.renderers}</dd></div>
      </dl>
      <p className="v2-sr">{stats.commands} 条指令 · {stats.tools} 个工具 · {stats.services} 个服务 · {stats.renderers} 个 XML 渲染器</p>
      {stats.list.some(({ status }) =>
        status?.commands?.length || status?.tools?.length || status?.services?.length || rendererGroups(status).length
      ) ? (
        <div className="ab-canvas-regs">
          {stats.list.map(({ label, status, instance }) => {
            const rows = [
              { title: '指令', names: status?.commands },
              { title: '工具', names: status?.tools },
              { title: '服务', names: status?.services },
              ...rendererGroups(status),
            ].filter(row => row.names?.length)
            return rows.length > 0 && <div key={instance.id} className="ab-canvas-reg">
              <strong>{canvas.labelOf(instance) || label}</strong>
              <div className="ab-canvas-reg-rows">
                {rows.map(row => {
                  const compact = row.title === '服务' ? accountServicePreview(row.names) : undefined
                  return <div key={row.title} className="ab-canvas-reg-line">
                    <span>{row.title}</span>
                    {compact ? <details>
                      <summary>{compact.join('、')}</summary>
                      {row.names.map(name => <code key={name}>{name}</code>)}
                    </details> : <code>{row.names.join('、')}</code>}
                  </div>
                })}
              </div>
            </div>
          })}
        </div>
      ) : (
        <p className="ab-muted ab-canvas-reg-empty">当前没有运行中的本组实例注册能力。</p>
      )}
    </section>
  </div>
}
