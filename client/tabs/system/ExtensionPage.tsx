import { FlowNumber, VersionText } from '../../core/ui/CountText.tsx'
import { isLocalSandboxPage } from '../../core/ui/page-url.ts'
import { ThemeArtwork } from '../../core/ui/ThemeArtwork.tsx'
import { pluginInstanceValues } from './required-fields.ts'
import { VoiceInstance } from '../../../packages/modules/voice/web/Instance.tsx'
import { ScopedModel } from '../../../packages/modules/llm/web/Panel.tsx'
import { PersonaChoice } from '../../core/ui/PersonaChoice.tsx'
import { SubscriptionBoard, type SourceActions } from '../../../packages/modules/subscriptions/web/Panel.tsx'
import { FilterPreview } from './FilterPreview.tsx'
import { SchemaRows } from './SchemaRows.tsx'
import { offlineSetup } from './OfflineSetup.tsx'
import { MailSetup } from './MailSetup.tsx'
import { createFfmpegView } from '../../../packages/modules/ffmpeg/web/client.ts'
import { Asr } from '../../../packages/modules/voice/web/Recognition.tsx'
import { ConflictNotice } from '../../core/ui/reset-settings.ts'
import { PluginUsage } from './plugin-usage.ts'
import { Disclosure } from '../../core/ui/Disclosure.tsx'
import { Deck } from '../../core/ui/Deck.tsx'
import { PieBreakdown } from '../../core/ui/PieBreakdown.tsx'
import { StepProgress, ValueSwap } from '../../core/ui/Progress.tsx'
import { motionAllowed, playMotion } from '../../core/ui/interaction.ts'
import {
  Schema, schemaDefaults, schemaToField, schemaToSettings,
} from '../../../src/core/config/shape/schema.ts'
import { SatoriAccount } from '../overview/satori-account.ts'
import { SchemaField, fieldVisible } from './schema-field.ts'
import React, { useState, useEffect, useRef } from '../../core/ui/react.ts'
import { FieldControl } from '../../openaffectui/ui/FieldControl.tsx'
import { Button } from '../../openaffectui/ui/Button.tsx'
import { API, get, post } from '../../core/api/api.ts'
import { Affect, useAffect, usePanelStyle } from '../../openaffectui/panel.ts'
import { setPath } from '../../core/ui/format.ts'
import { PanelBoundary } from '../../core/nav.ts'
import {
  Btn, Card, Empty, Pending, Range, RetryNotice, Row, Seg, Select, Switch, h,
} from '../../core/ui/ui.ts'

