import { createModelPing } from './model-ping.ts'
import { clearReasoningCache, clearVisionCache, defaultModel } from '../../../../src/core/llm/index.ts'
import { modelIssue, resetModelAvailability } from '../../../../src/core/llm/availability.ts'

export function registerModelRoutes({ http, listModels, generate, getConfig, ctx }) {
  const { route, readBody } = http

  route('/models', async (req) => {
    try {
      if (new URL(req.url, 'http://x').searchParams.get('refresh') === '1') {
        clearReasoningCache()
        clearVisionCache()
        resetModelAvailability(ctx)
      }
      const list = await listModels()
      const issue = await modelIssue(ctx, defaultModel(ctx, getConfig()))
      return { ok: true, list, ...(issue && { issue }) }
    } catch (error) {
      return { ok: false, message: error.message, list: [] }
    }
  })
  route('/model/regex', async (req) => {
    if (req.method !== 'POST') return { ok: false, message: '请使用 POST' }
    const { instruction } = await readBody(req)
    if (typeof instruction !== 'string' || !instruction.trim() || instruction.length > 1200)
      return { ok: false, message: '请用 1200 字以内描述匹配条件' }
    const source = String(
      await generate({
        cfg: getConfig(),
        module: 'regex',
        system:
          '根据用户描述生成一个 JavaScript 正则。仅输出表达式正文，不含斜杠、标记、代码围栏或解释。标记为 iu。避免嵌套量词。',
        text: instruction.trim(),
        maxTokens: 500,
      }),
    ).trim()
    if (!source || source.length > 1200) return { ok: false, message: '生成的规则为空或过长' }
    try {
      new RegExp(source, 'iu')
    } catch {
      return { ok: false, message: '生成的规则无法解析，请调整描述后重试' }
    }
    return { ok: true, source }
  })
  route('/model/ping', createModelPing({ ctx, generate, readBody }))
}
