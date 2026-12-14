export const noModels = 'DeepSeek Harness 暂无可用模型，请先登录或在模型设置中配置服务。'
const noCredentials = '当前模型缺少有效凭据，请在 DeepSeek Harness 中登录或检查 API Key。'
const unavailable = '当前模型服务暂不可用，请在 DeepSeek Harness 中检查模型配置。'
const discoveryFailed = '暂时无法读取 DeepSeek Harness 模型列表，请稍后刷新。'

interface Catalog {
  rows: { provider: string; model: string; name: string }[]
  failed: Set<string>
  empty: Set<string>
  error?: string
}
interface State {
  catalog?: Catalog
  pending?: Promise<Catalog>
  until: number
  blocked: Map<string, number>
}
const states = new WeakMap<object, State>()
function state(dsh): State {
  if (!states.has(dsh)) states.set(dsh, { until: 0, blocked: new Map() })
  return states.get(dsh)
}

export class ModelUnavailable extends Error {
  code = 'MODEL_UNAVAILABLE'
}

export function resetModelAvailability(dsh) {
  states.delete(dsh)
}

export function credentialFailure(dsh, provider: string, error) {
  if (!provider) return false
  if (!['MISSING_CREDENTIAL', 'INVALID_CREDENTIAL'].includes(error?.code) &&
      !/no API key for provider route/i.test(error?.message || '')) return false
  state(dsh).blocked.set(provider, Date.now() + 300_000)
  return true
}

async function discover(llm): Promise<Catalog> {
  const result: Catalog = { rows: [], empty: new Set(), failed: new Set() }
  try {
    const entries = await llm.listProviders()
    const names = (entries || []).map((p) => typeof p === 'string' ? p : p?.id || p?.provider || p?.name)
    const groups = await Promise.all([...new Set<string>(names.filter(Boolean))].map(async (provider) => {
      try {
        const timeout = AbortSignal.timeout(8000)
        const models = await Promise.race([
          llm.listModels(provider),
          new Promise<never>((_, reject) =>
            timeout.addEventListener('abort', () => reject(timeout.reason), { once: true })),
        ])
        const rows = (models || []).flatMap((item) => {
          const model = item?.id || item?.model
          return model ? [{ provider, model, name: item.name || model }] : []
        })
        if (!rows.length) result.empty.add(provider)
        return rows
      } catch {
        result.failed.add(provider)
        return []
      }
    }))
    result.rows = groups.flat()
    if (!result.rows.length) result.error = result.failed.size ? discoveryFailed : noModels
  } catch {
    result.error = discoveryFailed
  }
  return result
}

export async function modelCatalog(dsh): Promise<Catalog | undefined> {
  const llm = dsh?.llm ?? dsh?.get?.('llm')
  if (!llm?.listProviders || !llm.listModels) return
  const s = state(dsh)
  if (s.catalog && Date.now() < s.until) return s.catalog
  s.pending ??= discover(llm).then((catalog) => {
    s.catalog = catalog
    s.until = Date.now() + 30_000
    return catalog
  }).finally(() => { s.pending = undefined })
  return s.pending
}

export async function modelIssue(dsh, target?: { provider: string }) {
  const catalog = await modelCatalog(dsh)
  if (catalog?.error) return catalog.error
  if (!target?.provider) return ''
  if (catalog?.failed.has(target.provider)) return discoveryFailed
  if (catalog?.empty.has(target.provider)) return unavailable
  return state(dsh).blocked.get(target.provider) > Date.now() ? noCredentials : ''
}

export async function requireModel(dsh, target?: { provider: string }) {
  const message = await modelIssue(dsh, target)
  if (message) throw new ModelUnavailable(message)
}

export function modelFailure(dsh, provider: string, error) {
  if (credentialFailure(dsh, provider, error)) return new ModelUnavailable(noCredentials)
  return error
}
