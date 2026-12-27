import React, { useState } from '../../core/ui/react.ts'
import { Btn, Seg } from '../../core/ui/Controls.tsx'
import { FlowNumber, exactCount } from '../../core/ui/CountText.tsx'
import { fmtUsageTokens } from '../../core/ui/format.ts'
import { share } from '../../core/ui/PieBreakdown.tsx'

type Entry = { key: string; totalTokens: number; runs: number }
type Room = Entry & { parts?: Record<string, number>; kind: string; id: string; name: string; platform: string; botId: string }
export type UsageSource = Entry & {
  label?: string
  moduleId?: string
  open?: () => void
  details?: { rooms: Room[]; tasks: Entry[]; models: Entry[]; parts: Record<string, number> }
}

const labels = {
  system: '系统提示词',
  persona: '人设提示词',
  speakers: '群友与私聊发言',
  history: '历史回复',
  definitions: '工具定义',
  results: '工具结果',
  tools: '工具定义与结果（旧记录）',
  other: '其他上下文',
  unknown: '未细分输入',
  output: '模型输出',
}

export function partRows(parts: Record<string, number>) {
  return Object.entries(labels)
    .map(([key, label]) => ({ key, label, value: Number(parts[key]) || 0 }))
    .filter(row => row.value > 0)
    .sort((a, b) => b.value - a.value)
}

const kindNames = { group: '群聊', private: '私聊', channel: '频道' }
function roomInfo(room: Room) {
  if (!room.id) return { label: '未记录对象', note: '' }
  const name = room.name && room.name !== room.id ? room.name : ''
  return {
    label: [kindNames[room.kind], name || room.id].filter(Boolean).join(' · '),
    note: [name && room.id, room.platform, room.botId].filter(Boolean).join(' · '),
  }
}

const pageSize = 8
export function UsageList({ row, calls }: { row: UsageSource; calls: boolean }) {
  const [selected, select] = useState('')
  const data = row.details
  const options = [
    { value: 'rooms', label: row.moduleId === 'purpose' ? '联系人' : '会话', show: data?.rooms.length },
    { value: 'models', label: '模型', show: data?.models.length },
    { value: 'tasks', label: '任务', show: data?.tasks.length },
    { value: 'parts', label: '构成', show: data?.parts },
  ].filter(item => item.show)
  const current = options.find(item => item.value === selected)?.value || options[0]?.value
  const byRuns = calls && current !== 'parts'
  const total = byRuns ? row.runs : row.totalTokens
  const entries = current === 'rooms' ? data.rooms : current === 'tasks' ? data.tasks : data?.models
  const list = React.useMemo(() => current === 'parts'
    ? partRows(data.parts).map(item => ({ ...item, note: '', secondary: '' }))
    : (entries || []).map(item => ({
        key: item.key,
        ...(current === 'rooms' ? roomInfo(item as Room) : { label: item.key, note: '' }),
        value: byRuns ? item.runs : item.totalTokens,
        secondary: byRuns ? fmtUsageTokens(item.totalTokens) + ' Token' : exactCount(item.runs) + ' 次',
      })).sort((a, b) => b.value - a.value), [current, data, byRuns])
  return (
    <section className="ab-usage-list" aria-label={(row.label || row.key) + '用量明细'}>
      {options.length > 1 && <Seg value={current} options={options} tabs={{ label: '明细分组' }}
        onChange={select} />}
      <DetailRows key={current} list={list} total={total} byRuns={byRuns} />
      {current === 'parts' && <small>输入含缓存，按请求文本占比估算。缺少上下文的用量计入未细分输入。</small>}
      {current === 'rooms' && row.moduleId === 'purpose' && <small>包含私聊决策与消息生成，不代表实际发送次数。</small>}
      {row.open && <Btn small onClick={row.open}>打开插件配置</Btn>}
    </section>
  )
}

export function RoomPartList({ rooms, part }: { rooms: Room[]; part: ReturnType<typeof partRows>[number] }) {
  const list = React.useMemo(() => rooms.map(room => ({
    key: room.key, ...roomInfo(room), value: room.parts?.[part.key] || 0, secondary: '',
  })).filter(item => item.value > 0).sort((a, b) => b.value - a.value), [rooms, part.key])
  return (
    <section className="ab-usage-list" aria-label={part.label + '的会话分布'}>
      <DetailRows list={list} total={part.value} byRuns={false} />
    </section>
  )
}

type Detail = { key: string; label: string; value: number; note: string; secondary: string }

function DetailRows({ list, total, byRuns }: { list: Detail[]; total: number; byRuns: boolean }) {
  const [page, turn] = useState(0)
  const pages = Math.ceil(list.length / pageSize)
  const index = Math.max(0, Math.min(page, pages - 1))
  return (
    <>
      {list.length ? (
        <ol start={index * pageSize + 1}>
          {list.slice(index * pageSize, (index + 1) * pageSize).map(item => (
            <li key={item.key}>
              <div>{item.label}{item.note && <small>{item.note}</small>}</div>
              <div data-hint={exactCount(item.value) + (byRuns ? ' 次调用' : ' Token')}>
                <b><FlowNumber value={byRuns ? item.value : fmtUsageTokens(item.value)} /> {byRuns ? '次' : 'Token'}</b>
                <small>{item.secondary && item.secondary + ' · '}<FlowNumber value={share(item.value, total)} /></small>
              </div>
            </li>
          ))}
        </ol>
      ) : <small>这段时间没有记录分项用量。</small>}
      {pages > 1 && <div className="ab-usage-pages">
        <Btn small disabled={!index} onClick={() => turn(index - 1)}>上一页</Btn>
        <span>{index + 1} / {pages}</span>
        <Btn small disabled={index + 1 >= pages} onClick={() => turn(index + 1)}>下一页</Btn>
      </div>}
    </>
  )
}
