import React from '../core/ui/react.ts'
import { themes as builtInThemes } from '../../src/core/config/themes.ts'
import { themeVariant, type PluginTheme } from '../../src/core/config/plugin-themes.ts'
import { paletteCss } from '../../src/core/config/appearance-css.ts'
import { navigationBrand, resolvedKey, writeAppearance } from '../tabs/system/theme-state.ts'
import { initialAppearance } from '../tabs/appearance/client.ts'
import { useState, useEffect, useCallback, useMemo } from '../core/ui/react.ts'

function usePanelSubview(key: string, fallback: string, alternatives: string[]) {
  const [value, setValue] = React.useState(() => {
    try {
      const saved = localStorage.getItem(key)
      return alternatives.includes(saved) ? saved : fallback
    } catch {
      return fallback
    }
  })
  function select(next: string) {
    setValue(next)
    try {
      localStorage.setItem(key, next)
    } catch {}
  }
  return [value, select] as const
}

export function usePanelPreferences(boot) {
  const [appearance, setAppearance] = useState(initialAppearance)
  useEffect(() => {
    const sync = (e) => {
      if (['aurabot.theme', 'aurabot.mode', 'aurabot.accent', 'aurabot.font', 'aurabot.fontSize', 'aurabot.ambientGlow'].includes(e.key))
        setAppearance(initialAppearance())
    }
    window.addEventListener('storage', sync)
    return () => window.removeEventListener('storage', sync)
  }, [])
  const changeAppearance = (next) => {
    setAppearance(next)
    try {
      writeAppearance(localStorage, next)
    } catch {}
  }
  const schemeKey = resolvedKey(appearance, boot?.themes)
  const followSystem = appearance.mode === 'system' && Boolean(boot?.themes?.[schemeKey]?.alternate)
  const media = useMemo(() => followSystem ? window.matchMedia?.('(prefers-color-scheme: dark)') : null, [followSystem])
  const subscribe = useCallback((notify: () => void) => {
    media?.addEventListener('change', notify)
    return () => media?.removeEventListener('change', notify)
  }, [media])
  const systemDark = React.useSyncExternalStore(subscribe, () => media?.matches ?? false)
  const mode = followSystem ? (systemDark ? 'dark' : 'light') : appearance.mode
  const extraThemes = useMemo(() => {
    const entries = Object.entries<PluginTheme>(boot?.themes ?? {})
    return Object.fromEntries(entries.map(([id, theme]) => {
      const variant = themeVariant(theme, mode)
      return [id, variant === theme ? theme : { ...variant, name: theme.name, order: theme.order, alternate: theme }]
    }))
  }, [boot?.themes, mode])
  const extensionCss = useMemo(() => Object.entries(extraThemes).map(paletteCss).join('\n'), [extraThemes])
  const extension = extraThemes[schemeKey]
  const brand = navigationBrand(schemeKey, appearance.accent, {
    ...boot?.themes?.[schemeKey]?.brand, ...extension?.brand,
  })
  const schemeDark = (extension ?? builtInThemes[schemeKey])?.mode === 'dark'

  const [aliases, setAliases] = useState((): Record<string, string> => {
    try {
      const saved = JSON.parse(localStorage.getItem('aurabot.plugin-aliases') || '{}')
      return Object.fromEntries(
        Object.entries(saved).filter(
          (entry): entry is [string, string] => typeof entry[1] === 'string',
        ),
      )
    } catch {
      return {}
    }
  })
  const rename = (id: string, value: string | null) => {
    setAliases((current) => {
      const next = { ...current }
      if (value === null) delete next[id]
      else next[id] = value.slice(0, 64)
      try {
        localStorage.setItem('aurabot.plugin-aliases', JSON.stringify(next))
      } catch {}
      return next
    })
  }

  const [voiceView, pickVoiceView] = usePanelSubview('aurabot.voice-view', 'send', [
    'listen',
    'services',
  ])
  const [memoryView, pickMemoryView] = usePanelSubview('aurabot.memory-view', 'person', [
    'chats',
    'longTerm',
    'timeline',
    'entries',
  ])
  return {
    appearance, changeAppearance, brand, schemeKey, schemeDark, extension, extensionCss, extraThemes,
    aliases, rename, voiceView, pickVoiceView, memoryView, pickMemoryView,
  }
}
