import { executingPlugin } from '../../../src/core/module/context/execution.ts'
import { apifoxFetch } from '../../../src/core/net/apifox.ts'
import { createHttpClient } from '../../../src/core/module/context/http-client.ts'
import { createServer } from 'node:http'
import { once } from 'node:events'
import type { AddressInfo } from 'node:net'
import { githubDownload, type DownloadTransport } from '../../../src/core/net/github-download.ts'
import { validGithubFile } from './github-file.ts'
import type { Dispatcher } from 'undici'
import { proxyDispatcher } from './proxy.ts'
import { Schema } from '../../../src/core/config/shape/schema.ts'
import type { PluginContext } from '../../../src/types/plugin/ctx.ts'

export const scoped = true
export const reusable = true
export const name = 'Clash'
export const usage =
  '同组和子组共享这份网络设置。子组添加另一份 Clash 可单独设置。Hook 启用时，插件的 Node 原生 fetch 和 WebSocket 也使用本组代理。'
export const description =
  '提供 HTTP 服务、分组网络代理和 GitHub 文件镜像加速。'
export const kind = 'service'
export const Config = Schema.object({
  mode: Schema.union([
    Schema.const('direct').title('直连'),
    Schema.const('inherit').title('继承上级'),
    Schema.const('proxy').title('指定代理'),
  ]).default('direct').title('代理模式'),
  proxy: Schema.string().default('').role('secret').title('分组代理地址')
    .description('指定代理时必填。支持 HTTP、HTTPS、SOCKS 代理。'),
  githubProxy: Schema.boolean()
    .default(true)
    .title('GitHub 镜像加速')
    .description(
      '下载 GitHub 公开文件时，并行使用镜像，采用最先通过校验的结果。',
    ),
})

export function apply(ctx: PluginContext) {
  const owner = executingPlugin()
  const agents = new Map<string, Dispatcher>()
  const routeKey = () => ctx.config.mode === 'proxy' ? 'proxy:' + ctx.config.proxy?.trim() : ctx.config.mode
  let route = routeKey()
  let connections = new AbortController()
  const closeUnused = () => {
    const next = routeKey()
    if (route !== next) {
      route = next
      const previous = connections
      connections = new AbortController()
      previous.abort()
    }
    const kept = new Set<string>()
    if (ctx.config.mode === 'proxy') kept.add(ctx.config.proxy?.trim())
    for (const [url, agent] of agents)
      if (!kept.has(url)) {
        agents.delete(url)
        void agent.close()
      }
  }
  const provider = new AbortController()
  function networkPolicy() {
    if (ctx.config.mode === 'inherit') {
      const parent = owner?.network?.(owner, true)
      return {
        dispatcher: parent?.dispatcher,
        signal: parent?.signal ? AbortSignal.any([parent.signal, connections.signal]) : connections.signal,
      }
    }
    const address = ctx.config.mode === 'proxy' ? ctx.config.proxy?.trim() : ''
    if (ctx.config.mode === 'proxy' && !address) throw Error('Clash 指定代理需要填写地址，已阻止直连')
    if (!address) return { signal: connections.signal }
    let dispatcher = agents.get(address)
    if (!dispatcher) {
      dispatcher = proxyDispatcher(address)
      agents.set(address, dispatcher)
    }
    return { dispatcher, signal: connections.signal }
  }
  const prepareRequest = (init: RequestInit, signal: AbortSignal) => {
    const { dispatcher, signal: policy } = networkPolicy()
    signal = AbortSignal.any([signal, policy])
    return dispatcher ? { ...init, signal, dispatcher } : { ...init, signal }
  }
  ctx.on('config', closeUnused)
  ctx.on('dispose', () => {
    connections.abort()
    provider.abort()
    for (const agent of agents.values()) void agent.destroy()
    agents.clear()
  })
  const service = {
    networkPolicy,
    transport(caller: string, instance: string, displayName = caller): DownloadTransport {
      return {
        mirrors:
          ctx.config.githubProxy === false
            ? { proxyEnabled: false }
            : { ...ctx.root?.config.github, proxyEnabled: true },
        fetcher(url, init) {
          return ctx.scope.run((signal) => {
            return fetch(url, prepareRequest(init, signal))
          }, init.signal ?? undefined)
        },
      }
    },
    fetch(
      caller: string,
      instance: string,
      url: string | URL,
      init: RequestInit = {},
      displayName = caller,
    ) {
      return githubDownload(
        service.transport(caller, instance, displayName),
        String(url),
        init,
        async (response, _mirrored, racing) =>
          racing ? validGithubFile(response, new URL(url)) : response,
      )
    },
    client(
      caller: string,
      instance: string,
      active,
      routeHelpers,
      displayName = caller,
      callerLifetime?: AbortSignal,
    ) {
      const request = (url: string | URL, init?: RequestInit) => {
        active?.()
        const signal =
          callerLifetime && init?.signal
            ? AbortSignal.any([callerLifetime, init.signal])
            : (callerLifetime ?? init?.signal)
        return service.fetch(caller, instance, url, { ...init, signal }, displayName)
      }

      return {
        ...routeHelpers,
        fetch: request,
        apifox: (input: string | URL | Request, init?: RequestInit) => apifoxFetch(request, input, init),
        request: createHttpClient({ fetch: request, providerSignal: provider.signal }),
        providerSignal: provider.signal,
        prepare(init: RequestInit) {
          const signals = [provider.signal, callerLifetime, init.signal].filter(
            (signal): signal is AbortSignal => !!signal,
          )
          return prepareRequest(init, AbortSignal.any(signals))
        },
        ...Object.fromEntries(
          ['get', 'post', 'put', 'patch', 'delete', 'head'].map((method) => [
            method,
            (url, init) => request(url, { ...init, method: method.toUpperCase() }),
          ]),
        ),
      }
    },
  }
  ctx.provide('http', service)
  return {
    async testService() {
      const server = createServer((_request, response) => response.end('aurabot-http'))
      try {
        const ready = once(server, 'listening')
        server.listen(0, '127.0.0.1')
        await ready
        const address = server.address() as AddressInfo
        const response = await ctx.http.fetch('http://127.0.0.1:' + address.port, {
          signal: AbortSignal.timeout(5000),
        })
        if (!response.ok || (await response.text()) !== 'aurabot-http')
          throw Error('HTTP 测试请求失败')
        return { ok: true, message: '本地 HTTP 请求成功' }
      } finally {
        server.close()
        server.closeAllConnections()
      }
    },
  }
}
