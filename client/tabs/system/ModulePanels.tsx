import { PlatformAccountsPanel } from '../../../packages/modules/platform-accounts/web/Panel.tsx'
import { SubscriptionBoard } from '../../../packages/modules/subscriptions/web/Panel.tsx'
import { VersionDialog } from '../../core/ui/VersionDialog.tsx'
import { SchemaRows } from './SchemaRows.tsx'
import type { BotScopeOption } from './BotScopeBar.tsx'
import { PersonaMarket } from './PersonaMarket.tsx'
import { ScriptMarket } from './ScriptMarket.tsx'
import { MarketUpdates } from './MarketUpdates.tsx'
import { MarketDescription } from './MarketDescription.tsx'
import { formatMarketUpdatedAt } from './market-time.ts'
import { createFfmpegView } from '../../../packages/modules/ffmpeg/web/client.ts'
import { HttpRulesPanel } from '../../../packages/modules/http/web/client.ts'
import { Asr } from '../../../packages/modules/voice/web/Recognition.tsx'
import { ConflictNotice } from '../../core/ui/reset-settings.ts'
import { PluginUsage } from './plugin-usage.ts'
import { internalFeatures } from '../../core/nav.ts'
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
import { API, get, panelGet, post } from '../../core/api/api.ts'
import { copy } from '../../core/ui/format.ts'
import { pluginSettingsTab, PanelBoundary } from '../../core/nav.ts'
import { Btn, Card, Empty, Range, Row, Seg, Select, Switch, cx, h } from '../../core/ui/ui.ts'

