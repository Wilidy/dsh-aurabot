import { PasswordInput } from '../../../../client/core/ui/PasswordInput.tsx'
import React from '../../../../client/core/ui/react.ts'
import { FieldControl } from '../../../../client/openaffectui/ui/FieldControl.tsx'
import { getPath, setPath } from '../../../../client/core/ui/format.ts'
import { Btn, Card, Row, Select } from '../../../../client/core/ui/ui.ts'
import { ExtPage } from '../../../../client/tabs/system/modules.ts'
import { VoiceServiceFields } from './ServiceFields.tsx'

export { VoiceServiceFields } from './ServiceFields.tsx'

export const VOICE_SERVICES = {
  voxcpm: 'VoxCPM（内置默认）',
  'fish-free': 'Fish Audio',
  breeze: 'Breeze',
  edge: '微软在线语音',
  volcano: '豆包语音',
  minimax: 'MiniMax',
  cosyvoice: 'CosyVoice',
  gptsovits: 'GPT-SoVITS',
  http: '旧版 HTTP 接口',
}

export function VoiceKeyPool({ id, draft, setDraft }) {
  const path = 'voice.keyPools.' + id
  const pool = getPath(draft, path) || {},
    rows = pool.accounts || []
  let origin = ''
  if (id === 'http') {
    try {
      const u = new URL(draft.voice.http.urlTemplate)
      if (u.protocol === 'https:') origin = u.origin
    } catch {}
  }
  const update = (field, value) => setDraft(setPath(draft, path + '.' + field, value))
  const edit = (row, patch) =>
    update(
      'accounts',
      rows.map((a) => (a.id === row.id ? { ...a, ...patch } : a)),
    )
  return (
    <details className="ab-card ab-pool" open>
      <summary>{'多账号设置' + (rows.length ? ' · ' + rows.length + ' 个附加账号' : '')}</summary>
      <Row label="分配方式">
        <Select
          ariaLabel="分配方式"
          value={pool.strategy || 'balanced'}
          onChange={(v) => update('strategy', v)}
          options={[
            {
              value: 'balanced',
              label: '均衡使用（推荐）',
              desc: '优先空闲账号，同样空闲就轮流用',
            },
            {
              value: 'ordered',
              label: id === 'http' ? '按添加顺序' : '优先主账号',
              desc: id === 'http' ? '先用排在前面的账号' : '主账号不可用时，按添加顺序使用',
            },
          ]}
        />
      </Row>
      {rows.map((row, i) => (
        <Row
          key={row.id}
          label={'附加账号 ' + (i + 1)}
          hint={id === 'http' && row.origin !== origin ? '服务地址已更换，请重新填写密钥。' : ''}
        >
          <FieldControl
            className="ab-input"
            aria-label={'账号备注 ' + (i + 1)}
            placeholder="账号备注（可选）"
            value={row.name || ''}
            maxLength={80}
            onChange={(e) => edit(row, { name: e.target.value })}
          />
          <PasswordInput
            className="ab-input"
            aria-label={'附加密钥 ' + (i + 1)}
            source={{ kind: 'voice', provider: id, row: row.id }}
            saved={row.apiKeySet}
            value={row.apiKey}
            placeholder="粘贴 API Key"
            onValue={(apiKey) => edit(row, { apiKey, ...(id === 'http' && { origin }) })}
          />
          <Btn
            small
            onClick={() =>
              update(
                'accounts',
                rows.filter((a) => a.id !== row.id),
              )
            }
          >
            移除
          </Btn>
        </Row>
      ))}
      {id === 'http' && !origin ? (
        <span className="ab-muted">先填写 HTTPS 服务地址。</span>
      ) : (
        <Btn
          small
          onClick={() =>
            update('accounts', [
              ...rows,
              {
                id:
                  globalThis.crypto?.randomUUID?.() ||
                  'k-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2),
                name: '',
                apiKey: '',
                ...(id === 'http' && { origin }),
              },
            ])
          }
        >
          添加账号
        </Btn>
      )}
    </details>
  )
}

export function VoiceServices({
  selected,
  onSelect,
  extensions = [],
  st,
  draft,
  setDraft,
  toast,
  reload,
}) {
  const options = [
    ...Object.entries(VOICE_SERVICES).map(([value, label]) => ({
      value,
      label,
    })),
    ...extensions.map((m) => ({ value: 'ext:' + m.id, label: m.name || m.id })),
  ]
  const active = options.find((o) => o.value === selected) || options[0]
  const httpPool =
    active.value === 'http' && String(draft.voice.http?.headers || '').includes('{apiKey}')
  const poolId = httpPool
    ? 'http'
    : ['fish-free', 'minimax', 'volcano'].includes(active.value) ||
        (active.value === 'breeze' && draft.voice.breeze?.mode !== 'local')
      ? active.value
      : null
  return (
    <div className="ab-grid ab-voice-services">
      <div className="ab-flex">
        <b>配置服务</b>
        <Select
          ariaLabel="配置服务"
          options={options}
          value={active.value}
          onChange={onSelect}
          width={220}
        />
      </div>
      {active.value.startsWith('ext:') ? (
        <ExtPage
          key={active.value}
          mod={active.value.slice(4)}
          st={st}
          draft={draft}
          setDraft={setDraft}
          toast={toast}
          reload={reload}
          embedded
        />
      ) : (
        <Card key={active.value} className="ab-voice-service" title={active.label}>
          <VoiceServiceFields
            id={active.value}
            st={st}
            draft={draft}
            setDraft={setDraft}
            toast={toast}
            reload={reload}
          />
        </Card>
      )}
      {poolId ? (
        <VoiceKeyPool key={'pool:' + poolId} id={poolId} draft={draft} setDraft={setDraft} />
      ) : null}
    </div>
  )
}
