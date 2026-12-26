import React, { useState, useEffect, Fragment } from '../../../../client/core/ui/react.ts'
import { FieldControl } from '../../../../client/openaffectui/ui/FieldControl.tsx'
import { Button } from '../../../../client/openaffectui/ui/Button.tsx'
import { get, post } from '../../../../client/core/api/api.ts'
import { fmtBytes, fmtDur, setPath } from '../../../../client/core/ui/format.ts'
import { Btn, Card, Row, Select, cx } from '../../../../client/core/ui/ui.ts'

function RootPicker({ draft, setDraft, s }) {
  const val = draft.song.root || ''
  const cur = val || s.defaultRoot
  const [drives, setDrives] = useState([])
  const [chk, setChk] = useState(null)
  useEffect(() => {
    if (s.offline) return
    get('/song/drives')
      .then((r) => setDrives(r?.list || []))
      .catch(() => {})
  }, [s.offline])
  useEffect(() => {
    if (s.offline || !cur) {
      setChk(null)
      return
    }
    const t = setTimeout(
      () =>
        get('/song/root/check?path=' + encodeURIComponent(cur))
          .then(setChk)
          .catch(() => {}),
      300,
    )
    return () => clearTimeout(t)
  }, [cur, s.offline])
  const pick = (root) => setDraft(setPath(draft, 'song.root', root === s.defaultRoot ? '' : root))
  return (
    <div className="song-path">
      <div className="ab-drives">
        <Button variant="plain"
          type="button"
          className={cx('ab-drive', !val && 'on')}
          onClick={() => pick(s.defaultRoot)}
        >
          <b>默认位置</b>
          <small>{s.defaultRoot}</small>
        </Button>
        {drives.map((d) => (
          <Button variant="plain"
            key={d.drive}
            type="button"
            className={cx(
              'ab-drive',
              val.toLowerCase() === d.root.toLowerCase() && 'on',
              d.freeGB < 10 && 'low',
            )}
            onClick={() => pick(d.root)}
          >
            <b>{d.drive + ' 盘'}</b>
            <small>{'剩 ' + d.freeGB + ' GB / 共 ' + Math.round(d.totalGB) + ' GB'}</small>
            <span className="bar">
              <i
                style={{
                  width: Math.round((1 - d.freeGB / d.totalGB) * 100) + '%',
                }}
              />
            </span>
          </Button>
        ))}
      </div>
      <FieldControl
        className="ab-input wide song-options"
        value={val}
        data-empty={val == null || val === '' || undefined}
        placeholder={'或者自己填路径，留空 = 默认位置（' + s.defaultRoot + '）'}
        onChange={(e) => setDraft(setPath(draft, 'song.root', e.target.value))}
      />
      {chk ? (
        <div className="ab-small" data-path-status={!chk.ok || chk.warn ? 'warn' : 'ready'}>
          {!chk.ok
            ? chk.message
            : [
                '装在 ' + cur,
                chk.freeGB !== null ? '这个盘还剩 ' + chk.freeGB + ' GB' : '',
                chk.warn,
              ]
                .filter(Boolean)
                .join('；')}
        </div>
      ) : null}
      {val && val !== s.root && s.voices.length ? (
        <div className="ab-muted ab-small song-caption">
          换位置后，已导入的音色要重新导入（或把原来的 models 文件夹搬过去）
        </div>
      ) : null}
    </div>
  )
}

function InstallProgress({ inst }) {
  const pr = inst.progress
  const now = Date.now()
  const steps = inst.steps || []
  return (
    <div className="ab-install">
      <div className="ab-install-steps">
        {steps.map((name, i) => (
          <div
            key={i}
            className={cx('st', i < inst.stepIndex && 'done', i === inst.stepIndex && 'on')}
            title={name}
          >
            <i>{i < inst.stepIndex ? '✓' : i + 1}</i>
            <span>{name.replace(/（.*?）/g, '')}</span>
          </div>
        ))}
      </div>
      <div className="ab-flex song-step">
        <i className="ab-spin" />
        <b>{'第 ' + (inst.stepIndex + 1) + ' / ' + steps.length + ' 步：' + inst.step}</b>
        <div className="ab-spacer" />
        <span className="ab-muted ab-small">
          {'这一步 ' + fmtDur(now - inst.stepAt) + ' · 总共 ' + fmtDur(now - inst.startedAt)}
        </span>
      </div>
      {inst.stepHint ? (
        <div className="ab-muted ab-small song-caption">{'预计：' + inst.stepHint}</div>
      ) : null}
      {pr && pr.kind === 'download' ? (
        <div className="ab-install-dl">
          <div>
            <small>已下载</small>
            <b>{fmtBytes(pr.done)}</b>
          </div>
          <div>
            <small>当前网速</small>
            <b data-slow={pr.speed < 20 * 1024 || undefined}>{fmtBytes(pr.speed) + '/s'}</b>
          </div>
          {pr.speed < 20 * 1024 ? (
            <div className="ab-small song-warning">
              很慢的话：打开「用国内镜像下载」后重新点安装（已下好的不会重下），或者开着代理
            </div>
          ) : null}
        </div>
      ) : null}
      {pr && pr.kind === 'file' && pr.total ? (
        <div className="song-section">
          <div className="ab-flex ab-small">
            <span>{pr.name}</span>
            <div className="ab-spacer" />
            <span>
              {fmtBytes(pr.done) +
                ' / ' +
                fmtBytes(pr.total) +
                '（' +
                Math.round((pr.done / pr.total) * 100) +
                '%）'}
            </span>
          </div>
          <div className="ab-mood song-detail">
            <i style={{ width: Math.round((pr.done / pr.total) * 100) + '%' }} />
          </div>
        </div>
      ) : null}
    </div>
  )
}

