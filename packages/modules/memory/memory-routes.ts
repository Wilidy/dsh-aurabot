import { ownerRoom, primaryOwner } from '../../../src/core/config/owners.ts'
import { resolveBotRef } from '../../../src/core/bot/ref.ts'
import { mkdirSync } from 'node:fs'
import { spawn } from 'node:child_process'
import { join, resolve as resolvePath } from 'node:path'
import { dataDir } from '../../../src/core/store/index.ts'
import { registerMemoryTransfer } from './memory-transfer.ts'

function parsePanelTier(tier: unknown): number | undefined {
  if (tier === undefined || tier === null || tier === '') return undefined
  const n = Number(tier)
  if (Number.isInteger(n) && n >= 0 && n <= 5) return n
  const key = String(tier).trim().toLowerCase()
  if (key === 'core' || key === 'permanent') return 0
  if (key === 'short' || key === 'temp') return 1
  if (key === 'long') return 2
  if (key === 'important') return 3
  return undefined
}

export function registerMemoryRoutes(ctx, {
  listBots, http, storeFor, botFromReq, memoryConfig, loginStores, setNoMemory, defaultBotRef, sheet,
}) {
  ctx.server.get('/memory/long-term', async req => {
    try { return await sheet(req) } catch (e) { return { ok: false, message: e.message } }
  })
  ctx.server.post('/memory/long-term/save', async (req) => {
    try {
      return await sheet(req, await http.body(req))
    } catch (e) {
      return { ok: false, message: e.message }
    }
  })
  ctx.server.get('/memory/bots', async () => ({ ok: true, bots: listBots() }))
  ctx.server.get('/memories', async (req) => {
    const q = http.query(req)
    const targetMemory = storeFor(botFromReq(req))
    if (q.statsOnly === '1') return { ok: true, stats: targetMemory.stats() }

    let vec = []
    if (q.q) {
      try {
        vec = await targetMemory.vectorHits(q.q)
      } catch (error) {}
    }

    const limit = Math.min(1000, Math.max(1, Math.trunc(Number(q.limit) || 300)))
    const offset = Math.max(0, Math.trunc(Number(q.offset) || 0))
    const page = targetMemory.page(q.q || '', { limit, offset }, vec)
    return {
      ok: true,
      items: page.items,
      total: page.total,
      hasMore: page.hasMore,
      stats: targetMemory.stats(),
    }
  })

  ctx.server.get('/memory/assoc/preview', async (req) => {
    const query = http.query(req)
    const q = String(query.q || '').trim()
    if (!q) return { ok: false, message: '给个查询词' }
    const botRef = botFromReq(req)
    const targetMemory = storeFor(botRef)
    const chatId = ownerRoom(ctx.root.config)
    const owner = primaryOwner(ctx.root.config)?.userId ?? ''
    let vec = []
    try {
      vec = await targetMemory.vectorHits(q)
    } catch (error) {}

    const hits = targetMemory.recall(q, {
      where: chatId,
      about: owner,
      limit: 6,
      groupChatId: '',
      vectorHits: vec,
      shown: false,
    })
    const rows = hits.map((h) => ({
      id: h.it.id,
      text: (h.it.text || '').slice(0, 80),
      score: Math.round(h.score * 100) / 100,
      hop: h.assocHop ?? 0,
      via: h.assocOf || '',
      why: (h.why || []).join('　'),
    }))
    const ap = memoryConfig().assoc || {}
    return {
      ok: true,
      query: q,
      hops: ap.hops ?? 2,
      recall: ap.recall ?? 3,
      items: rows,
      counts: {
        direct: rows.filter((r) => !r.hop).length,
        hop1: rows.filter((r) => r.hop === 1).length,
        hop2: rows.filter((r) => r.hop === 2).length,
        hop3: rows.filter((r) => r.hop === 3).length,
      },
    }
  })

  ctx.server.post('/memory/add', async (req) => {
    const b = await http.body(req)
    const targetMemory = storeFor(botFromReq(req, b))

    return targetMemory.add({
      text: b.text,
      aboutName: b.aboutName || '',
      about: b.about || '',
      importance: b.importance ?? 0.6,
      tags: b.tags || [],
      source: 'panel',
      validFrom: b.validFrom,
      validUntil: b.validUntil,
      tier: parsePanelTier(b.tier),
    })
  })
  ctx.server.post('/memory/update', async (req) => {
    const b = await http.body(req)
    return storeFor(botFromReq(req, b)).update(b.id, b)
  })
  ctx.server.post('/memory/delete', async (req) => {
    const b = await http.body(req)
    return storeFor(botFromReq(req, b)).remove(b.id)
  })
  ctx.server.get('/insights', async (req) => {
    const targetMemory = storeFor(botFromReq(req))
    return { ok: true, items: targetMemory.insights(), styles: targetMemory.styles() }
  })

  ctx.server.get('/memory/recalls', async (req) => {
    const targetMemory = storeFor(botFromReq(req))
    const limit = Math.min(200, Math.max(1, Math.trunc(Number(http.query(req).limit) || 20)))
    const all = targetMemory.recalls()
    return { ok: true, list: all.slice(0, limit), total: all.length, hasMore: all.length > limit }
  })

  ctx.server.post('/memory/ui', async (req) => {
    const b = await http.body(req)
    const key = String(b.key || '')
    const allowed = ['people', 'tiers', 'vector', 'rerank']
    if (!allowed.includes(key)) return { ok: false, message: '未知的折叠区域' }
    const cur = ctx.root.config.memory || {}
    ctx.root.update({
      memory: { ...cur, uiCollapsed: { ...(cur.uiCollapsed || {}), [key]: Boolean(b.collapsed) } },
    })
    return { ok: true, message: b.collapsed ? '已收起' : '已展开' }
  })

  ctx.server.post('/memory/assoc/rebuild', async (req) => {
    let b: Record<string, any> = {}
    try {
      b = (await http.body(req)) || {}
    } catch {}
    return storeFor(botFromReq(req, b)).buildAssoc()
  })
  ctx.server.post('/memory/restore', async (req) => {
    const b = await http.body(req)
    return storeFor(botFromReq(req, b)).restore(b.id)
  })
  ctx.server.get('/persona/overview', async (req) => ({
    ok: true,
    list: storeFor(botFromReq(req)).personaOverview(),
  }))
  ctx.server.post('/persona/person/affinity', async (req) => {
    const b = await http.body(req)
    const target = storeFor(botFromReq(req, b))
    if (b.score !== undefined && b.score !== null && b.score !== '') {
      return target.setAffinity(b.qq, Number(b.score), b.reason || '手动调整')
    }
    return target.nudgeAffinity(b.qq, Number(b.delta || 0), b.reason || '手动调整')
  })
  ctx.server.post('/persona/cards/open', async (req) => {
    let b: Record<string, any> = {}
    try {
      b = (await http.body(req)) || {}
    } catch {}
    const target = storeFor(botFromReq(req, b))
    target.syncAllPersonCards?.()
    const dir = resolvePath(
      String(target.cardsDir || join(ctx.dataDir?.() || dataDir(), 'person-cards')),
    )
    mkdirSync(dir, { recursive: true })
    const opener =
      process.platform === 'win32'
        ? 'explorer.exe'
        : process.platform === 'darwin'
          ? 'open'
          : 'xdg-open'
    return new Promise((resolve) => {
      const child = spawn(opener, [dir], { detached: true, stdio: 'ignore', windowsHide: false })
      child.once('error', (error) =>
        resolve({ ok: false, message: `打不开人物卡目录：${dir}（${error.message}）`, dir }),
      )
      child.once('spawn', () => {
        child.unref()
        resolve({ ok: true, message: `已打开人物卡目录：${dir}`, dir })
      })
    })
  })
  ctx.server.get('/memory/platforms', async (req) => ({
    ok: true,
    list: storeFor(botFromReq(req)).platformStats(),
  }))
  ctx.server.get('/memory/related', async (req) => {
    const { id, kind } = http.query(req)
    return { ok: true, list: storeFor(botFromReq(req)).recommendations({ id, kind }) }
  })
  ctx.server.get('/persona/person', async (req) => {
    const q = http.query(req)
    const notesLimit = Math.min(100, Math.max(1, Math.trunc(Number(q.notesLimit) || 20)))
    const detail = storeFor(botFromReq(req)).personaPerson(q.qq || '', { notesLimit })
    return detail ? { ok: true, ...detail } : { ok: false, message: '没有找到这个人' }
  })
  ctx.server.get('/persona/person/notes', async (req) => {
    const q = http.query(req)
    const limit = Math.min(100, Math.max(1, Math.trunc(Number(q.limit) || 20)))
    const offset = Math.max(0, Math.trunc(Number(q.offset) || 0))
    const detail = storeFor(botFromReq(req)).personaNotes(q.qq || '', { limit, offset })
    return detail ? { ok: true, ...detail } : { ok: false, message: '没有找到这个人' }
  })
  ctx.server.post('/persona/person/save', async (req) => {
    const b = await http.body(req)
    return storeFor(botFromReq(req, b)).savePersonaPerson(b.qq, b)
  })
  ctx.server.post('/persona/person/delete', async (req) => {
    const b = await http.body(req)
    return storeFor(botFromReq(req, b)).deletePerson(b.qq)
  })
  ctx.server.post(
    '/persona/person/reset',
    async (req) => {
      if (
        req.method !== 'POST' ||
        !/^application\/json(?:\s*;|$)/i.test(String(req.headers?.['content-type'] || ''))
      )
        return { ok: false, message: '清理记忆需要 POST JSON 请求' }
      const b = await http.body(req)
      const results = await Promise.all(loginStores(botFromReq(req, b)).map(s => s.resetPerson(b?.qq)))
      return results.find(r => !r.ok) || results[0]
    },
    { access: 'panel' },
  )
  ctx.server.post('/persona/person/no-memory', async (req) => {
    const b = await http.body(req)
    return setNoMemory(
      b.qq,
      b.enabled,
      { deleteExisting: b.deleteExisting === true },
      botFromReq(req, b),
    )
  })
  ctx.server.post('/memory/relations/delete', async (req) => {
    const b = await http.body(req)
    return storeFor(botFromReq(req, b)).deleteRelation(b.id)
  })
  ctx.server.post('/memory/relations/save', async (req) => {
    const b = await http.body(req)
    if (
      !b ||
      !String(b.id || '').trim() ||
      !String(b.subj || '').trim() ||
      !String(b.pred || '').trim() ||
      !String(b.obj || '').trim()
    )
      return { ok: false, message: '关系要写全主语、关系、宾语' }
    await storeFor(botFromReq(req, b)).saveRelation({
      id: String(b.id),
      subj: String(b.subj).trim().slice(0, 20),
      subjQq: String(b.subjQq || ''),
      pred: String(b.pred).trim().slice(0, 20),
      obj: String(b.obj).trim().slice(0, 20),
      objQq: String(b.objQq || ''),
      chatId: String(b.chatId || ''),
      speaker: String(b.speaker || ''),
      at: Number(b.at) || Date.now(),
    })
    return { ok: true, message: '关系已修改' }
  })
  ctx.server.get('/memory/chats', async (req) => ({
    ok: true,
    list: loginStores(botFromReq(req)).flatMap(store =>
      store.chats().filter(row => storeFor(row.chatId) === store)
    ).sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0)),
  }))
  ctx.server.post('/memory/chats/save', async (req) => {
    const b = await http.body(req)
    const bot = resolveBotRef(botFromReq(req, b) ?? defaultBotRef())
    const room = resolveBotRef(b.chatId)
    if (!room || !bot || room.key !== bot.key) return { ok: false, message: '请选择对应的机器人账号' }
    return storeFor(b.chatId).saveChat(b.chatId, b)
  })
  ctx.server.get('/memory/gists', async (req) => {
    const q = http.query(req)
    return {
      ok: true,
      list: storeFor(botFromReq(req)).gists({
        chatId: q.chatId || '',
        level: q.level || '',
        about: q.about || '',
      }),
    }
  })
  ctx.server.get('/memory/timeline', async (req) => {
    const q = http.query(req)
    const targetMemory = storeFor(botFromReq(req))
    const limit = Math.min(200, Math.max(1, Math.trunc(Number(q.limit) || 50)))
    const offset = Math.max(0, Math.trunc(Number(q.offset) || 0))
    const all = targetMemory.timeline({
      kind: q.kind,
      platform: q.platform,
      chatId: q.chatId,
      level: q.level,
      about: q.about,
    })

    const facetBase =
      q.kind || q.platform || q.chatId || q.level || q.about ? targetMemory.timeline({}) : all
    const list = all.slice(offset, offset + limit)
    return {
      ok: true,
      list,
      total: all.length,
      hasMore: offset + list.length < all.length,
      facets: {
        chats: [...new Set(facetBase.map((g) => g.chatId).filter(Boolean))],
        platforms: [...new Set(facetBase.flatMap((g) => g.platforms || []))].sort(),
      },
    }
  })
  ctx.server.post('/memory/gists/delete', async (req) => {
    const b = await http.body(req)
    return storeFor(botFromReq(req, b)).deleteGist(b.id)
  })
  ctx.server.get('/profiles', async (req) => ({
    ok: true,
    list: storeFor(botFromReq(req)).profiles(),
  }))
  ctx.server.post('/profiles/save', async (req) => {
    const b = await http.body(req)
    if (
      (await storeFor(botFromReq(req, b)).setProfile(String(b.qq || ''), String(b.text || ''))) ===
      false
    )
      return { ok: false, message: '这个人尚未有直接互动，或已设置不再记住' }
    return { ok: true, message: b.text ? '小档案已保存' : '小档案已清空' }
  })
  ctx.server.post('/profiles/rebuild', async (req) => {
    const b = await http.body(req)
    try {
      return (await storeFor(botFromReq(req, b)).buildProfile(String(b.qq || '')))
        ? { ok: true, message: '按记忆重写好了' }
        : { ok: false, message: '关于 TA 的记忆还太少（至少 3 条）' }
    } catch (error) {
      return { ok: false, message: error.message }
    }
  })
  registerMemoryTransfer(ctx, { http, storeFor, botFromReq, defaultBotRef })
  ctx.server.post('/style/save', async (req) => {
    const b = await http.body(req)
    if (
      (await storeFor(botFromReq(req, b)).setStyle(
        String(b.key || ''),
        (b.list || []).map((t) => String(t).trim()).filter(Boolean),
      )) === false
    )
      return { ok: false, message: '这个人尚未有直接互动，或已设置不再记住' }
    return { ok: true, message: '说话方式已保存' }
  })
  ctx.server.post('/insights/save', async (req) => {
    const b = await http.body(req)
    if (
      (await storeFor(botFromReq(req, b)).setInsights(
        String(b.key || ''),
        (b.list || []).map((t) => String(t).trim()).filter(Boolean),
      )) === false
    )
      return { ok: false, message: '这个人尚未有直接互动，或已设置不再记住' }
    return { ok: true, message: '相处经验已保存' }
  })
  ctx.server.post('/memory/extract', async (req) => {
    const b = await http.body(req)

    return storeFor(botFromReq(req, b)).consolidate({ includeToday: b.includeToday !== false })
  })

  ctx.server.get('/memory/vector/status', async (req) => ({
    ok: true,
    ...storeFor(botFromReq(req)).vectorStatus(),
  }))
  ctx.server.post('/memory/vector/test', async (req) => {
    const b = await http.body(req)
    try {
      return {
        ok: true,
        ...(await storeFor(botFromReq(req, b)).vectorTest(String(b.text || '今天想吃白米饭'))),
      }
    } catch (error) {
      return { ok: false, message: error.message }
    }
  })
  ctx.server.post('/memory/vector/rebuild', async (req) => {
    let b: Record<string, any> = {}
    try {
      b = (await http.body(req)) || {}
    } catch {}
    const targetMemory = storeFor(botFromReq(req, b))
    if (!targetMemory.vectorReset())
      return { ok: false, message: '先开启向量检索并填好服务地址、模型和 Key' }
    await targetMemory.vectorSync()
    return {
      ok: true,
      message: '本机向量已清空，正在按当前记忆重新同步',
      ...targetMemory.vectorStatus(),
    }
  })

  ctx.server.get('/memory/rerank/status', async (req) => ({
    ok: true,
    ...storeFor(botFromReq(req)).rerankStatus(),
  }))
  ctx.server.post('/memory/rerank/test', async (req) => {
    const b = await http.body(req)
    try {
      return {
        ok: true,
        ...(await storeFor(botFromReq(req, b)).rerankTest(String(b.text || '今天想吃白米饭'))),
      }
    } catch (error) {
      return { ok: false, message: error.message }
    }
  })

}
