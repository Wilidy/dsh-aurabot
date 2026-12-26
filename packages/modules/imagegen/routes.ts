import { readFileSync } from 'node:fs'
import { createImageGen, fetchOpenAIModels } from './engine.ts'
import { listPaintings, openPaintFolder, paintingPath, removePainting } from './paintings.ts'
import { Schema } from '../../../src/core/config/shape/schema.ts'
import { dataDir } from '../../../src/core/store/index.ts'
import { mimeOf } from '../../../src/core/message/media/inspect.ts'
import { mergeFromPanel } from '../../../src/core/config/index.ts'
import { redact } from '../../../src/core/support/log/redact.ts'

export function registerImageRoutes(ctx, providers) {
  const accountAction = (fn) => async (req) => {
    if (
      req?.method !== 'POST' ||
      !/^application\/json(?:\s*;|$)/i.test(String(req.headers?.['content-type'] || ''))
    )
      return { ok: false, message: '账号操作需要 POST JSON 请求' }
    return fn(req)
  }
  const loadModels = async (draft) => {
    const { imageGen: c } = mergeFromPanel(ctx.root.config, { imageGen: draft })
    if (c.provider === 'custom') throw Error('自定义接口没有统一的模型列表接口，请手动填写模型名')
    if (c.provider !== 'openai') throw Error('请先选择 OpenAI 格式')
    try {
      return await fetchOpenAIModels({ baseUrl: c.baseUrl, apiKey: c.apiKey })
    } catch (error) {
      const message = redact(error?.message || String(error))
      throw Error(c.apiKey ? message.split(c.apiKey).join('***') : message)
    }
  }
  ctx.schema.set('imagegen.models', async (draft) => Schema.union(await loadModels(draft)))
  ctx.server.post(
    '/image/models',
    accountAction(async (req) => {
      const body = await ctx.server.body(req)
      if (!body?.imageGen || typeof body.imageGen !== 'object')
        return { ok: false, message: '缺少生图配置' }
      try {
        return { ok: true, models: await loadModels(body.imageGen) }
      } catch (error) {
        return { ok: false, message: error.message }
      }
    }),
  )
  ctx.server.post(
    '/image/test',
    accountAction(async (req) => {
      const body = await ctx.server.body(req)
      if (!body?.imageGen || typeof body.imageGen !== 'object')
        return { ok: false, message: '缺少生图配置' }
      const config = mergeFromPanel(ctx.root.config, { imageGen: body.imageGen })
      const c = config.imageGen
      if (body.id) {
        const e = c.fallbacks.find((e) => e.id === body.id)
        if (!e || !e.model) return { ok: false, message: '请填写备用模型' }
        if (!['openai', 'ark'].includes(e.provider))
          return { ok: false, message: '此备用接口已停用，请重新配置' }
        Object.assign(c, {
          provider: e.provider,
          baseUrl: e.baseUrl,
          apiKey: e.apiKey,
          model: e.model,
        })
      }
      c.enabled = true
      c.fallbackEnabled = false
      const test = createImageGen({ providers, getConfig: () => config, log: ctx.logger })
      const start = Date.now()
      try {
        await test.generate('一只蓝色小鱼的简洁插画')
        return {
          ok: true,
          message: `生图成功，耗时 ${((Date.now() - start) / 1000).toFixed(1)} 秒`,
        }
      } catch (error) {
        let message = redact(error?.message || String(error))
        for (const key of [c.apiKey, ...c.fallbacks.map((e) => e.apiKey)])
          if (key) message = message.split(key).join('***')
        return { ok: false, message: `测试失败：${message}` }
      }
    }),
  )

  ctx.server.get('/image/gallery', async (req) => {
    const q = ctx.server.query(req)
    const limit = q && q.limit ? Number(q.limit) : ctx.root.config.imageGen.galleryShown
    return { ok: true, ...listPaintings({ limit }), dir: dataDir('imagegen') }
  })
  ctx.server.get('/image/gallery/image', async (req, res) => {
    const p = paintingPath(ctx.server.query(req).file)
    if (!p) return ctx.server.send(res, 404, '')
    const buf = readFileSync(p)
    ctx.server.send(res, 200, buf, String(mimeOf(buf) || 'image/png'))
  })
  ctx.server.post('/image/gallery/delete', async (req) => {
    const b = await ctx.server.body(req).catch(() => ({}))
    return removePainting(String((b && b.file) || ''))
  })
  ctx.server.post('/image/open-folder', async () => openPaintFolder())
}
