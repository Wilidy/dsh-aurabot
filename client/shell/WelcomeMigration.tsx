import React, { useEffect, useRef, useState } from '../core/ui/react.ts'
import { Btn, Select } from '../core/ui/ui.ts'
import { get, post } from '../core/api/api.ts'
import { RollbackProgress, useRollbackProgress } from './V1Rollback.tsx'
import styles from './welcome-appearance.css'

const choices = [
  ['clear', '清除全部 V1 数据', '从 V2 默认设置开始，不沿用旧人格和历史记录。'],
  ['import', '保留并迁移数据', '只导入你勾选的内容，原文件仍留在原处。'],
  ['backup', '备份后迁移', '先保存完整的 V1 目录副本和压缩包，再导入所选内容。'],
  ['rollback', '取消迁移，回退到 V1', '保留旧数据，通过 DSH 重新安装 V1。'],
]
const fields = ['people', 'groups', 'entries', 'days', 'reminders']
function options(data, source) {
  if (!data) return []
  const rows = []
  const add = (key, label, hint = '') => rows.push({ key, label, hint })
  for (const card of data.cards) {
    const details = [
      card.appearance ? '外貌描述' : '',
      card.images ? card.images + ' 张参考图' : '',
    ].filter(Boolean)
    add('card:' + card.id, '人格卡 · ' + card.name, details.join(' · '))
  }
  for (const id of data.additions)
    add(
      'extra:' + id,
      '人格补全 · ' + (data.cards.find((c) => c.id === id)?.name || id),
      '主人约束、技能或自身经验',
    )
  if (source) {
    const labels = ['人物档案', '群印象', '普通记忆', '聊天记录', '未到期提醒']
    const hints = [
      '含长期印象、相处经验、人物关系和交流偏好',
      '含群内长期印象与相处经验',
      '',
      '',
      '仅交给所选机器人绑定的原主人，需启用预约提醒。',
    ]
    fields.forEach((key, i) => {
      if (source[key] && (key !== 'reminders' || source.canRemind))
        add(key, labels[i] + ' · ' + source[key] + [' 份', ' 份', ' 条', ' 天', ' 条'][i], hints[i])
    })
  }
  if (data.works.imagegen) add('imagegen', '历史画作 · ' + data.works.imagegen + ' 张')
  if (data.works['video-out']) add('video-out', '生成的视频 · ' + data.works['video-out'] + ' 个')
  for (const name of data.services)
    add(
      'service:' + name,
      '内置服务 · ' + name,
      name === '翻唱环境'
        ? '复用环境目录、音色及原路径下的 .pth 与 .index 模型。'
        : '包含已配置的地址和服务密钥。',
    )
  for (const file of data.scripts)
    add('script:' + file.slot, '本地脚本 · ' + file.file, '导入后可执行，依赖和环境文件不会导入。')
  return rows
}

