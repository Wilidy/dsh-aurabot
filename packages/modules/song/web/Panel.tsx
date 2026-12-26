import styles from './panel.css'
import React, { useState, useEffect } from '../../../../client/core/ui/react.ts'
import { FieldControl } from '../../../../client/openaffectui/ui/FieldControl.tsx'
import { get, post } from '../../../../client/core/api/api.ts'
import { setPath, timeAgo } from '../../../../client/core/ui/format.ts'
import { Btn, Card, Empty, Row, Select, useField } from '../../../../client/core/ui/ui.ts'
import { SongInstallation } from './Installation.tsx'
import { VoiceImport } from './VoiceImport.tsx'

const FALLBACK_SONG_STATUS = {
  offline: true,
  ok: false,
  ready: false,
  enabled: false,
  message: '翻唱插件尚未启动，配置项可先修改并保存；启用插件后将自动检测本地环境与音色。',
  root: '',
  defaultRoot: '',
  parts: {},
  voices: [],
  targets: [],
  separatorLinks: [],
  install: { running: false, ok: null, message: '', log: [], steps: [], stepIndex: 0 },
  current: null,
  queue: [],
  history: [],
}

function Song({ st, draft: rootDraft, setDraft: saveDraft, toast, go }) {
  const saved = { ...st.config.song, ...st.config.ext?.song }
  const song = { ...rootDraft.song, ...rootDraft.ext?.song }
  const draft = { song }
  const setDraft = (next) => {
    const patch = Object.fromEntries(
      Object.keys(next.song)
        .filter((key) => next.song[key] !== song[key])
        .map((key) => [key, next.song[key]]),
    )
    saveDraft({
      ...rootDraft,
      ext: { ...rootDraft.ext, song: { ...rootDraft.ext?.song, ...patch } },
    })
  }
  const [recipient, setRecipient] = useState('')

  const f = useField(draft, setDraft)
  const songMod = (st.modules || []).find((m) => m.id === 'song')
  const songRunning = Boolean(songMod?.running)
  const [s, setS] = useState(() => st.song || null)
  const [loading, setLoading] = useState(() => !st.song)
  const [q, setQ] = useState('')
  const [found, setFound] = useState(null)
  const [pitch, setPitch] = useState(saved.pitch || 0)
  const [startSec, setStartSec] = useState('')
  const [durationSec, setDurationSec] = useState('')
  const [acct, setAcct] = useState(null)
  const load = () =>
    get('/song/status')
      .then((r) => {
        if (r && r.ok) {
          setS(r)
        } else {
          setS((prev) =>
            prev && !prev.offline && songRunning
              ? prev
              : {
                  ...FALLBACK_SONG_STATUS,
                  message: songRunning
                    ? r?.message || '暂时无法读取翻唱状态，请点击重试。'
                    : '翻唱插件当前未启用，配置项可先修改并保存；启用后将自动加载本地安装与音色状态。',
                },
          )
        }
      })
      .catch(() => {
        setS((prev) =>
          prev && !prev.offline && songRunning
            ? prev
            : {
                ...FALLBACK_SONG_STATUS,
                message: songRunning
                  ? '暂时无法连接翻唱状态接口，请点击重试。'
                  : '翻唱插件当前未启用，配置项可先修改并保存；启用后将自动加载本地安装与音色状态。',
              },
        )
      })
      .finally(() => setLoading(false))

  useEffect(() => {
    load()
    const busy = s && !s.offline && (s.install?.running || s.current || s.queue?.length)
    if (!busy) return
    const t = window.setInterval(load, 3000)
    return () => clearInterval(t)
  }, [songRunning, s && s.install?.running, s && Boolean(s.current), s && s.queue?.length])
  if (!s && loading) return <Empty icon="⏳" text="加载中…" />
  const status = s || FALLBACK_SONG_STATUS
  const search = async () => {
    if (!q.trim()) return
    setFound(null)
    const r = await get('/song/search?q=' + encodeURIComponent(q))
    setFound(r.list || [])
    if (!r.ok) toast(r.message, 'err')
  }
  const targets = (status.targets || []).map((t) => ({
    value: JSON.stringify(t),
    label: t.platform + ' · ' + t.botId + ' → ' + t.id,
  }))
  const selected = targets.some((row) => row.value === recipient)
    ? recipient
    : targets.length === 1
      ? targets[0].value
      : ''
  const validSegment =
    (startSec === '' ||
      (Number.isSafeInteger(Number(startSec)) &&
        Number(startSec) >= 0 &&
        Number(startSec) <= 86400)) &&
    (durationSec === '' ||
      (Number.isSafeInteger(Number(durationSec)) &&
        Number(durationSec) > 0 &&
        Number(durationSec) <= saved.maxVoiceSec))
  const sing = async (song) => {
    if (!validSegment || !selected) return
    const r = await post('/song/request', {
      target: JSON.parse(selected),
      songId: song.id,
      song: song.name,
      pitch,
      ...(startSec !== '' ? { startSec: Number(startSec) } : {}),
      ...(durationSec !== '' ? { durationSec: Number(durationSec) } : {}),
    })
    toast(r.message, r.ok ? 'ok' : 'err')
    load()
  }
  const voices = (status.voices || []).map((v) => ({
    value: v.id,
    label: v.id,
    desc: v.hasIndex ? '带 .index' : '',
  }))
  return (
    <div className="ab-grid ab-song-panel">
      <style>{styles}</style>
      <SongInstallation {...{ f, status, load, draft, setDraft, saved, toast, st }} />
      <VoiceImport s={status} toast={toast} onChange={load} go={go} />
      <Card title="声音" desc="用哪个音色唱、默认变调和语音条的长度。">
        <Row label="音色">
          {voices.length ? (
            <Select
              value={draft.song.voice || (voices[0] && voices[0].value)}
              options={voices}
              onChange={(v) => setDraft(setPath(draft, 'song.voice', v))}
            />
          ) : (
            <span className="ab-muted">还没有模型</span>
          )}
        </Row>
        <Row
          label="自动定变调"
          hint="没指定变调时，先听原唱人声是男声还是女声，再按下面的声线定 0 / +12 / -12（只升降整八度，不和伴奏跑调）"
        >
          {f.sw('song.autoPitch')}
        </Row>
        <Row label="她的声线" hint="当前音色是女声还是男声，自动定变调按这个算">
          {f.choices('song.selfVoice', [
            { value: 'female', label: '女声' },
            { value: 'male', label: '男声' },
          ])}
        </Row>
        <Row label="默认变调" hint="自动定变调关着、或者测不出原唱音高时用；面板试唱也按这个">
          {f.range('song.pitch', -12, 12, 1, (v) => (v > 0 ? '+' : '') + v + ' 半音')}
        </Row>
        <Row label="语音条最长" hint="歌比这个长就截一段">
          {f.range('song.maxVoiceSec', 30, 300, 10, (v) => v + ' 秒')}
        </Row>
        <Row label="截哪一段">
          {f.choices('song.clipStart', [
            {
              value: 'auto',
              label: '副歌附近',
              desc: '自动分析音量和重复段找副歌入口（分析失败回退约 30%）',
            },
            { value: 'head', label: '从头开始' },
          ])}
        </Row>
        <Row label="人声音量">
          {f.range('song.vocalVolume', 0.2, 2, 0.05, (v) => Math.round(v * 100) + '%')}
        </Row>
        <Row label="伴奏音量">
          {f.range('song.instVolume', 0.1, 2, 0.05, (v) => Math.round(v * 100) + '%')}
        </Row>
        <Row label="限制点歌权限" hint="翻唱需要二级及以上。开启后仅限四级及以上或单独授权的私聊用户。">
          {f.sw('song.ownerOnly')}
        </Row>
      </Card>
      <Card title="网易云" desc="不登录也能唱免费歌；会员歌、版权歌要填网易云的 Cookie。">
        <Row
          label="Cookie（MUSIC_U）"
          hint="电脑浏览器登录 music.163.com → F12 → 应用 / 存储 → Cookie → 复制 MUSIC_U 的值。"
        >
          {f.text('song.neteaseCookie', {
            type: 'password',
            size: 'wide',
            placeholder: '没有就留空',
          })}
        </Row>
        <div className="ab-flex song-hint">
          <Btn
            small
            onClick={async () => {
              const r = await get('/song/account')
              setAcct(r)
            }}
          >
            检查登录
          </Btn>
          {acct ? (
            <span className="ab-small" data-account-status={acct.ok ? 'ready' : 'warn'}>
              {acct.ok
                ? '已登录：' +
                  acct.nickname +
                  (acct.vip ? '（会员）' : '（不是会员，只能下免费歌）')
                : acct.message}
            </span>
          ) : null}
        </div>
      </Card>
      <Card title="试唱" desc="选定接收账号后，制作好的语音会发到主人私聊。">
        <Row label="接收账号">
          <Select
            value={selected}
            onChange={setRecipient}
            options={[
              {
                value: '',
                label: targets.length ? '选择主人私聊' : '暂无已上线的机器人',
              },
              ...targets,
            ]}
          />
        </Row>
        <div className="ab-flex">
          <FieldControl
            className="ab-input song-account-input"
            placeholder="歌名，可以带歌手：小幸运 田馥甄"
            value={q}
            data-empty={q == null || q === '' || undefined}
            onChange={(e) => setQ(e.target.value)}
            onKeyDown={(e) => e.key === 'Enter' && search()}
          />
          <Btn small onClick={search} disabled={!q.trim()}>
            搜索
          </Btn>
          <span className="ab-muted ab-small">变调</span>
          <FieldControl
            className="ab-input sm"
            type="number"
            min={-24}
            max={24}
            value={pitch}
            data-empty={pitch == null || pitch === '' || undefined}
            onChange={(e) => setPitch(Number(e.target.value) || 0)}
          />
        </div>
        <Row
          className="ab-field-pair"
          label="这次唱哪一段"
          hint={`都留空沿用上方设置；只填时长就从头唱。本次最长 ${saved.maxVoiceSec} 秒，改上限要先保存。`}
        >
          <FieldControl
            className="ab-input sm"
            type="number"
            min={0}
            max={86400}
            step={1}
            aria-label="开始秒数"
            placeholder="开始秒数"
            value={startSec}
            data-empty={startSec == null || startSec === '' || undefined}
            onChange={(e) => setStartSec(e.target.value)}
          />
          <span className="ab-muted">秒起，唱</span>
          <FieldControl
            className="ab-input sm"
            type="number"
            min={1}
            max={saved.maxVoiceSec}
            step={1}
            aria-label="片段时长"
            placeholder="时长"
            value={durationSec}
            data-empty={durationSec == null || durationSec === '' || undefined}
            onChange={(e) => setDurationSec(e.target.value)}
          />
          <span className="ab-muted">秒</span>
        </Row>
        {!validSegment ? (
          <div className="ab-note warn" role="alert">
            开始位置填非负整数；时长填正整数，不能超过已保存的最长时长。
          </div>
        ) : null}
        {found === null ? null : found.length === 0 ? (
          <div className="ab-muted song-options">没搜到</div>
        ) : (
          <table className="ab-table song-section">
            <tbody>
              {found.map((x) => (
                <tr key={x.id}>
                  <td>
                    {x.name}
                    {x.vip ? <span className="ab-badge song-inline-note">会员</span> : null}
                  </td>
                  <td className="ab-muted">{x.artists}</td>
                  <td className="ab-muted">
                    {Math.floor(x.durationSec / 60) +
                      ':' +
                      String(x.durationSec % 60).padStart(2, '0')}
                  </td>
                  <td>
                    <Btn
                      small
                      kind="primary"
                      disabled={!status.ready || !draft.song.enabled || !validSegment}
                      onClick={() => sing(x)}
                    >
                      唱给我听
                    </Btn>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
        {!draft.song.enabled ? (
          <div className="ab-muted ab-small song-options">先打开上面的「翻唱」开关并保存。</div>
        ) : null}
        {status.current ? (
          <div className="ab-note song-section">
            <i className="ab-spin" />
            {' 正在唱「' +
              status.current.title +
              '」：' +
              status.current.stage +
              (status.current.clip
                ? `（第 ${status.current.clip.startSec} 秒起，最多 ${status.current.clip.durationSec} 秒）`
                : '') +
              (status.queue.length ? '（后面还有 ' + status.queue.length + ' 首）' : '')}
          </div>
        ) : null}
        {status.history.length ? (
          <div className="ab-list song-section">
            {status.history.map((x, i) => (
              <div key={i} className="ab-li">
                <div className="meta">{timeAgo(x.at)}</div>
                <div className="body">
                  {(x.ok ? '✓ ' : '✗ ') +
                    x.title +
                    (x.voice
                      ? ' · ' + x.voice + (x.pitch ? ' ' + (x.pitch > 0 ? '+' : '') + x.pitch : '')
                      : '')}
                  <div className="ab-muted ab-small">
                    {(x.clip
                      ? `第 ${x.clip.startSec} 秒起，最多 ${x.clip.durationSec} 秒 · `
                      : '') + x.message}
                  </div>
                </div>
              </div>
            ))}
          </div>
        ) : null}
      </Card>
    </div>
  )
}

export { Song }