const SONG_PARTS = [
  ['python', '宿主 Python', '自动检测本机的 Python 3'],
  ['venv', '翻唱虚拟环境', 'Python 3.12 · 运行翻唱工具'],
  ['applio', 'Applio', 'RVC 音色转换引擎'],
  ['separator', '人声分离', '拆分人声和伴奏'],
  ['ffmpeg', 'FFmpeg', '由 FFmpeg 服务提供混音与编码'],
  ['weights', '预训练文件', '提取音高和音色特征'],
  ['separatorModel', '人声分离模型', '识别人声轨道'],
]

function PartRow({ name, description, ready, pending = '待安装' }) {
  return (
    <li className="ab-song-part">
      <div>
        <b>{name}</b>
        <small>{description}</small>
      </div>
      <span className={cx('ab-part-state', ready && 'ready')}>{ready ? '✓ 已就绪' : pending}</span>
    </li>
  )
}

export function SongInstallation({ f, status, load, draft, setDraft, saved, toast, st }) {
  return (
    <Card
      title="翻唱"
      right={f.sw('song.enabled')}
      desc="让ta用自己的声音唱歌：点歌 → 从网易云下载 → 分离人声和伴奏 → 用 RVC 换成ta的声音 → 混音 → 发语音条。支持语音的平台可以直接点歌。开启插件指令后，也可使用 /sing 歌名。"
    >
      <div className={cx('ab-note', status.ready ? '' : 'warn')}>
        <div className="ab-flex" style={{ gap: 8, flexWrap: 'wrap' }}>
          <span>{status.message}</span>
          {status.offline ? (
            <Btn small kind="ghost" onClick={load}>
              重新检测
            </Btn>
          ) : null}
        </div>
      </div>
      <ul className="ab-song-parts" aria-label="安装部件">
        {SONG_PARTS.map(([key, name, description]) => (
          <PartRow
            key={key}
            name={name}
            description={description}
            ready={Boolean(status.parts?.[key])}
            pending={key === 'python' || key === 'ffmpeg' ? '未就绪' : '待安装'}
          />
        ))}
        <PartRow
          name="音色模型"
          description={
            status.voices.length ? status.voices.map((v) => v.id).join('、') : '可在下方导入音色'
          }
          ready={status.voices.length > 0}
          pending="待导入"
        />
      </ul>
      {status.install?.running ? null : (
        <div className="song-step">
          <Row label="装到哪里" hint="装完约 8 GB，音色模型也放这里。改了要先保存设置再点安装">
            <RootPicker draft={draft} setDraft={setDraft} s={status} />
          </Row>
          <Row
            label="下载源"
            hint="自动：安装前先测一下，官方源慢就用国内镜像（阿里云 / 南京大学 / npmmirror）"
          >
            <Select
              value={draft.song.pypiMirror || 'auto'}
              onChange={(v) => setDraft(setPath(draft, 'song.pypiMirror', v))}
              options={[
                { value: 'auto', label: '自动（推荐）' },
                { value: 'cn', label: '一直用国内镜像' },
                { value: 'off', label: '只用官方源' },
              ]}
            />
          </Row>
        </div>
      )}
      <div className="ab-song-install-actions">
        <Btn
          kind="primary"
          small
          disabled={
            status.offline ||
            status.install?.running ||
            (draft.song.root || '') !== (saved.root || '')
          }
          onClick={async () => {
            const r = await post('/song/install')
            toast(r.message)
            setTimeout(load, 800)
          }}
        >
          {status.install?.running ? (
            <Fragment>
              <i className="ab-spin" />
              {' 正在安装…'}
            </Fragment>
          ) : Object.keys(status.parts || {}).length &&
            Object.values(status.parts).every(Boolean) ? (
            '重新检查 / 修复安装'
          ) : (
            '一键安装'
          )}
        </Btn>
        <span className="ab-muted ab-small">
          {(draft.song.root || '') !== (saved.root || '') ? (
            '安装位置改了，先保存设置'
          ) : status.root ? (
            <Fragment>
              {'安装目录 '}
              <code>{status.root}</code>
            </Fragment>
          ) : null}
        </span>
      </div>
      {status.install?.running ? <InstallProgress inst={status.install} /> : null}
      {status.install?.ok === true && !status.install?.running ? (
        <div className="ab-note song-options">{'✓ ' + status.install.message}</div>
      ) : null}
      {status.install?.log?.length ? (
        <details className="song-options">
          <summary className="ab-muted ab-small song-clickable">详细日志</summary>
          <div className="ab-logs song-install-log">
            {status.install.log.slice(-20).join('\n')}
          </div>
        </details>
      ) : null}
      {status.install?.ok === false && !status.install?.running ? (
        <div className="ab-note err song-options">
          <div>{status.install.message}</div>
          <div className="ab-flex song-options">
            <Btn
              small
              kind="primary"
              onClick={async () => {
                const r = await post('/song/install')
                toast(r.message)
                setTimeout(load, 800)
              }}
            >
              再试一次
            </Btn>
            <Btn
              small
              onClick={() => {
                try {
                  navigator.clipboard.writeText(
                    [
                      'Aurabot ' + st.version + ' 翻唱安装失败',
                      status.install.message,
                      '',
                      status.install.error || '',
                      '',
                      ...(status.install.log || []).slice(-30),
                    ].join('\n'),
                  )
                  toast('报错复制好了，发给作者就行', 'ok')
                } catch (e) {
                  toast('复制失败，展开「详细日志」手动复制吧', 'err')
                }
              }}
            >
              复制报错
            </Btn>
            <span className="ab-muted ab-small">已经下好的部分不会重下</span>
          </div>
        </div>
      ) : null}
    </Card>
  )
}
