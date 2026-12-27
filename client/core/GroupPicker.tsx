import { LocalDevelopmentBadge } from './ui/LocalDevelopmentBadge.tsx'
import React, { useEffect, useRef, useState } from './ui/react.ts'
import { FieldControl } from '../openaffectui/ui/FieldControl.tsx'
import { Dialog } from '../affectui/Dialog.tsx'
import { Button } from '../openaffectui/ui/Button.tsx'
import { dismissDialog, hoverRowEvents } from './ui/panel-motion.ts'
import { groupView, groupPlugins, instanceDirectory, pluginQuery } from './canvas.ts'

export function GroupPicker({ canvas, mods, onAdded }) {
  const dialog = useRef(null)
  const [query, setQuery] = useState(canvas.pickerSearch || '')
  const [target, setTarget] = useState(canvas.pickerModule)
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
  if (!parent) return null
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
      description={target ? '点击插件添加配置，填写完成后再启用。' : pluginQuery(query).platforms ? '选择平台适配器开始接入。取消接入将撤销本次添加。' : '新配置默认关闭，首次在全局添加聊天会保留其运行状态。'}>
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

export function InstanceList({ canvas, select, tabOf }) {
  const dialog = useRef(null)
  const { instanceList, tree, setInstanceList, labelOf } = canvas
  const rows = React.useMemo(() => instanceDirectory(tree, instanceList), [tree, instanceList])
  const close = () => dismissDialog(dialog.current?.closest('dialog'), () => setInstanceList(''))
  return <Dialog open data-oa-dialog="" title="管理多份配置" width={560} className="ab-picker-modal" closeLabel="关闭"
    onOpenChange={open => { if (!open) close() }}>
    <div className="ab-group-picker" ref={dialog}>
    {instanceList === 'chat' && <p className="ab-muted">这里只列出手动添加的聊天配置。每个机器人的回复规则可直接在对应适配器中设置。</p>}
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
