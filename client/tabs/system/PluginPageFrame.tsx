import React from '../../core/ui/react.ts'
import { isLocalSandboxPage, pluginPageUrl } from '../../core/ui/page-url.ts'
import { useEffect, useRef, useMemo } from '../../core/ui/react.ts'
import { resolvedKey, type Appearance } from './theme-state.ts'
import { themes, tokens } from '../../../src/core/config/themes.ts'

export function PluginPageFrame({
  page,
  appearance,
  extraThemes = {},
}: {
  page: { moduleId: string; name: string; path: string; url: string }
  appearance: Appearance
  extraThemes?: Record<string, { mode: string }>
}) {
  const frame = useRef(null as HTMLIFrameElement | null)
  const key = resolvedKey(appearance, extraThemes)
  const mode = (extraThemes[key] || themes[key]).mode
  const params = { scheme: appearance.scheme, mode, accent: appearance.accent }
  const sandboxPage = isLocalSandboxPage(page)
  const url = useMemo(() => {
    const value = pluginPageUrl(page.url)
    const src = new URL(value)
    if (sandboxPage) {
      if (src.hostname === '127.0.0.1' || src.hostname === 'localhost')
        src.hostname = 'sandbox.localhost'
      src.hash = new URLSearchParams(params).toString()
    } else for (const [k, v] of Object.entries(params)) src.searchParams.set(k, v)
    return src
  }, [page.url, sandboxPage])
  const send = () => {
    const root = frame.current?.closest('.ab-root')
    if (!root || !['http:', 'https:'].includes(url.protocol)) return
    const css = getComputedStyle(root)
    const colors = Object.fromEntries(
      tokens
        .split(' ')
        .map((k) => [
          k,
          css.getPropertyValue('--' + k.replace(/[A-Z]/g, (c) => '-' + c.toLowerCase())).trim(),
        ]),
    )
    frame.current?.contentWindow?.postMessage(
      { type: 'aurabot:theme', ...params, colors },
      url.origin,
    )
  }
  useEffect(send, [key, mode, appearance.accent, url])
  if (!['http:', 'https:'].includes(url.protocol)) return <p>无法打开此地址</p>
  if (/\.(json|txt|md|xml|csv)$/i.test(url.pathname))
    return (
      <a href={pluginPageUrl(page.url)} target="_blank" rel="noreferrer">
        在新窗口打开
      </a>
    )
  return (
    <iframe
      ref={frame}
      src={url.href}
      onLoad={send}
      allow={sandboxPage ? 'microphone' : undefined}
      title={page.name}
      className={sandboxPage ? 'v2-frame ab-sandbox-frame' : 'v2-frame'}
    />
  )
}
