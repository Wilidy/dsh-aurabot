import React, { useEffect, useRef, useState } from '../../../../client/core/ui/react.ts'
import { get, post } from '../../../../client/core/api/api.ts'
import { Btn, Card } from '../../../../client/core/ui/ui.ts'
import { confirmAction } from '../../../../client/core/ui/dialog.ts'
import { BilibiliAccounts } from '../../../../client/tabs/bots/BilibiliAccounts.tsx'
import type { PlatformAccountStatus } from '../../../sdk/types/platform-accounts.js'
import css from './panel.css'

const path = '/platform-accounts'
const names = {
  unknown: '尚未确认',
  public: '可读公开内容',
  signedIn: '已登录',
  login: '需要登录',
  verify: '需要人工验证',
  restricted: '网络受限',
}
const notes = {
  unknown: '点击检查状态，或在首次浏览时自动检查。',
  public: '网页可访问，尚未确认登录身份。',
  signedIn: '本机的机器人与插件可共用此登录。',
  login: '请在运行 AuraBot 的电脑上登录。',
  verify: '请在宿主机浏览器中完成验证。',
  restricted: '站点限制了当前网络。请稍后检查，扫码无法解除网络限制。',
}

export function PlatformAccountsPanel({ go, toast }) {
  const [data, set] = useState(null)
  const [busy, lock] = useState('')
  const revision = useRef(0)
  useEffect(() => {
    let live = true
    const n = revision.current
    const refresh = async () => {
      const result = await get(path)
      if (!live || n !== revision.current) return
      if (result.ok) set(result)
      else toast(result.message || '账号服务不可用', 'err')
    }
    if (!busy) void refresh()
    const timer = !busy ? setInterval(refresh, 4000) : null
    return () => {
      live = false
      if (timer) clearInterval(timer)
    }
  }, [busy])
  async function act(site: string, action: string) {
    if (busy) return
    if (
      action === 'forget' &&
      !(await confirmAction(
        '清除本机的' + site + '专用登录资料？所有共用此账号的插件都需要重新登录。',
      ))
    )
      return
    revision.current++
    lock(site)
    try {
      const result = await post(path, { site, action })
      if (result.accounts) set(result)
      if (!result.ok) toast(result.message || '操作失败', 'err')
      else if (action === 'open') toast('请查看运行 AuraBot 的电脑上的浏览器窗口。', 'ok')
    } finally {
      lock('')
    }
  }
  return (
    <Card
      title="共享账号"
      desc="登录资料保存在当前 AuraBot 实例。B 站可添加多个 UID，其他平台各共用一个独立的浏览器资料目录。"
    >
      <style>{css}</style>
      <p className="pa-note">
        网页登录和验证在宿主机桌面完成，验证后可以最小化窗口。无桌面的服务器不建议开启网页浏览。
      </p>
      {data && !data.desktop && (
        <p role="status">未检测到图形桌面，网页浏览不可用。B 站扫码仍可用。</p>
      )}
      {data && !data.browser && (
        <p>
          需要浏览网页时请先{' '}
          <Btn small onClick={() => go('browser')}>
            启用浏览器
          </Btn>
        </p>
      )}
      <div className="pa-grid">
        <div className="pa-item pa-bili">
          <strong>哔哩哔哩</strong>
          <BilibiliAccounts />
        </div>
        {data?.accounts.map((row: PlatformAccountStatus) => {
          const { site, state, pending } = row
          const disabled = !!busy || !data.browser || !data.desktop || (row.busy && !pending)
          return (
            <section key={site} className="pa-item">
              <div className="pa-head">
                <strong>{site}</strong>
                <span data-state={state}>
                  {busy === site ? '处理中…' : pending ? '等待本机操作' : names[state]}
                </span>
              </div>
              <p>
                {pending ? '请在宿主机窗口操作，10 分钟内完成验证可继续原任务。' : notes[state]}
              </p>
              {(site === '抖音' || site === '红果短剧') && (
                <p className="pa-warning">需要人机验证，可能每隔几小时再次要求验证。</p>
              )}
              <div className="pa-actions">
                <Btn
                  small
                  kind="primary"
                  disabled={disabled || state === 'restricted'}
                  onClick={() => act(site, 'open')}
                >
                  {pending || (row.windowOpen && state === 'signedIn')
                    ? '查看本机窗口'
                    : '在本机登录'}
                </Btn>
                <Btn small disabled={disabled || !!pending} onClick={() => act(site, 'check')}>
                  检查状态
                </Btn>
                {row.windowOpen ? (
                  <Btn
                    small
                    disabled={!!busy || (row.busy && !pending)}
                    onClick={() => act(site, 'cancel')}
                  >
                    关闭窗口
                  </Btn>
                ) : (
                  <Btn small disabled={!!busy || row.busy} onClick={() => act(site, 'forget')}>
                    清除资料
                  </Btn>
                )}
              </div>
            </section>
          )
        })}
      </div>
    </Card>
  )
}
