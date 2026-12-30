import { LocalDevelopmentBadge } from './ui/LocalDevelopmentBadge.tsx'
import React, { useEffect, useRef, useState } from './ui/react.ts'
import { Btn } from './ui/ControlLayout.tsx'
import { FieldControl } from '../openaffectui/ui/FieldControl.tsx'
import { Dialog } from '../affectui/Dialog.tsx'
import { Button } from '../openaffectui/ui/Button.tsx'
import { dismissDialog, hoverRowEvents } from './ui/panel-motion.ts'
import { groupView, groupPlugins, instanceDirectory, moveOptions, pluginQuery } from './canvas.ts'

export function GroupPicker({ canvas, mods, onAdded }) {
  const dialog = useRef(null)
  const [query, setQuery] = useState(canvas.pickerSearch || '')
  const [target, setTarget] = useState(canvas.pickerModule)
  const [moving, setMoving] = useState(false)
  const [activeIndex, setActiveIndex] = useState(0)
  const { tree, picker, pick, busy } = canvas
  const parent = tree.groups.find(group => group.id === picker)
  useEffect(() => {
    if (!parent) return pick('')
    setActiveIndex(0)
  }, [picker, !!parent])
  const dismiss = () => { if (!busy) dismissDialog(dialog.current?.closest('dialog'), () => pick('')) }
  const matches = React.useMemo(() => {
    const choices = groupPlugins(tree, mods, target ? '' : query, picker)
    return target ? choices.filter(row => row.id === target) : choices
  }, [tree, mods, query, picker, target])
  const movable = React.useMemo(() => moveOptions(tree, mods, picker), [tree, mods, picker])
  if (!parent) return null
  if (moving) return <MovePicker canvas={canvas} options={movable} parent={parent} back={() => setMoving(false)} />
  const count = matches.filter(row => !row.reason).length
  const safeIndex = Math.min(activeIndex, count - 1)
  async function create(moduleId: string) {
    if (dialog.current?.closest('dialog')?.dataset.leaving) return
    if (moduleId === 'adapter-onebot' && canvas.connect && !groupView(tree, picker).frozen) {
      pick('')
      onAdded(picker, { id: 'onebot-draft', moduleId, groupId: picker, draft: true })
      return
    }
    const result = await canvas.apply({ type: 'instance', groupId: picker, moduleId })
    if (!result?.created) return
    pick('')
    onAdded(picker, result.instances.find(row => row.id === result.created))
  }
  const onSearchKeyDown = (event: React.KeyboardEvent<HTMLInputElement>) => {
    if (event.nativeEvent.isComposing || event.keyCode === 229) return
    if (event.key === 'Escape') {
      event.preventDefault()
      dismiss()
      return
    }
    if (!count) return
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault()
      const next = (safeIndex + (event.key === 'ArrowDown' ? 1 : -1) + count) % count
      setActiveIndex(next)
      dialog.current?.querySelectorAll('.ab-picker-list button')[next]?.scrollIntoView({ block: 'nearest' })
    } else if (event.key === 'Enter') {
      const target = matches[safeIndex]
      if (target && !target.reason && !busy) {
        event.preventDefault()
        void create(target.id)
      }
    }
  }
  return (
    <Dialog open data-oa-dialog="" width={560} className="ab-picker-modal" title={`添加到「${parent.label}」`}
      closeLabel="关闭" closeButton={!busy} onOpenChange={open => { if (!open) dismiss() }}
      footer={!!movable.length && !target && !pluginQuery(query).platforms &&
        <Btn disabled={busy} onClick={() => setMoving(true)}>移入已有配置</Btn>}
      description={target ? '点击插件添加配置，填写完成后再启用。' : pluginQuery(query).platforms ? '选择平台适配器开始接入。取消接入将撤销本次添加。' : '新配置默认关闭，设置完成后再启用。'}>
      <div className="ab-group-picker" ref={dialog}>
      <FieldControl className="ab-input wide" type="search" autoFocus aria-label="搜索插件" placeholder="搜索名称、包名、作者或功能"
        value={query} onKeyDownCapture={onSearchKeyDown} onChange={event => {
          setTarget('')
          setQuery(event.target.value)
          setActiveIndex(0)
          dialog.current?.querySelector('.ab-picker-list')?.scrollTo({ top: 0 })
        }} />
      <span className="v2-sr" role="status">{count ? `可添加 ${count} 项，当前选择${matches[safeIndex].name}` : '没有可添加的插件'}</span>
      <div className="ab-picker-list" {...hoverRowEvents}>
        <i className="ab-hover-track" aria-hidden="true" />
        {matches.map(({ id, name, reason, description, kind, localDevelopment }, idx) => {
          const scoped = kind === 'adapter' && id.endsWith('/' + name)
          const showId = name !== id && (!scoped || matches.some(row => row.name === name && row.id !== id))
          return <Button variant="plain" key={id} type="button" data-module={id} title={scoped && !showId ? id : undefined}
            data-active={idx === safeIndex && !reason ? '' : undefined}
            disabled={busy || !!reason} onPointerMove={event => {
              if (event.pointerType === 'mouse' && !reason && idx !== safeIndex && (event.movementX || event.movementY)) setActiveIndex(idx)
            }} onFocus={() => setActiveIndex(idx)}
            onClick={() => create(id)}>
            <span>{name}{showId && <small>{id}</small>}{description && <small>{description}</small>}</span>
            {localDevelopment && <LocalDevelopmentBadge />}
            {reason && <small>{reason}</small>}
          </Button>
        })}
        {!matches.length && <p>没有匹配的插件。</p>}
      </div>
      </div>
    </Dialog>
  )
}

