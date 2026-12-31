import type { PluginContext } from '../../../../../src/types/plugin/ctx.ts'
import { applyOneBotAdapter, createOneBotSchema, type OneBotRuntimeConfig } from './runtime.ts'
import { probeLocalQQ } from './notrainmeow-accounts.ts'
import { oneBotAddressError } from './endpoint.ts'

import {
  ensureNotRainMeowAccountReady,
  releaseNotRainMeowRuntime,
  retainNotRainMeowRuntime,
} from './notrainmeow.ts'
export type Config = OneBotRuntimeConfig

export const kind = 'adapter'
export const reusable = true
export const reloadOnConfig = true
export const name = 'adapter-onebot'
export const usage =
  '可以使用内置 NotRainMeow 接入本机 QQ，或通过正向 WebSocket 连接外置 OneBot。切换方式或更换账号沿用本实例档案。新建或复制实例可使用独立人格和频道范围。'
export const config = createOneBotSchema()

export function apply(ctx: PluginContext, config: Config) {
  if (config.connectionMode === 'notrainmeow') {
    const { selfId, expandForwards, imageTransport, heartbeatSeconds } = config
    if (!selfId?.trim()) throw Error('请填写本机 QQ 号')
    return applyOneBotAdapter(ctx, { selfId, expandForwards, imageTransport, heartbeatSeconds }, {
      adapterName: name,
      mode: 'notrainmeow',
      probeOffline: probeLocalQQ,
      onAcquire: (pluginCtx) => retainNotRainMeowRuntime(pluginCtx.instanceId),
      onRelease: (pluginCtx) => releaseNotRainMeowRuntime(pluginCtx.instanceId),
      prepare: (pluginCtx, activeConfig, signal) =>
        ensureNotRainMeowAccountReady({
          selfId: activeConfig.selfId,
          signal,
          log: pluginCtx.logger,
          apifox: pluginCtx.http?.apifox,
          getGithubOptions: () => pluginCtx.root.config.github,
        }),
    })
  }
  const error = oneBotAddressError(config)
  if (error && config.wsUrl?.trim()) throw Error(error)
  return applyOneBotAdapter(ctx, config, {
    adapterName: name,
    mode: 'external',
  })
}