export function WelcomeMigration({ visible, next, refresh }) {
  const dialog = useRef(null)
  const [preview, setPreview] = useState(null)
  const [persona, setPersona] = useState('')
  const [botId, setBotId] = useState('')
  const [activate, setActivate] = useState(false)
  const [excluded, setExcluded] = useState([])
  const [mode, setMode] = useState('')
  const [verify, setVerify] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [result, setResult] = useState(null)
  const [attempt, setAttempt] = useState(0)
  const [rollback, setRollback] = useState(null)
  const follow = (task) => {
    setMode('rollback')
    setRollback(task)
    setBusy(task.busy)
    if (task.restart) setResult(task)
    if (task.message) setError(task.message)
  }
  const watching = !!rollback?.busy
  useRollbackProgress(watching, follow)
  useEffect(() => {
    let alive = true
    get('/panel/v1/preview').then((data) => {
      if (!alive) return
      if (!data.ok) return setError(data.message || '旧数据检测失败')
      setPersona((data.memories.find((m) => m.id === data.current) || data.memories[0])?.id || '')
      setBotId(data.bots.length === 1 ? data.bots[0].id : '')
      setPreview(data)
      if (data.rollback?.busy || data.rollback?.restart) {
        setVerify('yes')
        follow(data.rollback)
      }
    })
    return () => {
      alive = false
    }
  }, [attempt])
  React.useLayoutEffect(() => {
    if (!visible) return
    if (preview && !preview.detected) {
      void next()
      return
    }
    const el = dialog.current
    el.showModal()
    return () => el.close()
  }, [visible, !!preview && !preview.detected])
  if (!visible || (preview && !preview.detected)) return null
  const source = preview?.memories.find((m) => m.id === persona)
  const rows = options(preview, source)
  const include = rows.map((row) => row.key).filter((k) => !excluded.includes(k))
  const needBot = fields.some((k) => include.includes(k))
  const useCurrent = include.includes('card:' + preview?.current)
  const scripts = include.some((k) => k.startsWith('script:'))
  const selecting = mode === 'backup' || mode === 'import'
  const backupOnly = mode === 'backup' && !rows.length
  const clearing = mode === 'clear'
  const rolling = mode === 'rollback'
  const toggle = (key, enabled) => {
    const keys = [key]
    if (!enabled && key.startsWith('card:')) keys.push('extra:' + key.slice(5))
    if (enabled && key.startsWith('extra:')) keys.push('card:' + key.slice(6))
    setExcluded(enabled ? excluded.filter((k) => !keys.includes(k)) : [...excluded, ...keys])
    if (!enabled && key === 'card:' + preview.current) setActivate(false)
    setVerify('')
  }
  const change = (value) => {
    setMode(value)
    setVerify('')
    setError('')
    dialog.current?.querySelector('section')?.scrollTo(0, 0)
  }
  const submit = async () => {
    setBusy(true)
    const data = await post('/panel/v1/import', {
      action: backupOnly ? 'backup' : selecting ? 'import' : mode,
      confirm: true,
      verify: clearing || rolling ? mode : undefined,
      include,
      trustScripts: scripts && verify === 'trust',
      backup: mode === 'backup',
      revision: preview.revision,
      persona: needBot ? persona : '',
      botId,
      activate: useCurrent && activate,
    })
    if (data.ok && rolling && data.rollback) return follow(data.rollback)
    if (data.ok) {
      setResult(data)
      if (selecting) await refresh().catch(() => setError('请刷新控制台查看导入结果。'))
    } else setError(data.message || '操作失败，请重新检测')
    setBusy(false)
  }
  const title = result
    ? backupOnly
      ? '备份完成'
      : clearing
        ? 'V1 数据已清除'
        : rolling
          ? 'V1 已安装，等待重启'
          : '迁移完成'
    : !preview
      ? '检测 V1 数据'
      : selecting
        ? '选择迁移内容'
        : clearing
          ? '确认清除 V1 数据'
          : rolling
            ? '回退到 V1 最新正式版'
            : '发现 V1 数据'
  return (
    <dialog
      ref={dialog}
      className="ab-welcome-appearance ab-v1"
      aria-labelledby="ab-migrate-title"
      onCancel={(e) => {
        e.preventDefault()
        if (!busy && !(result && rolling)) {
          if (result || !mode) next()
          else change('')
        }
      }}
    >
      <style>{styles}</style>
      <header>
        <h2 id="ab-migrate-title">{title}</h2>
        {preview && !result && (
          <p>
            {preview.count} 个旧文件 · {(preview.bytes / 1048576).toFixed(1)} MB
            {selecting ? ' · 已选 ' + include.length + ' / ' + rows.length + ' 项' : ''}
          </p>
        )}
      </header>
      <section className="ab-welcome-options ab-migrate" aria-live="polite">
        {error && (
          <div className="ab-v1-warning" role="alert">
            {error}
          </div>
        )}
        {result ? (
          <>
            {backupOnly ? (
              <>
                <p>已完整备份 V1 文件，没有导入任何数据。请妥善保管备份。</p>
                <code>{result.backup}</code>
              </>
            ) : clearing ? (
              <p>已清除 {result.cleared} 个 V1 文件。V2 设置和独立备份均已保留。</p>
            ) : rolling ? (
              <p>
                已保留两个版本的数据。当前宿主无法自动切换，请重启 DeepSeek Harness 以加载 V1。
              </p>
            ) : (
              <>
                <b>
                  新增 {result.cards} 张人格卡、{result.supplemented} 份人格补全、{result.people}{' '}
                  份人物档案、{result.groups} 份群印象
                </b>
                <span>
                  普通记忆 {result.entries} 条 · 聊天记录 {result.messages} 条 · 提醒{' '}
                  {result.queued} 条
                </span>
                <span>
                  画作 {result.paintings} 张 · 视频 {result.movies} 个 · 服务 {result.services} 项 ·
                  脚本 {result.scripts} 个
                </span>
                {result.backup && (
                  <div>
                    V1 副本和压缩包已单独保存。请妥善保管含有密钥的备份。
                    <code>{result.backup}</code>
                  </div>
                )}
                {result.overflow > 0 && (
                  <span>
                    {result.overflow} 份人格补全超过 12000 字限制，完整原文另存于对应人格目录的
                    supplement-v1-*.txt。
                  </span>
                )}
                {result.invalid > 0 && <span>忽略了 {result.invalid} 行损坏的聊天记录。</span>}
                {result.skipped > 0 && (
                  <span>已跳过 {result.skipped} 项重复、冲突或不可导入的数据。</span>
                )}
                {needBot && <span>目标机器人为 qq · {botId}。可在「记忆」查看人物与群印象。</span>}
                {result.synced < result.people && (
                  <small>部分档案文件未生成，可在人物墙打开人物卡目录重新生成。</small>
                )}
              </>
            )}
          </>
        ) : !preview ? (
          !error && '正在检查本机数据目录…'
        ) : !mode ? (
          <>
            <div className="ab-v1-warning">
              V2 重写了数据存储和消息发送逻辑。旧人格可能沿用 V1
              指令，导致回复发不出去。除非有重要数据需要保留，建议全部重置。
            </div>
            {preview.unreadable && (
              <p role="alert">
                部分数据无法读取。请关闭 V1
                并检查配置、人格卡和记忆库。当前可先备份原件，已暂停导入。
              </p>
            )}
            {choices
              .filter(([key]) => !preview.unreadable || key !== 'import')
              .map(([key, label, hint]) => (
                <button
                  type="button"
                  className="ab-v1-choice"
                  key={key}
                  onClick={() => change(key)}
                >
                  <strong>
                    {key === 'backup' && !rows.length ? '仅备份原件' : label}
                    {key === 'clear' && <em>推荐</em>}
                  </strong>
                  <small>
                    {key === 'backup' && !rows.length
                      ? '保存独立文件夹和压缩包，不向 V2 导入。'
                      : hint}
                  </small>
                </button>
              ))}
          </>
        ) : clearing || rolling ? (
          <>
            {clearing ? (
              <>
                <div className="ab-v1-warning">
                  这会永久删除下列 V1
                  文件和目录，包括旧备份、聊天、人格、脚本和插件数据。无法撤销。保留
                  V2、独立备份和其他未识别的文件。
                </div>
                <code>{preview.roots.join('、')}</code>
                <label>
                  请确认已关闭 V1，并输入「清除 V1」
                  <input
                    className="ab-input"
                    value={verify}
                    disabled={busy}
                    onChange={(e) => setVerify(e.target.value)}
                  />
                </label>
              </>
            ) : (
              <>
                <p>
                  保留两个版本的数据。通过 GitHub 镜像下载并校验最新 V1 正式版，安装后自动重载插件并打开 V1 概览。
                </p>
                {watching ? <RollbackProgress task={rollback} /> : null}
                <label>
                  <input
                    type="checkbox"
                    disabled={busy}
                    checked={!!verify}
                    onChange={(e) => setVerify(e.target.checked ? 'yes' : '')}
                  />{' '}
                  确认取消迁移并安装 V1
                </label>
              </>
            )}
          </>
        ) : (
          <>
            {mode === 'backup' && (
              <div className="ab-v1-warning">
                请先关闭 V1。共备份 {preview.backupCount} 个文件，保存到与 v2 平级的 v1-backups
                目录，包含未勾选项和私密配置。请预留约两倍空间。备份失败会停止导入。
                {preview.skipped > 0 &&
                  ` 另有 ${preview.skipped} 个软链接或特殊文件（多为模块依赖）不备份也不导入。`}
              </div>
            )}
            <small>
              同名不同内容的人格卡另存。已有档案、作品、脚本和冲突配置会跳过。旧人格的发消息指令可能失效，请检查后再启用。
            </small>
            {preview.memories.length > 0 && (
              <div className="ab-v1-selects">
                <label>
                  记忆来源人格
                  <Select
                    ariaLabel="记忆来源人格"
                    value={persona}
                    disabled={busy}
                    options={preview.memories.map((m) => ({
                      value: m.id,
                      label: m.name + '（' + m.id + '）' + (m.id === preview.current ? ' · 当前' : ''),
                    }))}
                    onChange={setPersona}
                  />
                </label>
                <label>
                  目标 QQ 机器人
                  <Select
                    ariaLabel="目标 QQ 机器人"
                    value={botId}
                    disabled={busy || !needBot}
                    options={[
                      { value: '', label: '请选择机器人' },
                      ...preview.bots.map((b) => ({ value: b.id, label: b.label })),
                    ]}
                    onChange={setBotId}
                  />
                </label>
              </div>
            )}
            {source?.reminders > 0 && !source.canRemind && (
              <small>检测到 {source.reminders} 条提醒，未找到原主人 QQ，无法安全转交。</small>
            )}
            {rows.length ? (
              <div>
                <div className="ab-v1-line">
                  <b>可导入的数据</b>
                  <Btn
                    small
                    kind="ghost"
                    disabled={busy}
                    onClick={() => {
                      setExcluded(include.length === rows.length ? rows.map((r) => r.key) : [])
                      setActivate(false)
                      setVerify('')
                    }}
                  >
                    {include.length === rows.length ? '取消全选' : '全选'}
                  </Btn>
                </div>
                {rows.map(({ key, label, hint }) => (
                  <label className="ab-v1-item" key={key}>
                    <input
                      type="checkbox"
                      checked={include.includes(key)}
                      disabled={busy}
                      onChange={(e) => toggle(key, e.target.checked)}
                    />
                    <span>
                      {label}
                      {hint && <small>{hint}</small>}
                    </span>
                  </label>
                ))}
              </div>
            ) : (
              <p>此来源没有可导入的内容。可以保留原文件，稍后再处理。</p>
            )}
            {useCurrent && (
              <label>
                <input
                  type="checkbox"
                  checked={activate}
                  disabled={busy}
                  onChange={(e) => setActivate(e.target.checked)}
                />{' '}
                同时启用 V1 当前人格
              </label>
            )}
            {scripts && (
              <label className="ab-v1-warning">
                <input
                  type="checkbox"
                  checked={!!verify}
                  disabled={busy}
                  onChange={(e) => setVerify(e.target.checked ? 'trust' : '')}
                />{' '}
                我信任选中的脚本，了解导入后 V2 可以执行它们。
              </label>
            )}
          </>
        )}
      </section>
      <footer>
        {result ? (
          rolling ? <strong>请重启 DSH，网页刷新无法切换插件版本。</strong> :
            <Btn kind="primary" onClick={next}>进入控制台</Btn>
        ) : (
          <>
            <Btn kind="ghost" disabled={busy} onClick={mode ? () => change('') : next}>
              {mode ? '返回' : '稍后处理'}
            </Btn>
            {error ? (
              <Btn
                disabled={busy}
                onClick={() => {
                  change('')
                  setPreview(null)
                  setExcluded([])
                  setActivate(false)
                  setAttempt(attempt + 1)
                }}
              >
                重新检测
              </Btn>
            ) : (
              mode && (
                <Btn
                  kind={clearing ? 'danger' : 'primary'}
                  disabled={
                    busy ||
                    (clearing
                      ? verify !== '清除 V1'
                      : rolling
                        ? !verify
                        : backupOnly
                          ? false
                          : !include.length || (needBot && !botId) || (scripts && !verify))
                  }
                  onClick={submit}
                >
                  {clearing
                    ? '永久清除'
                    : rolling
                      ? '回退到 V1'
                      : backupOnly
                        ? '开始备份'
                        : '开始迁移'}
                </Btn>
              )
            )}
          </>
        )}
      </footer>
    </dialog>
  )
}