function MovePicker({ canvas, options, parent, back }) {
  const { tree, busy, apply, labelOf, pick } = canvas
  const [base] = useState(() => ({ revision: tree.revision, configRevision: tree.configRevision }))
  const [query, search] = useState('')
  const [limit, more] = useState(50)
  const [selected, select] = useState(new Set<string>())
  const [error, warn] = useState('')
  const rows = React.useMemo(() => options.map(({ row, path, status }) => ({
    id: row.id, title: labelOf?.(row) || row.label || row.moduleId, path, status, module: row.moduleId,
  })), [options, labelOf])
  const terms = query.toLowerCase().trim().split(/\s+/)
  const matches = rows.filter(item => {
    const text = [item.title, item.path, item.module].join(' ').toLowerCase()
    return terms.every(term => text.includes(term))
  })
  const chosen = rows.filter(r => selected.has(r.id))
  const ids = chosen.map(r => r.id)
  const stale = base.revision !== tree.revision || base.configRevision !== tree.configRevision || ids.length !== selected.size
  const close = () => { if (!busy) pick('') }
  const move = async () => {
    const result = await apply({ type: 'moveInstances', groupId: parent.id, ids }, base.revision, warn, base.configRevision)
    if (result?.ok) pick('')
  }
  return <Dialog open data-oa-dialog="" width={540} className="ab-scope-modal" title={'移入「' + parent.label + '」'}
    closeButton={!busy} closeLabel="关闭" onOpenChange={open => { if (!open) close() }}
    footer={<><Btn disabled={busy} onClick={back}>返回</Btn>
      <Btn kind="primary" disabled={busy || stale || !ids.length} onClick={move}>移入 {ids.length} 份配置</Btn></>}>
    <div className="ab-scope-stack">
      <small>移动原配置，保留插件设置和开关，按目标分组的范围生效。
        {groupView(tree, parent.id).frozen ? '目标分组已停用，移入后将暂停运行。' :
          parent.id === tree.rootId ? '移回全局后，原分组的限制将不再生效。' :
            chosen.some(r => r.status === '已暂停') && '已暂停的插件可能恢复运行。'}</small>
      <FieldControl className="ab-input wide" type="search" autoFocus aria-label="搜索已有配置"
        placeholder="搜索插件、包名或原分组" value={query} onChange={e => { search(e.target.value); more(50) }} />
      <div className="ab-scope-line ab-small">
        <span role="status">已选 {ids.length} · 匹配 {matches.length}</span>
        <Btn small disabled={busy || !matches.length} onClick={() => select(new Set([...selected, ...matches.map(r => r.id)]))}>全选结果</Btn>
        <Btn small disabled={busy || !ids.length} onClick={() => select(new Set())}>清空选择</Btn>
      </div>
      <div className="ab-scope-list">
        {matches.slice(0, limit).map(item => <label key={item.id}>
          <input type="checkbox" checked={selected.has(item.id)} disabled={busy} onChange={e => {
            const next = new Set(selected)
            if (e.target.checked) next.add(item.id)
            else next.delete(item.id)
            select(next)
          }} />
          <span>{item.title}<small>{item.path}{item.title !== item.module && ' · ' + item.module} · {item.status}</small></span>
        </label>)}
        {matches.length > limit && <Btn small onClick={() => more(limit + 50)}>显示更多</Btn>}
        {!matches.length && <small>没有匹配的普通插件配置。</small>}
      </div>
      {(stale || error) && <div className="ab-note warn" role="alert">{stale ? '设置已更新，请返回后重新选择。' : error}</div>}
    </div>
  </Dialog>
}

export function InstanceList({ canvas, select, tabOf }) {
  const dialog = useRef(null)
  const { instanceList, tree, setInstanceList, labelOf } = canvas
  const rows = React.useMemo(() => instanceDirectory(tree, instanceList), [tree, instanceList])
  const close = () => dismissDialog(dialog.current?.closest('dialog'), () => setInstanceList(''))
  return <Dialog open data-oa-dialog="" title="管理多份配置" width={560} className="ab-picker-modal" closeLabel="关闭"
    onOpenChange={open => { if (!open) close() }}>
    <div className="ab-group-picker" ref={dialog}>
    <div className="ab-picker-list" {...hoverRowEvents}>
      <i className="ab-hover-track" aria-hidden="true" />
      {rows.map(({ row, path, status }) => (
        <Button variant="plain" type="button" key={row.id} onClick={() => { setInstanceList(''); select({ id: tabOf(row) }) }}>
          <span>{labelOf(row) || row.label || row.moduleId}
            <small>{path}</small>
          </span>
          <small>{status}</small>
        </Button>
      ))}
    </div>
    </div>
  </Dialog>
}
