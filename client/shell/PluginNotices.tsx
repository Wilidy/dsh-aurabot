import React from '../core/ui/react.ts'
import { Button } from '../openaffectui/ui/Button.tsx'
import { useState, useEffect, useCallback, Fragment } from '../core/ui/react.ts'
import { Disclosure } from '../core/ui/Disclosure.tsx'
import { get, post } from '../core/api/api.ts'
import { copy } from '../core/ui/format.ts'
import { Btn } from '../core/ui/ui.ts'
import { accountServicePreview, rendererGroups } from '../tabs/manage/renderers.ts'

export function capabilityGroups(contributions) {
  const groups = [
    { title: '工具', names: contributions?.tools, usage: '由 AI 调用' },
    { title: '服务', names: contributions?.services, usage: '可由插件通过 ctx 调用' },
    { title: '指令', names: contributions?.commands, usage: '点击可编辑别名、冷却与权限' },
    ...rendererGroups(contributions),
  ]
  return groups.filter(group => group.names?.length)
    .map(group => ({ ...group, names: [...new Set<string>(group.names)] }))
}

export function CapabilityNotice({ contributions, accountServices, onSelectCommand }) {
  const groups = capabilityGroups(contributions)
  const count = groups.reduce((sum, group) => sum + group.names.length, 0)
  if (!count) return null
  return (
    <section className="ab-note ab-capability-note" aria-label="插件服务">
      <Disclosure label={<strong>插件服务（{count}项）</strong>}>
        {() => groups.map(({ title, usage, names }) => {
          const short = accountServices && title === '服务' ? accountServicePreview(names) : undefined
          return (
            <div className="ab-capability-group" key={title}>
              <strong>{title}（{names.length}个）</strong>
              <span className="ab-muted">{usage}</span>
              <ul>
                {names.map((name, index) => (
                  <li key={name}>
                    {title === '指令' ? (
                      <Button variant="plain" type="button" className="ab-capability-cmd-btn"
                        title={'点击编辑 ' + name + ' 指令设置'} onClick={() => onSelectCommand(name)}>
                        <code>{name}</code>
                      </Button>
                    ) : <code title={short ? name : undefined}>{short?.[index] ?? name}</code>}
                  </li>
                ))}
              </ul>
            </div>
          )
        })}
      </Disclosure>
    </section>
  )
}

export function NotRainMeowUsageLink({
  statusKey,
  running,
  toast,
}: {
  statusKey: string
  running: boolean
  toast: any
}) {
  const [webuiUrl, setWebuiUrl] = useState('')
  const [webuiToken, setWebuiToken] = useState('')
  const [starting, setStarting] = useState(false)
  const [resetting, setResetting] = useState(false)
  const load = useCallback(async () => {
    const res = await get('/panel/qq-notrainmeow/status')
    if (res?.ok && res.status) {
      setWebuiUrl(String(res.status.webuiUrl || ''))
      setWebuiToken(String(res.status.webuiToken || ''))
    }
  }, [])
  useEffect(() => {
    if (!running) {
      setWebuiUrl('')
      setWebuiToken('')
      return
    }
    void load()
  }, [load, running, statusKey])
  const resetToken = async () => {
    setResetting(true)
    try {
      const res = await post('/panel/qq-notrainmeow/reset-token', {})
      if (!res?.ok) {
        toast(res?.message || '重置 WebUI token 失败', 'err')
        return
      }
      setWebuiUrl(String(res.webuiUrl || res.status?.webuiUrl || ''))
      setWebuiToken(String(res.webuiToken || res.status?.webuiToken || ''))
      toast('已重置 NotRainMeow WebUI 访问令牌', 'ok')
    } finally {
      setResetting(false)
    }
  }
  const startService = async () => {
    setStarting(true)
    try {
      const res = await post('/panel/qq-notrainmeow/init', {})
      if (!res?.ok) {
        toast(res?.message || '未能启动 NotRainMeow 服务', 'err')
        return
      }
      for (let i = 0; i < 15; i++) {
        const snap = await get('/panel/qq-notrainmeow/status')
        if (snap?.ok && snap.status?.webuiUrl) {
          setWebuiUrl(String(snap.status.webuiUrl))
          setWebuiToken(String(snap.status.webuiToken || ''))
          return
        }
        if (snap?.status?.phase === 'failed') {
          toast(snap.status.error || '启动 NotRainMeow 失败', 'err')
          return
        }
        await new Promise((r) => setTimeout(r, 800))
      }
      await load()
    } finally {
      setStarting(false)
    }
  }
  return (
    <div className="ab-flex" style={{ marginTop: 10, alignItems: 'center', flexWrap: 'wrap' }}>
      {!running ? (
        <small className="ab-muted">
          适配器已停用，后台 NotRainMeow
          服务已随生命周期结束；启用后将自动启动并在此显示携带访问令牌的 WebUI 地址。
        </small>
      ) : webuiUrl ? (
        <Fragment>
          <a
            className="ab-btn sm"
            href={webuiUrl}
            target="_blank"
            rel="noopener noreferrer"
            data-hint="自动携带当前访问令牌进入 NotRainMeow 管理台" aria-description="自动携带当前访问令牌进入 NotRainMeow 管理台"
          >
            打开 NotRainMeow WebUI ↗
          </a>
          {webuiToken ? (
            <Btn
              small
              kind="ghost"
              onClick={() => copy(webuiToken, toast, '已复制 NotRainMeow 访问令牌')}
            >
              复制访问令牌
            </Btn>
          ) : null}
          <Btn small kind="ghost" disabled={resetting} onClick={() => void resetToken()}>
            {resetting ? '重置中…' : '重置 WebUI token'}
          </Btn>
          <small className="ab-muted">
            <code>{webuiUrl}</code>
          </small>
        </Fragment>
      ) : (
        <Fragment>
          <Btn small disabled={starting} onClick={() => void startService()}>
            {starting ? '正在启动服务…' : '启动并获取 WebUI 链接'}
          </Btn>
          <small className="ab-muted">
            NotRainMeow 服务运行后会在此显示携带访问令牌的 WebUI 跳转地址。
          </small>
        </Fragment>
      )}
    </div>
  )
}