const MOD_STATE = (m) => {
  if (m.safeSkipped) return { cls: 'dim', text: '安全模式，没加载' }
  if (!m.enabled) return { cls: 'dim', text: '关着' }
  if (m.running && m.serviceState)
    return m.serviceState === 'ready'
      ? { cls: 'ok', text: '最近一次调用成功' }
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
  const what = [
    m.tools.length ? '工具：' + m.tools.join('、') : '',
    m.commands.length ? '命令：' + m.commands.map((c) => '/' + c).join(' ') : '',
  ]
    .filter(Boolean)
    .join('　')
  const errs = (m.error ? [{ label: '加载', message: m.error }] : []).concat(m.errors || [])
  return (
    <div className="ab-mod">
      <div className="main">
        <div className="nm">
          {m.name}
          <code>{m.id}</code>
          <span className={cx('ab-badge', s.cls)}>{s.text}</span>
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
        {what ? <div className="what">{what}</div> : null}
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
                {!(m.builtin && m.kind === 'adapter') && !m.community ? (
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

const CATEGORY_LABEL = {
  adapter: '适配器',
  service: '服务',
  platform: '逛平台',
  social: '聊天互动',
  creative: '创作',
  desktop: '桌面',
  manage: '管理',
  tool: '工具',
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

function marketCategories(m) {
  const categories: string[] = []
  if (m.kind === 'adapter' || m.kind === 'service') categories.push(m.kind)
  if (m.category && !categories.includes(m.category)) categories.push(m.category)
  return categories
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
    <div className="ab-grid">
      <div className="ab-market-tabs" role="tablist" aria-label="市场切换">
        {tabs.map((tab) => {
          const active = section === tab.value
          return (
            <button
              key={tab.value}
              type="button"
              role="tab"
              id={'market-tab-' + tab.value}
              aria-selected={active}
              aria-controls={'market-panel-' + tab.value}
              className={cx('ab-market-tab', active && 'on')}
              onClick={() => setSection(tab.value)}
            >
              {tab.label}
            </button>
          )
        })}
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
  const [data, setData] = useState(null)
  const [updateList, setUpdateList] = useState(null)
  const [busy, setBusy] = useState('')
  const [prog, setProg] = useState(null)
  const [q, setQ] = useState('')
  const [author, setAuthor] = useState('')
  const search = useRef(null)
  const inMarket = useRef(false)
  const query = marketQuery(q)
  const activeAuthor = (query.author || author).toLowerCase()
  const selectAuthor = (login: string) => {
    setAuthor(login)
    setQ(query.keyword)
    search.current?.focus()
  }
  const [show, setShow] = useState('all')
  const [cat, setCat] = useState('')
  const [sort, setSort] = useState('hot')
  const [loading, setLoading] = useState(false)
  const requestId = useRef(0)
  const load = async (force?) => {
    const id = ++requestId.current
    setLoading(true)
    try {
      const result = await panelGet('/modules/community' + (force ? '?force=1' : ''), {
        timeout: 25000,
      })
      if (id === requestId.current) setData(result)
    } catch (error) {
      if (id === requestId.current)
        setData({
          ok: false,
          message: error instanceof Error ? error.message : '请检查网络连接',
        })
    } finally {
      if (id === requestId.current) setLoading(false)
    }
  }
  useEffect(() => {
    inMarket.current = true
    load()
    return () => {
      inMarket.current = false
    }
  }, [])

  useEffect(() => {
    let was = false
    const tick = () =>
      get('/modules/community/progress').then((r) => {
        const now = r.progress || null
        setProg(now)
        if (was && !now) load()
        was = Boolean(now)
      })
    const t = setInterval(tick, busy ? 300 : 1000)
    tick()
    return () => clearInterval(t)
  }, [busy])
  const percent =
    prog && prog.total ? Math.min(100, Math.round((prog.received / prog.total) * 100)) : 0
  const stageText = () => {
    if (prog.stage === 'index') return '读取模块列表…'
    if (prog.stage === 'install') return '解压安装…'
    if (prog.stage === 'start') return '启动模块…'
    return '下载中 ' + (prog.total ? percent + '%' : Math.round(prog.received / 1024) + ' KB')
  }
  const progText = (word) => (prog ? stageText() : word + '中…')
  const STAGE_BAR = { index: 10, install: 90, start: 95 }
  const progBar = prog ? (
    <div className="ab-card" style={{ marginBottom: 12 }}>
      <div className="ab-flex" style={{ justifyContent: 'space-between' }}>
        <b>{'正在安装「' + (prog.name || prog.id) + '」'}</b>
        <span className="ab-muted ab-small">{stageText()}</span>
      </div>
      <div
        style={{
          height: 6,
          borderRadius: 3,
          background: 'var(--ab-foam-2)',
          marginTop: 8,
          overflow: 'hidden',
        }}
      >
        <div
          style={{
            height: '100%',
            width: (STAGE_BAR[prog.stage] || Math.max(12, 10 + percent * 0.8)) + '%',
            background: 'var(--ab-sea)',
            transition: 'width 150ms',
          }}
        />
      </div>
    </div>
  ) : null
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
      await done(
        await post('/modules/community/install', {
          id: m.id,
          confirmReplace: Boolean(m.replacesBuiltin),
          ...(version && { version, from: m.installed }),
        }),
        m.installed ? null : m,
      )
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
  const cats = [...new Set<string>(source.flatMap(marketCategories))]
  const activeCategory = cats.includes(cat) ? cat : ''
  const word = query.keyword.toLowerCase()
  const list = useMemo(
    () =>
      source.filter(
        (m) =>
          (!activeAuthor || marketAuthor(m).toLowerCase() === activeAuthor) &&
          (!activeCategory || marketCategories(m).includes(activeCategory)) &&
          (!word ||
            [m.name, m.id, m.description, ...(m.tags || [])]
              .join(' ')
              .toLowerCase()
              .includes(word)),
      ),
    [source, activeAuthor, activeCategory, word],
  )
  const stats = (data && data.downloads) || {}
  const counts = {
    all: list.length,
    installed: list.filter((m) => m.installed).length,
    update: list.filter((m) => m.update).length,
  }
  const canHot = !stats.failed && source.some((m) => Number(m.downloads) > 0)
  const effectiveSort = sort === 'hot' && !canHot ? 'default' : sort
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
  const dateTextOf = (m) => {
    const t = marketTimeOf(m, timeMode || 'latest')
    return t ? new Date(t).toISOString().slice(0, 10) : ''
  }
  const repoUrl = (m) => (/^https?:\/\//i.test(String(m.source || '')) ? m.source : '')
  const num = (n) =>
    Number(n) >= 10000
      ? (Number(n) / 10000).toFixed(1).replace(/\.0$/, '') + ' 万'
      : String(Number(n) || 0)
  const chip = (id, label) => (
    <button
      key={id}
      type="button"
      className={cx('ab-chip', show === id && 'on')}
      onClick={() => setShow(id)}
    >
      <span>{label}</span>
      <span className="n">{counts[id]}</span>
    </button>
  )
  const card = (m) => {
    const settings = m.installed ? () => openSettings(m) : null
    const note = [m.foreign ? '有同名的自己写的文件夹，不会覆盖' : '', m.blocked]
      .filter(Boolean)
      .join(' · ')
    const url = repoUrl(m)
    const displayName = m.name || m.id
    const login = marketAuthor(m)
    const category = CATEGORY_LABEL[marketCategories(m)[0]]
    const title = url ? (
      <a
        href={url}
        target="_blank"
        rel="noreferrer"
        title="查看插件的 package.json"
        style={{ color: 'inherit', textDecoration: 'none' }}
      >
        {displayName}
      </a>
    ) : (
      displayName
    )
    return (
      <div key={m.id} className="ab-card" style={{ display: 'flex', flexDirection: 'column' }}>
        <h3>
          {title}
          {m.update && (
            <span className="ab-badge" title={'已安装 v' + m.installed}>
              可更新
            </span>
          )}
        </h3>
        <div className="ab-small ab-muted">
          {[m.version && 'v' + m.version, category].filter(Boolean).join(' · ')}
        </div>
        {canHot ? (
          <div className="ab-small ab-muted" style={{ marginTop: 2 }}>
            {'下载 ' + num(m.downloads) + ' 次' + ' · 含更新'}
          </div>
        ) : null}
        {timeMode && dateTextOf(m) ? (
          <div className="ab-small ab-muted" style={{ marginTop: 2 }}>
            {(timeMode === 'updated' ? '最近更新 ' : '发布于 ') + dateTextOf(m)}
          </div>
        ) : null}
        {m.description ? <MarketDescription source={m.description} /> : null}
        {capText(m).length ? (
          <div className="ab-small ab-muted" style={{ marginBottom: 10 }}>
            {'会用到：' + capText(m).join('、')}
          </div>
        ) : null}
        {note ? (
          <div className="ab-note warn" style={{ marginBottom: 10 }}>
            {note}
          </div>
        ) : null}
        <div className="ab-flex ab-market-footer">
          {!m.installed && !m.foreign ? (
            <Btn
              small
              kind="primary"
              disabled={Boolean(busy || (!m.installed && m.blocked))}
              onClick={() => install(m)}
            >
              {busy === m.id ? progText('安装') : '安装'}
            </Btn>
          ) : null}
          {m.installed && !m.foreign ? (
            <Btn small kind="primary" disabled={Boolean(busy)} onClick={() => install(m)}>
              {busy === m.id ? progText('更新') : m.update ? '更新' : '版本'}
            </Btn>
          ) : null}
          {m.installed ? (
            <Btn small kind="ghost" disabled={Boolean(busy)} onClick={() => remove(m)}>
              卸载
            </Btn>
          ) : null}
          {settings ? (
            <Btn small onClick={settings}>
              配置
            </Btn>
          ) : null}
          {login ? (
            <button
              type="button"
              className="ab-market-author"
              aria-label={'筛选作者 ' + login}
              onClick={() => selectAuthor(login)}
            >
              <span className="ab-market-author-tip" aria-hidden>
                {login}
              </span>
              <span className="ab-market-avatar" aria-hidden>
                {login[0].toUpperCase()}
                <img
                  key={login}
                  src={'https://avatars.githubusercontent.com/' + login + '?s=64'}
                  alt=""
                  loading="lazy"
                  referrerPolicy="no-referrer"
                  onError={(event) => {
                    event.currentTarget.hidden = true
                  }}
                />
              </span>
            </button>
          ) : null}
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
          onClose={() => choose(null)}
          onConfirm={(version) => install(choosing, version)}
        />
      )}
      {progBar}
      {updateList && (
        <MarketUpdates
          items={updateList}
          progress={prog}
          onClose={() => setUpdateList(null)}
          onUpdated={() => Promise.all([load(), reload()])}
        />
      )}
      <Card
        title="搜索与筛选"
        desc={updatedAtLabel ? `此数据最后更新于 ${updatedAtLabel}` : undefined}
        right={
          <div className="ab-flex">
            <Btn small kind="ghost" disabled={loading} onClick={() => load(true)}>
              {loading ? '刷新中…' : '刷新'}
            </Btn>
            <Btn
              small
              kind="primary"
              disabled={Boolean(loading || busy || prog || !updates.length)}
              onClick={() => setUpdateList(updates)}
            >
              {updates.length ? '一键更新（' + updates.length + '）' : '一键更新'}
            </Btn>
          </div>
        }
      >
        <div className="ab-flex">
          <div className="ab-market-search">
            {author && (
              <button
                type="button"
                className="ab-market-author-filter"
                aria-label={'移除作者筛选 ' + author}
                onClick={() => selectAuthor('')}
              >
                <span>author:{author}</span>
                <span aria-hidden>×</span>
              </button>
            )}
            <input
              ref={search}
              type="search"
              aria-label="搜索插件"
              placeholder={author ? '继续搜索插件' : '搜索插件或输入 author:用户名'}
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
                if (e.key === 'Enter' && query.author) selectAuthor(query.author)
              }}
            />
          </div>
          {chip('all', '全部')}
          {chip('installed', '已安装')}
          {chip('update', '可更新')}
          {canHot ? (
            <button
              type="button"
              className={cx('ab-chip', effectiveSort === 'hot' && 'on')}
              onClick={() => setSort((v) => (v === 'hot' ? 'default' : 'hot'))}
              title="按模块安装包在 GitHub 上的下载次数排序"
            >
              按热度
            </button>
          ) : null}
          <button
            type="button"
            className={cx('ab-chip', effectiveSort === 'latest' && 'on')}
            onClick={() => setSort((v) => (v === 'latest' ? 'default' : 'latest'))}
            title="按模块当前版本的发布时间排序（索引 publishedAt，缺失时用 GitHub Release 时间）"
          >
            最新发布
          </button>
          <button
            type="button"
            className={cx('ab-chip', effectiveSort === 'updated' && 'on')}
            onClick={() => setSort((v) => (v === 'updated' ? 'default' : 'updated'))}
            title="按模块最近更新时间排序（索引 updatedAt，缺失时用发布时间）"
          >
            最近更新
          </button>
        </div>
        {cats.length ? (
          <div className="ab-flex" style={{ marginTop: 10 }}>
            {['', ...cats].map((c) => (
              <button
                key={c || 'any'}
                type="button"
                className={cx('ab-chip', activeCategory === c && 'on')}
                onClick={() => setCat(c)}
              >
                {c ? CATEGORY_LABEL[c] || c : '全部分类'}
              </button>
            ))}
          </div>
        ) : null}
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
      </Card>
      {!data ? <Empty icon="⏳" text="加载中…" /> : null}
      {data?.ok === false ? (
        <div className="ab-note warn">
          {'市场打不开：' + data.message}{' '}
          <Btn small disabled={loading} onClick={() => load(true)}>
            重试
          </Btn>
        </div>
      ) : null}
      {data && data.ok !== false && !shown.length ? (
        <Empty icon="🐟" text={source.length ? '没有符合条件的模块' : '市场里还没有模块'} />
      ) : null}
      {shown.length ? <div className="ab-grid ab-market-grid">{shown.map(card)}</div> : null}
      <a href={DEVELOPMENT_GUIDE} target="_blank" rel="noreferrer">
        插件开发指南（llms.txt）
      </a>
    </div>
  )
}

function Modules({ st, draft, toast, reload, go, changePlugin }) {
  const [data, setData] = useState(null)
  const load = () => get('/modules').then(setData)
  useEffect(() => {
    load()
  }, [])
  useEffect(() => {
    if (data && st.modules) setData((d) => ({ ...d, list: st.modules }))
  }, [JSON.stringify(st.modules)])
  const setModules = (list) => list && setData((d) => ({ ...d, list }))
  if (!data) return <Empty icon="⏳" text="加载中…" />
  const list = (data.list || []).filter((m) => !internalFeatures.has(m.id))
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
        title="已安装"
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
        <Row
          label="安全模式"
          hint="打开后你写的模块一个都不加载，内置的全部恢复。出了问题先开它，看是不是你的模块引起的。"
        >
          <Switch
            on={st.config.safeMode}
            onChange={async (v) => {
              const r = await post('/save', { safeMode: v })
              toast(v ? '安全模式开了：只跑内置模块' : '安全模式关了', 'ok')
              setModules(r.modules)
              reload()
            }}
          />
        </Row>
        {st.config.safeMode ? (
          <div className="ab-note warn">安全模式开着：你写的模块现在都没加载。</div>
        ) : null}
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

function usePanelStyle(css: string) {
  const ref = React.useRef(null)
  React.useLayoutEffect(() => {
    if (!ref.current || !css) return
    const style = document.createElement('style')
    style.textContent = '@scope { ' + css + ' }'
    ref.current.append(style)
    return () => style.remove()
  }, [css])
  return ref
}
function ExtPanel({
  m,
  settings,
  draftSettings,
  setSettings,
  toast,
  reload,
  go,
  accounts = [],
  savePayload,
}) {
  const [Comp, setComp] = useState(null)
  const [err, setErr] = useState('')
  useEffect(() => {
    let alive = true
    const request = new AbortController()
    setComp(null)
    setErr('')
    fetch(API + '/modules/panel?id=' + encodeURIComponent(m.id) + '&t=' + Date.now(), {
      signal: request.signal,
      cache: 'no-store',
    })
      .then((r) => (r.ok ? r.text() : Promise.reject(new Error('读不到 panel.js'))))
      .then((src) => {
        if (!alive) return
        const base = m.routesAtRoot ? '' : '/ext/' + m.id
        const call = async (p, body) => {
          if (!alive || !m.running)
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
        const C = new Function('React', 'h', 'ui', 'call', src)(React, h, ui, call)
        if (typeof C !== 'function') throw new Error('panel.js 最后要 return 一个组件（函数）')
        if (alive) setComp(() => C)
      })
      .catch((e) => alive && setErr(e.message))
    return () => {
      alive = false
      request.abort()
    }
  }, [m.id, m.startedAt, m.running, m.routesAtRoot, m.panelRevision])
  if (err) return <div className="ab-note err">{'面板加载失败：' + err}</div>
  if (!Comp) return <Empty icon="⏳" text="加载中…" />
  const save = async (patch) => {
    const r = await post('/save', savePayload(patch))
    if (r.ok === false) throw Error(r.message || '保存失败')
    await reload()
    return r
  }
  return (
    <PanelBoundary>
      <div className="ab-plugin-panel">
        <Comp
          running={Boolean(m.running)}
          accounts={accounts.map(({ platform, id, selfId, nickname, nativeActions, protocol }) => ({
            platform,
            id,
            selfId,
            nickname,
            nativeActions,
            protocol,
          }))}
          settings={settings}
          draftSettings={draftSettings}
          setSettings={setSettings}
          save={save}
          toast={toast}
          reload={reload}
          go={go}
        />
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

function ExtPage({
  st,
  boot = undefined,
  draft,
  setDraft,
  toast,
  reload,
  mod,
  embedded = false,
  instance = undefined,
  go = undefined,
  setVoiceView = undefined,
  activeBotScope = null,
}: {
  st: any
  boot?: any
  draft: any
  setDraft: any
  toast: any
  reload: any
  mod: any
  embedded?: boolean
  instance?: string
  go?: any
  setVoiceView?: any
  activeBotScope?: BotScopeOption | null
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
  const supportsBotOverride = m.kind !== 'adapter' && !instance
  const activeBot = supportsBotOverride ? activeBotScope || null : null
  const savedBotOverride = activeBot
    ? st.config?.botOverrides?.[m.id]?.[activeBot.key]?.config || {}
    : {}
  const draftBotOverride = activeBot
    ? draft.botOverrides?.[m.id]?.[activeBot.key]?.config || {}
    : {}
  const effectiveDraftSettings = activeBot
    ? { ...draftSettings, ...draftBotOverride }
    : draftSettings
  const effectiveSavedSettings = activeBot ? { ...settings, ...savedBotOverride } : settings
  const settingsPatch = (previous, patch) => {
    if (!activeBot) return { ext: { [m.id]: patch } }

    const plugin = previous.botOverrides?.[m.id] || {}
    const current = plugin[activeBot.key]?.config || {}
    return {
      botOverrides: {
        [m.id]: {
          ...plugin,
          [activeBot.key]: {
            ...(activeBot.adapterInstance ? { adapterInstance: activeBot.adapterInstance } : {}),
            ...(activeBot.platform ? { platform: activeBot.platform } : {}),
            ...(activeBot.botId ? { botId: activeBot.botId } : {}),
            config: { ...current, ...patch },
          },
        },
      },
    }
  }
  const setSettings = (patch) =>
    setDraft((previous) => {
      const change = settingsPatch(previous, patch)
      if (change.botOverrides)
        return { ...previous, botOverrides: { ...previous.botOverrides, ...change.botOverrides } }
      return {
        ...previous,
        ext: {
          ...previous.ext,
          [m.id]: { ...previous.ext?.[m.id], ...patch },
        },
      }
    })
  const resetBotField = (fieldKey: string) => {
    if (!activeBot) return
    setDraft((previous) => {
      const prevOverrides = { ...(previous.botOverrides || {}) }
      const prevPlugin = { ...(prevOverrides[m.id] || {}) }
      const prevEntry = prevPlugin[activeBot.key]
      if (!prevEntry) return previous
      const nextConfig = { ...(prevEntry.config || {}) }
      delete nextConfig[fieldKey]
      delete nextConfig[fieldKey + 'Set']
      if (Object.keys(nextConfig).length) {
        prevPlugin[activeBot.key] = { ...prevEntry, config: nextConfig }
      } else {
        delete prevPlugin[activeBot.key]
      }
      if (Object.keys(prevPlugin).length) prevOverrides[m.id] = prevPlugin
      else delete prevOverrides[m.id]
      return { ...previous, botOverrides: prevOverrides }
    })
  }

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
  if (instance) {
    const item = instances.find((row) => row.id === instance)
    if (!item) return <Empty text="该实例已移除" />
    const savedInstances = Array.isArray((st.config.ext || {})[m.id]?.instances)
      ? st.config.ext[m.id].instances
      : []
    const savedItem = savedInstances.find((row) => row.id === instance)
    const savedValues = { ...settings, ...(savedItem?.config || {}) }
    const values = { ...draftSettings, ...item.config }
    const patch = (changes) =>
      setInstances(instances.map((row) => (row.id === instance ? { ...row, ...changes } : row)))
    const runtime = m.instances?.find((row) => row.id === instance)
    return (
      <Card title="实例配置" className="ab-schema-form">
        {!(m.kind === 'adapter' && m.reusable) && (
          <Row label="启用此实例">
            <Switch on={item.enabled !== false} onChange={(enabled) => patch({ enabled })} />
          </Row>
        )}
        <ConflictNotice mod={runtime} go={go} />
        <SchemaRows
          requiredLabel="启动时必填"
          sections={m.configSections}
          fields={(m.settings || []).filter((s) => fieldVisible(s, values))}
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
        {m.id === 'adapter-satori' && (
          <SatoriAccount
            settings={{ ...values, token: item.config?.token }}
            instance={m.id + '@' + instance}
            change={(changes) => patch({ config: { ...item.config, ...changes } })}
          />
        )}
      </Card>
    )
  }
  const field = (s) => (
    <SchemaField
      moduleId={m.id}
      instanceId={instance}
      botScope={activeBot?.key}
      siblings={effectiveDraftSettings}
      field={installedField(m.id, s)}
      accounts={st.connections}
      value={
        activeBot && s.type === 'password' ? draftBotOverride[s.key] : effectiveDraftSettings[s.key]
      }
      savedValue={
        activeBot && s.type === 'password' ? savedBotOverride[s.key] : effectiveSavedSettings[s.key]
      }
      saved={
        activeBot && s.type === 'password'
          ? savedBotOverride[s.key + 'Set']
          : effectiveSavedSettings[s.key + 'Set']
      }
      modifiedOverride={
        activeBot
          ? Boolean(savedBotOverride[s.key + 'Set'] || Object.hasOwn(draftBotOverride, s.key))
          : undefined
      }
      onReset={activeBot ? () => resetBotField(s.key) : undefined}
      onChange={(value) => setSettings({ [s.key]: value })}
    />
  )
  const visible = (m.settings || []).filter((s) => fieldVisible(s, effectiveDraftSettings))
  return (
    <div className="ab-grid">
      {embedded && m.usage && <PluginUsage usage={m.usage} />}
      {m.running &&
        (boot?.pages || [])
          .filter((page) => page.moduleId === m.id)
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
      {visible.length > 0 ||
      (m.errors || []).length ||
      (m.id !== 'subscriptions' && m.id !== 'platform-accounts' && !m.panel && !m.usage && !m.configUnavailable) ? (
        <Card
          title={embedded ? m.name : visible.length ? '插件配置' : '插件说明'}
          className="ab-schema-form"
          right={embedded && <code>{m.id}</code>}
        >
          {!visible.length && !m.panel && !m.usage && !m.errors?.length ? (
            <p className="ab-desc">此插件没有可调整的参数。</p>
          ) : null}
          <SchemaRows
            requiredLabel="启动时必填"
            sections={m.configSections}
            fields={visible}
            values={effectiveDraftSettings}
            savedFlags={activeBot ? savedBotOverride : effectiveSavedSettings}
            render={field}
          />
          {m.id === 'gallery' && (
            <div className="ab-flex" style={{ justifyContent: 'flex-end' }}>
              <Btn
                small
                title="打开当前默认人格的图库目录"
                onClick={async () => {
                  const result = await post('/personas/gallery/open')
                  toast(result.message, result.ok ? 'ok' : 'err')
                }}
              >
                打开图库文件夹
              </Btn>
            </div>
          )}
          {m.id === 'adapter-satori' && (
            <SatoriAccount settings={draftSettings} instance={m.id} change={setSettings} />
          )}
          {(m.errors || []).length ? (
            <div className="ab-note err" style={{ marginTop: 8 }}>
              {'最近的报错：' + m.errors[0].message}
            </div>
          ) : null}
        </Card>
      ) : null}
      {m.id === 'platform-accounts' && m.running && <PlatformAccountsPanel go={go} toast={toast} />}
      {m.id === 'subscriptions' && m.running && (
        <SubscriptionBoard
          go={go}
          toast={toast}
          modules={st.modules}
        />
      )}
      {m.id === 'asr' && <Asr draft={draft} setDraft={setDraft} toast={toast} />}
      {m.id === 'http' && (
        <HttpRulesPanel
          rules={draftSettings.rules || []}
          modules={st.modules || []}
          onChange={(rules) => setSettings({ rules })}
        />
      )}
      {m.panel ? (
        <ExtPanel
          accounts={st.connections}
          key={m.id + m.startedAt + (activeBot ? ':' + activeBot.key : '')}
          m={m}
          savePayload={(patch) => settingsPatch(st.config, patch)}
          settings={effectiveSavedSettings}
          draftSettings={effectiveDraftSettings}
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
  capText,
  marketTimeOf,
  sortMarketModules,
  Market,
  Modules,
  ExtPanel,
  ExtPage,
}
