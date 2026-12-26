import { FlowNumber, VersionText } from '../../core/ui/CountText.tsx'
import { CATEGORY_LABEL, marketCategories } from './market-categories.ts'
import { isLocalSandboxPage } from '../../core/ui/page-url.ts'
import { ThemeArtwork } from '../../core/ui/ThemeArtwork.tsx'
import { pluginInstanceValues } from './required-fields.ts'
import { VoiceInstance } from '../../../packages/modules/voice/web/Instance.tsx'
import { ScopedModel } from '../../../packages/modules/llm/web/Panel.tsx'
import { PersonaChoice } from '../../core/ui/PersonaChoice.tsx'
import { SubscriptionBoard } from '../../../packages/modules/subscriptions/web/Panel.tsx'
import { VersionDialog } from '../../core/ui/VersionDialog.tsx'
import { PluginRequirements } from '../../core/ui/PluginRequirements.tsx'
import { SchemaRows } from './SchemaRows.tsx'
import { MailSetup } from './MailSetup.tsx'
import { PersonaMarket } from './PersonaMarket.tsx'
import { ScriptMarket } from './ScriptMarket.tsx'
import { MarketDate, MarketToolbar, MarketFilters } from './MarketToolbar.tsx'
import { PluginGrid } from './PluginGrid.tsx'
import { MarketUpdates } from './MarketUpdates.tsx'
import { MarketDescription } from './MarketDescription.tsx'
import { formatMarketUpdatedAt } from './market-time.ts'
import { createFfmpegView } from '../../../packages/modules/ffmpeg/web/client.ts'
import { Asr } from '../../../packages/modules/voice/web/Recognition.tsx'
import { ConflictNotice } from '../../core/ui/reset-settings.ts'
import { PluginUsage } from './plugin-usage.ts'
import { internalFeatures } from '../../core/nav.ts'
import { dependencyRows } from '../../core/ui/database-status.ts'
import { Disclosure } from '../../core/ui/Disclosure.tsx'
import { Deck } from '../../core/ui/Deck.tsx'
import { MarketProgress, MarketStatus, useMarketCatalog, useMarketProgress } from './MarketStatus.tsx'
import { PieBreakdown } from '../../core/ui/PieBreakdown.tsx'
import { StepProgress, ValueSwap } from '../../core/ui/Progress.tsx'
import { motionAllowed, playMotion } from '../../core/ui/interaction.ts'
import { confirmAction, confirmRemoval } from '../../core/ui/dialog.ts'
import {
  Schema,
  schemaDefaults,
  schemaToField,
  schemaToSettings,
} from '../../../src/core/config/shape/schema.ts'
import { SatoriAccount } from '../overview/satori-account.ts'
import { SchemaField, fieldVisible } from './schema-field.ts'
import React, { useState, useEffect, useRef, useMemo } from '../../core/ui/react.ts'
import { FieldControl } from '../../openaffectui/ui/FieldControl.tsx'
import { Button } from '../../openaffectui/ui/Button.tsx'
import { API, get, panelGet, post } from '../../core/api/api.ts'
import { Affect, useAffect, usePanelStyle } from '../../openaffectui/panel.ts'
import { copy, setPath } from '../../core/ui/format.ts'
import { pluginSettingsTab, PanelBoundary } from '../../core/nav.ts'
import { Btn, Card, Empty, Pending, Range, RetryNotice, Row, Seg, Select, Switch, cx, h } from '../../core/ui/ui.ts'

const MOD_STATE = (m) => {
  if (m.safeSkipped) return { cls: 'dim', text: '安全模式，没加载' }
  if (!m.enabled) return { cls: 'dim', text: '关着' }
  if (m.serviceState === 'inactive') return { cls: 'warn', text: '数据库服务未启用' }
  if (m.running && m.serviceState)
    return m.serviceState === 'ready'
      ? { cls: 'ok', text: '服务已就绪' }
      : {
          cls: m.serviceState === 'failed' ? 'err' : 'warn',
          text:
            m.serviceState === 'testing'
              ? '正在检测服务'
              : m.serviceState === 'failed'
                ? '服务测试失败'
                : '服务待验证',
        }
  if (m.running === 'user' && m.builtin) return { cls: 'mine', text: '用的是你的版本' }
  if (m.running === 'user') return { cls: 'mine', text: '在跑' }
  if (m.running === 'builtin' && m.fallback)
    return { cls: 'warn', text: '你的版本没加载成功，先用内置的' }
  if (m.running === 'builtin') return { cls: '', text: '在跑' }
  return { cls: 'err', text: m.error ? '没加载成功' : '没在跑' }
}

