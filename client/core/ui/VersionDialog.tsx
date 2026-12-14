import React, { useState, useEffect, useRef } from './react.ts'
import { get, post } from '../api/api.ts'
import { FrameworkUpdate, useFrameworkInstall } from './FrameworkUpdate.tsx'
import { Btn } from './ui.ts'
import { compareVersions } from '../../../src/core/runtime/update.ts'
export function VersionDialog({
  name,
  current,
  plugin = null,
  capabilities = '',
  onConfirm = null,
  onInstalled = null,
  onClose,
}) {
  const dialog = useRef(null as HTMLDialogElement | null)
  const [versions, setVersions] = useState([] as string[])
  const [target, select] = useState('')
  const [warning, warn] = useState('')
  const [pluginBusy, setBusy] = useState(false)
  const update = useFrameworkInstall(!plugin)
  const busy = pluginBusy || update.busy
  const restart = !plugin && !!update.task?.restart
  useEffect(() => {
    if (update.task?.phase === 'done' && !restart) {
      onInstalled?.(update.task.message)
      onClose()
    }
  }, [update.task?.phase])
  useEffect(() => {
    let alive = true
    const element = dialog.current
    element?.showModal?.()
    async function load() {
      try {
        const response = plugin
          ? await post('/modules/community/versions', { id: plugin.id })
          : await get('/panel/v2/versions')
        if (!alive) return
        if (!response.ok) throw Error(response.message)
        setVersions(response.versions)
        const latest = response.versions[0]
        if (!plugin && latest && compareVersions(latest, current) < 0) {
          warn('版本列表暂未包含当前版本，可能尚未同步。请选择历史版本以回退，或稍后重试。')
        } else select(latest || '')
        if (!response.versions.length) warn('没有可校验的发行包，当前版本保持不变。')
      } catch (error) {
        if (!alive) return
        warn(error.message || '获取历史版本失败')
        if (plugin && !plugin.blocked) {
          setVersions([plugin.version])
          select(plugin.version)
        }
      }
    }
    void load()
    return () => {
      alive = false
      element?.close?.()
    }
  }, [])
  const action = current === target ? '重新安装' : '安装所选版本'
  return (
    <dialog
      aria-label={'选择版本 · ' + name}
      ref={dialog}
      onCancel={(e) => {
        e.preventDefault()
        if (!busy) onClose()
      }}
      style={{
        width: 'min(480px,94vw)',
        boxSizing: 'border-box',
        overflowWrap: 'anywhere',
        maxHeight: '90dvh',
        background: 'var(--ab-card,#fff)',
        color: 'var(--ab-text)',
        border: '1px solid var(--ab-line)',
        borderRadius: 16,
        padding: 'clamp(14px,4vw,24px)',
      }}
    >
      <h3 style={{ marginTop: 0 }}>{name} · 选择版本</h3>
      <div className="ab-version-pair">
        <div>
          当前版本
          <div className="ab-version-value" title={current}>
            {current || '未安装'}
          </div>
        </div>
        <label>
          目标版本
          <span className="ab-version-target">
            <select
              aria-label="目标版本"
              title={target}
              value={update.busy ? update.task.version : target}
              className="ab-select ab-version-value"
              disabled={busy || restart || !versions.length}
              onChange={(e) => {
                update.clear()
                select(e.target.value)
              }}
            >
              {!!versions.length && !target && <option value="" disabled>请选择历史版本</option>}
              {!versions.length && <option value="">{warning ? '暂无可选版本' : '读取中…'}</option>}
              {update.busy && !versions.includes(update.task.version) && (
                <option value={update.task.version}>{update.task.version}</option>
              )}
              {versions.map((v) => (
                <option key={v} value={v}>
                  {v}
                </option>
              ))}
            </select>
            <svg aria-hidden="true" width="16" height="16" viewBox="0 0 16 16">
              <path
                d="M4 6l4 4 4-4"
                stroke="currentColor"
                fill="none"
                strokeWidth="1.6"
                strokeLinecap="round"
                strokeLinejoin="round"
              />
            </svg>
          </span>
        </label>
      </div>
      {capabilities && <p>市场列出的用途与权限 · {capabilities}</p>}
      <p className="ab-muted">
        {!plugin && current === target && !restart && '重新安装仅恢复当前版本，不包含后续版本的修复。'}
        {plugin
          ? '社区插件未经人工审核。安装会覆盖本地文件，旧版本可能不兼容现有数据。'
          : '仅支持 DSH 配置档安装。更换版本将重载框架，历史版本可能无法读取新版数据。'}
        请先备份。
      </p>
      {warning && !restart && !update.busy && <p role="alert">{warning}</p>}
      {!plugin && <FrameworkUpdate update={update} />}
      {restart && (
        <div className="ab-flex" style={{ justifyContent: 'flex-end' }}>
          <Btn onClick={onClose}>知道了</Btn>
        </div>
      )}
      {!update.busy && !restart && (
        <div className="ab-flex" style={{ justifyContent: 'flex-end' }}>
          <Btn disabled={busy} kind="ghost" onClick={onClose}>
            取消
          </Btn>
          <Btn
            disabled={!target || busy}
            kind="primary"
            onClick={async () => {
              warn('')
              if (!plugin) return update.start(target)
              setBusy(true)
              try {
                await onConfirm(target)
                onClose()
              } catch (e) {
                warn(e.message || '安装失败，请检查当前版本')
                setBusy(false)
              }
            }}
          >
            {busy ? '正在安装…' : !target && !warning ? '读取中…' : action}
          </Btn>
        </div>
      )}
    </dialog>
  )
}
