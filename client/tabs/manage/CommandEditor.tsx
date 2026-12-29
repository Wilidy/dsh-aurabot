import React, { useEffect, useMemo, useState } from '../../core/ui/react.ts'
import { FieldControl } from '../../openaffectui/ui/FieldControl.tsx'
import { rankNames } from '../../../src/core/config/permissions.ts'
import { get } from '../../core/api/api.ts'
import { pluginSettingsTab } from '../../core/nav.ts'
import { Btn, Card, Empty, Pending, Row, cx } from '../../core/ui/ui.ts'
import { ResetValue } from '../../core/ui/Controls.tsx'
import { settingsEqual } from '../../core/ui/settings-equal.ts'
import { Schema, schemaToField } from '../../../src/core/config/shape/schema.ts'
import { SchemaField } from '../system/schema-field.ts'
import {
  defaultAuthoritiesFor,
  normalizeCommandOverride,
} from '../../../src/core/pipeline/overrides.ts'
import type { CommandOverrideConfig } from '../../../src/types/plugin/pipeline.ts'
import styles from './command-editor.css'

const AUTHORITY_CHECKBOX_SCHEMA = Schema.array(
  Schema.union(rankNames.slice(0, 4).map((name, rank) => Schema.const(rank).description(rank + ' 级 · ' + name))),
)
  .default([1, 2, 3])
  .role('checkbox')

const AUTHORITY_FIELD = schemaToField(AUTHORITY_CHECKBOX_SCHEMA, 'authorities')
const COOLDOWN_FIELD = schemaToField(
  Schema.number().min(0).max(86400).step(1).default(0).description('触发间隔（秒）'),
  'cooldownSec',
)