function ModuleRow({ m, st, draft, setModules, toast, reload, changePlugin, go }) {
  const s = MOD_STATE(m)
  const [open, setOpen] = useState(false)
  const [saving, setSaving] = useState(null)
  const setMod = async (patch) => {
    setSaving(patch.enabled === false ? '停用中…' : patch.enabled ? '启用中…' : '切换中…')
    try {
      const r = Object.hasOwn(patch, 'enabled')
        ? await changePlugin(m, patch.enabled)
        : await post('/save', { modules: { [m.id]: patch } })
      if (!r) return
      if (r.ok === false) throw new Error(r.message || '保存失败')
      if (r.modules) setModules(r.modules)
      await reload()
    } catch (error) {
      toast(error.message, 'err')
    } finally {
      setSaving(null)
    }
  }
  const act = async (path, body, okMsg) => {
    const r = await post(path, body)
    toast(r.message || okMsg, r.ok === false ? 'err' : 'ok')
    if (r.list) setModules(r.list)
    if (r.modules) setModules(r.modules)
    if (r.prompt && r.ok) copy(r.prompt, toast)
    reload()
    return r
  }
  const remove = async (path, action) => {
    const purge = await confirmRemoval(
      m.name,
      m.builtin ? '移除本地副本后会使用内置版本。' : '模块目录和本地改动将移到回收目录。',
    )
    if (purge === null) return
    await act(
      path,
      { id: m.id, purge },
      action === '卸载' ? '卸载好了' : m.builtin ? '副本删掉了，现在用内置的' : '删掉了',
    )
  }
  const capabilities = [
    { label: '服务', rows: m.services?.filter(name => name !== 'database-backend') },
    { label: '工具', rows: m.tools },
    { label: '指令', rows: m.commands },
    { label: 'XML 渲染器', rows: m.renderers?.components },
  ].filter(item => item.rows?.length)
  const errs = (m.error ? [{ label: '加载', message: m.error }] : []).concat(m.errors || [])
  return (
    <div className="ab-mod">
      <div className="main">
        <div className="nm">
          {m.name}
          <code>{m.id}</code>
          <span className={cx('ab-badge', s.cls)}>{s.text}</span>
          {m.localDevelopment && (
            <span className="ab-badge" title={m.userDir}>开发源码</span>
          )}
          {m.kind === 'adapter' ? (
            <span className="ab-badge" title="适配器插件：把某个平台接进框架">
              适配器
            </span>
          ) : null}
          {m.outdated ? (
            <span
              className="ab-badge warn"
              title={'你复制 / 替换时内置的是 ' + m.forkedFrom + '，现在是 ' + m.builtinVersion}
            >
              内置版本更新了
            </span>
          ) : null}
        </div>
        {m.description ? <div className="ds">{m.description}</div> : null}
        {capabilities.length > 0 && <Disclosure className="what"
          label={capabilities.map(({ label, rows }) => label + ' ' + rows.length).join(' · ')}
          children={() => capabilities.map(({ label, rows }) => (
            <div key={label}><b>{label}</b> {rows.join('、')}</div>
          ))} />}
        {errs.length ? (
          <div className="ab-note err" style={{ marginTop: 6 }}>
            <div style={{ cursor: 'pointer' }} onClick={() => setOpen(!open)}>
              {(open ? '▾ ' : '▸ ') +
                errs.length +
                ' 条报错：' +
                String(errs[0].message).split('\n')[0].slice(0, 120)}
            </div>
            {open ? (
              <div className="ab-code">
                {errs
                  .map(
                    (e: any) =>
                      (e.at ? new Date(e.at).toLocaleTimeString() + ' ' : '') +
                      (e.label || '') +
                      '：' +
                      e.message,
                  )
                  .join('\n\n')}
              </div>
            ) : null}
          </div>
        ) : null}
        <div className="acts">
          <Btn small onClick={() => go(pluginSettingsTab(m.id, m.kind, st))}>
            去设置
          </Btn>
          {m.databaseApi && <Btn small onClick={() => go('database')}>查看数据表</Btn>}
          {m.hasUser && (
            <details className="ab-module-actions">
              <summary>更多操作</summary>
              <div className="ab-flex">
                <Btn
                  small
                  onClick={() =>
                    post('/modules/open?id=' + encodeURIComponent(m.id)).then((r) =>
                      toast(r.message),
                    )
                  }
                >
                  打开文件夹
                </Btn>
                <Btn
                  small
                  onClick={() =>
                    get('/modules/prompt?id=' + encodeURIComponent(m.id)).then((r) =>
                      copy(r.prompt, toast, '复制好了，粘给 DSH，把【】里那句换成你想要的'),
                    )
                  }
                >
                  复制给 DSH 的话
                </Btn>
                {!m.safeSkipped ? (
                  <Btn small onClick={() => act('/modules/reload', { id: m.id }, '重新加载好了')}>
                    重新加载
                  </Btn>
                ) : null}
                {!(m.builtin && m.kind === 'adapter') && m.community ? (
                  <Btn
                    small
                    kind="danger"
                    onClick={() => remove('/modules/community/remove', '卸载')}
                    title="从市场卸载，源码和本地改动会归档到 modules/.trash"
                  >
                    卸载
                  </Btn>
                ) : null}
                {!(m.builtin && m.kind === 'adapter') && !m.community && !m.localDevelopment ? (
                  <Btn
                    small
                    kind="danger"
                    onClick={() => remove('/modules/remove', m.builtin ? '删除副本' : '删除')}
                    title={
                      m.builtin
                        ? '删掉你复制 / 改的版本，之后用回内置模块'
                        : '删掉 modules/' + m.id + ' 和它的缓存'
                    }
                  >
                    {m.builtin ? '删除副本' : '删除'}
                  </Btn>
                ) : null}
              </div>
            </details>
          )}
        </div>
      </div>
      <div className="side">
        {saving && (
          <span role="status" className="ab-muted ab-small">
            {saving}
          </span>
        )}
        {m.locked ? null : (
          <Switch
            disabled={Boolean(saving)}
            on={m.enabled}
            onChange={(v) => setMod({ enabled: v })}
            title={m.enabled ? '关掉这个模块' : '打开这个模块'}
          />
        )}
        {m.builtin && m.hasUser ? (
          <label
            className="ab-small ab-muted"
            style={{ display: 'flex', alignItems: 'center', gap: 6 }}
          >
            用内置的
            <Switch
              disabled={Boolean(saving)}
              on={m.useBuiltin}
              onChange={(v) => setMod({ useBuiltin: v })}
            />
          </label>
        ) : null}
      </div>
    </div>
  )
}