export function ExtPanel({
  m,
  instance = '',
  settings,
  draftSettings,
  setSettings,
  toast,
  reload,
  go,
  accounts = [],
  savePayload,
}) {
  const [panel, setPanel] = useState(null)
  const running = Boolean(m.running)
  const [err, setErr] = useState('')
  const [attempt, setAttempt] = useState(0)
  const revision = JSON.stringify([m.id, instance, m.startedAt, running, m.routesAtRoot, m.panelRevision, m.version, attempt])
  const current = useRef(revision)
  React.useLayoutEffect(() => {
    current.current = revision
    return () => { current.current = '' }
  }, [revision])
  useEffect(() => {
    let alive = true
    const request = new AbortController()
    const timeout = setTimeout(() => request.abort(), 15000)
    setPanel(null)
    setErr('')
    fetch(API + '/modules/panel?id=' + encodeURIComponent(m.id) + '&t=' + Date.now(), {
      signal: request.signal,
      cache: 'no-store',
    })
      .then((r) => (r.ok ? r.text() : Promise.reject(new Error('读不到 panel.js'))))
      .then((src) => {
        if (!alive) return
        const base = instance ? '/ext/' + m.id + '/i/' + instance : m.routesAtRoot ? '' : '/ext/' + m.id
        const call = async (p, body) => {
          if (!alive || !running || current.current !== revision)
            return {
              ok: false,
              code: 'plugin-disabled',
              message: '启用插件后可使用此操作。',
            }
          return body === undefined ? get(base + p) : post(base + p, body)
        }
        const ui = {
          ...(m.id === 'ffmpeg' && { FfmpegPanel: createFfmpegView(call) }),
          usePanelStyle,
          Affect,
          useAffect,
          ThemeArtwork,
          PieBreakdown,
          StepProgress,
          ValueSwap,
          FlowNumber,
          VersionText,
          Pending,
          RetryNotice,
          Disclosure,
          Deck,
          motionAllowed,
          playMotion,
          Card,
          Btn,
          Switch,
          Row,
          Empty,
          Select,
          Seg,
          Range,
          Schema,
          schemaDefaults,
          schemaToField,
          schemaToSettings,
          SchemaField,
        }
        const entry = new Function('React', 'h', 'ui', 'call', src)(React, h, ui, call)
        const view = typeof entry === 'function' ? entry : entry?.default
        const setup = entry?.Setup ?? view?.Setup ?? (!running && offlineSetup(m.id, m.version))
        const Component = !running && setup ? setup : view
        if (typeof Component !== 'function') throw new Error('panel.js 未返回有效的面板组件')
        if (alive) setPanel({ Component, setup, call, revision })
      })
      .catch(e => {
        if (alive) setErr(request.signal.aborted ? '读取插件面板超时' : (e?.message || '无法加载插件面板'))
      })
      .finally(() => clearTimeout(timeout))
    return () => {
      alive = false
      clearTimeout(timeout)
      request.abort()
    }
  }, [revision])
  const active = panel?.revision === revision ? panel : null
  const Comp = active?.Component
  const legacyMail = m.id === 'accomplish07zrh-eng/mail' && m.version === '1.1.0' && !active?.setup
  const save = async (patch) => {
    const r = await post('/save', savePayload(patch))
    if (r.ok === false) throw Error(r.message || '保存失败')
    await reload()
    return r
  }
  const visibleAccounts = accounts.map(({ platform, id, selfId, nickname, nativeActions, protocol, stage }) =>
    ({ stage, platform, id, selfId, nickname, nativeActions, protocol }))
  const content = err ? <RetryNotice message={'面板加载失败：' + err} retry={() => setAttempt(n => n + 1)} />
    : !Comp ? <Pending label="正在读取插件面板" />
    : <Comp
          running={running}
          phase={running ? 'active' : 'setup'}
          accounts={visibleAccounts}
          settings={settings}
          draftSettings={draftSettings}
          setSettings={setSettings}
          save={save}
          toast={toast}
          reload={reload}
          go={go}
        />
  return (
    <PanelBoundary>
      <div className="ab-plugin-panel">
        {legacyMail && !err
          ? <MailSetup accounts={visibleAccounts} running={running} call={active?.call} toast={toast}>{content}</MailSetup>
          : content}
      </div>
    </PanelBoundary>
  )
}

function installedField(moduleId, field) {
  if (moduleId !== 'shangxueink/qzone' || field.role) return field
  const legacyRoles = {
    botId: 'qq-bot',
    windowStart: 'time',
    windowEnd: 'time',
  }
  return legacyRoles[field.key] ? { ...field, role: legacyRoles[field.key] } : field
}

function visibleSettings(m, values) {
  const managed = m.id === 'adapter-onebot' && values?.connectionMode === 'notrainmeow'
  return (m.settings || []).filter((field) =>
    !(managed && ['wsUrl', 'wsToken', 'httpEnabled', 'httpUrl', 'httpToken'].includes(field.key))
    && fieldVisible(!m.running && field.required ? { ...field, hidden: false } : field, values))
}

