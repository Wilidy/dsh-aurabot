import { moduleFailures } from './module-failures.ts'
import { Feedback, FeedbackItem } from '../core/ui/Feedback.tsx'
import React from '../core/ui/react.ts'
import { Button } from '../openaffectui/ui/Button.tsx'
import { TextReveal } from '../affectui/TextReveal.tsx'
import { listenForButtonHints } from '../core/ui/button-hints.ts'
import { listenForDialogs } from '../core/ui/panel-motion.ts'
import { activeAccent, appearanceScale } from '../tabs/system/theme-state.ts'
import { useState, useEffect, useRef, Fragment } from '../core/ui/react.ts'
import { BrandMark } from '../core/ui/brand-mark.ts'
import { NavBar, TABS } from '../core/nav.ts'
import { Skeleton } from '../affectui/ShimmerLoader.tsx'
import { Btn } from '../core/ui/ui.ts'
import { WelcomeStorage } from './WelcomeStorage.tsx'

export function PluginAlerts({ modules, go }) {
  const [failures, setFailures] = useState([] as string[])
  const lastFailures = useRef(new Map<string, string>())
  useEffect(() => {
    if (!modules) return
    const next = moduleFailures(modules)
    const changed = [...next].filter(([key, message]) => lastFailures.current.get(key) !== message)
    lastFailures.current = next
    const active = new Set(next.values())
    if (changed.length) setFailures([...new Set([...changed.map(([, value]) => value), ...active])])
    else setFailures(prev => prev.some(item => !active.has(item)) ? prev.filter(item => active.has(item)) : prev)
  }, [modules])
  return failures.length ? (
    <FeedbackItem kind="err" key={JSON.stringify(failures)} className="ab-plugin-alert" duration={12000}
      close={() => setFailures(current => current === failures ? [] : current)} closeLabel="关闭插件错误提示">
      <Button variant="plain" type="button" onClick={() => { setFailures([]); void go('logs') }}>
        <strong>{failures.length > 1 ? failures.length + ' 个插件或实例报错' : '插件报错'} · 查看日志 ↗</strong>
        {failures.slice(0, 3).map((message, i) => <span key={i} data-overflow-label="">{message}</span>)}
      </Button>
    </FeedbackItem>
  ) : null
}

export function PanelLayout({ navigation, children, saveBar = null, preview = false }) {
  const wrap = useRef(null)
  React.useLayoutEffect(() => listenForButtonHints(wrap.current?.closest('.ab-root')), [])
  React.useLayoutEffect(() => listenForDialogs(wrap.current?.closest('.ab-root')), [])
  return (
    <div ref={wrap} className="ab-wrap" inert={preview || undefined}>
      <a
        className="ab-skip-content"
        href="#aurabot-content"
        onClick={(event) => {
          event.preventDefault()
          event.currentTarget.closest('.ab-wrap')?.querySelector('main')?.focus()
        }}
      >
        跳到主要内容
      </a>
      {navigation}
      <div className="ab-reveal-window">
        {saveBar}
        <div className="ab-reveal-mask">
          <main className="ab-content" id="aurabot-content" tabIndex={-1}>
            {children}
          </main>
        </div>
      </div>
    </div>
  )
}

export function ViewTitle({ text }: { text: string }) {
  if (!text || text.length > 24) return <>{text}</>
  return <TextReveal key={text} as="span" by="char" text={text} stagger={Math.min(34, 165 / text.length)} duration={460} />
}


function StartupSkeleton() {
  return (
    <div className="ab-load-skeleton ab-boot-cards" role="status" aria-label="正在加载面板配置">
      {[2, 3].map(rows => (
        <div className="ab-card" key={rows}>
          <Skeleton height={18} width="24%" />
          {Array.from({ length: rows }, (_, i) => (
            <div className="ab-boot-row" key={i}>
              <Skeleton height={14} width={i % 2 ? '52%' : '36%'} />
              <Skeleton height={32} width={i % 2 ? '48px' : '100%'} />
              <Skeleton height={10} width={i % 2 ? '84%' : '68%'} />
            </div>
          ))}
        </div>
      ))}
    </div>
  )
}