const DEVELOPMENT_GUIDE = 'https://aureth-labs.github.io/dsh-aurabot-qq-docs/llms.txt'

const CAP_LABEL = {
  network: '联网',
  filesystem: '读写本机文件',
  process: '启动其他程序',
  'dynamic-code': '动态执行代码',
  'plugin-config': '读写插件配置（含账号 Cookie）',
  'plugin-internals': '使用插件内部接口',
}

const capText = (m) => (m.capabilities || []).map((c) => CAP_LABEL[c] || c)

const marketTimeOf = (m, mode) => {
  const fields =
    mode === 'latest'
      ? [m.publishedAt, m.releasedAt, m.updatedAt]
      : [m.updatedAt, m.publishedAt, m.releasedAt]
  for (const value of fields) {
    const t = Date.parse(String(value || ''))
    if (Number.isFinite(t)) return t
  }
  return 0
}

const sortMarketModules = (list, mode) => {
  const arr = Array.isArray(list) ? list.slice() : []
  if (mode === 'hot') {
    return arr.sort(
      (a, b) =>
        (Number(b.downloads) || 0) - (Number(a.downloads) || 0) ||
        String(a.name || a.id).localeCompare(String(b.name || b.id), 'zh'),
    )
  }
  if (mode === 'latest' || mode === 'updated') {
    return arr
      .map((m, i) => ({ m, i, t: marketTimeOf(m, mode) }))
      .sort((a, b) => b.t - a.t || a.i - b.i)
      .map((x) => x.m)
  }
  return arr
}

