import React, { useEffect, useState } from '../../core/ui/react.ts'
import { get, post } from '../../core/api/api.ts'
import { Btn, Card, Select } from '../../core/ui/ui.ts'
import { FieldControl } from '../../openaffectui/ui/FieldControl.tsx'
import { accountName, platformLabel } from '../../core/ui/bot-account.ts'
import { configurable, features, rankNames } from '../../../src/core/config/permissions.ts'
import styles from './policies.css'

export const policyPath = '/permissions/policy'
const option = ([value, label]) => ({ value, label })
const setItem = (list, item) => list.includes(item) ? list.filter(k => k !== item) : [...list, item]

export function AccessReport({ report }) {
  if (!report) return null
  return <div className="ab-policy-report">
    <strong>{report.role} · {report.rank} 级</strong>
    <p>{report.stages.map(stage => (stage.allowed ? '✓ ' : '× ') + stage.label).join('　›　')}</p>
    {!report.admitted && <p className="ab-note warn">会话未准入，以下功能权限暂不生效。</p>}
    {report.decisions.map(d => <div key={d.feature}>
      <span>{d.label}</span><b data-ok={d.allowed}>{d.allowed ? '允许' : '禁止'}</b>
      <small>{d.source}{d.expiresAt ? ' · 至 ' + new Date(d.expiresAt).toLocaleString() : ''}</small>
    </div>)}
    {report.policy && <p>{report.policy.mode === 'only' ? '仅开放' : '已排除'} {report.policy.commands.length} 条指令 · {report.policy.groups?.length || 0} 个分组</p>}
    <p className="ab-muted">{report.note}</p>
  </div>
}

function SubjectInput({ scope, channel, value, setValue }) {
  const [rows, setRows] = useState([])
  const [open, setOpen] = useState(false)
  const label = channel ? '频道' : '用户'
  useEffect(() => {
    if (!open) return
    let active = true
    const timer = window.setTimeout(async () => {
      const res = await get('/panel/identities?' + new URLSearchParams({ ...scope, table: channel ? 'channels' : 'users', q: value, limit: '30' }))
      if (active) setRows((res.rows || []).filter(r => r.kind !== 'private'))
    }, 150)
    return () => { active = false; window.clearTimeout(timer) }
  }, [channel, value, open, scope.platform, scope.botId])
  return <div className="ab-policy-subject">
    <FieldControl className="ab-input" aria-label={label + ' ID'} value={value} placeholder={label + '名称或 ID'}
      onFocus={() => setOpen(true)} onBlur={e => { if (!e.currentTarget.parentElement.contains(e.relatedTarget)) setOpen(false) }}
      onChange={e => { setValue(e.target.value); setOpen(true) }} />
    {open && !!rows.length && <div className="ab-policy-choices">
      {rows.map(row => <Btn small key={row.kind + row.id} onClick={() => { setValue(row.id); setOpen(false) }}>
        {row.alias || row.name || row.id}{(row.alias || row.name) && (row.alias || row.name) !== row.id ? ' · ' + row.id : ''}
      </Btn>)}
    </div>}
  </div>
}

export function FeatureEditor({ save, busy }) {
  const [keys, setKeys] = useState(['drawing'])
  const [minutes, setMinutes] = useState('60')
  const [custom, setCustom] = useState('30')
  const [action, setAction] = useState('allow')
  const duration = minutes === 'custom' ? Number(custom) : Number(minutes)
  return <div className="ab-grid">
    <div className="ab-policy-options">
      {configurable.map(k => <label key={k}><input type="checkbox" checked={keys.includes(k)} onChange={() => setKeys(setItem(keys,k))} />{features[k]}</label>)}
    </div>
    <div className="ab-flex">
      <Select ariaLabel="权限操作" value={action} options={[[ 'allow','允许'],['deny','禁止'],['inherit','恢复继承']].map(option)} onChange={setAction} />
      {action !== 'inherit' && <>
        <Select ariaLabel="有效期" value={minutes} options={[['15','15 分钟'],['60','1 小时'],['1440','1 天'],['10080','7 天'],['custom','自定义分钟'],['0','永久']].map(option)} onChange={setMinutes} />
        {minutes === 'custom' && <FieldControl type="number" aria-label="分钟" className="ab-input" min="1" max="525600" value={custom} onChange={e => setCustom(e.target.value)} />}
      </>}
      <Btn disabled={busy || !keys.length || (action !== 'inherit' && minutes === 'custom' && (!Number.isInteger(duration) || duration < 1 || duration > 525600))}
        onClick={() => save({ action, keys, minutes: action === 'inherit' ? 0 : duration })}>应用权限</Btn>
    </div>
  </div>
}

