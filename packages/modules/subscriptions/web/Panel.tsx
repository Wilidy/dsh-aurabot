import React, { useEffect, useRef, useState } from '../../../../client/core/ui/react.ts'
import { FieldControl } from '../../../../client/openaffectui/ui/FieldControl.tsx'
import { Button } from '../../../../client/openaffectui/ui/Button.tsx'
import { get } from '../../../../client/core/api/api.ts'
import { instanceDirectory, type GroupCatalog } from '../../../../client/core/canvas.ts'
import type { CanvasInstance } from '../../../../src/core/config/canvas/types.ts'
import styles from './panel.css'

type Target = {
  seenIn?: string[]
  key: string
  name: string
  id: string
  platform: string
  botId: string
  selfId: string
  online: boolean
  type: 'private' | 'group' | 'channel'
}
type Feature = {
  id: string
  name: string
  identity?: string
  description?: string
  targets: string[]
  randomTargets?: string[]
  paused: number
  legacy: boolean
}
type Source = { plugin: string; name: string; emptyHint?: string; features: Feature[] }
const moduleId = (s: Source) => s.plugin.split('@')[0]
const types = { group: '群聊', private: '私聊', channel: '频道' }
const path = '/subscriptions/board'
const icons = {
  refresh: 'M20 10a8 8 0 1 0-2 7 M20 4v6h-6',
  feed: 'M5 5a14 14 0 0 1 14 14M5 11a8 8 0 0 1 8 8M5 17a1 1 0 1 0 0 2 1 1 0 1 0 0-2',
  group:
    'M9 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8M2 21v-2a5 5 0 0 1 5-5h4a5 5 0 0 1 5 5v2M16 5a3 3 0 0 1 0 6m1 3a5 5 0 0 1 5 5v2',
  private: 'M12 12a4 4 0 1 1 .1 0M5 21v-2a5 5 0 0 1 5-5h4a5 5 0 0 1 5 5v2',
  channel: 'M4 9h16M3 15h16M10 3 7 21M17 3l-3 18',
  search: 'M11 18a7 7 0 1 1 .1 0M16 16l5 5',
}
function Icon({ id }) {
  return (
    <svg
      aria-hidden="true"
      width="17"
      height="17"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d={icons[id]} />
    </svg>
  )
}
function targetLabel(t: Target) {
  return t.name && t.name !== t.id ? t.name + '（' + t.id + '）' : t.id
}

function TargetName({ target }: { target: Target }) {
  return (
    <span className="sp-name" title={targetLabel(target)}>
      <b>{target.name || target.id}</b>
      {target.name && target.name !== target.id && <small>（{target.id}）</small>}
    </span>
  )
}

type ModuleStatus = {
  id: string
  name: string
  version?: string
  running?: string
  localDevelopment?: boolean
  community?: boolean
  builtin?: boolean
  instances?: { id: string; startedAt?: number; error?: string }[]
  error?: string
  startedAt?: number
  usesSubscriptions?: boolean
}

export type SourceActions = {
  canvas: {
    tree: GroupCatalog | null
    busy: boolean
    error: string
    refresh: () => void
    pickRoot: (name: string, moduleId: string) => void
    setInstanceList: (id: string) => void
  }
  openPlugin: (row: CanvasInstance) => void
  go: (id: string) => Promise<boolean>
}

function PendingSource({ mod, canvas, openPlugin, go }: SourceActions & { mod: ModuleStatus }) {
  const entries = instanceDirectory(canvas.tree, mod.id)
  const first = entries[0]
  const failure = first?.row.instance
    ? mod.instances?.find(item => item.id === first.row.instance)?.error
    : mod.error
  const status = !first ? '还未配置'
    : entries.length > 1 ? entries.length + ' 份配置，尚未注册来源'
    : failure ? '启动失败，请检查配置和依赖'
    : first.status === '已启用' ? '等待插件注册来源' : first.status
  const origin = mod.localDevelopment ? '本地开发' : mod.community ? '社区插件' : mod.builtin ? '内置插件' : ''
  async function configure() {
    if (entries.length > 1) return canvas.setInstanceList(mod.id)
    if (first) return openPlugin(first.row)
    if (await go('global')) canvas.pickRoot(mod.name || mod.id, mod.id)
  }
  return (
    <div className="sp-pending">
      <div>
        <b>{mod.name || mod.id}</b>
        <small>{origin && origin + ' · '}{status}</small>
      </div>
      <Button variant="plain" disabled={canvas.busy} onClick={configure}>
        {first ? '去设置' : '去配置'}
      </Button>
    </div>
  )
}

