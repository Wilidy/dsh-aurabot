import { sandboxAdapterId } from '../../../src/core/bot/sandbox.ts'
import { accountOwners } from '../../../src/core/config/owners.ts'
import React, { useState } from '../../core/ui/react.ts'
import { Btn } from '../../core/ui/ui.ts'
import { BindOwner } from './BotPairing.tsx'
import { useAdapters } from './use-adapters.ts'

export function OwnerVerification({ account, toast, reloadAccounts, inline = true }) {
  const { data, error, load } = useAdapters()
  const row = data?.connections.find(bot => bot.id === account.id &&
    bot.platform === account.platform && bot.instance === (account.instanceId || account.instance))
  const changed = account.selfId && row?.selfId && account.selfId !== row.selfId
  if (error || !data || !row || changed || row.status !== 'online' || !row.selfId)
    return <p role="status">{error || (!data ? '正在核对机器人账号…' : changed
      ? '登录账号已变化，请刷新后重新确认。' : '请先让此机器人上线，再绑定主人。')}</p>
  return <BindOwner
    key={row.selfId} row={row} owners={data.owners} toast={toast} reload={load} inline={inline}
    onBoundChange={bound => {
      if (bound) void reloadAccounts().catch(() => toast('绑定已完成，请刷新页面同步名单。', 'err'))
    }}
  />
}

export function needsOwner(account, cfg) {
  return account.status === 'online' && account.enabled !== false && Boolean(account.selfId) &&
    account.instanceId !== sandboxAdapterId &&
    !accountOwners(cfg, account.platform, account.id).some(owner => (owner.role ?? 5) === 5)
}

export function AdapterOwnerNotice({ account, dirty, toast, reloadAccounts }) {
  const [open, setOpen] = useState(false)
  return <>
    <p className="ab-note warn ab-flex">
      <span role="status">当前机器人尚未绑定主人。</span>
      <span className="ab-spacer" />
      <Btn small onClick={() => setOpen(value => !value)}>{open ? '收起验证' : '绑定主人'}</Btn>
    </p>
    {open && <div className="ab-card">
      {dirty ? <p role="status">请先保存或放弃当前修改，避免覆盖新绑定的主人名单。</p>
        : <OwnerVerification account={account} toast={toast} reloadAccounts={reloadAccounts} inline={false} />}
    </div>}
  </>
}