export function ExtPage({
  usage,
  header,
  st,
  canvas = undefined,
  openPlugin = undefined,
  boot = undefined,
  draft,
  setDraft,
  toast,
  reload,
  mod,
  embedded = false,
  instance = undefined,
  runtimeHint = '',
  go = undefined,
  setVoiceView = undefined,
}: {
  st: any
  boot?: any
  draft: any
  setDraft: any
  toast: any
  reload: any
  mod: any
  canvas?: SourceActions['canvas']
  openPlugin?: SourceActions['openPlugin']
  usage?: React.ReactNode
  header?: { title: string; actions: React.ReactNode }
  embedded?: boolean
  instance?: string
  runtimeHint?: string
  go?: any
  setVoiceView?: any
}) {
  const m = (st.modules || []).find((x) => x.id === mod)
  if (!m) return <Empty icon="🧩" text="这个模块没在跑了" />
  const filter = m.id === 'filter' && canvas?.tree?.instances.find(row => row.moduleId === m.id && row.instance === (instance || ''))
  const preview = (rule) => filter && <FilterPreview tree={canvas.tree} groupId={filter.groupId}
    instanceId={filter.id} cfg={draft} rule={rule} />
  const settings = {
    ...(m.defaults || {}),
    ...((st.config.ext || {})[m.id] || {}),
  }
  const draftSettings = {
    ...(m.defaults || {}),
    ...((draft.ext || {})[m.id] || {}),
  }
  const setSettings = (patch) =>
    setDraft((previous) => ({
      ...previous,
      ext: {
        ...previous.ext,
        [m.id]: { ...previous.ext?.[m.id], ...patch },
      },
    }))

  const instances = Array.isArray((draft.ext || {})[m.id]?.instances)
    ? draft.ext[m.id].instances
    : []
  const setInstances = (next) =>
    setDraft((previous) => ({
      ...previous,
      ext: {
        ...previous.ext,
        [m.id]: { ...(previous.ext || {})[m.id], instances: next },
      },
    }))
  if (m.builtin && (m.id === 'persona' || m.id === 'llm')) {
    const item = instance && instances.find(row => row.id === instance)
    if (instance && !item) return <Empty text="该实例已移除" />
    const values = item ? pluginInstanceValues(m, draft.ext?.[m.id], instance) : draftSettings
    const change = (patch) => item
      ? setInstances(instances.map(row => row === item ? { ...row, config: { ...row.config, ...patch } } : row))
      : setSettings(patch)
    if (m.id === 'llm') return <>{usage}<ScopedModel values={values} change={change} /></>
    return <>{usage}<Card title="分组人格" desc={<>在 <Button variant="plain" type="button" className="ab-btn sm" onClick={() => go('character')}>人格管理</Button> 中编辑人格卡和全局默认人格。</>}>
      <PersonaChoice cards={st.personas} value={values.personaId} onChange={personaId => change({ personaId })} />
    </Card></>
  }
  if (instance) {
    const item = instances.find((row) => row.id === instance)
    if (!item) return <Empty text="该实例已移除" />
    const savedInstances = Array.isArray((st.config.ext || {})[m.id]?.instances)
      ? st.config.ext[m.id].instances
      : []
    const savedItem = savedInstances.find((row) => row.id === instance)
    const savedValues = pluginInstanceValues(m, st.config.ext?.[m.id], instance)
    const values = pluginInstanceValues(m, draft.ext?.[m.id], instance)
    const patch = (changes) =>
      setInstances(instances.map((row) => (row.id === instance ? { ...row, ...changes } : row)))
    const runtime = m.instances?.find((row) => row.id === instance)
    return (
      <>
        <ConflictNotice mod={runtime} go={go} />
        {usage}
        <Card title="实例配置" className="ab-schema-form">
          {m.id === 'voice' && m.builtin && <VoiceInstance key={instance} instance={instance} config={item.config}
            onChange={config => patch({ config })} running={!!runtime?.running} runtimeHint={runtimeHint} toast={toast} />}
          <SchemaRows
            requiredLabel="启动时必填"
            sections={m.configSections}
            fields={visibleSettings({ ...m, running: runtime?.running }, values)}
            values={values}
            savedFlags={item.config}
            render={(s) => (
              <SchemaField
                moduleId={m.id}
                instanceId={instance}
                siblings={values}
                field={installedField(m.id, s)}
                accounts={st.connections}
                saved={item.config?.[s.key + 'Set']}
                value={s.type === 'password' ? item.config?.[s.key] : values[s.key]}
                savedValue={s.type === 'password' ? savedItem?.config?.[s.key] : savedValues[s.key]}
                onChange={(value) => patch({ config: { ...item.config, [s.key]: value } })}
              />
            )}
          />
          {preview(values.rule)}
          {m.panel && !m.builtin && <ExtPanel
            key={m.id + '@' + instance}
            m={{ ...m, running: runtime?.running, startedAt: runtime?.startedAt }}
            instance={instance}
            accounts={st.connections}
            settings={savedValues}
            draftSettings={values}
            setSettings={changes => patch({ config: { ...item.config, ...changes } })}
            savePayload={changes => ({ ext: { [m.id]: { instances: savedInstances.map(row =>
              row.id === instance ? { ...row, config: { ...row.config, ...changes } } : row) } } })}
            toast={toast} reload={reload} go={go}
          />}
          {m.id === 'adapter-satori' && (
            <SatoriAccount
              settings={{ ...values, token: item.config?.token }}
              instance={m.id + '@' + instance}
              change={(changes) => patch({ config: { ...item.config, ...changes } })}
            />
          )}
        </Card>
      </>
    )
  }
  const field = (s) => (
    <SchemaField
      moduleId={m.id}
      instanceId={instance}
      siblings={draftSettings}
      field={installedField(m.id, s)}
      accounts={st.connections}
      value={draftSettings[s.key]}
      savedValue={settings[s.key]}
      saved={settings[s.key + 'Set']}
      onChange={(value) => setSettings({ [s.key]: value })}
    />
  )
  const visible = visibleSettings(m, draftSettings)
  return (
    <div className="ab-grid">
      {m.running &&
        (boot?.pages || [])
          .filter((page) => page.moduleId === m.id && !isLocalSandboxPage(page))
          .map((page) => (
            <div className="ab-page-launch" key={page.path}>
              <Btn kind="primary" onClick={() => go('page:' + page.path)}>
                {'打开 ' + page.name}
              </Btn>
            </div>
          ))}
      {m.configUnavailable && !m.panel && (
        <p className="ab-note">无法读取静态配置。请更新插件，或请作者随安装包提供 aurabot.settings 或离线配置面板。</p>
      )}
      {!!m.errors?.length && <p className="ab-note err" role="alert">最近的报错：{m.errors[0].message}</p>}
      {embedded && m.usage ? <PluginUsage usage={m.usage} go={go} /> : usage}
      {visible.length > 0 ||
      (m.id !== 'subscriptions' && m.id !== 'gallery' && !m.panel && !m.usage && !m.configUnavailable) ? (
        <Card
          title={header?.title ?? (embedded ? m.name : visible.length ? '插件配置' : '插件说明')}
          className="ab-schema-form"
          desc={header && (m.description || m.usage)}
          right={header?.actions ?? (embedded && <code>{m.id}</code>)}
        >
          {header && !m.running && (
            <p className="ab-note" role="status">{m.configError || m.error || '插件未运行。配置可以先保存，启用后生效。'}</p>
          )}
          {!visible.length && !m.panel && !m.usage ? (
            <p className="ab-desc">此插件没有可调整的参数。</p>
          ) : null}
          <SchemaRows
            requiredLabel="启动时必填"
            sections={m.configSections}
            fields={visible}
            values={draftSettings}
            savedFlags={settings}
            render={field}
          />
          {preview(draftSettings.rule)}
          {m.id === 'gallery' && (
            <div className="ab-flex" style={{ justifyContent: 'flex-end' }}>
              <Btn
                small
                onClick={() => go('connect')}
              >
                前往工作区
              </Btn>
            </div>
          )}
          {m.id === 'adapter-satori' && (
            <SatoriAccount settings={draftSettings} instance={m.id} change={setSettings} />
          )}
        </Card>
      ) : null}
      {m.id === 'subscriptions' && m.running && (
        <SubscriptionBoard
          go={go}
          canvas={canvas}
          openPlugin={openPlugin}
          modules={st.modules}
        />
      )}
      {m.id === 'ffmpeg' && <Card title="可执行文件">
        <Row label="FFmpeg 路径" hint="留空时自动查找可执行文件">
          <FieldControl className="ab-input" id="ab-ffmpeg-path" value={draft.local.ffmpegPath || ''}
            onChange={event => setDraft(setPath(draft, 'local.ffmpegPath', event.target.value))} />
        </Row>
      </Card>}
      {m.id === 'asr' && <Asr draft={draft} setDraft={setDraft} toast={toast} />}
      {m.panel ? (
        <ExtPanel
          accounts={st.connections}
          key={m.id}
          m={m}
          savePayload={(patch) => ({ ext: { [m.id]: patch } })}
          settings={settings}
          draftSettings={draftSettings}
          setSettings={setSettings}
          toast={toast}
          reload={reload}
          go={go}
        />
      ) : null}
    </div>
  )
}