function marketAuthor(m): string {
  for (const value of [m.author, m.owner]) {
    const login = typeof value === 'string' ? value.trim().replace(/^@/, '') : ''
    if (/^[a-z0-9](?:[a-z0-9-]{0,37}[a-z0-9])?$/i.test(login)) return login
  }
  return ''
}

function marketQuery(input: string) {
  const match = /(?:^|\s)author:@?([a-z0-9-]+)(?=\s|$)/i.exec(input)
  return {
    author: match?.[1] || '',
    keyword: (match ? input.replace(match[0], '') : input).trim(),
  }
}

function Market(props) {
  const [section, setSection] = useState('modules')
  const tabs = [
    { value: 'modules', label: '插件市场' },
    { value: 'scripts', label: '脚本市场' },
    { value: 'personas', label: '人格市场' },
  ]
  return (
    <div className="ab-grid ab-market">
      <div className="ab-page-tabs">
        <Seg sliding tabs={{ label: '市场切换', id: 'market' }} value={section} options={tabs} onChange={setSection} />
      </div>
      <div role="tabpanel" id={'market-panel-' + section} aria-labelledby={'market-tab-' + section}>
        {section === 'personas' ? (
          <PersonaMarket toast={props.toast} reload={props.reload} go={props.go} />
        ) : section === 'scripts' ? (
          <ScriptMarket st={props.st} toast={props.toast} reload={props.reload} go={props.go} />
        ) : (
          <PluginMarket {...props} />
        )}
      </div>
    </div>
  )
}

