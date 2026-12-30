import React from '../../core/ui/react.ts'
import { post } from '../../core/api/api.ts'
import { Btn, Select } from '../../core/ui/ui.ts'
import type { BotSelection, ChannelSelection } from '../../../src/core/config/shape/targets.ts'

type Target = BotSelection & Partial<ChannelSelection> & { pending?: boolean }
type Option = { value: Target; label: string; desc: string; name?: string; aliases?: string[] }

function identity(value?: Target, channel = false) {
  if (!value?.adapterId) return ''
  const key = [value.adapterId, value.platform, value.selfId]
  if (channel) key.push(value.type, value.channelId, value.guildId || '')
  return JSON.stringify(key)
}

const requests = new Map<string, Promise<any>>()
export function useOptions(source: string, bot: Target | undefined, refresh: number, cached = false) {
  const key = source && JSON.stringify([source, bot, refresh, cached])
  const [result, setResult] = React.useState(null)
  React.useEffect(() => {
    if (!key) return
    let alive = true
    let request = requests.get(key)
    if (!request) {
      request = post('/modules/schema-options', { source, draft: bot ? { bot, ...(cached && { cached: true }) } : {} })
        .catch(() => ({ ok: false, message: '读取列表失败，请重试' }))
        .finally(() => requests.delete(key))
      requests.set(key, request)
    }
    request.then(data => {
      if (alive) setResult({ key, data })
    })
    return () => { alive = false }
  }, [key])
  const data = key && result?.key === key ? result.data : undefined
  const options: Option[] = data?.ok && Array.isArray(data.options) ? data.options : []
  const message = data?.message || (data && !options.length
    ? bot ? '该机器人暂无可选频道' : '暂无在线机器人'
    : '')
  return { options, message, loading: !!key && !data }
}

export function TargetPicker({ kind, value, onChange }: {
  kind: 'bot' | 'channel'
  value: unknown
  onChange: (value: Target) => void
}) {
  const saved = value as Target
  const channel = kind === 'channel'
  const [refresh, setRefresh] = React.useState(0)
  const [change, setChange] = React.useState(null)
  const original = identity(saved, channel)
  const staged = change?.from === original ? change.to : undefined
  const selected = staged || (!saved?.pending && identity(saved)) || ''
  const bots = useOptions('aurabot.bot', undefined, refresh)
  const bot = bots.options.find(row => identity(row.value) === selected)?.value
  const channels = useOptions(channel && bot ? 'aurabot.channel' : '', bot, refresh, !refresh)
  const channelKey = staged || saved?.pending ? '' : original
  const unavailable = selected && !bot && !bots.loading
  const missing = channel && channelKey && bot && !channels.loading &&
    !channels.options.some(row => identity(row.value, true) === channelKey)
  const choices = (rows: Option[], full = false) =>
    rows.map(row => ({ ...row, value: identity(row.value, full) }))
  const message = [saved?.pending && '请重新确认复制的目标', bots.message,
    unavailable && '机器人已离线或已换号', channels.message, missing && '原频道不在当前列表中',
    staged && '选定频道后才会更换原目标'].filter(Boolean).join(' · ')
  return <div className="ab-target-picker">
    <Select ariaLabel="机器人" value={selected} options={choices(bots.options)}
      placeholder={bots.loading ? '读取中…' : unavailable && !staged ? saved.selfId : '选择机器人'}
      onChange={key => {
        const next = bots.options.find(row => identity(row.value) === key)
        if (!next) return
        if (!channel) onChange(next.value)
        else setChange(key === identity(saved) && !saved?.pending ? null : { from: original, to: key })
      }} />
    {channel && <Select ariaLabel="频道" value={channelKey} options={choices(channels.options, true)}
      placeholder={channels.loading ? '读取中…' : channelKey ? saved.channelId : '选择频道'}
      disabled={!bot || channels.loading}
      onChange={key => {
        const next = channels.options.find(row => identity(row.value, true) === key)
        if (!next) return
        setChange(null)
        onChange(next.value)
      }} />}
    <Btn small onClick={() => setRefresh(n => n + 1)}>刷新</Btn>
    {staged && <Btn small onClick={() => setChange(null)}>取消</Btn>}
    {message && <small role="status">{message}</small>}
  </div>
}
