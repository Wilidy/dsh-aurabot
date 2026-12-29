import { CATEGORY_LABEL, marketCategories } from './market-categories.ts'
import { internalFeatures } from '../../core/nav.ts'
import { dependencyRows } from '../../core/ui/database-status.ts'
import { Disclosure } from '../../core/ui/Disclosure.tsx'
import { DependencyActions } from './DependencyActions.tsx'
import { instanceTab } from '../../core/nav-tabs.ts'
import { adapterLabel } from '../../core/ui/adapter-label.ts'
import React, { useState, useEffect, useRef } from '../../core/ui/react.ts'
import { get, panelGet, post } from '../../core/api/api.ts'
import { copy } from '../../core/ui/format.ts'
import { pluginSettingsTab } from '../../core/nav.ts'
import { Btn, Card, Pending, RetryNotice, Seg, Switch, cx } from '../../core/ui/ui.ts'
import { PersonaMarket } from './PersonaMarket.tsx'
import { ScriptMarket } from './ScriptMarket.tsx'
import { marketRoutes } from '../../core/console-view.ts'
import { DEVELOPMENT_GUIDE, PluginMarket } from './PluginMarket.tsx'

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
  if (m.running === 'user' && m.builtin) return { cls: 'ok', text: '用的是你的版本' }
  if (m.running === 'user') return { cls: 'ok', text: '在跑' }
  if (m.running === 'builtin' && m.fallback)
    return { cls: 'warn', text: '你的版本没加载成功，先用内置的' }
  if (m.running === 'builtin') return { cls: 'ok', text: '在跑' }
  return { cls: 'err', text: m.error ? '没加载成功' : '没在跑' }
}

function ModuleRow({ m, st, toast, reload, go, canvas, rename, removeConfiguration }) {
  const s = MOD_STATE(m)
  const [open, setOpen] = useState(false)
  const [menu, setMenu] = useState(false)
  const config = canvas.tree?.instances.find(row => row.moduleId === m.id && row.instance === (m.instance || ''))
  const label = (config && canvas.labelOf(config)) || (m.kind === 'adapter' ? adapterLabel(m) : m.name)
  const settings = config ? instanceTab(config) : pluginSettingsTab(m.id, m.kind, st)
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
          <button type="button" className="ab-dependency-link" onClick={() => go(settings)}>{label}</button>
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
        {(m.databaseApi || m.hasUser) && (
          <div className="acts">
            {m.databaseApi && <Btn small onClick={() => go('database')}>查看数据表</Btn>}
            {m.hasUser && <Btn small onClick={async () => {
              const r = await get('/modules/prompt?id=' + encodeURIComponent(m.id))
              if (r.prompt) copy(r.prompt, toast, '复制好了，粘给 DSH，把【】里那句换成你想要的')
            }}>复制给 DSH 的话</Btn>}
            {m.builtin && m.hasUser && <label className="ab-flex ab-small">用内置的
              <Switch on={m.useBuiltin} onChange={async useBuiltin => {
                const r = await post('/save', { modules: { [m.id]: { useBuiltin } } })
                if (!r.ok) return toast(r.message, 'err')
                await reload()
              }} />
            </label>}
          </div>
        )}
      </div>
      <div className="side">
        <Btn small onClick={() => setMenu(true)}>操作</Btn>
      </div>
      {menu && <DependencyActions mod={m} label={label} canvas={canvas} rename={rename}
        removeConfiguration={removeConfiguration} close={() => setMenu(false)} reload={reload} toast={toast} go={go} />}
    </div>
  )
}

export function Market(props) {
  const section = props.initialMarketSection ?? 'modules'
  const tabs = [
    { value: 'modules', label: '插件市场' },
    { value: 'scripts', label: '脚本市场' },
    { value: 'personas', label: '人格市场' },
    { value: 'dependencies', label: '依赖管理' },
  ]
  return (
    <div className="ab-grid ab-market">
      <div className="ab-page-tabs">
        <Seg sliding tabs={{ label: '市场切换', id: 'market' }} value={section} options={tabs} onChange={value => props.go(marketRoutes[value])} />
      </div>
      <div role="tabpanel" id={'market-panel-' + section} aria-labelledby={'market-tab-' + section}>
        {section === 'dependencies' ? (
          <Modules {...props} />
        ) : section === 'personas' ? (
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

function Modules({ st, toast, reload, go, canvas, rename, removeConfiguration }) {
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
  const list = dependencyRows(data.list || [])
    .filter((m) => !internalFeatures.has(m.id) && m.configured !== false)
    .flatMap(m => {
      const rows = canvas.tree?.instances.filter(r => r.moduleId === m.id) || []
      return rows.length ? rows.map(row => {
        if (!row.instance) return m
        const instance = m.instances?.find(i => i.id === row.instance)
        return { ...m, instance: row.instance, running: instance?.running, error: instance?.error,
          enabled: canvas.pluginActions({ ...m, instance: row.instance }).on }
      }) : [m]
    })
  const builtin = list.filter((m) => m.builtin)
  const mine = list.filter((m) => !m.builtin && !m.community)
  const fromCommunity = list.filter((m) => m.community)
  const props = {
    st,
    go,
    canvas, rename, removeConfiguration, toast,
    reload: async () => {
      await reload()
      await load()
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
        if (text.startsWith('# AuraBot ')) guide = text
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
              <ModuleRow key={m.id + '@' + (m.instance || '')} m={m} {...props} />
            ))}
          </div>
        </Card>
      ) : null}
      {mine.length ? (
        <Card title={'自己写的（' + mine.length + '）'}>
          <div>
            {mine.map((m) => (
              <ModuleRow key={m.id + '@' + (m.instance || '')} m={m} {...props} />
            ))}
          </div>
        </Card>
      ) : null}
      <Card title={'内置模块（' + builtin.length + '）'} desc="可在配置页调整设置，启用后生效。">
        <div>
          {builtin.map((m) => (
            <ModuleRow key={m.id + '@' + (m.instance || '')} m={m} {...props} />
          ))}
        </div>
      </Card>
    </div>
  )
}

export { MOD_STATE, ModuleRow, CATEGORY_LABEL, marketCategories, Modules }

export { CAP_LABEL, capText, marketTimeOf, sortMarketModules } from './PluginMarket.tsx'
export { ExtPanel, ExtPage } from './ExtensionPage.tsx'