export function CommandEditor({
  name,
  st,
  draft,
  setDraft,
  go,
  returnTab,
  navTabs,
  toast,
}: {
  name: string
  st: any
  draft: any
  setDraft: (updater: any) => void
  go: (tab: string) => void
  returnTab?: string
  navTabs?: { id: string }[]
  toast: (msg: string, kind?: string) => void
}) {
  const [info, setInfo] = useState(null as any)
  const [loading, setLoading] = useState(true)
  const [newAlias, setNewAlias] = useState('')

  useEffect(() => {
    let live = true
    setLoading(true)
    get('/commands')
      .then((res) => {
        if (!live) return
        const list = Array.isArray(res?.list) ? res.list : []
        const found = list.find((item) => item.name === name) || null
        setInfo(found)
      })
      .catch(() => {
        if (live) setInfo(null)
      })
      .finally(() => {
        if (live) setLoading(false)
      })
    return () => {
      live = false
    }
  }, [name])

  const defaultAuth = useMemo(() => defaultAuthoritiesFor(info?.authority ?? 1), [info?.authority])

  if (loading) {
    return (
      <Card title={'指令管理 · ' + name}>
        <Pending label="正在加载指令配置" />
      </Card>
    )
  }

  if (!info) {
    return (
      <div className="ab-cmd-editor">
        <style>{styles}</style>
        <div className="ab-cmd-nav">
          <Btn small kind="ghost" onClick={() => go(returnTab || 'manage')}>
            ‹ 返回
          </Btn>
        </div>
        <Empty text={'未找到已注册的指令「' + name + '」，对应插件可能已停用。'} />
      </div>
    )
  }

  const savedOverride: CommandOverrideConfig = st?.config?.commands?.[info.name] || {}
  const currentOverride: CommandOverrideConfig = draft?.commands?.[info.name] || {}

  const customAliases: string[] = Array.isArray(currentOverride.aliases)
    ? currentOverride.aliases
    : []
  const savedAliases: string[] = Array.isArray(savedOverride.aliases) ? savedOverride.aliases : []

  const disabledNames: string[] = Array.isArray(currentOverride.disabledNames)
    ? currentOverride.disabledNames
    : []
  const savedDisabled: string[] = Array.isArray(savedOverride.disabledNames)
    ? savedOverride.disabledNames
    : []

  const cooldownSec: number = Number(currentOverride.cooldownSec) || 0
  const savedCooldown: number = Number(savedOverride.cooldownSec) || 0

  const authorities: number[] = Array.isArray(currentOverride.authorities)
    ? [...currentOverride.authorities]
    : defaultAuth
  const savedAuthorities: number[] = Array.isArray(savedOverride.authorities)
    ? [...savedOverride.authorities]
    : defaultAuth

  const updateOverride = (
    patch: Partial<{
      aliases: string[]
      disabledNames: string[]
      cooldownSec: number
      authorities: number[] | undefined
    }>,
  ) => {
    setDraft((previous: any) => {
      const prevMap = { ...(previous?.commands || {}) }
      const cur: CommandOverrideConfig = { ...(prevMap[info.name] || {}) }
      const nextRaw: Record<string, unknown> = {
        aliases: patch.aliases !== undefined ? patch.aliases : cur.aliases,
        disabledNames: patch.disabledNames !== undefined ? patch.disabledNames : cur.disabledNames,
        cooldownSec: patch.cooldownSec !== undefined ? patch.cooldownSec : cur.cooldownSec,
        authorities: patch.authorities !== undefined ? patch.authorities : cur.authorities,
      }
      if (Array.isArray(nextRaw.authorities)) {
        const sorted = [...new Set(nextRaw.authorities.map(Number))]
          .filter((n) => Number.isInteger(n) && n >= 0 && n <= 5)
          .sort((a, b) => a - b)
        if (settingsEqual(sorted, defaultAuth)) delete nextRaw.authorities
        else nextRaw.authorities = sorted
      }
      const normalized = normalizeCommandOverride(nextRaw)
      if (normalized) prevMap[info.name] = normalized
      else delete prevMap[info.name]
      return { ...previous, commands: prevMap }
    })
  }

  const ownerMod = (st.modules || []).find((m) => m.id === info.module)
  const target = ownerMod && pluginSettingsTab(ownerMod.id, ownerMod.kind, st)
  const pluginTarget = !target || !navTabs || target.startsWith('new-bot:') || navTabs.some(tab => tab.id === target)
    ? target
    : navTabs.find(tab => tab.id.startsWith('ext:' + ownerMod.id + '@'))?.id
  const declaredAliases: string[] = Array.isArray(info.declaredAliases) ? info.declaredAliases : []
  const allNames: Array<{ name: string; kind: 'primary' | 'declared' | 'custom' }> = [
    { name: info.name, kind: 'primary' },
    ...declaredAliases
      .filter((alias) => alias !== info.name)
      .map((alias) => ({ name: alias, kind: 'declared' as const })),
    ...customAliases
      .filter((alias) => alias !== info.name && !declaredAliases.includes(alias))
      .map((alias) => ({ name: alias, kind: 'custom' as const })),
  ]
  const disabledLower = new Set(disabledNames.map((item) => item.toLowerCase()))
  const isDisabled = (itemName: string) => disabledLower.has(itemName.toLowerCase())

  const toggleNameDisabled = (itemName: string) => {
    const lower = itemName.toLowerCase()
    const next = disabledNames.some((x) => x.toLowerCase() === lower)
      ? disabledNames.filter((x) => x.toLowerCase() !== lower)
      : [...disabledNames, itemName]
    updateOverride({ disabledNames: next })
  }

  const addAlias = () => {
    const cleaned = newAlias.trim().replace(/^[/／]+/, '')
    if (!cleaned) return
    if (/\s/.test(cleaned)) {
      toast('别名不能包含空格', 'err')
      return
    }
    if (allNames.some((entry) => entry.name.toLowerCase() === cleaned.toLowerCase())) {
      toast('该指令名或别名已存在', 'err')
      return
    }
    updateOverride({ aliases: [...customAliases, cleaned] })
    setNewAlias('')
  }

  const removeCustomAlias = (alias: string) => {
    updateOverride({
      aliases: customAliases.filter((item) => item !== alias),
      disabledNames: disabledNames.filter((item) => item.toLowerCase() !== alias.toLowerCase()),
    })
  }

  const aliasState = { aliases: customAliases, disabledNames }
  const savedAliasState = { aliases: savedAliases, disabledNames: savedDisabled }
  const aliasDirty = !settingsEqual(aliasState, savedAliasState)
  const aliasModified = customAliases.length > 0 || disabledNames.length > 0

  return (
    <div className="ab-cmd-editor">
      <style>{styles}</style>
      <div className="ab-cmd-nav">
        <Btn small kind="ghost" onClick={() => go(returnTab || 'manage')}>
          ‹ 返回
        </Btn>
        {pluginTarget && (
          <Btn small onClick={() => go(pluginTarget)}>
            {'前往插件：' + (ownerMod?.name || info.module)}
          </Btn>
        )}
      </div>
      <Card
        title={info.name}
        desc={
          info.description ||
          '配置该指令的别名、禁用名称、触发间隔与权限等级。修改后点击顶部「保存设置」即可持久化生效。'
        }
      >
        <div className="ab-cmd-meta">
          <span>{'所属插件：' + (ownerMod?.name || info.module || '核心')}</span>
          <span className="ab-badge dim">
            {'插件声明最低权限 ' + (info.authority ?? 1) + ' 级'}
          </span>
        </div>
        <div className="ab-cmd-section">
          <b>指令名称与别名</b>
          <span className="ab-muted ab-small">全部禁用后将无法触发</span>
          <ResetValue
            label="别名与禁用设置"
            value={aliasState}
            onEditJson={(next: any) => {
              if (!next || typeof next !== 'object') return
              updateOverride({
                aliases: Array.isArray(next.aliases) ? next.aliases : [],
                disabledNames: Array.isArray(next.disabledNames) ? next.disabledNames : [],
              })
            }}
            onUndo={() => updateOverride({ aliases: savedAliases, disabledNames: savedDisabled })}
            dirty={aliasDirty}
            onReset={() => updateOverride({ aliases: [], disabledNames: [] })}
            modified={aliasModified}
          >
            <span />
          </ResetValue>
        </div>
        <div className="ab-cmd-alias-list">
          {allNames.map((entry) => {
            const off = isDisabled(entry.name)
            return (
              <div key={entry.name} className={cx('ab-cmd-alias-item', off && 'disabled')}>
                <div className="ab-cmd-alias-name">
                  <code>{entry.name}</code>
                  <span className="ab-badge dim">
                    {entry.kind === 'primary'
                      ? '主指令'
                      : entry.kind === 'declared'
                        ? '插件自带'
                        : '自定义'}
                  </span>
                  {off && <span className="ab-badge err">已禁用</span>}
                </div>
                <div className="ab-flex">
                  <Btn small kind="ghost" onClick={() => toggleNameDisabled(entry.name)}>
                    {off ? '恢复启用' : '禁用'}
                  </Btn>
                  {entry.kind === 'custom' && (
                    <Btn small kind="danger" onClick={() => removeCustomAlias(entry.name)}>
                      删除
                    </Btn>
                  )}
                </div>
              </div>
            )
          })}
        </div>
        <div className="ab-cmd-alias-add">
          <FieldControl
            className="ab-input"
            placeholder="输入新别名（不含空格、无需前缀）"
            value={newAlias}
            onChange={(e) => setNewAlias(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault()
                addAlias()
              }
            }}
          />
          <Btn small onClick={addAlias}>
            添加别名
          </Btn>
        </div>
        <div className="ab-schema-form ab-cmd-controls">
          <Row label="触发间隔（秒）" hint="同一用户在当前会话中的触发冷却时间，0 表示不限制。">
            <SchemaField
              field={{ ...COOLDOWN_FIELD, label: '触发间隔（秒）' }}
              value={cooldownSec}
              savedValue={savedCooldown}
              onReset={() => updateOverride({ cooldownSec: 0 })}
              onChange={(next) =>
                updateOverride({
                  cooldownSec: Math.max(0, Math.min(86400, Math.round(Number(next) || 0))),
                })
              }
            />
          </Row>
          <Row label="允许触发的权限等级" hint="可设置 0～3 级。4 级管理员与主人始终可以使用已启用的指令，且不受触发间隔限制。">
            <SchemaField
              field={{ ...AUTHORITY_FIELD, label: '允许触发的权限等级', default: defaultAuth.filter(rank => rank < 4) }}
              value={authorities.filter(rank => rank < 4)}
              savedValue={savedAuthorities.filter(rank => rank < 4)}
              onReset={() => updateOverride({ authorities: defaultAuth })}
              onChange={(next) =>
                updateOverride({
                  authorities: [...(Array.isArray(next) ? next.map(Number) : []), 4, 5],
                })
              }
            />
          </Row>
        </div>
      </Card>
    </div>
  )
}
