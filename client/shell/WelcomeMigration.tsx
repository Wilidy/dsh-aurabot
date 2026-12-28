import React, { useEffect, useRef, useState } from '../core/ui/react.ts'
import { DialogSurface } from '../openaffectui/ui/Modal.tsx'
import { Button } from '../openaffectui/ui/Button.tsx'
import { Btn, Select } from '../core/ui/ui.ts'
import { get, post } from '../core/api/api.ts'
import { RollbackProgress, useRollbackProgress } from './V1Rollback.tsx'
import { isPlatformConnection } from '../tabs/system/feed-model.ts'
import styles from './welcome-appearance.css'

const choices = [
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
  if (data.stickers) add('stickers', '本地表情包 · ' + data.stickers + ' 张', '保存到所选机器人图库，不同步到平台收藏。')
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

export function checkV1BeforeConnection(connections, checked: boolean) {
  return !checked && !connections?.some(row => row.configured !== false && isPlatformConnection(row))
}

export function WelcomeMigration({ visible, next, refresh, manual = false, connecting = false, onStarted = undefined }) {
  const dialog = useRef(null)
  const [detected, setDetected] = useState(false)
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
    setError('')
  }
  const watching = !!rollback?.busy
  useRollbackProgress(watching, follow)
  useEffect(() => {
    const controller = new AbortController()
    const { signal } = controller
    async function detect() {
      if (!manual) {
        const status = await get('/panel/v1/detected', signal)
        if (signal.aborted || !status?.ok || status.detected !== true) return status
        setDetected(true)
      }
      return get('/panel/v1/preview', signal)
    }
    detect().then(data => {
      if (signal.aborted) return
      if (!data?.ok || typeof data.detected !== 'boolean') return setError(data?.message || 'V1 数据检测失败，请重新检测。')
      if (!data.detected) {
        if (manual) return setError('未检测到 V1 数据。请确认 V1 的 config.json 或 personas 文件夹位于当前版本数据文件夹的上一级。')
        return setPreview({ detected: false })
      }
      setPersona((data.memories.find((m) => m.id === data.current) || data.memories[0])?.id || '')
      setBotId(data.bots.length === 1 ? data.bots[0].id : '')
      setExcluded(data.scripts.map(file => 'script:' + file.slot))
      setPreview(data)
      if (data.rollback?.busy || data.rollback?.restart || data.rollback?.pendingReload) {
        setVerify('yes')
        follow({ ...data.rollback, busy: data.rollback.busy || data.rollback.pendingReload })
      }
    }).catch(() => {
      if (!signal.aborted) setError('无法读取 V1 数据预览，请重新检测。')
    })
    return () => controller.abort()
  }, [attempt, manual])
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
  const needMemory = fields.some((k) => include.includes(k))
  const needBot = needMemory || include.includes('stickers')
  const useCurrent = include.includes('card:' + preview?.current)
  const scripts = include.some((k) => k.startsWith('script:'))
  const selecting = mode === 'backup' || mode === 'import'
  const backupOnly = mode === 'backup' && !rows.length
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
      background: !!onStarted && selecting && !backupOnly,
      confirm: true,
      verify: rolling ? mode : undefined,
      include,
      trustScripts: scripts && verify === 'trust',
      backup: mode === 'backup',
      revision: preview.revision,
      persona: needMemory ? persona : '',
      botId,
      activate: useCurrent && activate,
    })
    if (data.ok && rolling && data.rollback) return follow(data.rollback)
    if (data.ok && data.jobId && onStarted) {
      onStarted(data.jobId)
      next()
      return
    }
    if (data.ok) {
      setResult(data)
      if (selecting) await refresh().catch(() => setError('请刷新控制台查看导入结果。'))
    } else setError(data.message || '操作失败，请重新检测')
    setBusy(false)
  }
  const title = result
    ? backupOnly
      ? '备份完成'
      : rolling
        ? 'V1 已安装，等待重启'
        : '迁移完成'
    : !preview && !detected
      ? '检测 V1 数据'
      : selecting
        ? '选择迁移内容'
        : rolling
          ? '回退到 V1 最新正式版'
          : manual ? '导入 V1 数据' : '检测到 V1 数据，是否导入？'
  return (
    <DialogSurface
      elementRef={dialog}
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
        {preview?.stickerIndexError && <p role="alert">无法读取 V1 表情库索引，表情包暂时无法导入。其他项目可继续。</p>}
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
            ) : rolling ? (
              <RollbackProgress task={result} />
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
                  脚本 {result.scripts} 个 · 表情包 {result.stickers || 0} 张
                </span>
                {!!result.stickerFailures && <span role="alert">{result.stickerFailures} 张表情包未导入，请检查原图。</span>}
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
          !error && <div className="ab-v1-line" role="status"><i className="ab-spin" aria-hidden />{detected ? '正在统计可导入的内容…' : '正在检查本机数据目录…'}</div>
        ) : !mode ? (
          <>
            {!!rows.length && <p>可选内容包括{[...new Set(rows.map(r => r.label.split(' · ')[0]))].join('、')}。</p>}
            <div className="ab-v1-warning">
              导入前请停止 V1 实例并备份数据。旧人格可能使用 V1 指令，启用前请检查。{!manual && '机器人仍需重新接入。'}
            </div>
            {preview.unreadable && (
              <p role="alert">
                部分数据无法读取。请关闭 V1
                并检查配置、人格卡和记忆库。当前可先备份原件，已暂停导入。
              </p>
            )}
            {choices
              .filter(([key]) => (!manual || key !== 'rollback') && (!preview.unreadable || key !== 'import'))
              .map(([key, label, hint]) => (
                <Button variant="plain"
                  type="button"
                  className="ab-v1-choice"
                  key={key}
                  onClick={() => change(key)}
                >
                  <strong>{key === 'backup' && !rows.length ? '仅备份原件' : label}</strong>
                  <small>
                    {key === 'backup' && !rows.length
                      ? '保存独立文件夹和压缩包，不向 V2 导入。'
                      : hint}
                  </small>
                </Button>
              ))}
          </>
        ) : rolling ? (
          <>
            <p>
              保留两个版本的数据。通过 GitHub 镜像下载并校验最新 V1 正式版，安装后自动重载插件并打开
              V1 概览。
            </p>
            {rollback ? <RollbackProgress task={rollback} /> : null}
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
        ) : (
          <>
            {mode === 'backup' && (
              <div className="ab-v1-warning">
                请先关闭 V1。共备份 {preview.backupCount} 个文件，保存到当前版本数据目录旁的 v1-backups
                目录，包含未勾选项和私密配置。请预留约两倍空间。备份失败会停止导入。
              </div>
            )}
            <small>
              同名不同内容的人格卡另存。已有档案、作品、脚本和冲突配置会跳过。旧人格的发消息指令可能失效，请检查后再启用。
            </small>
            {onStarted && !backupOnly && <p>确认后会在后台导入，你可以继续{connecting ? '接入机器人' : '新手引导'}。如有未完成的项目，会单独提示。</p>}
            {needMemory && <small>每次导入一个来源人格的记忆和记录。勾选对应人格卡时归入该卡，否则归入当前人格。其他人格可在「备份」中继续导入。</small>}
            {preview.bots.length > 0 && (
              <div className="ab-v1-selects">
                {!!preview.memories.length && <label>
                  记忆来源人格
                  <Select
                    ariaLabel="记忆来源人格"
                    value={persona}
                    disabled={busy}
                    options={preview.memories.map((m) => ({
                      value: m.id,
                      label:
                        m.name + '（' + m.id + '）' + (m.id === preview.current ? ' · 当前' : ''),
                    }))}
                    onChange={id => { setPersona(id); setVerify('') }}
                  />
                </label>}
                <label>
                  目标 QQ 机器人
                  <Select
                    ariaLabel="目标 QQ 机器人"
                    value={botId}
                    disabled={busy || !needBot || !preview.bots.length}
                    placeholder={preview.bots.length ? '请选择机器人' : '暂无可选机器人'}
                    options={preview.bots.map((b) => ({ value: b.id, label: b.label }))}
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
          rolling ? (
            <strong>请重启 DSH，网页刷新无法切换插件版本。</strong>
          ) : (
            <Btn kind="primary" onClick={next}>
              {manual ? '完成' : connecting ? '继续接入机器人' : '进入控制台'}
            </Btn>
          )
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
                  setDetected(false)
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
                  kind="primary"
                  disabled={
                    busy ||
                    (rolling
                      ? !verify
                      : backupOnly
                        ? false
                        : !include.length || (needBot && !botId) || (scripts && !verify))
                  }
                  onClick={submit}
                >
                  {rolling ? '回退到 V1' : backupOnly ? '开始备份' : onStarted ? '确认导入并继续' : '开始迁移'}
                </Btn>
              )
            )}
          </>
        )}
      </footer>
    </DialogSurface>
  )
}