function CommandBatch({ tree, initial, save, busy }) {
  const [items, setItems] = useState([])
  const [mode, setMode] = useState(initial?.mode || 'except')
  const [groups, setGroups] = useState(initial?.groups || [])
  const [keys, setKeys] = useState(initial?.commands || [])
  const [q, setQ] = useState('')
  const [group, setGroup] = useState('')
  useEffect(() => { void get('/commands').then(r => setItems(r.list || [])) }, [])
  const folders = tree?.groups?.filter(g => g.parentId && !g.sharedRoot) || []
  const members = new Set([group])
  for (const id of members) for (const folder of tree?.groups || []) if (folder.parentId === id) members.add(folder.id)
  const plugins = new Set((tree?.instances || []).filter(r => members.has(r.groupId)).map(r => r.instance ? r.moduleId+'@'+r.instance : r.moduleId))
  const filtered = items.filter(r => (!group || plugins.has(r.instance || r.module)) &&
    [r.name,r.module,r.description].join(' ').toLowerCase().includes(q.trim().toLowerCase()))
  const names = filtered.map(r => r.name)
  return <div className="ab-grid">
    <p className="ab-muted">全选结果只保存当前指令。跟随分组会自动包含子分组和今后添加的指令，原有过滤器仍然生效。</p>
    <div className="ab-flex">
      <Select ariaLabel="指令范围" value={mode} onChange={setMode} options={[['except','禁止所选'],['only','仅允许所选']].map(option)} />
      <Select ariaLabel="插件分组" value={group} onChange={setGroup} options={[{value:'',label:'全部分组'},...folders.map(g=>({value:g.id,label:g.label}))]} />
      <FieldControl className="ab-input" placeholder="搜索指令或插件" value={q} onChange={e=>setQ(e.target.value)} />
    </div>
    <div className="ab-flex">
      {group && !groups.includes(group) && <Btn small onClick={()=>setGroups([...groups,group])}>跟随此分组</Btn>}
      <Btn small onClick={()=>setKeys([...new Set([...keys,...names])])}>全选结果 ({names.length})</Btn>
      <Btn small onClick={()=>setKeys(keys.filter(n=>!names.includes(n)))}>取消所选结果</Btn>
      <Btn small onClick={()=>{setKeys([]);setGroups([])}}>清空</Btn>
    </div>
    {!!groups.length && <div className="ab-flex">{groups.map(g=><Btn small key={g} onClick={()=>setGroups(setItem(groups,g))}>
      跟随 · {folders.find(f=>f.id===g)?.label || g} ×</Btn>)}</div>}
    <div className="ab-policy-options ab-policy-scroll">
      {filtered.map(r => <label key={r.name} title={r.description}><input type="checkbox" checked={keys.includes(r.name)} onChange={()=>setKeys(setItem(keys,r.name))} />{r.name} <small>{r.module}</small></label>)}
      {!filtered.length && <span className="ab-muted">没有匹配的指令</span>}
    </div>
    <div className="ab-flex">
      <Btn disabled={busy || (!keys.length && !groups.length)} onClick={()=>save({ action:'commands', mode, keys, groups })}>保存范围 ({keys.length} 条 · {groups.length} 组)</Btn>
      <Btn disabled={busy || !initial} onClick={()=>save({ action:'commands', mode:'inherit' })}>恢复全部继承</Btn>
    </div>
  </div>
}

function UserLevel({report,save,busy}) {
  const [rank, setRank] = useState(String(report.rank))
  if (report.rank === 5) return null
  return <details>
    <summary>修改用户等级</summary>
    <p>对本机器人的全部会话生效。4 级拥有与主人相同的完整操作权限，请仅授予完全信任的人。</p>
    <div className="ab-flex">
      <Select ariaLabel="新等级" value={rank} onChange={setRank}
        options={rankNames.slice(0,5).map((label,n)=>({value:String(n), label:n+' · '+label}))} />
      <Btn disabled={busy || +rank === report.rank} onClick={()=>save({action:'level',level:+rank})}>保存等级</Btn>
    </div>
  </details>
}

