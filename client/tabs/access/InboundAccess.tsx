import { sandboxAdapterId } from '../../../src/core/bot/sandbox.ts'
import React from '../../core/ui/react.ts'
import { FieldControl } from '../../openaffectui/ui/FieldControl.tsx'
import { Button } from '../../openaffectui/ui/Button.tsx'
import {
  type InboundAccess,
  type InboundRule,
  listMembership,
  defaultInboundAccess,
} from '../../../src/chat/inbound/filter/global-access.ts'
import { chatSettingsKey, roomSettings } from '../../../src/chat/policy/room-settings.ts'
import { accountOwners } from '../../../src/core/config/owners.ts'
import { accountName, isAccountEnabled, platformLabel } from '../../core/ui/bot-account.ts'
import { get } from '../../core/api/api.ts'
import { useState, useEffect } from '../../core/ui/react.ts'
import { Btn, Card, Select, Switch } from '../../core/ui/ui.ts'
import { BindOwner } from '../bots/BotPairing.tsx'
import { useAdapters } from '../bots/use-adapters.ts'

type ListKey = 'groups' | 'privateUsers' | 'blockedUsers' | 'blockedGroups'
interface Account {
  platform: string
  id: string
  nickname?: string
  selfId?: string
  appId?: string
  instance?: string
  instanceId?: string
  status?: string
}
const lists: { key: ListKey; title: string; target: string }[] = [
  { key: 'groups', title: '群与频道白名单', target: '群或频道 ID' },
  { key: 'privateUsers', title: '私聊白名单', target: '私聊用户 ID' },
  { key: 'blockedGroups', title: '群与频道黑名单', target: '群或频道 ID' },
  { key: 'blockedUsers', title: '用户黑名单', target: '用户 ID' },
]

function privateAccessHint(cfg, bot: Account, id: string) {
  if (!cfg.enabled) return '机器人总开关已关闭。'
  if (bot.status !== 'online') return '机器人未上线，请先检查平台连接。'
  if (cfg.adapterRanges?.[bot.instanceId || bot.instance || bot.id]?.private === false)
    return '此实例关闭了私聊，请在机器人接入设置里开启。'
  if (!accountOwners(cfg, bot.platform, bot.id).some((o) => (o.role ?? 5) === 5))
    return '此账号还没有绑定主人，请先私聊绑定验证码。'
  const membership = listMembership(cfg.inboundAccess, bot, { type: 'private', userId: id, channelId: id })
  if (membership === 'blacklisted') return '命中用户黑名单，添加白名单也不会放行。'
  if (membership !== 'whitelisted') return '此私聊未放行。点击添加并保存后，只放行当前账号的这位用户。'
  const key = chatSettingsKey({ platform: bot.platform, type: 'private', id })
  if (roomSettings(cfg, key).chat?.triggers?.private === false) return '已允许收信，但聊天设置里关闭了私聊回复。'
  return cfg.debug ? '名单已放行。当前仅记录回复，不向平台发送。' : '此私聊已放行，无需重复添加。'
}

