import React, { useMemo, useState } from '../../core/ui/react.ts'
import { Btn, Select } from '../../core/ui/ui.ts'
import { FieldControl } from '../../openaffectui/ui/FieldControl.tsx'
import { botIdentity, channelIdentity, typeLabels } from '../../../src/core/config/canvas/scope.ts'
import type { ChannelSelection, BotSelection } from '../../../src/core/config/shape/targets.ts'
import { useOptions } from './TargetPicker.tsx'

export function parseTargetIds(value: string) {
  return [...new Set(value.split(/[\r\n,，;；]+/).map(v => v.trim()).filter(Boolean))]
}

type ListProps = {
  value: ChannelSelection[]
  onChange: (list: ChannelSelection[]) => void
  adapterId?: string
  exclude?: string[]
}

export function ChannelList({ value, onChange, adapterId, exclude = [] }: ListProps) {
  const [refresh, reload] = useState(0)
  const [chosen, choose] = useState(botIdentity(value[0]))
  const [query, search] = useState('')
  const [limit, more] = useState(50)
  const [paste, setPaste] = useState(false)
  const [ids, setIds] = useState('')
  const [kind, setKind] = useState('group' as ChannelSelection['type'])
  const [guild, setGuild] = useState('')
  const [error, warn] = useState('')
  const bots = useOptions('aurabot.bot', undefined, refresh)
  const available = bots.options.filter(row => !adapterId || row.value.adapterId === adapterId)
  const current = chosen || (available.length === 1 ? botIdentity(available[0].value) : '')
  const bot: BotSelection = available.find(row => botIdentity(row.value) === current)?.value
  const channels = useOptions(bot ? 'aurabot.channel' : '', bot, refresh, !refresh)
  const selected = useMemo(() => new Map(value.map(v => [channelIdentity(v), v])), [value])
  const matches = useMemo(() => {
    const q = query.trim().toLowerCase()
    const choices = new Map<string, { value: ChannelSelection; label: string; desc: string; aliases?: string[] }>()
    for (const row of channels.options) {
      const item = row.value as ChannelSelection
      const label = row.name || row.label
      choices.set(channelIdentity(item), { ...row, label, value: item })
    }
    // Never lose previous targets on refresh or when some platforms cannot enumerate channels.
    for (const [key, item] of selected) if (botIdentity(item) === current && !choices.has(key))
      choices.set(key, { value: item, label: item.channelId, desc: typeLabels[item.type] + ' · 未在列表中' })
    return [...choices].filter(([, row]) => !q ||
      [row.label, row.desc, row.value.channelId, row.value.guildId, ...(row.aliases || [])].join(' ').toLowerCase().includes(q))
  }, [channels.options, current, query, selected])
  function change(items: ChannelSelection[], remove = false) {
    const next = new Map<string, ChannelSelection>(selected)
    for (const item of items) {
      const key = channelIdentity(item)
      if (remove) next.delete(key)
      else if (!exclude.includes(key)) next.set(key, item)
    }
    if (next.size > 512) { warn('每个条件最多选择 512 个会话'); return false }
    warn('')
    if (!next.size && !bot && chosen) choose('')
    onChange([...next.values()])
    return true
  }
  const elsewhere = value.filter(item => botIdentity(item) !== current).length
  const privateCount = value.filter(item => item.type === 'private').length
  const message = error || bots.message || (!bots.loading && !bot && (current ? '原机器人已离线或已换号' :
    adapterId && '当前适配器没有在线机器人')) || channels.message
  return <div className="ab-scope-stack">
    <div className="ab-scope-line">
      {(!adapterId || available.length > 1 || (current && !bot)) && <Select ariaLabel="选择机器人" value={current} options={available.map(row => ({ ...row, value: botIdentity(row.value) }))}
        placeholder={bots.loading ? '正在读取…' : '选择机器人'} onChange={key => {
          if (adapterId && value.length && key !== current) return warn('请先取消原账号的选择，再更换机器人')
          choose(key); search(''); more(50); setIds(''); setGuild(''); warn('')
        }} />}
      <FieldControl type="search" className="ab-input" aria-label="搜索会话" value={query} placeholder="名称、类型或 ID"
        onChange={e => { search(e.target.value); more(50) }} />
      <Btn small onClick={() => reload(n => n + 1)}>刷新</Btn>
    </div>
    <div className="ab-scope-line ab-small">
      <span>已选 {value.length} 个会话{privateCount > 0 && '，含 ' + privateCount + ' 个私聊'}
        {elsewhere > 0 && <small>其他账号已选 {elsewhere} 个</small>}</span>
      <Btn small disabled={!matches.length || !bot} onClick={() => change(matches.map(([,r]) => r.value))}>全选结果</Btn>
      <Btn small disabled={!matches.some(([key]) => selected.has(key))} onClick={() => change(matches.map(([,r]) => r.value), true)}>取消选择</Btn>
      {elsewhere > 0 && <Btn small onClick={() => change(value, true)}>清空全部</Btn>}
      <Btn small disabled={!bot} onClick={() => setPaste(!paste)}>{paste ? '收起' : '粘贴 ID'}</Btn>
    </div>
    {paste && bot && <div className="ab-scope-stack">
      <div className="ab-scope-line">
        <Select ariaLabel="粘贴的会话类型" value={kind} onChange={setKind}
          options={Object.entries(typeLabels).map(([value,label]) => ({ value, label }))} />
        {kind === 'channel' && <FieldControl className="ab-input" placeholder="服务器 ID（可选）" value={guild}
          onChange={e => setGuild(e.target.value)} />}
      </div>
      <textarea rows={3} className="ab-input" aria-label="粘贴会话 ID" placeholder="每行一个 ID，保留前导零" value={ids}
        onChange={e => setIds(e.target.value)} />
      <Btn small disabled={!ids.trim()} onClick={() => {
        const list = parseTargetIds(ids).map(channelId => ({ ...bot, channelId, type: kind,
          ...(kind === 'channel' && guild.trim() && { guildId: guild.trim() }) }))
        if (!list.length || list.some(v => v.channelId.length > 512)) return warn('请检查会话 ID')
        if (list.some(v => exclude.includes(channelIdentity(v)))) return warn('其中有已分配的会话，请在原分组中调整')
        if (change(list)) { setIds(''); setPaste(false) }
      }}>加入选择</Btn>
    </div>}
    {message && <small className="ab-muted" role="status">{message}</small>}
    {(bot || value.length > 0) && <div className="ab-scope-list" aria-label="可选会话">
      {matches.slice(0, limit).map(([key,row]) => {
        const taken = exclude.includes(key)
        return <label key={key}>
          <input type="checkbox" disabled={taken} checked={selected.has(key)}
            onChange={e => change([row.value], !e.target.checked)} />
          <span>{row.label || row.value.channelId}<small>{taken ? '已分配 · ' : ''}{row.desc}</small></span>
        </label>
      })}
      {!matches.length && <small>{channels.loading ? '正在读取会话…' : '没有匹配的会话'}</small>}
      {matches.length > limit && <Btn small onClick={() => more(n => n + 50)}>继续显示（余 {matches.length - limit}）</Btn>}
    </div>}
  </div>
}
