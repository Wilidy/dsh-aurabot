import React from './react.ts'
export { platformHomepage } from './platform-links.ts'

export const STATUS_TEXT: Record<string, string> = {
  online: '在线',
  offline: '离线',
  connecting: '连接中',
  registered: '已注册',
  error: '连接出错',
  waiting: '等待连接',
  disabled: '已停用',
}
export const STATUS_DOT: Record<string, string> = {
  online: 'ok',
  connecting: 'warn',
  waiting: 'warn',
  error: 'err',
}

export function isAccountEnabled(row: {
  enabled?: boolean
  stage?: string
  adapterEnabled?: boolean
}) {
  return row.enabled !== false && row.stage !== 'disabled' && row.adapterEnabled !== false
}

export { adapterLabel } from './adapter-label.ts'

import { accountName, accountNumber, type BotIdentity } from './account-identity.ts'
export { accountName, accountNumber, platformLabel } from './account-identity.ts'

export function adapterAccountName(
  account: BotIdentity | undefined,
  configuredId: string | undefined,
  fallback: string,
) {
  const nickname = account?.nickname?.trim()
  const selfId = String(accountNumber(account) || configuredId || '').trim()
  if (nickname && selfId && nickname !== selfId) return nickname + '（' + selfId + '）'
  return nickname || selfId || fallback
}

export function adapterNavigation(
  protocol: string,
  account: BotIdentity | undefined,
  configuredId: string | undefined,
  fallback: string,
  accountOrder?: number,
) {
  const bot =
    account?.nickname?.trim() ||
    String(accountNumber(account)).trim() ||
    String(configuredId || '').trim() ||
    fallback
  return {
    sidebarLabel: protocol + ' · ' + bot + (accountOrder ? '（实例 ' + accountOrder + '）' : ''),
    compactAccount: bot === '未连接' ? protocol : (protocol === 'OneBot v11' ? 'OneBot' : protocol) + ' · ' + bot,
    accountOrder,
  }
}

export function AccountIdentity({ row, rows }) {
  const name = accountName(row, rows)
  return (
    <span className="ab-account-identity">
      <span className="ab-account-avatar" aria-hidden>
        {Array.from(String(name))[0]}
        {row.avatar && (
          <img
            key={row.avatar}
            src={row.avatar}
            alt=""
            referrerPolicy="no-referrer"
            onError={(e) => {
              e.currentTarget.hidden = true
            }}
          />
        )}
      </span>
      <span className="ab-account-name">
        <b>{name}</b>
        <small>
          {[row.platform, accountNumber(row) || row.instanceId].filter(Boolean).join(' · ')}
        </small>
      </span>
    </span>
  )
}

export function ownerChoices(targets, accounts) {
  return targets.flatMap((target) => {
    const bot = accounts.find(
      (row) =>
        isAccountEnabled(row) &&
        row.status === 'online' &&
        row.platform === target.platform &&
        row.id === target.botId &&
        row.selfId,
    )
    if (!bot) return []
    const value = JSON.stringify({ ...target, selfId: bot.selfId })
    const identity = [accountName(bot, accounts), bot.platform, accountNumber(bot)]
      .filter((value, index, values) => values.indexOf(value) === index)
      .join(' · ')
    return [
      {
        value,
        label: identity + ' → ' + target.id,
        optionLabel: accountName(bot, accounts),
        desc: bot.platform + ' · ' + accountNumber(bot) + ' → ' + target.id,
      },
    ]
  })
}