function RuleList({ rules, setRules, accounts, platform, target, names, users, botScopes, privateConfig }) {
  const label = (rule: InboundRule) => {
    const name = names[JSON.stringify([users, rule.platform, rule.botId || '', rule.id])]
    return name ? name + ' · ' + rule.id : rule.id
  }
  const account = (rule: InboundRule) => {
    const platform = rule.platform === '*' ? '所有平台' : platformLabel(rule.platform)
    const bot = botScopes.get(JSON.stringify([rule.platform, rule.botId]))
    if (!bot) return platform + ' · ' + (rule.botId || '所有账号')
    return [bot.name !== bot.selfId && bot.name, platform, bot.selfId].filter(Boolean).join(' · ')
  }
  const [accountKey, setAccountKey] = useState('')
  const available: Account[] = accounts.filter((a) => platform === '*' || a.platform === platform)
  const keyFor = (a: Account) => JSON.stringify([a.platform, a.id])
  const selected = available.find((a) => keyFor(a) === accountKey)
  const rulePlatform = selected?.platform ?? platform
  const botId = selected?.id ?? ''
  const [id, setId] = useState('')
  const value = id.trim()
  const duplicate = rules.some(
    (rule) => rule.platform === rulePlatform && (rule.botId || '') === botId && rule.id === value,
  )
  const add =
    value &&
    value.length <= 256 &&
    !/[\p{Cc}]/u.test(value) &&
    !duplicate &&
    (!accountKey || !!selected)
  return (
    <div className="ab-grid">
      <form
        className="ab-binding-form ab-inbound-form"
        onSubmit={(event) => {
          event.preventDefault()
          if (!add) return
          setRules([...rules, { platform: rulePlatform, ...(botId && { botId }), id: value }])
          setId('')
        }}
      >
        <label>
          机器人
          <Select
            ariaLabel="机器人"
            value={accountKey}
            options={[
              { value: '', label: '所有账号' },
              ...available.map((a) => ({
                value: keyFor(a),
                label: account({ platform: a.platform, botId: a.id, id: '' }),
              })),
            ]}
            onChange={setAccountKey}
          />
        </label>
        <label>
          {target}
          <FieldControl
            className="ab-input"
            value={id}
            maxLength={256}
            required
            onChange={(e) => setId(e.target.value)}
            data-empty={(id ?? '') === '' || undefined}
          />
        </label>
        <Button variant="plain" type="submit" className="ab-btn" disabled={!add}>
          添加
        </Button>
      </form>
      {privateConfig && (
        <div className="ab-small ab-muted" role="status">
          {selected && value
            ? '当前设置 · ' + privateAccessHint(privateConfig, selected, value)
            : '选择具体机器人，输入用户 ID 即可检查私聊范围和名单。检查不会发送消息。'}
        </div>
      )}
      {rules.map(
        (rule: InboundRule, i: number) =>
          (platform === '*' || rule.platform === platform) && (
            <div key={JSON.stringify(rule)} className="ab-list-row">
              <div className="ab-list-main">
                <b className="ab-full-name" title={label(rule)}>{label(rule)}</b>
                <small>
                  {[
                    account(rule),
                    ...(rule.enforced ? ['主人通过聊天设置，始终生效'] : []),
                    ...(rule.channels
                      ? [
                          rule.channels === '*'
                            ? '仅群聊'
                            : '仅群或频道 ' + rule.channels.join('、'),
                        ]
                      : []),
                  ].join(' · ')}
                </small>
              </div>
              <Btn small onClick={() => setRules(rules.filter((_, n) => n !== i))}>
                移除
              </Btn>
            </div>
          ),
      )}
    </div>
  )
}

function OwnerVerification({ account, toast, reloadAccounts }) {
  const { data, error, load } = useAdapters()
  const row = data?.connections.find(bot => bot.id === account.id &&
    bot.platform === account.platform && bot.instance === (account.instanceId || account.instance))
  const changed = account.selfId && row?.selfId && account.selfId !== row.selfId
  const bound = row && data.owners.some(o => o.platform === row.platform &&
    (o.botId === row.id || (!row.instanceScoped && !o.botId)) && (o.role ?? 5) === 5)
  useEffect(() => {
    if (bound) void reloadAccounts().catch(() => toast('绑定已完成，请刷新页面同步名单。', 'err'))
  }, [bound])
  if (error || !data || !row || changed || row.status !== 'online' || !row.selfId)
    return <p role="status">{error || (!data ? '正在核对机器人账号…' : changed
      ? '登录账号已变化，请刷新后重新确认。' : '请先让此机器人上线，再绑定主人。')}</p>
  return <BindOwner key={row.selfId} row={row} owners={data.owners} toast={toast} reload={load} inline />
}

