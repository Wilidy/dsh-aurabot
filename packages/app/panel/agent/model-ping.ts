import { pingProvider } from './provider-latency.ts'
import { defaultModel, type AskModelOptions, type StreamMilestone } from '../../../../src/core/llm/index.ts'
import { modelCatalog, ModelUnavailable } from '../../../../src/core/llm/availability.ts'

function failure(error) {
  if (error instanceof ModelUnavailable) return error.message
  const detail = [error?.name, error?.code, error?.status, error?.message].join(' ')
  if (/timeout|timed.?out|超时/i.test(detail)) return '请求超时，请稍后重试。'
  if (/abort|cancel|取消/i.test(detail)) return '测速已取消，请重新测试。'
  if (/401|403|credential|api.?key|unauthori[sz]ed|forbidden|鉴权/i.test(detail))
    return '模型服务拒绝访问，请在 DSH 中检查登录状态和模型权限。'
  if (/402|quota|balance|余额/i.test(detail)) return '模型服务额度不足，请检查账户余额。'
  if (/429|rate.?limit|限流/i.test(detail)) return '模型服务限制了请求频率，请稍后重试。'
  if (/404|model.not.found|模型不存在/i.test(detail)) return '模型不可用，请重新选择。'
  if (/503|502|504|unavailable|overload/i.test(detail)) return '模型服务暂不可用，请稍后重试。'
  if (/network|fetch failed|ECONN|ENOTFOUND|DNS|网络/i.test(detail)) return '无法连接模型服务，请检查宿主网络。'
  if (/reasoning.?effort/i.test(detail)) return '模型不支持当前思考强度，请调整后重试。'
  if (/总开关已关闭|没有 llm 服务|缺少服务|llm 服务/i.test(detail)) return '请启用机器人和模型服务后重试。'
  return '模型请求失败，请检查 DSH 中的模型配置和服务状态。'
}

export function createModelPing({ ctx, generate, readBody }, now = () => performance.now(), probe = pingProvider) {
  let running = false
  return async (req) => {
    if (req.method !== 'POST') return { ok: false, message: '请使用 POST' }
    if (running) return { ok: false, message: '已有模型正在测速，请稍后重试。' }
    running = true
    let start: number | undefined
    let network: ReturnType<typeof pingProvider> | undefined
    let firstTextMs: number | null = null
    const timing = async () => {
      const ping = await network
      return { apiMs: ping?.apiMs ?? null, ...(ping?.belowResolution && { belowResolution: true }), firstTextMs }
    }
    const observeStream = (event: StreamMilestone) => {
      if (event === 'request') {
        start = now()
        return
      }
      if (start == null || firstTextMs != null) return
      const ms = Math.round((now() - start) * 10) / 10
      if (event === 'text') firstTextMs = ms
    }
    try {
      const body = await readBody(req)
      const { provider, model, reasoningEffort = 'low' } = body ?? {}
      if (typeof provider !== 'string' || typeof model !== 'string' || Boolean(provider) !== Boolean(model) ||
          !['low', 'high', 'max'].includes(reasoningEffort))
        return { ok: false, message: '请选择有效的模型和思考强度。' }
      const target = provider ? { provider, model } : defaultModel(ctx, {})
      if (!target) return { ok: false, message: 'DSH 未设置默认模型，请先选择模型。' }
      const catalog = await modelCatalog(ctx)
      if (catalog?.error) return { ok: false, message: catalog.error }
      if (catalog && !catalog.rows.some(item => item.provider === target.provider && item.model === target.model))
        return { ok: false, message: '当前模型不在 DSH 可用列表中，请重新选择。' }
      const options: AskModelOptions = {
        model: target, reasoningEffort, module: 'model-ping',
        text: '你好', system: '只回复“你好”。', maxTokens: 256,
        noTools: true, singleAttempt: true, signal: AbortSignal.timeout(30_000), observeStream,
      }
      network = new Promise(resolve => {
        const timeout = setTimeout(() => resolve(null), 4500)
        probe(ctx, target).then(resolve, () => resolve(null)).finally(() => clearTimeout(timeout))
      })
      await generate(options)
      if (firstTextMs == null)
        return { ok: false, ...await timing(), message: '模型未返回非空正文，请检查模型或降低思考强度。' }
      return { ok: true, ...await timing(), provider: target.provider, model: target.model }
    } catch (error) {
      return { ok: false, ...await timing(), message: failure(error) }
    } finally {
      running = false
    }
  }
}
