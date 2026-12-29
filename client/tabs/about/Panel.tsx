import { UpdateNotes } from '../overview/UpdateNotes.tsx'
import React from '../../core/ui/react.ts'
import { Button } from '../../openaffectui/ui/Button.tsx'
import { useState, useEffect } from '../../core/ui/react.ts'
import { get } from '../../core/api/api.ts'
import { Btn, Card, ValueSwap, VersionText, FlowNumber } from '../../core/ui/ui.ts'
import type { Machine } from '../../shell/environment.ts'
import styles from './panel.css'
import { AccountFace } from '../../core/ui/AccountFace.tsx'
import { buildBotMoodRows } from '../../core/ui/bot-mood.ts'
import { uptimeParts } from './uptime.ts'
import { fitAboutScreens } from './screens.ts'
import { Surface } from '../../openaffectui/ui/Surface'

function RunClock({ start }) {
  const [now, setNow] = useState(Date.now)
  useEffect(() => {
    if (!start) return
    const timer = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(timer)
  }, [start])
  const value = uptimeParts(start, now)
  if (!value) return <>—</>
  return <>{value.elapsed && <span>{value.elapsed}</span>}<b aria-label={value.clock}>{value.clock.split(':').map((part, i) => <React.Fragment key={i}>
    {i > 0 && ':'}<FlowNumber value={Number(part)} minDigits={2} group={false} />
  </React.Fragment>)}</b></>
}

