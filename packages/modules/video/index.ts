import type { PluginContext } from '../../../src/types/plugin/ctx.ts'
import { videoService } from './service.ts'
import { registerVideoTool } from './tool.ts'
import { videoReview } from './review.ts'

export {
  videoFile,
  videoReady,
  minimaxBody,
  clampResolution,
  customRequestParts,
  fillUrl,
  fillJson,
  dotted,
  parseHeaders,
  MINIMAX_MODELS,
  RATIOS,
  RESOLUTIONS,
} from './providers.ts'
export const filter = true
export const name = '生视频'
export const usage =
  '先配置视频生成服务，再在聊天中描述所需的视频。按当前会话的提示确认后，生成结果会发回该会话。\n\n' +
  '**使用说明**：本地部署视频生成模型流程较复杂且硬件门槛高，云端视频接口等待时间较长、按秒计费，日常对话通常不推荐开启，因此本插件默认保持关闭，按需再启用即可。'
export const version = '2.0.0'
export const description = '生成视频，按当前会话确认并投递'

export function apply(ctx: PluginContext) {
  const service = videoService(ctx)
  registerVideoTool(ctx, service, videoReview(ctx))
  return {
    checkService: service.ready,
    testService: () => service.generate('蓝色圆点缓慢向右移动', { seconds: 4 }),
  }
}
