import { CATEGORY_LABEL, marketCategories } from './market-categories.ts'
import { VersionDialog } from '../../core/ui/VersionDialog.tsx'
import { PluginRequirements } from '../../core/ui/PluginRequirements.tsx'
import { MarketDate, MarketToolbar, MarketFilters } from './MarketToolbar.tsx'
import { PluginGrid } from './PluginGrid.tsx'
import { MarketUpdates } from './MarketUpdates.tsx'
import { MarketDescription } from './MarketDescription.tsx'
import { formatMarketUpdatedAt } from './market-time.ts'
import { MarketProgress, MarketStatus, useMarketCatalog, useMarketProgress } from './MarketStatus.tsx'
import { confirmAction, confirmRemoval } from '../../core/ui/dialog.ts'
import React, { useState, useRef, useMemo, useEffect } from '../../core/ui/react.ts'
import { FieldControl } from '../../openaffectui/ui/FieldControl.tsx'
import { Button } from '../../openaffectui/ui/Button.tsx'
import { post } from '../../core/api/api.ts'
import { instanceTab, pluginSettingsTab } from '../../core/nav-tabs.ts'
import { Btn, Empty, Select } from '../../core/ui/ui.ts'

export const DEVELOPMENT_GUIDE = 'https://aureth-labs.github.io/dsh-aurabot-qq-docs/llms.txt'

export const CAP_LABEL = {
  network: '联网',
  filesystem: '读写本机文件',
  process: '启动其他程序',
  'dynamic-code': '动态执行代码',
  'plugin-config': '读写插件配置（含账号 Cookie）',
  'plugin-internals': '使用插件内部接口',
}

export const capText = (m) => (m.capabilities || []).map((c) => CAP_LABEL[c] || c)

export const marketTimeOf = (m, mode) => {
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

export const sortMarketModules = (list, mode) => {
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


export function PluginMarket({ st, toast, reload, go, canvas, navTabs }) {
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
  const opening = useRef(false)
  const [destination, setDestination] = useState('')
  useEffect(() => {
    if (!destination) return
    setDestination('')
    if (navTabs.some(tab => tab.id === destination)) void go(destination)
    else toast('已找到插件配置，但设置页面尚未加载，请刷新后重试。', 'err')
  }, [destination])
  const openSettings = async (m) => {
    if (opening.current) return false
    const tree = canvas?.tree
    if (!tree || canvas.error || canvas.busy) {
      if (!canvas?.busy) canvas?.refresh()
      toast('正在读取插件分组，请稍后再试。', 'err')
      return false
    }
    const rows = tree.instances.filter(row => row.moduleId === m.id)
    const existing = rows.find(row => !row.instance) || rows[0]
    if (existing && navTabs.some(tab => tab.id === instanceTab(existing))) return go(instanceTab(existing))
    opening.current = true
    try {
      const result = await canvas.apply({ type: 'instance', moduleId: m.id, groupId: tree.rootId, reuse: true })
      if (!inMarket.current || !result?.ok) return false
      const row = result.instances.find(item => item.id === result.created && item.moduleId === m.id)
      if (!row) {
        toast('没有找到对应的配置，请刷新后重试。', 'err')
        return false
      }
      // Wait for the new configuration and its navigation entry to render together.
      setDestination(instanceTab(row))
      return true
    } finally {
      opening.current = false
    }
  }
  const done = async (r, installed = null) => {
    toast(r.message, r.ok ? 'ok' : 'err')
    if (r.ok && installed) {
      for (let attempt = 0; attempt < 2; attempt++) {
        const state = await reload()
        if (!inMarket.current) return
        if (!state || state.ok === false) break
        const mod = state.modules?.find(item => item.id === installed.id)
        if (!mod) continue
        // Installing an adapter still opens its onboarding flow. Only an explicit
        // configuration request should create a new root instance.
        if ((await go(pluginSettingsTab(installed.id, mod.kind || installed.kind, state))) !== false) return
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
      const result = await post('/modules/community/remove', { id: m.id, purge })
      if (result.ok) {
        toast(result.message || '插件已卸载', 'ok')
        await reload()
        if (inMarket.current) await go('modules')
      } else await done(result)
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
    const settings = m.installed || m.localDevelopment ? () => openSettings(m) : null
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
          {m.localDevelopment && <span className="ab-badge ab-market-local" title="使用本地源码，市场不会覆盖或卸载它">本地开发</span>}
          {m.update && (
            <span className="ab-badge" title={'已安装 v' + m.installed}>可更新</span>
          )}
          {!m.localDevelopment && login && (
            <Button variant="plain" type="button" className="ab-market-author" title="按作者筛选"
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
              data-hint="在 GitHub 查看 package.json" aria-description="在 GitHub 查看 package.json">{'v' + m.version}</a> : 'v' + m.version)}
            {category && (m.version ? ' · ' : '') + category}
          </span>
          <div className="ab-market-actions">
            {!m.localDevelopment && !m.installed && !m.foreign && (
              <Btn small kind="primary" disabled={Boolean(busy || m.blocked)} onClick={() => install(m)}>
                {busy === m.id ? '安装中' : '安装'}
              </Btn>
            )}
            {!m.localDevelopment && m.installed && (
              <Btn small kind="ghost" disabled={Boolean(busy)} onClick={() => remove(m)}>卸载</Btn>
            )}
            {!m.localDevelopment && m.installed && !m.foreign && !m.modified && (
              <Btn small kind="primary" disabled={Boolean(busy)} onClick={() => install(m)}>版本</Btn>
            )}
            {settings && <Btn small disabled={canvas?.busy || !!busy} onClick={settings}>配置</Btn>}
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