function About({ st, openLayoutTour, toast }) {
  const first = React.useRef(null)
  const resources = React.useRef(null)
  React.useLayoutEffect(() => fitAboutScreens(first.current), [])
  const [storage, setStorage] = useState('—'),
    [copied, setCopied] = useState('')
  const [machine, setMachine] = useState(null as Machine | null)
  useEffect(() => {
    let mounted = true
    get('/panel/machine')
      .then((result) => {
        if (mounted && result?.ok) setMachine(result.machine)
      })
      .catch(() => {})
    get('/modules')
      .then((r) => {
        if (mounted && r.dir) setStorage(r.dir.replace(/[\\/]modules[\\/]?$/, ''))
      })
      .catch(() => {})
    return () => {
      mounted = false
    }
  }, [])
  useEffect(() => {
    if (copied) {
      const timer = setTimeout(() => setCopied(''), 1600)
      return () => clearTimeout(timer)
    }
  }, [copied])
  const repo = 'https://github.com/aureth-labs/dsh-aurabot'
  const mods = 'https://github.com/shangxueink/dsh-aurabot-qq-market-dev-plugins'

  const fallbackCoders = [
    'accomplish07zrh-eng',
    'baihengaead',
    'RookieApe-tao',
    'GitNekopedia',
    'Chsw-CC',
    'chsw',
    'Emotionana',
    'Nightc-c',
    'Fallen-plum-blossom',
  ]
  const [remote, setRemote] = useState(null)
  const [wallReady, setWallReady] = useState(false)
  const [wallFailed, setWallFailed] = useState(false)
  const [showContributors, setShowContributors] = useState(false)
  useEffect(() => {
    const section = resources.current
    if (!section || typeof IntersectionObserver !== 'function') {
      setShowContributors(true)
      return
    }
    const observer = new IntersectionObserver(([entry]) => {
      if (!entry?.isIntersecting) return
      observer.disconnect()
      setShowContributors(true)
    }, { root: section.closest('.ab-content') })
    observer.observe(section)
    return () => observer.disconnect()
  }, [])
  useEffect(() => {
    if (!showContributors) return
    let alive = true
    get('/about/contributors').then((r) => {
      if (alive && r && r.ok && Array.isArray(r.list) && r.list.length) setRemote(r)
    })
    return () => {
      alive = false
    }
  }, [showContributors])
  const coders = remote ? remote.list.map((x) => x.login) : fallbackCoders

  const wallSrc =
    'https://contrib.rocks/image?repo=aureth-labs/dsh-aurabot&v=' +
    new Date().toISOString().slice(0, 10)
  const bots = buildBotMoodRows({ ...st, moodBots: [] })
  const online = bots.filter(row => row.isOnline).length
  const loaded = (st.modules || []).filter(mod => mod.running).length
  const environment = [
    ['框架版本', st.version || machine?.version || '—'],
    ['宿主', ['DeepSeek Harness', machine?.harnessVersion].filter(Boolean).join(' ')],
    ['运行环境', machine?.runtime?.node ? 'Node.js ' + machine.runtime.node : '—'],
    ['操作系统', machine?.system || '—'],
  ]
  const copyText = async (target: string, value: string) => {
    try {
      await navigator.clipboard.writeText(value)
      setCopied(target)
    } catch {
      setCopied(target + '-failed')
    }
  }
  const feedback = (target: string) =>
    copied === target ? '已复制' : copied === target + '-failed' ? '复制失败' : ''
  const diagnostics = () => {
    const time = uptimeParts(st.startedAt, Date.now())
    const metrics = [
      ['在线机器人', online + ' / ' + bots.length],
      ['运行时长', time ? [time.elapsed, time.clock].filter(Boolean).join(' ') : '—'],
      ['已加载插件', loaded],
    ]
    return [...metrics, ...environment].map(row => row.join('：')).join('\n')
  }
  return (
    <div className="canvas-about">
      <style>{styles}</style>
      <div className="about-first-screen" ref={first}>
      <Surface as="section" className="window-card">
        <header>
          <h3>
            <svg viewBox="0 0 48 40" aria-hidden>
              <path d="M2 23h10l6-19 10 32 5-15h13" />
            </svg>
            运行信息
          </h3>
          <nav aria-label="文档与源码">
            <a className="window-button" href="https://aureth-labs.github.io/dsh-aurabot-qq-docs/" target="_blank" rel="noreferrer">
              <svg viewBox="0 0 24 24" aria-hidden><path d="M12 6Q7 3 2 5v14q5-2 10 1 5-3 10-1V5q-5-2-10 1v14"/></svg>开发文档
            </a>
            <a className="window-button" href={repo + '/tree/v2'} target="_blank" rel="noreferrer">
              <svg viewBox="0 0 24 24" aria-hidden><path d="m7 7-5 5 5 5m10-10 5 5-5 5M14 4l-4 16"/></svg>项目仓库
            </a>
          <div className="copy-wrap">
            <Button variant="plain"
              type="button"
              className="window-button"
              onClick={() => copyText('runtime', diagnostics())}
            >
              <svg viewBox="0 0 24 24" aria-hidden>
                <rect x="6" y="5" width="14" height="17" rx="2" />
                <path d="M3 16V4a2 2 0 0 1 2-2h10" />
              </svg>
              复制运行信息
            </Button>
            {feedback('runtime') && (
              <span className="copy-pop" role="status">
                {copied === 'runtime' && (
                  <svg viewBox="0 0 24 24" aria-hidden>
                    <path d="m3 12 6 6 12-13" />
                  </svg>
                )}
                {feedback('runtime')}
              </span>
            )}
          </div>
          </nav>
        </header>
        <dl className="runtime-stats">
          <div><dt>机器人账号</dt>
            <dd className="account-strip">{bots.length ? bots.map(row => <AccountFace row={row} key={row.key} />) : '暂无账号'}</dd>
          </div>
          <div><dt>运行时长</dt><dd className="run-clock"><RunClock start={st.startedAt}/></dd></div>
          <div><dt>已加载插件</dt><dd className="plugin-count"><ValueSwap value={loaded} /></dd></div>
        </dl>
      </Surface>
      <Surface as="section" className="window-card">
        <h3>环境信息</h3>
        <dl>
          {[...environment, ['存储位置', storage]].map(([label, value]) => (
            <div key={label}>
              <dt>{label}</dt>
              <dd className="environment-value">
                <Button variant="plain" type="button" disabled={value === '—'}
                  aria-label={'复制' + label + ' ' + value} title={'复制' + label}
                  onClick={() => copyText(label, value)}>
                  {label === '框架版本' ? <VersionText value={value} /> : value}
                </Button>
                {label === '框架版本' && <UpdateNotes st={st} toast={toast} compact />}
                {feedback(label) && <span role="status">{feedback(label)}</span>}
              </dd>
            </div>
          ))}
        </dl>
      </Surface>
      </div>
      <section className="ab-grid about-resources" ref={resources} aria-label="导览与社区">
          <Card
            title="控制台导览"
            desc="重新选择外观，了解侧栏、分组和配置操作。"
          >
            <Btn onClick={openLayoutTour}>重新查看导览</Btn>
          </Card>
          <Card className="ab-about-lead" title="加入我们">
            <div className="ab-flex" style={{ flexWrap: 'wrap', gap: 12 }}>
              <a className="ab-btn sm" href={repo + '/issues/new/choose'} target="_blank" rel="noreferrer">提交 Issue</a>
              <a className="ab-btn sm" href={repo + '/compare'} target="_blank" rel="noreferrer">提交 Pull Request</a>
              <a className="ab-btn sm" href={mods + '/compare'} target="_blank" rel="noreferrer">提交模块</a>
            </div>
          </Card>
          <Card className="ab-about-lead" title="贡献者">
            {!wallFailed ? (
              <a
                key="wall"
                className="ab-contrib"
                href={repo + '/graphs/contributors'}
                target="_blank"
                rel="noreferrer"
                data-hint="在 GitHub 上查看贡献者列表" aria-label="在 GitHub 上查看贡献者列表"
              >
                {!wallReady && <span className="ab-btn sm">在 GitHub 查看贡献者</span>}
                {showContributors && <img
                  src={wallSrc}
                  alt="贡献者头像墙"
                  loading="lazy"
                  referrerPolicy="no-referrer"
                  onLoad={() => setWallReady(true)}
                  onError={() => setWallFailed(true)}
                />}
              </a>
            ) : (
              <div className="ab-devs">
                {coders.map((n) => (
                  <a
                    key={'contrib-' + n}
                    className="ab-dev"
                    href={'https://github.com/' + n}
                    target="_blank"
                    rel="noreferrer"
                    title={n}
                    aria-label={n}
                  >
                    <div className="av">
                      {n.slice(0, 1).toUpperCase()}
                      <img
                        src={'https://github.com/' + n + '.png?size=96'}
                        alt={n}
                        loading="lazy"
                        referrerPolicy="no-referrer"
                        onError={(e) => {
                          e.currentTarget.style.display = 'none'
                        }}
                      />
                    </div>
                  </a>
                ))}
              </div>
            )}
          </Card>
          <Card className="ab-about-lead" title="鸣谢与许可">
            <a
              href="https://aureth-labs.github.io/dsh-aurabot-qq-docs/reference/third-party"
              target="_blank"
              rel="noreferrer"
            >
              查看鸣谢与开源许可文档 ↗
            </a>
          </Card>
      </section>
    </div>
  )
}

export { About }
