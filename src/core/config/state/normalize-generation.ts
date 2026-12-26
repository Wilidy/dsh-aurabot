import { isPluginImageProvider } from '../shape/imagegen.ts'
import { DEFAULTS } from '../shape/defaults.ts'
import { isObj } from './shared.ts'
import type { AurabotConfig } from '../shape/defaults.ts'
import type { RawConfig } from './shared.ts'
import { BIG, num, bool } from './normalize-values.ts'

export function normalizeGeneration(c: AurabotConfig, raw: RawConfig) {
  c.imageGen.fallbackEnabled = bool(c.imageGen.fallbackEnabled, false)
  c.imageGen.fallbacks = (Array.isArray(c.imageGen.fallbacks) ? c.imageGen.fallbacks : [])
    .map((e) => ({
      id: String(e?.id || '').slice(0, 100),
      provider: String(e?.provider || 'openai'),
      baseUrl: String(e?.baseUrl || '').trim(),
      apiKey: String(e?.apiKey || ''),
      model: String(e?.model || '').trim(),
    }))
    .filter((e) => e.id)
  c.imageGen.enabled = bool(c.imageGen.enabled, false)

  c.imageGen.baseUrl = String(c.imageGen.baseUrl || '')
    .trim()
    .slice(0, 500)
  c.imageGen.model = String(c.imageGen.model || '')
    .trim()
    .slice(0, 200)
  c.imageGen.apiKey =
    typeof c.imageGen.apiKey === 'string' ? c.imageGen.apiKey.trim().slice(0, 500) : ''
  const imageModule = c.modules.imagegen
  const explicitImageSwitch = isObj(raw?.modules) && isObj(raw.modules.imagegen)
  c.modules.imagegen = {
    ...imageModule,
    enabled:
      (isPluginImageProvider(c.imageGen.provider) || Boolean(c.imageGen.apiKey)) &&
      (explicitImageSwitch ? imageModule?.enabled === true : c.imageGen.enabled),
  }
  c.imageGen.stylePrompt = String(c.imageGen.stylePrompt || '')
    .trim()
    .slice(0, 500)
  c.imageGen.ownerOnly = bool(c.imageGen.ownerOnly, true)
  c.imageGen.seeOwn = bool(c.imageGen.seeOwn, true)
  c.imageGen.img2img = bool(c.imageGen.img2img, true)
  c.imageGen.allowGif = bool(c.imageGen.allowGif, false)
  if (!/^\d{3,4}x\d{3,4}$/.test(String(c.imageGen.size))) c.imageGen.size = '1024x1024'
  c.imageGen.galleryShown = Math.min(
    50,
    Math.max(1, Math.round(Number(c.imageGen.galleryShown) || 20)),
  )
  c.imageGen.shape = ['her', 'square', 'portrait', 'landscape', 'wide'].includes(c.imageGen.shape)
    ? c.imageGen.shape
    : 'her'

  if (!isObj(c.video)) c.video = structuredClone(DEFAULTS.video)
  if (!['local', 'minimax', 'custom'].includes(c.video.provider)) c.video.provider = 'local'
  c.video.confirm = bool(c.video.confirm, true)
  c.video.enhance = bool(c.video.enhance, true)
  c.video.selfView = bool(c.video.selfView, true)
  if (!isObj(c.video.minimax)) c.video.minimax = structuredClone(DEFAULTS.video.minimax)
  if (!isObj(c.video.custom)) c.video.custom = structuredClone(DEFAULTS.video.custom)
  if (
    !['MiniMax-H3', 'MiniMax-H3-Highspeed', 'MiniMax-H3-Lite', 'MiniMax-H3-Max'].includes(
      c.video.minimax.model,
    )
  )
    c.video.minimax.model = 'MiniMax-H3'
  if (!['480P', '768P', '2K'].includes(c.video.minimax.resolution))
    c.video.minimax.resolution = '768P'
  if (c.video.minimax.model !== 'MiniMax-H3' && c.video.minimax.resolution === '2K')
    c.video.minimax.resolution = '768P'
  if (!['16:9', '9:16', '4:3', '3:4', '1:1', '21:9', 'adaptive'].includes(c.video.minimax.ratio))
    c.video.minimax.ratio = '16:9'
  c.video.minimax.duration = num(c.video.minimax.duration, 5, 4, 15)
  c.video.minimax.pollMs = num(c.video.minimax.pollMs, 5000, 1000, 60000)
  c.video.minimax.apiKey = String(c.video.minimax.apiKey || '').trim()
  c.video.minimax.baseUrl = String(c.video.minimax.baseUrl || '').trim() || 'https://api.minimax.cn'
  c.video.custom.createUrl = String(c.video.custom.createUrl || '').trim()
  c.video.custom.queryUrl = String(c.video.custom.queryUrl || '').trim()
  c.video.custom.createMethod =
    String(c.video.custom.createMethod || 'POST').toUpperCase() === 'GET' ? 'GET' : 'POST'
  c.video.custom.pollMs = num(c.video.custom.pollMs, 5000, 1000, 60000)
  for (const k of ['taskIdPath', 'statusPath', 'successValue', 'failValue', 'urlPath']) {
    c.video.custom[k] = String(c.video.custom[k] || '').trim() || DEFAULTS.video.custom[k]
  }

  c.imageGen.provider =
    isPluginImageProvider(c.imageGen.provider) ||
    ['ark', 'custom', 'codex', 'minimax'].includes(c.imageGen.provider)
      ? c.imageGen.provider
      : 'openai'

  c.imageGen.baseUrlOptions = (
    Array.isArray(c.imageGen.baseUrlOptions) ? c.imageGen.baseUrlOptions : []
  )
    .map((o) =>
      typeof o === 'string'
        ? { name: '', url: o }
        : {
            name: String((o && o.name) || '')
              .trim()
              .slice(0, 60),
            url: String((o && o.url) || '')
              .trim()
              .slice(0, 500),
          },
    )
    .filter((o) => /^https?:\/\//.test(o.url) && o.url !== 'https://ntmd.cn/v1')
    .map((o) => {
      if (o.name) return o
      try {
        return { ...o, name: new URL(o.url).hostname }
      } catch {
        return { ...o, name: o.url }
      }
    })
    .filter((o, i, a) => a.findIndex((x) => x.url === o.url) === i)
    .slice(0, 20)
  if (!isObj(c.imageGen.codex)) c.imageGen.codex = { ...DEFAULTS.imageGen.codex }
  const igx = c.imageGen.codex

  igx.model = /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,79}$/.test(String(igx.model || '').trim())
    ? String(igx.model).trim()
    : DEFAULTS.imageGen.codex.model
  igx.quality = ['auto', 'low', 'medium', 'high', 'xhigh', 'max'].includes(igx.quality)
    ? igx.quality
    : 'auto'
  igx.background = ['auto', 'transparent', 'opaque'].includes(igx.background)
    ? igx.background
    : 'auto'
  if (!c.imageGen.custom || typeof c.imageGen.custom !== 'object')
    c.imageGen.custom = { ...DEFAULTS.imageGen.custom }
  if (!isObj(c.imageGen.minimax || null))
    c.imageGen.minimax = structuredClone(DEFAULTS.imageGen.minimax)
  const igm = c.imageGen.minimax
  igm.apiKey = String(igm.apiKey || '')
    .trim()
    .slice(0, 400)

  igm.baseUrl =
    String(igm.baseUrl || '')
      .trim()
      .replace(/\/+$/, '')
      .replace(/\/v1$/i, '')
      .slice(0, 400) || DEFAULTS.imageGen.minimax.baseUrl
  igm.model = ['MiniMax-H3-Image', 'MiniMax-H3-Image-Highspeed'].includes(String(igm.model))
    ? String(igm.model)
    : DEFAULTS.imageGen.minimax.model
  igm.n = num(igm.n, 1, 1, 10)
  igm.area = ['1K', '2K', '4K'].includes(String(igm.area))
    ? String(igm.area)
    : DEFAULTS.imageGen.minimax.area
  igm.enhance = bool(igm.enhance, true)
  const igc = c.imageGen.custom
  igc.method = String(igc.method || 'GET').toUpperCase() === 'POST' ? 'POST' : 'GET'
  igc.bodyType = igc.bodyType === 'form' ? 'form' : 'json'
  igc.url = String(igc.url || '')
    .trim()
    .slice(0, 2000)
  igc.responsePath = String(igc.responsePath || '')
    .trim()
    .slice(0, 200)
  igc.params = (Array.isArray(igc.params) ? igc.params : [])
    .map((p) => ({
      key: String((p && p.key) || '')
        .trim()
        .slice(0, 60),
      value: String(p && p.value != null ? p.value : '').slice(0, 500),
    }))
    .filter((p) => p.key)
    .slice(0, 30)

  c.song.enabled = bool(c.song.enabled, false)
  c.song.ownerOnly = bool(c.song.ownerOnly, true)
  c.song.pitch = num(c.song.pitch, 0, -24, 24)
  c.song.autoPitch = bool(c.song.autoPitch, true)
  if (!['female', 'male'].includes(c.song.selfVoice)) c.song.selfVoice = 'female'
  c.song.maxVoiceSec = num(c.song.maxVoiceSec, 120, 1, BIG)
  c.song.vocalVolume = num(c.song.vocalVolume, 1, 0, 10)
  c.song.instVolume = num(c.song.instVolume, 0.8, 0, 10)
  if (!['auto', 'head'].includes(c.song.clipStart)) c.song.clipStart = 'auto'
  if (!['auto', 'cn', 'off'].includes(c.song.pypiMirror)) c.song.pypiMirror = 'auto'
  c.song.root = String(c.song.root || '').trim()

}