export function Policies({ st, person, toast, canvas, dirty }) {
  const accounts = (st.connections || []).filter(a => a.platform && a.id)
  const id = (a) => JSON.stringify([a.platform,a.id])
  const [selected, select] = useState(person ? JSON.stringify([person.platform,person.botId]) : '')
  const bot = accounts.find(a=>id(a)===selected) || (!selected && accounts[0])
  const [user, setUser] = useState(person?.id || '')
  const [room, setRoom] = useState('')
  const [resultFor, setResultFor] = useState(null)
  const [data, setData] = useState(null)
  const [busy, setBusy] = useState(false)
  const [now, setNow] = useState(Date.now)
  useEffect(() => {
    let active = true
    const update = () => { void get(policyPath).then(r => { if (active) setData(r) }) }
    update()
    window.addEventListener('focus', update)
    const timer = window.setInterval(() => { if (!document.hidden) setNow(Date.now()) }, 15000)
    return () => { active = false; window.clearInterval(timer); window.removeEventListener('focus', update) }
  }, [])
  const scope = { platform:bot?.platform, botId:bot?.id }
  const subject = { ...scope, userId:user.trim() || undefined, channelId:room.trim() || undefined }
  const subjectKey = JSON.stringify(subject)
  const report = resultFor?.key === subjectKey && resultFor?.data
  const setReport = data => setResultFor(data ? {key:subjectKey,data} : null)
  const valid = bot && (subject.userId || subject.channelId)
  const matches = r => r.platform === scope.platform && r.botId === scope.botId
  const policy = data?.policies?.find(r=>matches(r) && r.channelId===subject.channelId)
  const rules = data?.rules?.filter(r => matches(r) && (!r.expiresAt || r.expiresAt > now)) || []
  const apply = async (change, target = subject) => {
    if (busy) return
    setBusy(true)
    try {
      const result = await post(policyPath,{ ...target, ...change })
      if (!result.ok) return toast(result.message || '权限操作失败','err')
      if (result.rules) setData(result)
      setReport(target === subject ? result.report : null)
      if (result.message) toast(result.message,'ok')
    } finally { setBusy(false) }
  }
  const choose = r => { setRoom(r.channelId || ''); setUser(r.userId || ''); setReport(null) }
  useEffect(() => {
    if (!person || !bot || !subject.userId) return
    void apply({ action:'diagnose' })
  }, [person])
  useEffect(() => {
    if (!report || !report.decisions.some(d => d.expiresAt && d.expiresAt <= now)) return
    void apply({ action:'diagnose' })
  }, [now])
  if (data && !data.ok) return <Card title="授权与诊断">{data.message}</Card>
  return <div className="ab-grid">
    <style>{styles}</style>
    <Card title="授权与诊断" desc="只填用户适用于该账号下的所有会话，只填频道适用于该频道的普通成员。两者都填时仅针对该频道内的此人。">
      <div className="ab-grid">
        <Select ariaLabel="机器人" value={bot ? id(bot) : ''} options={accounts.map(a=>({ value:id(a), label:platformLabel(a.platform)+' · '+accountName(a,accounts,st.config)+' · '+a.id }))}
          onChange={v=>{ select(v); choose({}) }} />
        {!bot ? <p>请选择已配置的机器人。</p> : <div className="ab-policy-fields">
          <SubjectInput scope={scope} channel={false} value={user} setValue={v=>{setUser(v);setReport(null)}} />
          <SubjectInput scope={scope} channel value={room} setValue={v=>{setRoom(v);setReport(null)}} />
          <Btn disabled={!subject.userId || busy} onClick={()=>apply({action:'diagnose'})}>检查权限</Btn>
        </div>}
        {dirty && <p className="ab-note warn">诊断使用已保存的配置，请先保存当前更改。</p>}
        <AccessReport report={report} />
        {report && subject.userId && !subject.channelId && <UserLevel key={report.rank} report={report} save={apply} busy={busy || dirty} />}
        {valid && (!report || (report.rank > 0 && report.rank < 4)) && <details open={!!person}><summary>单独授权 · {subject.userId || '所有成员'} · {subject.channelId || '全部会话'}</summary>
          <p className="ab-muted">频道内用户规则优先，其次为用户、频道、等级。到期恢复继承。0 级使用矩阵，4 级及以上始终拥有完整权限。</p>
          <FeatureEditor save={apply} busy={busy || dirty || !data} />
        </details>}
        {subject.channelId && !subject.userId && <details><summary>批量设置频道指令</summary>
          <CommandBatch key={JSON.stringify([subject,policy])} tree={canvas?.tree} initial={policy} busy={busy || dirty || !data} save={apply} />
        </details>}
        <details>
          <summary>通过聊天管理</summary>
          <p>管理员或主人可以对机器人说“把这个群加到白名单”或“允许这个频道的 @某人 绘图 1 小时”。</p>
          <p className="ab-muted">启用主人命令后，也可以发送「权限 查询 用户ID」「权限 允许 用户ID 绘图 60」「权限 继承 用户ID 绘图」。使用本群代替用户 ID 可设置整个频道。省略时长表示长期有效。</p>
        </details>
      </div>
    </Card>
    {bot && <Card title="当前机器人的例外规则">
      {!rules.length && !data?.policies?.some(matches) && <span className="ab-muted">暂无例外，按分级矩阵和分组过滤器执行。</span>}
      {rules.map(r => <div className="ab-list-row" key={JSON.stringify(r)}>
        <div className="ab-list-main"><b>{r.effect==='allow'?'允许':'禁止'} · {features[r.feature]}</b>
          <small>{r.userId || '所有成员'} · {r.channelId || '全部会话'} · {r.expiresAt ? new Date(r.expiresAt).toLocaleString()+' 到期' : '永久'}</small></div>
        <Btn small onClick={()=>choose(r)}>查看</Btn>
        <Btn small disabled={busy || dirty} onClick={()=>apply({action:'inherit',keys:[r.feature]},r)}>撤销</Btn>
      </div>)}
      {data?.policies?.filter(matches).map(r=><div className="ab-list-row" key={r.channelId}>
        <div className="ab-list-main">{r.channelId} · {r.mode==='only'?'仅允许':'禁止'} {r.commands.length} 条指令 · {r.groups?.length || 0} 个分组</div>
        <Btn small onClick={()=>choose(r)}>编辑范围</Btn>
      </div>)}
    </Card>}
    {!!data?.recent?.length && <details><summary>最近权限变更</summary>
      {data.recent.map((r,i)=><p className="ab-muted" key={i}>{new Date(r.t).toLocaleString()} · {r.text}</p>)}
    </details>}
  </div>
}
