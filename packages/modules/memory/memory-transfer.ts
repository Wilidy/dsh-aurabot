import { resolveBotRef } from '../../../src/core/bot/ref.ts'

export function registerMemoryTransfer(ctx, { http, storeFor, botFromReq, defaultBotRef }) {
  ctx.server.post('/memory/import', async (req) => {
    const b = await http.body(req)
    try {
      return {
        ok: true,
        list: await storeFor(botFromReq(req, b)).importCandidates(
          String(b.text || '').slice(0, 30000),
        ),
      }
    } catch (error) {
      return { ok: false, message: error.message, list: [] }
    }
  })
  ctx.server.post('/memory/import/commit', async (req) => {
    const b = await http.body(req)
    const n = await storeFor(botFromReq(req, b)).importCommit(b.items || [])
    return { ok: true, message: `存进记忆库 ${n} 条` }
  })

  function inheritPair(b) {
    const from = resolveBotRef(
      b?.fromBot ??
        (b?.fromPlatform && b?.fromBotId
          ? { platform: b.fromPlatform, botId: b.fromBotId }
          : b?.from),
    )
    const to =
      resolveBotRef(
        b?.toBot ??
          (b?.toPlatform && b?.toBotId ? { platform: b.toPlatform, botId: b.toBotId } : b?.to),
      ) ?? resolveBotRef(defaultBotRef())
    if (!from || !to || from.key === to.key)
      return { ok: false, message: '记忆已改为按机器人隔离，请选择不同的来源机器人和目标机器人' }
    return { ok: true, from, to }
  }
  const nameOf = (ref: { platform: string; botId: string }) => `${ref.platform}/${ref.botId}`
  const tokensOf = (batches) => {
    const asked = batches.filter((b) => b.kind !== 'diary')
    const chars = asked.reduce(
      (n, b) => n + b.records.reduce((m, r) => m + r.text.length + (r.note || '').length + 20, 0),
      0,
    )
    return { calls: asked.length, tokens: Math.round((chars * 2.5 + asked.length * 2500) * 0.7) }
  }
  ctx.server.post('/memory/inherit/plan', async (req) => {
    const pair = inheritPair(await http.body(req))
    if (!pair.ok) return pair
    const batches = storeFor(pair.from).inheritPlan()
    if (!batches.length)
      return { ok: false, message: `「${nameOf(pair.from)}」还没有可以继承的记忆` }
    return {
      ok: true,
      from: pair.from.key,
      to: pair.to.key,
      fromName: nameOf(pair.from),
      toName: nameOf(pair.to),
      records: batches.reduce((n, b) => n + b.records.length, 0),
      ...tokensOf(batches),
      batches: batches.map(({ kind, label, part, parts, records }) => ({
        kind,
        label,
        part,
        parts,
        count: records.length,
      })),
    }
  })
  ctx.server.post('/memory/inherit/batch', async (req) => {
    const b = await http.body(req)
    const pair = inheritPair(b)
    if (!pair.ok) return pair
    const batch = storeFor(pair.from).inheritPlan()[Number(b.index)]
    if (!batch) return { ok: false, message: '来源机器人的记忆变了，请重新导入' }
    try {
      const results = await storeFor(pair.from).inheritBatch(batch, {
        from: nameOf(pair.from),
        to: nameOf(pair.to),
        toBody: '',
      })
      return {
        ok: true,
        kind: batch.kind,
        label: batch.label,
        part: batch.part,
        parts: batch.parts,
        results,
      }
    } catch (error) {
      return { ok: false, message: `${batch.label}这一批没整理成：${error.message}` }
    }
  })
  ctx.server.post('/memory/inherit/commit', async (req) => {
    const b = await http.body(req)
    const pair = inheritPair(b)
    if (!pair.ok) return pair
    return storeFor(pair.to).inheritCommit(
      storeFor(pair.from).inheritState(),
      Array.isArray(b.items) ? b.items : [],
      pair.from.key,
    )
  })
}
