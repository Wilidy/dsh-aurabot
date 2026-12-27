import { execFile } from 'node:child_process'
import { lookup } from 'node:dns/promises'
import { isIP } from 'node:net'
import { promisify } from 'node:util'

const run = promisify(execFile)

export async function providerHost(ctx, target: { provider: string; model: string }) {
  const llm = ctx.llm || ctx.get('llm')
  const routes = await llm.listConfigurableProviders?.()
  const route = routes?.find(r => r.provider === target.provider)
  if (!route) return
  const settings = ctx.get?.('settings')
  const sections = await settings?.describe?.({ redactSecrets: true })
  let profile = sections?.find(s => s.ns === route.settingsNs)?.value
  for (const key of route.settingsPath ?? []) profile = profile?.[key]
  const models = profile?.models
  const model = Array.isArray(models) ? models.find(m => m?.id === target.model) : models?.[target.model]
  const endpoint = model?.baseURL || profile?.baseURL ||
    route.baseURLEnv?.map(key => process.env[key]).find(Boolean) || route.defaultBaseURL
  if (!endpoint) return
  const url = new URL(endpoint)
  if (url.protocol === 'https:' || url.protocol === 'http:') return url.hostname.replace(/^\[|\]$/g, '')
}

export function pingResult(output: string) {
  const match = /([=<])\s*(\d+(?:[.,]\d+)?)\s*ms\b/i.exec(output)
  if (!match) return null
  return { apiMs: Number(match[2].replace(',', '.')), belowResolution: match[1] === '<' }
}

export async function pingProvider(ctx, target: { provider: string; model: string }) {
  const host = await providerHost(ctx, target)
  if (!host) return null
  const address = isIP(host) ? host : (await lookup(host)).address
  if (!isIP(address)) return null
  const win = process.platform === 'win32'
  const bin = win ? 'ping.exe' : process.platform === 'darwin' && isIP(address) === 6 ? 'ping6' : 'ping'
  const args = win ? ['-n', '1', '-w', '2200', address] : ['-n', '-c', '1', address]
  const { stdout } = await run(bin, args, { timeout: 3000, windowsHide: true, maxBuffer: 16384 })
  return pingResult(stdout)
}