function PluginMarket({ st, toast, reload, go }) {
  const { data, loading, load, active: inMarket } = useMarketCatalog('/modules/community')
  const [updateList, setUpdateList] = useState(null)
  const [busy, setBusy] = useState('')
  const { progress: prog, stale } = useMarketProgress(!!busy, load)
  const [q, setQ] = useState('')
  const [author, setAuthor] = useState('')
  const search = useRef(null)
  const query = marketQuery(q)
  const activeAuthor = (query.author || author).toLowerCase()
  const selectAuthor = (login: string) => {
    setAuthor(login)
    setQ(query.keyword)
    search.current?.focus()
  }
  const [show, setShow] = useState('all')
  const [cat, setCat] = useState('')
  const searchMarket = (query: string) => {
    setAuthor('')
    setCat('')
    setShow('all')
    setQ(query)
    requestAnimationFrame(() => {
      search.current?.focus({ preventScroll: true })
      search.current?.scrollIntoView({ block: 'nearest' })
    })
  }
  const [sort, setSort] = useState('updated')
  const openSettings = (m, state = st) => {
    const module = state.modules?.find((item) => item.id === m.id)
    return go(pluginSettingsTab(m.id, module?.kind || m.kind, state))
  }
  const done = async (r, installed = null) => {
    toast(r.message, r.ok ? 'ok' : 'err')
    if (r.ok && installed) {
      for (let attempt = 0; attempt < 2; attempt++) {
        const state = await reload()
        if (!inMarket.current) return
        if (!state || state.ok === false) break
        if (!state.modules?.some((m) => m.id === installed.id)) continue
        if ((await openSettings(installed, state)) !== false) return
        break
      }
      await load()
      return
    }
    await load()
    reload()
  }
  const [choosing, choose] = useState(null)
  const install = async (m, version = '') => {
    if (m.installed && !version) {
      choose(m)
      return
    }
    const caps = capText(m).join('、') || '无'
    const why =
      '模块：' +
      m.id +
      '\n版本：' +
      m.version +
      '\n作者：' +
      (marketAuthor(m) || m.author || '未提供') +
      '\n能力：' +
      caps +
      '\n\n此插件未经人为审核，未经实践审核，确认安装吗？'
    if (
      !version &&
      !(await confirmAction((m.installed ? '更新' : '安装') + '「' + m.name + '」？\n\n' + why))
    )
      return
    if (
      m.replacesBuiltin &&
      !(await confirmAction('「' + m.name + '」会替换同名内置模块，确定吗？'))
    )
      return
    setBusy(m.id)
    try {
      const result = await post('/modules/community/install', {
        id: m.id,
        confirmReplace: Boolean(m.replacesBuiltin),
        ...(version && { version, from: m.installed }),
      })
      if (!result?.ok || result.startError) {
        choose(null)
        setUpdateList({
          items: [{ ...m, version: version || m.version }],
          single: { id: m.id, ok: result?.ok === true, message: result?.message, startError: result?.startError },
        })
        await Promise.all([load(), reload()])
        return
      }
      await done(result, m.installed ? null : m)
    } finally {
      setBusy('')
    }
  }
  const remove = async (m) => {
    const purge = await confirmRemoval(m.name, '模块目录和本地改动将移到回收目录。')
    if (purge === null) return
    setBusy(m.id)
    try {
      await done(await post('/modules/community/remove', { id: m.id, purge }))
    } finally {
      setBusy('')
    }
  }
  const source = useMemo(
    () => (data?.list || []).filter((m) => !m.builtin && m.category !== 'builtin'),
    [data?.list],
  )
  const updates = source.filter((m) => m.installed && m.update && !m.blocked && !m.foreign)
  const groups = useMemo(() => source.map(marketCategories), [source])
  const activeCategory = groups.some((group) => group.includes(cat)) ? cat : ''
  const terms = query.keyword.toLowerCase().split(/\s+/)
  const services = terms.filter(term => term.startsWith('service:')).map(term => term.slice(8))
  const word = terms.filter(term => !term.startsWith('service:')).join(' ')
  const list = useMemo(
    () =>
      source.filter(
        (m) =>
          services.every(name => m.provides?.some(id => !name || id.toLowerCase() === name)) &&
          (!activeAuthor || marketAuthor(m).toLowerCase() === activeAuthor) &&
          (!activeCategory || marketCategories(m).includes(activeCategory)) &&
          (!word ||
            [m.name, m.id, m.description, ...(m.tags || [])]
              .join(' ')
              .toLowerCase()
              .includes(word)),
      ),
    [source, activeAuthor, activeCategory, query.keyword],
  )
  const stats = (data && data.downloads) || {}
  const counts = {
    all: list.length,
    installed: list.filter((m) => m.installed).length,
    update: list.filter((m) => m.update).length,
  }
  const canHot = !stats.failed && source.some((m) => Number(m.downloads) > 0)
  const effectiveSort = sort === 'hot' && !canHot ? 'updated' : sort
  const timeMode = effectiveSort === 'latest' || effectiveSort === 'updated' ? effectiveSort : ''
  const filtered = list.filter(
    (m) =>
      show === 'all' || (show === 'installed' && m.installed) || (show === 'update' && m.update),
  )
  const shown = useMemo(
    () => sortMarketModules(filtered, effectiveSort),
    [list, show, effectiveSort],
  )
  const updatedAtLabel = formatMarketUpdatedAt(data?.generatedAt)
  const missingTimes = timeMode ? shown.filter((m) => !marketTimeOf(m, timeMode)).length : 0
  const repoUrl = m => {
    const source = String(m.source || '')
      .replace(/^https:\/\/raw\.githubusercontent\.com\/([\w.-]+\/[\w.-]+)\//i, 'https://github.com/$1/blob/')
      .replace(/^(https:\/\/github\.com\/[\w.-]+\/[\w.-]+)\/raw\//i, '$1/blob/')
    return /^https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/blob\/[^?#\s]+\/package\.json$/i.test(source) ? source : ''
  }
  const num = (n) =>
    Number(n) >= 10000
      ? (Number(n) / 10000).toFixed(1).replace(/\.0$/, '') + ' 万'
      : String(Number(n) || 0)
  const card = (m) => {
    const settings = m.installed ? () => openSettings(m) : null
    const showDependency = m.requirements?.some(row => row.missing) && m.blocked?.startsWith('要先装：')
    const note = [m.foreign ? '有同名的本地插件，不会覆盖' : '', showDependency ? '' : m.blocked]
      .filter(Boolean)
      .join(' · ')
    const url = repoUrl(m)
    const displayName = m.name || m.id
    const login = marketAuthor(m)
    const category = CATEGORY_LABEL[marketCategories(m)[0]]
    return (
      <div key={m.id} className="ab-card">
        <div className="ab-market-byline">
          <h3>{displayName}</h3>
          {m.update && (
            <span className="ab-badge" title={'已安装 v' + m.installed}>可更新</span>
          )}
          {login && (
            <Button variant="plain" type="button" className="ab-market-author" title={'@' + login}
              aria-label={'筛选作者 ' + login} onClick={() => selectAuthor(login)}>
              @{login}
            </Button>
          )}
        </div>
        {m.description ? <MarketDescription source={m.description} /> : null}
        <PluginRequirements rows={m.requirements} search={searchMarket} />
        {capText(m).length ? (
          <div className="ab-small ab-muted">
            {'会用到：' + capText(m).join('、')}
          </div>
        ) : null}
        {note ? (
          <div className="ab-note warn">
            {note}
          </div>
        ) : null}
        <div className="ab-market-details">
          {!!m.provides?.length && (
            <Select compact width="auto" value={null} ariaLabel={displayName + ' 提供的服务'}
              placeholder={'服务 ' + m.provides.length}
              options={m.provides.map(name => ({ value: name, label: name }))}
              onChange={name => searchMarket('service:' + name)} />
          )}
          {canHot && <span className="ab-market-meta" title="含更新">{'下载 ' + num(m.downloads) + ' 次'}</span>}
          {effectiveSort === 'latest' && marketTimeOf(m, 'latest')
            ? <span className="ab-market-meta">发布于 {new Date(marketTimeOf(m, 'latest')).toISOString().slice(0, 10)}</span>
            : <MarketDate value={m.updatedAt} />}
        </div>
        <div className="ab-market-footer">
          <span className="ab-market-meta">
            {m.version && (url ? <a href={url} target="_blank" rel="noreferrer" className="ab-market-source"
              title="在 GitHub 查看 package.json">{'v' + m.version}</a> : 'v' + m.version)}
            {category && (m.version ? ' · ' : '') + category}
          </span>
          <div className="ab-market-actions">
            {!m.installed && !m.foreign && (
              <Btn small kind="primary" disabled={Boolean(busy || m.blocked)} onClick={() => install(m)}>
                {busy === m.id ? '安装中' : '安装'}
              </Btn>
            )}
            {m.installed && !m.foreign && !m.modified && (
              <Btn small kind="primary" disabled={Boolean(busy)} onClick={() => install(m)}>版本</Btn>
            )}
            {settings && <Btn small onClick={settings}>配置</Btn>}
            {m.installed && (
              <Btn small kind="ghost" disabled={Boolean(busy)} onClick={() => remove(m)}>卸载</Btn>
            )}
          </div>
        </div>
      </div>
    )
  }
  return (
    <div className="ab-grid">
      {choosing && (
        <VersionDialog
          name={choosing.name}
          current={choosing.installed}
          plugin={choosing}
          capabilities={capText(choosing).join('、')}
          onDependency={searchMarket}
          onClose={() => choose(null)}
          onConfirm={(version) => install(choosing, version)}
        />
      )}
      {prog && <MarketProgress progress={prog} stale={stale} />}
      {updateList && (
        <MarketUpdates
          items={updateList.items}
          single={updateList.single}
          onLogs={() => go('logs')}
          onSettings={openSettings}
          progress={prog}
          onClose={() => setUpdateList(null)}
          onUpdated={() => Promise.all([load(), reload()])}
        />
      )}
      <MarketToolbar
        loading={loading}
        refresh={() => load(true)}
        search={
          <>
            {author && (
              <Button variant="plain"
                type="button"
                className="ab-market-author-filter"
                aria-label={'移除作者筛选 ' + author}
                onClick={() => selectAuthor('')}
              >
                <span>author:{author}</span>
                <span aria-hidden>×</span>
              </Button>
            )}
            <FieldControl
              elementRef={search}
              type="search"
              aria-label="搜索插件"
              title="可输入 author:用户名 或 service:服务名"
              placeholder={author ? '继续搜索插件' : '搜索插件'}
              value={q}
              onChange={(e) => {
                const value = e.target.value
                const next = marketQuery(value)
                if (next.author && /\s$/.test(value)) {
                  setAuthor(next.author)
                  setQ(next.keyword)
                } else setQ(value)
              }}
              onKeyDown={(e) => {
                if (e.nativeEvent.isComposing) return
                if (e.key === 'Backspace' && !q) setAuthor('')
                if (e.key === 'Enter') {
                  e.preventDefault()
                  if (query.author) selectAuthor(query.author)
                  if (services.length) { setCat(''); setShow('all') }
                }
              }}
            />
          </>
        }
        sort={
          <select aria-label="插件排序" value={effectiveSort} onChange={(e) => setSort(e.target.value)}>
            <option value="default">默认排序</option>
            {canHot && <option value="hot">按热度</option>}
            <option value="latest">最新发布</option>
            <option value="updated">最近更新</option>
          </select>
        }
        updates={updates.length}
        updateDisabled={Boolean(busy || prog)}
        onUpdate={() => setUpdateList({ items: updates })}
      />
      <div className="ab-market-options">
        <MarketFilters groups={groups} labels={CATEGORY_LABEL} value={activeCategory} onChange={setCat} />
        <select aria-label="安装状态" value={show} onChange={(e) => setShow(e.target.value)}>
          <option value="all">全部状态 ({counts.all})</option>
          <option value="installed">已安装 ({counts.installed})</option>
          <option value="update">可更新 ({counts.update})</option>
        </select>
      </div>
      {stats.failed && source.length ? (
        <div className="ab-small ab-muted" style={{ marginTop: 8 }}>
          这次没读到下载次数（GitHub 接口连不上或额度用完了），按热度排不了，可以改用「最新发布 /
          最近更新」。
        </div>
      ) : null}
      {missingTimes ? (
        <div className="ab-small ab-muted" style={{ marginTop: 8 }}>
          {'有 ' + missingTimes + ' 个模块没有发布时间/更新时间，按原顺序排在最后。'}
        </div>
      ) : null}
      {((data && data.revoked) || []).map((r) => (
        <div key={r.id} className="ab-note err" style={{ marginTop: 10 }}>
          {'「' + r.id + '」' + r.version + ' 已撤回：' + r.reason + '。建议关闭或卸载。'}
        </div>
      ))}
      <MarketStatus name="插件" result={data} loading={loading} retry={() => load(true)} />
      {data && data.ok !== false && !shown.length ? (
        <Empty icon="🐟" text={source.length ? '没有符合条件的模块' : '市场里还没有模块'} />
      ) : null}
      {shown.length > 0 && (
        <PluginGrid
          key={JSON.stringify([query.keyword, activeAuthor, activeCategory, show, effectiveSort])}
          items={shown}
          card={card}
        />
      )}
      <div className="ab-market-info">
        {updatedAtLabel && <span>此数据最后更新于 {updatedAtLabel}</span>}
        <a href={DEVELOPMENT_GUIDE} target="_blank" rel="noreferrer">
          插件开发指南（llms.txt）
        </a>
      </div>
    </div>
  )
}

function Modules({ st, draft, toast, reload, go, changePlugin }) {
  const [data, setData] = useState(null)
  const request = useRef(0)
  const load = async () => {
    const id = ++request.current
    const result = await panelGet('/modules', { timeout: 10000 })
    if (id === request.current) setData(result)
  }
  useEffect(() => {
    load()
    return () => { request.current++ }
  }, [])
  useEffect(() => {
    if (data && st.modules) setData((d) => ({ ...d, list: st.modules }))
  }, [JSON.stringify(st.modules)])
  const setModules = (list) => list && setData((d) => ({ ...d, list }))
  if (!data) return <Pending label="正在读取插件依赖" />
  if (data.ok === false) return <RetryNotice message={data.reason || data.message || '无法读取插件依赖'} retry={load} />
  const list = dependencyRows(data.list || []).filter((m) => !internalFeatures.has(m.id) && m.configured !== false)
  const builtin = list.filter((m) => m.builtin)
  const mine = list.filter((m) => !m.builtin && !m.community)
  const fromCommunity = list.filter((m) => m.community)
  const props = {
    st,
    go,
    draft,
    setModules,
    toast,
    changePlugin,
    reload: () => {
      reload()
      load()
    },
  }
  const copyGuide = async () => {
    let guide = ''
    try {
      const response = await fetch(DEVELOPMENT_GUIDE, {
        cache: 'no-cache',
        signal: AbortSignal.timeout(5000),
      })
      if (response.ok) {
        const text = (await response.text()).trim()
        if (text.startsWith('# AuraBot V2 ')) guide = text
      }
    } catch {}
    const message = guide
      ? '已复制插件目录和完整开发指南'
      : '文档站暂不可用，已复制插件目录和指南链接'
    await copy(guide ? data.prompt + '\n\n' + guide : data.prompt, toast, message)
  }
  return (
    <div className="ab-grid">
      <Card
        className="ab-wide-options"
        title="依赖管理"
        right={
          <Btn small onClick={() => go('market')}>
            逛模块市场
          </Btn>
        }
      >
        <div className="ab-module-directory">
          <code className="ab-small">{data.dir}</code>
          <Btn small onClick={() => post('/modules/open').then((r) => toast(r.message))}>
            打开文件夹
          </Btn>
          <a className="ab-btn sm" href={DEVELOPMENT_GUIDE} target="_blank" rel="noreferrer">
            开发指南 llms.txt
          </a>
          <Btn small onClick={copyGuide}>
            复制给大模型
          </Btn>
          <Btn
            small
            kind="ghost"
            onClick={async () => {
              const r = await post('/modules/reload', {})
              setModules(r.list)
              toast(r.message)
            }}
          >
            重新检查
          </Btn>
        </div>
      </Card>
      {fromCommunity.length ? (
        <Card title={'从市场装的（' + fromCommunity.length + '）'}>
          <div>
            {fromCommunity.map((m) => (
              <ModuleRow key={m.id} m={m} {...props} />
            ))}
          </div>
        </Card>
      ) : null}
      {mine.length ? (
        <Card title={'自己写的（' + mine.length + '）'}>
          <div>
            {mine.map((m) => (
              <ModuleRow key={m.id} m={m} {...props} />
            ))}
          </div>
        </Card>
      ) : null}
      <Card title={'内置模块（' + builtin.length + '）'} desc="可在配置页调整设置，启用后生效。">
        <div>
          {builtin.map((m) => (
            <ModuleRow key={m.id} m={m} {...props} />
          ))}
        </div>
      </Card>
    </div>
  )
}

function ExtPanel({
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
        const setup = entry?.Setup ?? view?.Setup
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
    && fieldVisible(field, values))
}

function ExtPage({
  usage,
  st,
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
  usage?: React.ReactNode
  embedded?: boolean
  instance?: string
  runtimeHint?: string
  go?: any
  setVoiceView?: any
}) {
  const m = (st.modules || []).find((x) => x.id === mod)
  if (!m) return <Empty icon="🧩" text="这个模块没在跑了" />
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
            fields={visibleSettings(m, values)}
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
        <p className="ab-note">此版本未附带静态表单，配置需要在启用后加载。可尝试更新插件。</p>
      )}
      {!!m.errors?.length && <p className="ab-note err" role="alert">最近的报错：{m.errors[0].message}</p>}
      {embedded && m.usage ? <PluginUsage usage={m.usage} /> : usage}
      {visible.length > 0 ||
      (m.id !== 'subscriptions' && m.id !== 'gallery' && !m.panel && !m.usage && !m.configUnavailable) ? (
        <Card
          title={embedded ? m.name : visible.length ? '插件配置' : '插件说明'}
          className="ab-schema-form"
          right={embedded && <code>{m.id}</code>}
        >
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
          toast={toast}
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

export {
  MOD_STATE,
  ModuleRow,
  CAP_LABEL,
  CATEGORY_LABEL,
  marketCategories,
  capText,
  marketTimeOf,
  sortMarketModules,
  Market,
  Modules,
  ExtPanel,
  ExtPage,
}
