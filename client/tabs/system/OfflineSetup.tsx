import React, { useState } from '../../core/ui/react.ts'
import { Btn, Card, Row, Select, Switch } from '../../core/ui/ui.ts'

function accountOptions(accounts) {
  return accounts.filter(a => a.platform !== 'sandbox').map(a => ({
    value: JSON.stringify([a.platform, a.id, a.selfId]),
    label: [a.nickname, a.platform + ' / ' + (a.selfId || a.id)].filter(Boolean).join(' · '),
  }))
}

function TownSetup({ accounts }) {
  const options = accountOptions(accounts)
  const [account, choose] = useState(options[0]?.value || '')
  const [token, setToken] = useState(false)
  return <Card title="绑定小镇角色" desc="每个机器人可独立绑定角色。启用后再输入接入材料，预览不会保存或发送数据。">
    <Row label="选择机器人">
      {options.length ? <Select value={account} options={options} onChange={choose} /> : '请先接入机器人'}
    </Row>
    <Row label="使用已有的长期角色令牌"><Switch on={token} onChange={setToken} /></Row>
    <Row label={token ? '角色令牌' : '接入材料'}>
      <input className="ab-input" disabled placeholder={token ? '长期角色令牌' : '接入材料 JSON 或一次性接入码'} />
    </Row>
    <Row label="镇服地址" hint={token ? '' : '完整接入材料包含地址时可留空。'}>
      <input className="ab-input" disabled placeholder="https://" />
    </Row>
    <Row label="绑定时进入公共房"><Switch disabled on={false} onChange={() => {}} /></Row>
    <Row label="在房间内保持在线"><Switch disabled on={false} onChange={() => {}} /></Row>
    <Btn disabled>绑定角色</Btn>
  </Card>
}

function VaultSetup({ accounts }) {
  const [scope, choose] = useState('personal')
  const [restore, setRestore] = useState(false)
  return <Card title="安全凭证库" desc="这里仅预览配置。启用后才能读取已有凭证库、创建或恢复，预览不接收密码。">
    <Row label="凭证库">
      <Select value={scope} onChange={choose} options={[{ label: '个人库', value: 'personal' }, ...accountOptions(accounts)]} />
    </Row>
    <Row label="从加密备份恢复"><Switch on={restore} onChange={setRestore} /></Row>
    {restore && <Row label="加密备份"><Btn disabled>选择备份文件</Btn></Row>}
    <Row label={restore ? '备份主密码' : '主密码'}>
      <input className="ab-input" disabled placeholder="启用后填写" />
    </Row>
    {!restore && <Row label="确认主密码"><input className="ab-input" disabled placeholder="创建时再次输入" /></Row>}
    <Btn disabled>{restore ? '恢复并解锁' : '创建并解锁'}</Btn>
  </Card>
}

export function offlineSetup(id: string, version: string) {
  if (id === 'accomplish07zrh-eng/town-fish' && version === '1.2.0') return TownSetup
  if (id === 'accomplish07zrh-eng/vault' && version === '1.0.0') return VaultSetup
}
