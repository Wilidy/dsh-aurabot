import { FlowNumber } from '../../core/ui/CountText.tsx'
import React from '../../core/ui/react.ts'
import { FieldControl } from '../../openaffectui/ui/FieldControl.tsx'
import { CommandList } from './Commands.tsx'
import { pluginSettingsTab } from '../../core/nav.ts'
import { useState, useEffect } from '../../core/ui/react.ts'
import { get } from '../../core/api/api.ts'
import { Btn, Card, Seg, usePersisted } from '../../core/ui/ui.ts'
import { rendererGroups } from './renderers.ts'
import { LoadSkeleton } from '../../core/ui/Pending.tsx'
import styles from './panel.css'
const manageTabs = [
  { value: 'commands', label: '聊天命令' },
  { value: 'tools', label: 'AI 工具' },
  { value: 'renderers', label: 'XML 渲染器' },
]

function Manage(props) {
  const [view, setView] = usePersisted('manageTab', 'commands', props.initialManageTab)
  return (
    <div className="ab-grid">
      <div className="ab-flex">
        <Seg tabs={{ label: '管理功能', id: 'ab-manage', panel: 'ab-manage-panel' }}
          value={view} options={manageTabs} onChange={setView} />
      </div>
      <div id="ab-manage-panel" role="tabpanel" aria-labelledby={'ab-manage-' + view}>
        <CommandList visible={view === 'commands'} st={props.st} go={props.go} onSelectCommand={props.onSelectCommand} />
        <ManageTools initialFull={props.initialFullTools} visible={view === 'tools'} mods={props.st.modules || []} go={props.go} st={props.st} />
        {view === 'renderers' && <ManageRenderers mods={props.st.modules || []} go={props.go} st={props.st} reload={props.reload} />}
      </div>
    </div>
  )
}

export function ManageRenderers({ mods, st, go, reload }) {
  const [search, setSearch] = useState('')
  const query = search.trim().toLowerCase()
  const rows = mods.flatMap((mod) =>
    [mod, ...(mod.instances || [])].flatMap((row) => {
      const groups = rendererGroups(row)
      const unknown = row.renderers?.reported === false
      if (!groups.length && !unknown) return []
      const key = row.key || mod.id
      const label = row === mod ? mod.name : mod.name + ' · ' + row.id
      const terms = [label, key, ...groups.flatMap((g) => [g.title, ...g.names])]
      return terms.some((v) => v?.toLowerCase().includes(query))
        ? [{ mod, key, label, groups, unknown }]
        : []
    }),
  )
  return (
    <Card
      title="XML 渲染器"
      right={
        <div className="ab-flex">
          <span className="ab-muted"><FlowNumber value={rows.length} /> 个实例</span>
          {reload && <Btn small onClick={() => reload()}>刷新</Btn>}
        </div>
      }
    >
      <style>{styles}</style>
      <FieldControl
        className="ab-input ab-tool-search"
        type="search"
        placeholder="搜索插件、适配器、工具或 XML 标签"
        aria-label="搜索 XML 渲染器"
        value={search}
        onChange={(e) => setSearch(e.target.value)}
      />
      {!rows.length && <p className="ab-muted">{query ? '没有匹配的实例。' : '当前没有可展示的渲染能力。'}</p>}
      {rows.map(({ mod, key, label, groups, unknown }) => (
        <section className="ab-renderer-row" key={key}>
          <div className="ab-flex">
            <strong>{label}</strong>
            <Btn small onClick={() => go(key === mod.id ? pluginSettingsTab(mod.id, mod.kind, st) : 'ext:' + key)}>
              打开插件设置
            </Btn>
          </div>
          {groups.map(({ title, usage, names }) => (
            <div key={title}>
              <span>{title} · <FlowNumber value={names.length} /></span>
              <small className="ab-muted">{usage}</small>
              <div className="ab-renderer-tags">
                {names.map((name) => <code key={name}>{name}</code>)}
              </div>
            </div>
          ))}
          {unknown && <small className="ab-muted">暂未获取到适配器的标准元素支持情况。</small>}
        </section>
      ))}
    </Card>
  )
}