export function InboundAccessPage({ st, draft, setDraft, blacklist, toast, reloadAccounts, dirty }) {
  const [pairing, setPairing] = useState('')
  const settings: InboundAccess = draft.inboundAccess || defaultInboundAccess
  const accounts: Account[] = (st.connections || []).filter(
    (row) =>
      isAccountEnabled(row) &&
      row.platform &&
      row.id &&
      (blacklist || row.instanceId !== sandboxAdapterId),
  )
  const [names, setNames] = useState({})
  const saved = JSON.stringify(st.config?.inboundAccess)
  const connections = JSON.stringify(
    (st.connections || []).map((bot) => [bot.platform, bot.id, bot.status]),
  )
  useEffect(() => {
    let active = true
    get('/permissions/access-names').then((result) => {
      if (active) setNames(result.names || {})
    })
    return () => {
      active = false
    }
  }, [saved, connections])
  const [scope, setPlatform] = useState('*')
  const platform = blacklist ? scope : '*'
  const declared = (st.modules || [])
    .filter((m) => m.kind === 'adapter')
    .flatMap((m) => m.platforms || [])
  const limits = settings.platformLimits || []
  const platforms = [
    ...new Set([
      'sandbox',
      ...declared,
      ...accounts.map((a) => a.platform),
      ...limits.map((r) => r.platform),
      ...lists.flatMap((list) => (settings[list.key] || []).map((r) => r.platform)),
    ]),
  ].filter((id) => id && id !== '*')
  const allBots = settings.allBots || []
  const botScopes = new Map<
    string,
    { platform: string; botId: string; name: string; selfId?: string; instanceId?: string }
  >()
  for (const row of allBots)
    botScopes.set(JSON.stringify([row.platform, row.botId]), { ...row, name: row.botId })
  for (const row of draft.owners || [])
    if (row.botId && !botScopes.has(JSON.stringify([row.platform, row.botId]))) {
      botScopes.set(JSON.stringify([row.platform, row.botId]), {
        platform: row.platform,
        botId: row.botId,
        name: row.botId,
      })
    }
  for (const row of st.connections || [])
    if (row.platform && row.id) {
      if (!isAccountEnabled(row) && !botScopes.has(JSON.stringify([row.platform, row.id]))) continue
      botScopes.set(JSON.stringify([row.platform, row.id]), {
        platform: row.platform,
        botId: row.id,
        name: accountName(row, st.connections, draft),
        selfId: row.appId || row.selfId,
        instanceId: row.instanceId,
      })
    }
  const displayedBots = [...botScopes.values()].filter(
    (row) =>
      (blacklist || row.instanceId !== sandboxAdapterId) &&
      (platform === '*' || row.platform === platform),
  )
  const local = limits.find((row) => row.platform === platform)
  const change = (patch: Partial<InboundAccess>) =>
    setDraft({ ...draft, inboundAccess: { ...settings, ...patch } })
  const enabled = (row: Partial<InboundAccess> = {}) =>
    blacklist ? !!row.blacklistEnabled : !!(row.limitGroups || row.limitPrivate)
  const inherited = platform !== '*' && enabled(settings)
  const setLimit = (on: boolean) => {
    const patch = blacklist ? { blacklistEnabled: on } : { limitGroups: on, limitPrivate: on }
    if (platform === '*') return change(patch)
    const rule = { limitGroups: false, limitPrivate: false, ...local, platform, ...patch }
    const others = limits.filter((row) => row.platform !== platform)
    change({
      platformLimits:
        rule.limitGroups || rule.limitPrivate || rule.blacklistEnabled ? [...others, rule] : others,
    })
  }
  const title = blacklist ? '平台黑名单' : '平台白名单'
  return (
    <div className="ab-grid">
      <Card
        title={title}
        desc={
          inherited
            ? '所有平台已启用此限制。'
            : blacklist
              ? '黑名单优先。主人通过聊天设置的封禁即时生效。群或频道被封禁时，5 级主人仍可使用内置「主人命令」。用户封禁仍然生效。'
              : '沙盒的所有会话均在白名单内。其他机器人点击「待绑定主人」完成验证后，按名单接收消息。'
        }
        right={
          blacklist && (
            <Switch
              title={'启用' + title}
              on={inherited || enabled(platform === '*' ? settings : local)}
              disabled={inherited}
              onChange={setLimit}
            />
          )
        }
      >
        {!blacklist && (
          <div className="ab-note warn">
            <strong>注意：一般情况下，你无需手动编辑这些频道和 ID，而是应该通过私聊的方式告知机器人哪些群和 ID 允许被加入，或使用指令的方式在对应要添加的群里触发主人命令。</strong>
          </div>
        )}
        {!blacklist && (
          <p className="ab-desc">
            不知道群号或 OpenID 时，5 级主人可在目标群里 @机器人
            发送「将此群添加至白名单」。请先启用内置「主人命令」，并按全局设置添加指令前缀。只有当前机器人会放行这个群。
          </p>
        )}
        {blacklist && (
          <label className="ab-flex">
            配置范围
            <Select
              ariaLabel="配置范围"
              value={platform}
              options={[
                { value: '*', label: '所有平台' },
                ...platforms.map((p) => ({ value: p, label: platformLabel(p) })),
              ]}
              onChange={setPlatform}
            />
          </label>
        )}
      </Card>
      {!blacklist && (
        <Card
          title="允许机器人的所有会话"
          desc="允许该机器人接收所有群、频道和私聊。启用的黑名单仍然优先。"
        >
          {displayedBots.length ? (
            displayedBots.map(({ platform: p, botId, name, selfId }) => {
              const matches = (row) => row.platform === p && row.botId === botId
              const bound = accountOwners(st.config ?? draft, p, botId).some((o) => (o.role ?? 5) === 5)
              const key = JSON.stringify([p, botId])
              const account = accounts.find(row => row.platform === p && row.id === botId)
              return (
                <div key={key}>
                  <div className="ab-list-row">
                    <div className="ab-list-main">
                      <b>{name}</b>
                      <small>{[platformLabel(p), selfId].filter(Boolean).join(' · ')}</small>
                    </div>
                    {!bound && <Btn small onClick={() => setPairing(pairing === key ? '' : key)}>
                      {pairing === key ? '收起验证' : '待绑定主人'}
                    </Btn>}
                    <Switch
                      title={'允许 ' + name + ' 的所有会话'}
                      on={allBots.some(matches)}
                      onChange={(on) =>
                        change({
                          allBots: on
                            ? [...allBots.filter((row) => !matches(row)), { platform: p, botId }]
                            : allBots.filter((row) => !matches(row)),
                        })
                      }
                    />
                  </div>
                  {!bound && pairing === key && (
                    dirty ? <p role="status">请先保存或放弃当前修改，避免覆盖新绑定的主人名单。</p>
                      : account ? <OwnerVerification account={account} toast={toast} reloadAccounts={reloadAccounts} />
                      : <p role="status">请先接入并启用此机器人。</p>
                  )}
                </div>
              )
            })
          ) : (
            <p className="ab-muted">此范围内还没有平台账号。打开分组详情，在右上角选择「添加插件」，再选择适配器。</p>
          )}
        </Card>
      )}
      {lists
        .filter((list) => blacklist === list.key.startsWith('blocked'))
        .map(({ key, title, target }) => (
          <Card
            key={key}
            title={title}
            desc={
              key === 'groups'
                ? '选择机器人后，可填写完整 ID 或前缀，例如 fix:*。单独填 * 可放行该范围内的所有群和频道。私聊单独配置。'
                : undefined
            }
          >
            <RuleList
              key={platform}
              privateConfig={key === 'privateUsers' ? draft : null}
              rules={settings[key] || []}
              setRules={(next) => change({ [key]: next })}
              accounts={accounts}
              names={names}
              users={key === 'privateUsers' || key === 'blockedUsers'}
              botScopes={botScopes}
              platform={platform}
              target={target}
            />
          </Card>
        ))}
    </div>
  )
}
