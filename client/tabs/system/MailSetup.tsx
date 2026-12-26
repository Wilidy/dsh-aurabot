import React, { useEffect, useRef, useState } from '../../core/ui/react.ts'
import { Btn, Card, Row, Select } from '../../core/ui/ui.ts'
import { FieldControl } from '../../openaffectui/ui/FieldControl.tsx'

const providers = [
  { value: 'qq', label: 'QQ 邮箱' },
  { value: 'gmail', label: 'Gmail' },
  { value: 'microsoft', label: 'Outlook / Microsoft 365' },
  { value: 'custom', label: '自定义 IMAP / SMTP（TLS）' },
]
const levels = ['只看摘要', '可读正文', '可起草与回复', '发信需面板确认', '允许自主发信']
  .map((name, i) => ({ value: i + 1, label: (i + 1) + ' · ' + name }))
const initial = { provider: 'qq', level: 1, email: '', password: '', clientId: '', clientSecret: '',
  imap: '', smtp: '', imapPort: '993', smtpPort: '465' }
const idOf = b => JSON.stringify([b.platform, b.id, b.selfId])

export function MailSetup({ accounts, running, call, children, toast }) {
  const [draft, setDraft] = useState(initial)
  const [selected, select] = useState('')
  const [pending, setPending] = useState(false)
  const [error, setError] = useState('')
  const [oauth, setOAuth] = useState(null)
  const generation = useRef(0)
  useEffect(() => {
    setOAuth(null)
    setPending(false)
    setError('')
    return () => { generation.current++ }
  }, [call, running])
  if (running && draft === initial) return children
  const bots = accounts.filter(b => b.platform && b.id && b.selfId && b.platform !== 'sandbox')
  const api = draft.provider === 'gmail' || draft.provider === 'microsoft'
  const ready = running && call && !pending && bots.some(b => idOf(b) === selected)
  function change(patch) {
    setDraft({ ...draft, ...patch })
    setError('')
    setOAuth(null)
  }
  async function submit() {
    if (!ready) return
    const seq = generation.current
    setPending(true)
    setError('')
    try {
      const result = await call('/bots')
      if (seq !== generation.current) return
      const bot = result.ok && result.bots?.find(b => idOf(b) === selected)
      if (!bot?.connected || !bot.key) return setError('请先连接所选机器人。')
      if (bot.bound) return setError('该机器人已绑定邮箱。清空草稿后可管理原绑定。')
      const { provider, level, email, password, clientId, clientSecret } = draft
      const base = { botKey: bot.key, provider, level }
      const reply = api
        ? oauth ? await call('/finish', { botKey: bot.key, flowId: oauth.id })
          : await call('/authorize', { ...base, clientId, clientSecret })
        : await call('/connect', { ...base, email, password,
            imap: { host: draft.imap, port: Number(draft.imapPort) },
            smtp: { host: draft.smtp, port: Number(draft.smtpPort) } })
      if (seq !== generation.current) return
      if (!reply?.ok) {
        setOAuth(null)
        return setError(reply?.message || '无法绑定该邮箱，请检查配置。')
      }
      if (api && !oauth) {
        if (!reply.flowId || !/^https:\/\//i.test(reply.url)) return setError('未收到有效的授权地址。')
        return setOAuth({ url: reply.url, id: reply.flowId })
      }
      setDraft(initial)
      setOAuth(null)
      toast('邮箱已绑定', 'ok')
    } catch {
      if (seq === generation.current) setError('无法连接邮箱插件，请检查运行状态。')
    } finally {
      if (seq === generation.current) setPending(false)
    }
  }
  const field = (key: keyof typeof initial, label: string, type = 'text') =>
    <Row label={label}>
      <FieldControl className="ab-input" aria-label={label} type={type} disabled={pending}
        autoComplete={type === 'password' ? 'new-password' : 'off'} value={draft[key]}
        onChange={e => change({ [key]: e.target.value })} />
    </Row>
  return <Card title="绑定邮箱" className="ab-schema-form"
    desc={running ? '请核对机器人与权限，再确认绑定。' : '可先填写，启用后再确认绑定。草稿仅保留在当前页面，离开后清除。'}>
    <Row label="机器人">
      <Select value={selected} disabled={pending || !bots.length} placeholder={bots.length ? '选择机器人' : '尚未接入机器人'}
        options={bots.map(b => ({ value: idOf(b), label: (b.nickname || b.platform) + ' · ' + b.selfId }))}
        onChange={value => { select(value); setOAuth(null); setError('') }} />
    </Row>
    <Row label="邮箱服务">
      <Select value={draft.provider} disabled={pending} options={providers}
        onChange={provider => change({ provider, password: '', clientSecret: '', clientId: '', imap: '', smtp: '', imapPort: '993', smtpPort: '465' })} />
    </Row>
    {api ? <>
      {field('clientId', '客户端 ID')}
      {draft.provider === 'gmail' && field('clientSecret', '客户端密钥', 'password')}
    </> : <>
      {draft.provider === 'custom' && <>
        {field('imap', 'IMAP 主机')}{field('imapPort', 'IMAP 端口', 'number')}
        {field('smtp', 'SMTP 主机')}{field('smtpPort', 'SMTP 端口', 'number')}
      </>}
      {field('email', '邮箱地址', 'email')}
      {field('password', '客户端授权码', 'password')}
    </>}
    <Row label="邮箱权限">
      <Select value={draft.level} options={levels} disabled={pending} onChange={level => change({ level })} />
    </Row>
    {error && <p role="alert" className="ab-note err">{error}</p>}
    <div className="ab-flex" style={{ justifyContent: 'flex-end', flexWrap: 'wrap' }}>
      {oauth && <a href={oauth.url} target="_blank" rel="noopener noreferrer">打开授权页 ↗</a>}
      <Btn disabled={pending || (draft === initial && !selected)}
        onClick={() => { setDraft(initial); select(''); setError(''); setOAuth(null) }}>清空草稿</Btn>
      <Btn kind="primary" disabled={!ready} onClick={submit}>
        {api ? oauth ? '完成授权' : '生成授权链接' : '验证并绑定'}
      </Btn>
    </div>
  </Card>
}