const overviewToolLimit = 5

function ToolBrief({ item, children }) {
  const summary = item.description || item.plugin
  return (
    <details className="ab-tool-brief">
      <summary>
        {children}
        <span title={summary}>{summary}</span>
      </summary>
      <small className="ab-muted">
        {item.names ? '插件 ID · ' + item.instance : '来源 · ' + item.plugin}
      </small>
    </details>
  )
}

function ModelTools({ model, query }) {
  const matches = (item) => [item.name, item.instance, item.plugin, item.description, ...(item.names || [])]
    .some(value => value?.toLowerCase().includes(query))
  const resident = model.resident.filter(matches)
  const groups = model.groups.filter(matches)
  if (!resident.length && !groups.length)
    return <p className="ab-muted">{query ? '没有匹配的工具。' : model.offline ? '暂无在线账号，可切换完整列表查看已注册的工具。' : '当前没有插件向 AI 提供工具。'}</p>
  return (
    <div className="ab-tool-preview">
      <p className="ab-muted ab-small">{model.offline
        ? '离线预览。依赖登录账号的工具可在完整列表中查看。'
        : '按主人权限汇总在线账号的新会话。实际可用项随权限、会话和任务变化。'}</p>
      {resident.length > 0 && <section>
        <h3>常驻工具 <span className="ab-muted">{resident.length}</span></h3>
        {resident.map(item => (
          <ToolBrief item={item} key={item.instance + '/' + item.name}>
            <code title={item.plugin}>{item.name}</code>
          </ToolBrief>
        ))}
      </section>}
      {groups.length > 0 && <section>
        <h3>按需工具 <span className="ab-muted">{groups.length} 组</span></h3>
        {groups.map(item => (
          <ToolBrief item={item} key={item.instance}>
            <strong title={item.instance}>{item.plugin}{item.instance.includes('@') && ' · ' + item.instance.slice(item.instance.lastIndexOf('@') + 1)}</strong>
          </ToolBrief>
        ))}
      </section>}
    </div>
  )
}

