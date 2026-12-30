import React from '../../core/ui/react.ts'
import { FieldControl } from '../../openaffectui/ui/FieldControl.tsx'
import { Btn, Select } from '../../core/ui/ui.ts'
import { compileCondition } from '../../../src/core/config/shape/condition.ts'
import { validTarget } from '../../../src/core/config/shape/targets.ts'
import { ruleConflict } from '../../../src/core/config/canvas/scope.ts'
import { ChannelList } from './ScopeTargets.tsx'
import { TargetPicker } from './TargetPicker.tsx'

const fields = { channel: '频道 ID', bot: '机器人', platform: '平台', userId: '用户 ID', type: '会话类型', authority: '权限等级' }
const operators = { eq: '等于', neq: '不等于', in: '属于', notIn: '不属于' }
const levels = { ...operators, gte: '大于等于', lte: '小于等于' }
const options = (labels: Record<string, string>) => Object.entries(labels).map(([value, label]) => ({ value, label }))
const many = (op: string) => op === 'in' || op === 'notIn'
const initial = (field: string) => field === 'authority' ? 0 : field === 'type' ? 'group' :
  field === 'bot' || field === 'channel' ? null : ''
const leaf = (field = 'channel') => ({ field, op: 'eq', value: initial(field) })
type Edit = { value: any; onChange: (next: any) => void }

function Operand({ field, value, onChange }: Edit & { field: string }) {
  if (field === 'channel' || field === 'bot')
    return <TargetPicker kind={field} value={value} onChange={onChange} />
  if (field === 'type') return <Select ariaLabel="会话类型" value={value}
    options={options({ private: '私聊', group: '群聊', channel: '频道' })} onChange={onChange} />
  if (field === 'authority') return <Select ariaLabel="权限等级" value={value}
    options={[0, 1, 2, 3, 4, 5].map(value => ({ value, label: String(value) }))} onChange={onChange} />
  return <FieldControl className="ab-input" aria-label={fields[field]} value={typeof value === 'string' ? value : ''}
    placeholder={field === 'platform' ? '如 qq' : '输入用户 ID'} onChange={event => onChange(event.target.value.trim())} />
}

function Predicate({ value, onChange }: Edit) {
  const { field, op, value: operand } = value
  const list = many(op) && Array.isArray(operand) && operand.length ? operand : [operand]
  const multiChannels = field === 'channel' && many(op) &&
    (!operand || Array.isArray(operand) && operand.every(item => !item || validTarget('channel', item)))
  const set = (next: unknown) => onChange({ field, op, value: next })
  return <div className="ab-predicate">
    <Select ariaLabel="条件字段" value={field} options={options(fields)} onChange={next => onChange(leaf(next))} />
    <Select ariaLabel="运算符" value={op} options={options(field === 'authority' ? levels : operators)}
      onChange={next => onChange({ field, op: next, value: many(next) ? list : list[0] })} />
    {multiChannels ? <div className="ab-scope-bulk">
      <ChannelList value={(operand || []).filter(Boolean)} onChange={set} />
    </div> : <div className="ab-operands">
      {list.slice(0, 512).map((item, i) => <div key={i}>
        <Operand field={field} value={item} onChange={next =>
          set(many(op) ? list.map((old, j) => i === j ? next : old) : next)} />
        {list.length > 1 && <Btn small onClick={() => set(list.filter((_, j) => i !== j))}>移除</Btn>}
      </div>)}
      {many(op) && list.length < 512 &&
        <Btn small onClick={() => set([...list, initial(field)])}>添加值</Btn>}
    </div>}
  </div>
}

function Condition({ value, onChange, depth = 0 }: Edit & { depth?: number }) {
  const group = Array.isArray(value?.all) ? 'all' : Array.isArray(value?.any) ? 'any' : ''
  const children = group && value[group]
  const inverse = value && Object.hasOwn(value, 'not')
  const valid = value && Object.hasOwn(fields, value.field)
  if (depth > 16 || (!group && !inverse && !valid) || group && (!children.length || children.length > 256))
    return <Btn small onClick={() => onChange(leaf())}>重新设置条件</Btn>
  return <div className="ab-condition">
    {group ? <>
      <Select ariaLabel="条件关系" value={group} options={options({ all: '满足全部条件', any: '满足任一条件' })}
        onChange={next => onChange({ [next]: children })} />
      {children.map((child, i) => <div className="ab-condition-row" key={i}>
        <Condition value={child} depth={depth + 1}
          onChange={next => onChange({ [group]: children.map((old, j) => i === j ? next : old) })} />
        <Btn small onClick={() => {
          const rest = children.filter((_, j) => j !== i)
          onChange(rest.length > 1 ? { [group]: rest } : rest[0] || leaf())
        }}>删除条件</Btn>
      </div>)}
    </> : inverse ? <>
      <strong>不满足以下条件</strong>
      <Condition value={value.not} onChange={next => onChange({ not: next })} depth={depth + 1} />
    </> : <Predicate value={value} onChange={onChange} />}
    <div className="ab-condition-actions">
      {depth < 16 && !inverse && <Btn small onClick={() =>
        onChange(group ? { [group]: [...children, leaf()] } : { all: [value, leaf()] })}>添加条件</Btn>}
      {(depth < 16 || inverse) && <Btn small onClick={() =>
        onChange(inverse ? value.not : { not: value })}>{inverse ? '取消取反' : '取反'}</Btn>}
    </div>
  </div>
}

export function FilterRule({ value, onChange }: Edit) {
  let incomplete = false
  try { compileCondition(value) } catch { incomplete = true }
  return <div className="ab-rule">
    <Condition value={value || leaf()} onChange={onChange} />
    {!incomplete && ruleConflict(value) && <small className="ab-note warn" role="status">{ruleConflict(value)}</small>}
    {incomplete && <small role="status">条件尚未填完整或引用无效，启用后会拦截本组及下级的全部事件。</small>}
  </div>
}