export function renderPanelStartup({ data, preferences, navTabId, go, feedback }) {
  const { boot, bootErr, retryRef } = data
  const { appearance, schemeKey, schemeDark, extension, extensionCss } = preferences
  const hintMap = {
    TIMEOUT: '连接插件用时较长，正在重新读取。',
    BOOTSTRAPPING: '插件正在启动：核心还没就绪，会自动重试。',
    CONNECT: bootErr?.message || '暂时连不上插件，请检查 Harness 连接。',
    AUTH: bootErr?.message || '请检查 DSH 会话后重试。',
    STATE: bootErr?.message || '暂时读不到插件状态。',
    CONFIG: bootErr?.message || '暂时读不到插件配置。',
  }
  const hint = bootErr ? hintMap[bootErr.code] || bootErr.message || '暂时连不上插件' : ''
  const canRetry = Boolean(bootErr && retryRef.current)
  const shellTabs = TABS
  const shellCur = shellTabs.find((t) => t.id === navTabId) || shellTabs[0]
  return (
    <div
      className="ab-root"
      data-theme-mark={preferences.brand.icon ? '' : undefined}
      data-scheme={schemeKey}
      data-oa-dark={schemeDark ? "" : undefined}
      data-accent={extension?.trim ? undefined : activeAccent(appearance.accent, schemeKey)}
      data-font={appearance.font ?? 'maple'}
      style={{ '--ab-scale': appearanceScale(appearance.fontSize, appearance.font) } as React.CSSProperties}
    >
      {extensionCss && <style>{extensionCss}</style>}
      {boot?.storageSetup && (
        <WelcomeStorage setup={boot.storageSetup} next={() => {
          data.setBoot(null)
          retryRef.current?.()
        }} />
      )}
      <PanelLayout
        navigation={<NavBar brand={preferences.brand} tabs={shellTabs} route={navTabId} cur={shellCur} go={go} mark={() => null} />}
      >
        <section className="ab-boot" aria-label="正在连接">
          <span className="ab-boot-mark" aria-hidden>
            <BrandMark brand={preferences.brand} size={84} />
          </span>
          <div>
            <small>{boot && boot.version ? 'AuraBot v' + boot.version : 'AuraBot'}</small>
            <h1>{preferences.brand.name}</h1>
            <p>
              <i data-state={bootErr ? 'err' : ''} aria-hidden />
              {bootErr?.code === 'AUTH' ? '面板读取失败' : (bootErr ? '还没就绪' : '读取中') + ' · 正在读取面板…'}
            </p>
          </div>
        </section>
        <div className="ab-boot-note" role="status">
          {bootErr ? (
            <Fragment>
              <b>{hint}</b>
              <div className="ab-spacer" />
              {canRetry ? (
                <Btn small kind="primary" onClick={() => retryRef.current && retryRef.current()}>
                  重试
                </Btn>
              ) : null}
              <span className="ab-muted ab-small">
                {bootErr.code === 'AUTH'
                  ? '面板沿用 DSH 登录状态，无需单独登录 AuraBot。'
                  : bootErr.code === 'CONNECT' || bootErr.code === 'BOOTSTRAPPING'
                    ? '正在自动重试。刚更新过 AuraBot 时，请等插件重载完成。若仍未连接，请在 DSH 的「插件」中检查 AuraBot 是否已启动。'
                    : '会自动重试，也可以点「重试」马上再试一次。'}
              </span>
            </Fragment>
          ) : (
            <span>大肥鱼正在游过来…</span>
          )}
        </div>
        {!bootErr && <StartupSkeleton />}
      </PanelLayout>
      <Feedback channel={feedback} />
    </div>
  )
}
