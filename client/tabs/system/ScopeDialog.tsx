import React, { useState } from '../../core/ui/react.ts'
import { Btn, Select } from '../../core/ui/ui.ts'
import { Dialog } from '../../affectui/Dialog.tsx'
import { FieldControl } from '../../openaffectui/ui/FieldControl.tsx'
import { FilterRule } from './FilterRule.tsx'
import { FilterPreview } from './FilterPreview.tsx'
import { TargetPicker } from './TargetPicker.tsx'
import { ChannelList, parseTargetIds } from './ScopeTargets.tsx'
import { channelIdentity, channelList, personaAssignments, ruleConflict } from '../../../src/core/config/canvas/scope.ts'
import { compileCondition } from '../../../src/core/config/shape/condition.ts'

const scopes = [
  { value: 'all', label: '所有会话' }, { value: 'bot', label: '指定机器人' },
  { value: 'rooms', label: '指定会话', desc: '可多选群聊、频道或私聊' }, { value: 'users', label: '指定用户' },
  { value: 'custom', label: '自定义条件' },
]

export function ScopeDialog({ canvas, st }) {
  const { tree, busy, wizard, openScope } = canvas
  const { parentId, adapterId, instance, assignment, group, filterRow, original } = wizard
  const editing = assignment?.group || group
  const [label, rename] = useState(editing?.label || '')
  const initial = channelList(original)
  const botOnly = original?.field === 'bot' && original?.op === 'eq'
  const byUser = original?.all?.length === 2 && original.all[0]?.field === 'bot' && original.all[0]?.op === 'eq' &&
    original.all[1]?.field === 'userId' && original.all[1]?.op === 'in' && Array.isArray(original.all[1]?.value) &&
    original.all[1].value.every(id => typeof id === 'string' && !/[\r\n,，;；]/.test(id))
  const [mode, setMode] = useState(adapterId || initial ? 'rooms' : botOnly ? 'bot' : byUser ? 'users' :
    original ? 'custom' : group ? 'rooms' : 'all')
  const [targets, setTargets] = useState(assignment?.channels || initial || [])
  const [bot, setBot] = useState(botOnly ? original.value : byUser ? original.all[0].value : null)
  const [users, setUsers] = useState(byUser ? original.all[1].value.join('\n') : '')
  const [custom, setCustom] = useState(original)
  const [persona, choose] = useState(assignment?.personaId || '')
  const [error, setError] = useState('')
  const [consent, confirmDefault] = useState(false)
  const settings = st.config?.adapterChat?.[instance]
  const fixed = adapterId && settings?.personaId && settings.personaMode !== 'default'
  const cards = (wizard.cards || st.personas || []).map(card => ({ value: card.id, label: card.label || card.name || card.id }))
  const autoName = cards.find(c => c.value === persona)?.label
  const name = label.trim() || (adapterId && autoName ? autoName + ' · 会话' : '')
  const list = parseTargetIds(users)
  const rule = mode === 'users' ? { all: [{ field: 'bot', op: 'eq', value: bot }, { field: 'userId', op: 'in', value: list }] }
    : mode === 'rooms' ? { field: 'channel', op: 'in', value: targets }
    : mode === 'bot' ? { field: 'bot', op: 'eq', value: bot }
    : mode === 'custom' ? custom : undefined
  let valid = true
  if (mode !== 'all') try { compileCondition(rule) } catch { valid = false }
  const excludes = adapterId ? personaAssignments(tree, st.config, adapterId)
    .flatMap(a => a.editable && a.active && a.group.id !== editing?.id ? a.channels.map(channelIdentity) : []) : []
  const close = () => openScope(null)
  const targetGroup = editing?.id || parentId || tree.rootId
  const save = async () => {
    if (group && mode === 'all') return
    const change = mode === 'all' ? { type: 'add', parentId, label: name } : {
      type: 'scope', id: editing?.id, label: name, parentId, rule,
      ...(adapterId && { personaId: persona, allowOverrides: !!consent }),
    }
    setError('')
    const result = await canvas.apply(change, wizard.revision, setError)
    if (!result?.ok) return
    close()
    if (!adapterId && !editing) {
      const created = result.created || result.groups.find(g => g.parentId === parentId &&
        !tree.groups.some(old => old.id === g.id))?.id
      if (created) await canvas.show(created)
    }
  }
  const title = adapterId ? editing ? '编辑会话人格' : '按会话分配人格' :
    group ? '设置应用范围' : parentId === tree.rootId ? '新建分组' : '新建子分组'
  return <Dialog open data-oa-dialog="" width={540} title={title} className="ab-scope-modal"
    onOpenChange={next => { if (!next && !busy) close() }} closeButton={!busy} closeLabel="关闭"
    footer={<><Btn disabled={busy} onClick={close}>取消</Btn>
      <Btn kind="primary" disabled={busy || !name || !valid || !!ruleConflict(rule) ||
        (adapterId && (!autoName || !targets.length || (fixed && !consent)))} onClick={save}>
        {group || adapterId ? '保存' : '创建分组'}</Btn></>}>
    <div className="ab-scope-stack">
      {adapterId && <label>使用人格
        <Select ariaLabel="分配人格" value={persona} options={cards} onChange={choose} placeholder="选择人格卡" />
      </label>}
      {!group && <label>分组名称
        <FieldControl className="ab-input wide" autoFocus={!adapterId} aria-label="分组名称" maxLength={100} value={label}
          placeholder={adapterId && autoName ? autoName + ' · 会话' : '例如 游戏交流群'} onChange={e => rename(e.target.value)} />
      </label>}
      {!adapterId && <label>应用范围
        <Select ariaLabel="应用范围" value={mode} options={group ? scopes.slice(1) : scopes} onChange={next => {
          if (next === 'custom' && valid && rule) setCustom(rule)
          setError('')
          setMode(next)
        }} />
      </label>}
      {(mode === 'bot' || mode === 'users') && <TargetPicker kind="bot" value={bot} onChange={setBot} />}
      {mode === 'users' && <textarea className="ab-input" aria-label="指定用户 ID" rows={4} value={users}
        placeholder="用户 ID，每行一个" onChange={e => setUsers(e.target.value)} />}
      {mode === 'rooms' && <ChannelList adapterId={adapterId} value={targets} exclude={excludes} onChange={setTargets} />}
      {mode === 'custom' && <FilterRule value={custom} onChange={setCustom} />}
      {mode === 'all' && <small className="ab-muted">沿用上级范围，之后可以随时添加过滤器。</small>}
      {fixed && <label className="ab-scope-consent"><input type="checkbox" checked={consent} onChange={e => confirmDefault(e.target.checked)} />
        <span>将固定人格改为默认使用。此机器人的其他分组人格也将生效，未匹配的会话沿用原人格。</span></label>}
      {mode !== 'all' && !valid && !['rooms','custom'].includes(mode) && <small className="ab-muted">请选择机器人并完整填写条件。</small>}
      {mode !== 'all' && valid && <FilterPreview tree={tree} groupId={targetGroup}
        instanceId={filterRow?.id} creating={!editing} cfg={st.config} rule={rule} />}
      {error && <div className="ab-note warn" role="alert">{error}</div>}
    </div>
  </Dialog>
}