export function SubscriptionBoard({
  go,
  canvas,
  openPlugin,
  modules = [],
}: SourceActions & { modules?: ModuleStatus[] }) {
  const providers = modules.filter((m) => m.usesSubscriptions)
  const generation = JSON.stringify(providers.map((m) => [
    m.id, m.version, m.running, m.startedAt, m.instances?.map(row => [row.id, row.startedAt]),
  ]))
  const [data, update] = useState(null),
    [query, search] = useState(''),
    [destination, filter] = useState(''),
    [error, report] = useState(''),
    [busy, lock] = useState(false)
  const request = useRef(0)
  const refreshNames = useRef(null)
  async function load(attempt = 0) {
    clearTimeout(refreshNames.current)
    if (!attempt) lock(true)
    const n = ++request.current
    const result = await get(attempt ? '/subscriptions/targets' : path)
    if (n !== request.current) return
    lock(false)
    if (!result.ok) {
      if (!attempt) report(result.message || '读取来源失败')
      return
    }
    if (attempt) {
      const refreshed = new Map(result.targets.map((t: Target) => [t.key, t]))
      update((current) => ({
        ...current,
        targets: current.targets.map((t: Target) => refreshed.get(t.key) ?? t),
      }))
    } else {
      report('')
      update(result)
    }
    if (result.namesPending && attempt < 6)
      refreshNames.current = setTimeout(
        () => load(attempt + 1),
        Math.min(4000, 800 * (attempt + 1)),
      )
  }
  useEffect(() => {
    load()
    return () => {
      clearTimeout(refreshNames.current)
      request.current++
    }
  }, [generation])
  const sources: Source[] = data?.sources || []
  const pending = providers.filter((m) => !sources.some((s) => moduleId(s) === m.id))
  const targets: Target[] = data?.targets || []
  const used = new Set(sources.flatMap((s) => s.features.flatMap((f) => f.targets)))
  const receivers = targets.filter((t) => used.has(t.key))
  const map = new Map(receivers.map((t) => [t.key, t]))
  const needle = query.toLowerCase().trim()
  const visible = sources
    .map((s) => ({
      ...s,
      features: s.features.filter((f) => {
        const rows = f.targets.map((k) => map.get(k))
        return (
          (!destination || f.targets.includes(destination)) &&
          [
            s.name,
            f.name,
            f.identity,
            f.description,
            ...rows.flatMap((t) => (t ? [t.name, t.id, t.platform, t.botId, t.selfId] : [])),
          ]
            .join(' ')
            .toLowerCase()
            .includes(needle)
        )
      }),
    }))
    .filter((s) => s.features.length || (!needle && !destination))
  const count = sources.reduce((n, s) => n + s.features.length, 0)
  return (
    <section className="sp-board">
      <style>{styles}</style>
      <div className="sp-top">
        <div>
          <strong>订阅一览</strong>
          <span>
            {count} 个订阅项 · {receivers.length} 个接收会话
          </span>
        </div>
        <Button variant="plain" disabled={busy} aria-label="刷新订阅" onClick={() => load()}>
          <Icon id="refresh" />
          {busy ? '读取中' : '刷新'}
        </Button>
      </div>
      <div className="sp-help">
        <Icon id="feed" />
        <div>
          在聊天里 @机器人
          管理订阅。同一来源可全部推送、每次随机选一个或更换目标。订阅权限和默认接收人以来源插件的说明为准。
          <small>
            群主或权限 4 及以上的用户可以引用播报说「以后别播这个了」，仅取消本群的对应来源。
          </small>
        </div>
      </div>
      {count > 0 && (
        <div className="sp-filters">
          <label>
            <Icon id="search" />
            <FieldControl
              type="search"
              aria-label="搜索订阅"
              placeholder="搜索来源、群名、账号或 ID"
              value={query}
              onChange={(e) => search(e.target.value)}
            />
          </label>
          <select
            aria-label="按接收目标筛选"
            value={destination}
            onChange={(e) => filter(e.target.value)}
          >
            <option value="">全部接收会话</option>
            {receivers.map((t) => (
              <option value={t.key} key={t.key}>
                {types[t.type]} · {targetLabel(t)} · {t.platform} / {t.selfId}
              </option>
            ))}
          </select>
        </div>
      )}
      {error && <div role="alert">{error}</div>}
      {visible.map((s) => (
        <section key={s.plugin} className="sp-source">
          <header>
            <strong>{s.name}</strong>
            <span>{s.features.length} 个订阅项</span>
          </header>
          {!s.features.length && (
            <p>{s.emptyHint || '还没有订阅，在聊天里告诉机器人想订阅的内容。'}</p>
          )}
          {s.features.map((f) => {
            const matches = f.targets.map((k) => map.get(k)).filter((t): t is Target => !!t)
            return (
              <div className="sp-row" key={f.id}>
                <div className="sp-feature">
                  <b>{f.name}</b>
                  <small>{f.identity}</small>
                  <small>{f.description}</small>
                </div>
                <span className="sp-arrow" aria-label="推送到">
                  →
                </span>
                <div className="sp-receivers">
                  {matches.map((t) => (
                    <div key={t.key} className="sp-target" data-selected={t.key === destination}>
                      <Icon id={t.type} />
                      <div>
                        <TargetName target={t} />
                        <small>
                          {types[t.type]} · {t.platform} / {t.botId} · {t.selfId}
                          {f.randomTargets?.includes(t.key) ? ' · 随机选一' : ' · 每次推送'}
                        </small>
                      </div>
                      {!t.online && <small>离线</small>}
                    </div>
                  ))}
                  {!matches.length && <small>暂无可投递的接收会话</small>}
                  {f.legacy && (
                    <small>
                      旧画布转发已停用。
                      {f.paused
                        ? '有 ' + f.paused + ' 处旧订阅暂停，需先退订再重新添加。'
                        : '请通过聊天确认接收范围。'}
                    </small>
                  )}
                </div>
              </div>
            )
          })}
        </section>
      ))}
      {data && !visible.length && (query || destination || !pending.length) && (
        <div className="sp-empty">
          {query || destination ? (
            <>
              <span>没有匹配的订阅</span>
              <Button variant="plain"
                onClick={() => {
                  search('')
                  filter('')
                }}
              >
                清除筛选
              </Button>
            </>
          ) : (
            <>
              <span>还没有可用的订阅来源</span>
              <Button variant="plain" onClick={() => go('market')}>浏览插件市场</Button>
            </>
          )}
        </div>
      )}
      {data && pending.length > 0 && !query && !destination && (
        canvas?.tree ? pending.map(mod => (
          <PendingSource key={mod.id} mod={mod} canvas={canvas} openPlugin={openPlugin} go={go} />
        )) : <div className="sp-empty">
          {canvas?.error || '正在读取插件配置…'}
          {canvas?.error && <Button variant="plain" onClick={canvas.refresh}>重试</Button>}
        </div>
      )}
    </section>
  )
}