export function ManageTools({ mods, st, go, visible = true, origin = 'manage', initialFull = false }) {
  const [full, setFull] = useState(initialFull)
  const view = full || origin !== 'manage' ? 'complete' : 'model'
  const [cache, setCache] = useState({} as Record<string, any>)
  const [search, setSearch] = useState('')
  const [refresh, setRefresh] = useState(0)
  const revision = JSON.stringify([
    refresh, st?.config?.separateTasks, st?.config?.ownerLevel,
    st?.connections?.map(bot => [bot.platform, bot.id, bot.selfId, bot.status]),
    mods.map((m) => [
      m.id,
      m.enabled,
      m.running,
      m.tools,
      m.version,
      m.instances?.map((i) => [i.id, i.enabled, i.tools]),
    ]),
  ])
  const cached = cache[view]
  const data = cached?.data
  const query = search.trim().toLowerCase()
  const catalog = data?.tools || []
  const tools = catalog.filter((t) =>
    [t.name, t.plugin, t.instance, t.description, ...(t.aliases ?? [])].some((v) =>
      v?.toLowerCase().includes(query),
    ),
  )
  const preview = origin === 'overview' && catalog.length > overviewToolLimit
  useEffect(() => {
    if (!visible || cached?.revision === revision) return
    const request = new AbortController()
    get('/modules/tool-catalog' + (view === 'model' ? '?view=model' : ''), request.signal)
      .then(result => {
        if (request.signal.aborted) return
        setCache(prev => ({ ...prev, [view]: { revision, data: result } }))
      })
    return () => request.abort()
  }, [view, revision, visible, cached])
  if (!visible) return null
  return (
    <Card
      title="AI 工具"
      right={
        <div className="ab-flex ab-tool-actions">
          {origin === 'manage' && (
            <Btn small onClick={() => setFull(value => !value)}>
              {full ? '切换概览' : '切换完整列表'}
            </Btn>
          )}
          <Btn small onClick={() => setRefresh((v) => v + 1)}>刷新</Btn>
        </div>
      }
    >
      <style>{styles}</style>
      {(data?.model || data?.tools?.length > 0 || search) && (
        <FieldControl
          className="ab-input ab-tool-search"
          type="search"
          placeholder="搜索工具名、插件或描述"
          aria-label="搜索 AI 工具"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
        />
      )}
      {!data ? (
        <LoadSkeleton layout="cards" label="正在读取工具" />
      ) : data.ok === false ? (
        <p role="alert">{data.message}</p>
      ) : data.model ? (
        <ModelTools model={data.model} query={query} />
      ) : !data.tools?.length ? (
        <p className="ab-muted">当前没有插件向 AI 提供工具。</p>
      ) : !tools.length ? (
        <p className="ab-muted">没有匹配的工具。</p>
      ) : (
        (preview ? tools.slice(0, overviewToolLimit) : tools).map((tool) => (
          <div className="ab-tool-line" key={tool.instance + '/' + tool.name}>
            <details className="ab-tool-entry">
              <summary>
                <strong title={tool.name}>{tool.name}</strong>
                <span className="ab-tool-description">
                  {tool.description || '此工具将在匹配会话中提供详细定义。'}
                </span>
              </summary>
              <small className="ab-muted">{'所属插件 · ' + tool.plugin}</small>
              <ToolParameters title="输入参数" schema={tool.input} />
              <ToolParameters title="输出参数" schema={tool.output} />
              {!tool.readOnly && <Btn
                small
                onClick={() =>
                  go(
                    tool.instance.includes('@')
                      ? 'ext:' + tool.instance
                      : pluginSettingsTab(
                          tool.moduleId,
                          mods.find((m) => m.id === tool.moduleId)?.kind,
                          st,
                        ),
                  )
                }
              >
                打开插件设置
              </Btn>}
            </details>
            {!tool.readOnly && <Btn
              small
              title={'调试 ' + tool.name}
              onClick={() => go('tool-debug:' + origin + ':' + tool.instance + ':' + tool.name)}
            >
              调试
            </Btn>}
          </div>
        ))
      )}
      {preview && (
        <Btn kind="ghost" small onClick={() => go('manage', 'ab-manage-tools')}>
          查看全部 <FlowNumber value={catalog.length} /> 个工具
        </Btn>
      )}
    </Card>
  )
}

export function ToolParameters({ title, schema }) {
  const fields = Object.entries(schema?.properties || {})
  return (
    <section className="ab-tool-parameters">
      <strong>{title}</strong>
      {!schema ? (
        <p>尚未声明</p>
      ) : fields.length ? (
        <dl>
          {fields.map(([name, field]: [string, any]) => (
            <div key={name}>
              <dt>
                <code>{name}</code>
              </dt>
              <dd>
                {[field.type, schema.required?.includes(name) && '必填', field.description]
                  .filter(Boolean)
                  .join(' · ')}
              </dd>
            </div>
          ))}
        </dl>
      ) : (
        <p>
          {schema.type === 'object'
            ? schema.additionalProperties === false
              ? '无参数'
              : '对象，字段随结果而定'
            : schema.type || '任意类型'}
        </p>
      )}
      {schema && (
        <details className="ab-tool-schema">
          <summary>
            查看完整结构
            <span>JSON</span>
          </summary>
          <pre tabIndex={0} aria-label={title + ' JSON'}>
            <code>{JSON.stringify(schema, null, 2)}</code>
          </pre>
        </details>
      )}
    </section>
  )
}

export { Manage }
