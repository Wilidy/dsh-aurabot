import { DEFAULTS } from '../../../../src/core/config/shape/defaults.ts'
import { restoreBundledPersona } from '../../../../src/persona/persona-files.ts'
import { personaGalleryDir } from '../../../modules/gallery/index.ts'
import { readLocalFile } from '../local-file.ts'
import {
  readLook,
  lookImage,
  lookMime,
  saveLookImage,
  deleteLookImage,
  configureLookImage,
  lookImages,
  describeLook,
  saveAppearance,
  importReferenceImages,
} from '../../../../src/persona/persona-look.ts'
import {
  readPersona,
  listPersonas,
  savePersona,
  safeId,
  deletePersona,
  personaDir,
  personaNow,
} from '../../../../src/persona/personas.ts'
import {
  isValidPersonaId,
  parseImportedPersonaMarkdown,
  normalizeReferenceImages,
} from '../../../../src/persona/frontmatter.ts'
import { fileDigest } from '../../../../src/core/module/market/fingerprint.ts'
import { cardStatus, conflict, registerPersonaComparison, storeCard } from './persona-market.ts'
import { join } from 'node:path'

export function registerPersonaRoutes({
  usesPersona = (_id: string) => false,
  http,
  ctx,
  generate,
  getConfig,
  bridge,
  hub,
  setConfig,
  log,
  community,
  openFolder = undefined,
}) {
  const { send, route, query, readRaw, readBody } = http

  const personaPost = (req, res) => {
    if (req.method === 'POST') return true
    send(res, 405, { ok: false, message: '请使用 POST' })
    return false
  }
  const savedLookId = (id) => {
    readLook(id)
    if (!readPersona(id)) throw new Error('请先保存人格')
    return id
  }
  route('/persona/look', async (req) => ({ ok: true, look: readLook(savedLookId(query(req).id)) }))
  route('/persona/look/image', async (req, res) => {
    const q = query(req)
    const buf = lookImage(savedLookId(q.id), q.imageId)
    if (!buf) {
      if (q.avatar === '1') return send(res, 204, '')
      send(res, 404, { ok: false, message: '还没有人设图' })
      return
    }
    res.setHeader?.('x-content-type-options', 'nosniff')
    send(res, 200, buf, lookMime(buf))
  })
  route('/persona/look/upload', async (req, res) => {
    if (!personaPost(req, res)) return
    const b = JSON.parse((await readRaw(req, 8 * 1024 * 1024)).toString('utf8'))
    const id = savedLookId(b?.id)
    const match =
      typeof b.data === 'string' &&
      b.data.match(/^data:image\/(?:png|jpeg|jpg|gif|webp);base64,([A-Za-z0-9+/]+={0,2})$/)
    if (!match || match[1].length % 4 !== 0) throw new Error('请选择有效的图片 data URL')
    return {
      ok: true,
      look: saveLookImage(id, Buffer.from(match[1], 'base64'), {
        imageId: b.imageId,
        append: b.append === true,
      }),
    }
  })
  route('/persona/look/delete', async (req, res) => {
    if (!personaPost(req, res)) return
    const b = await readBody(req)
    return { ok: true, look: deleteLookImage(savedLookId(b.id), b.imageId) }
  })
  route('/persona/look/configure', async (req, res) => {
    if (!personaPost(req, res)) return
    const b = JSON.parse((await readRaw(req, 16 * 1024)).toString('utf8'))
    return {
      ok: true,
      look: configureLookImage(savedLookId(b.id), b.imageId, {
        reference: b.reference,
        note: b.note,
      }),
    }
  })
  route('/persona/look/describe', async (req, res) => {
    if (!personaPost(req, res)) return
    const b = await readBody(req)
    const id = savedLookId(b.id)
    const buffers = lookImages(id)
    if (!buffers.length) throw new Error('请先上传人设图')
    const imageHash = readLook(id).imageHash
    const text = await describeLook({ dsh: ctx, generate, cfg: getConfig(), buffers })

    if (!readPersona(id) || readLook(id).imageHash !== imageHash)
      throw new Error('人设图已变化，请重新解析')
    return { ok: true, text, imageHash }
  })
  registerPersonaComparison({ http, community, bridge, personaPost })
  route('/persona/market', async (req) => {
    const force = query(req).force === '1'
    const info =
      typeof community.listMarketPersonasInfo === 'function'
        ? await community.listMarketPersonasInfo(force)
        : { cards: await community.listMarketPersonas(force), generatedAt: '' }
    const root = personaDir()
    return {
      ok: true,
      current: getConfig().persona.current,
      generatedAt: info.generatedAt || '',
      cards: info.cards.map((card) => ({ ...card, ...cardStatus(card.id, card.sha256, root) })),
    }
  })
  route('/persona/market/preview', async (req) => {
    const { id, sha256 } = query(req)
    return { ok: true, raw: (await community.personaFile(id, sha256)).raw }
  })
  route('/persona/import', async (req, res) => {
    if (!personaPost(req, res)) return
    const { filename, raw } = await readLocalFile(req, readRaw, /\.(?:md|markdown)$/i)
    const card = parseImportedPersonaMarkdown(filename, raw)
    if ('error' in card) return { ok: false, message: card.error }

    const result = storeCard(card.id, raw, card.name, true)
    if (!result.ok) return result
    bridge.refresh()
    return { ok: true, id: result.localId, message: '已导入人格「' + card.name + '」，可在人格插件中切换' }
  })

  route('/persona/market/install', async (req, res) => {
    if (!personaPost(req, res)) return
    const { id, sha256, localId: requestedId, from } = await readBody(req)
    const base = requestedId === undefined ? id : requestedId
    if (
      typeof base !== 'string' ||
      base !== base.trim().toLowerCase() ||
      !isValidPersonaId(base)
    )
      return { ok: false, message: '请输入有效的本机人格 ID' }
    if (requestedId !== undefined && readPersona(base)) return conflict
    const { card, raw } = await community.personaFile(id, sha256, 'install')
    const result = storeCard(base, raw, card.name, false, requestedId === undefined ? { sha256, from } : undefined)
    if (!result.ok) return result
    const { localId, parsed } = result
    const refUrls = normalizeReferenceImages([
      ...(parsed.referenceImages || []),
      ...(card.referenceImages || []),
    ])
    let lookImport:
      | { imported: number; skipped: number; failed: Array<{ url: string; reason: string }> }
      | undefined
    if (refUrls.length) {
      const transport =
        typeof community?.httpTransport === 'function' ? community.httpTransport() : undefined
      const resImport = await importReferenceImages(localId, refUrls, {
        ...(transport?.fetcher ? { fetcher: transport.fetcher } : {}),
        mirrors: transport?.mirrors ?? getConfig()?.github,
        log,
      })
      lookImport = {
        imported: resImport.imported,
        skipped: resImport.skipped,
        failed: resImport.failed,
      }
    }
    bridge.refresh()
    return { ok: true, id: localId, ...(lookImport ? { lookImport } : {}) }
  })
  route('/personas', async () => ({
    ok: true,
    list: listPersonas(),
    current: getConfig().persona.current,
  }))
  route('/personas/gallery/open', async (req, res) => {
    if (!personaPost(req, res)) return
    if (typeof openFolder !== 'function')
      return { ok: false, message: '当前环境不支持打开本地目录' }
    const id = (await readBody(req))?.persona || personaNow(getConfig())
    if (typeof id !== 'string' || safeId(id) !== id || !readPersona(id))
      return { ok: false, message: '请选择有效的人格' }
    return openFolder(personaGalleryDir(id))
  })
  route('/personas/open', async () => {
    if (typeof openFolder !== 'function')
      return { ok: false, message: '当前环境不支持打开本地目录' }
    return openFolder(personaDir())
  })
  route('/persona/get', async (req) => {
    const p = readPersona(query(req).id)
    return p
      ? { ok: true, persona: p, look: readLook(p.id) }
      : { ok: false, message: '没有这个人格' }
  })
  route('/persona/save', async (req, res) => {
    if (!personaPost(req, res)) return
    const b = await readBody(req)
    if (b.createOnly === true) {
      const rawId = typeof b.id === 'string' ? b.id.trim() : ''
      if (!isValidPersonaId(rawId)) {
        return {
          ok: false,
          code: 'INVALID_PERSONA_ID',
          message: '人格 ID 只能使用 1~40 位英文字母、数字、- 或 _',
        }
      }
      if (readPersona(rawId)) {
        return {
          ok: false,
          code: 'PERSONA_EXISTS',
          message: '本机已有这个 ID 的人格，请修改人格 ID 后再保存',
        }
      }
      b.id = rawId
    }
    readLook(b.id)
    if (b.appearance !== undefined && typeof b.appearance !== 'string')
      throw new Error('外貌描述须为文字')
    const p = savePersona(b.id, b)
    if (b.appearance !== undefined) saveAppearance(p.id, b.appearance, b.appearanceSource)
    let lookImport:
      | { imported: number; skipped: number; failed: Array<{ url: string; reason: string }> }
      | undefined
    const shouldImportRefs =
      (b.importReferenceImages === true || b.createOnly === true) && p.referenceImages?.length
    if (shouldImportRefs) {
      const transport =
        typeof community?.httpTransport === 'function' ? community.httpTransport() : undefined
      const resImport = await importReferenceImages(p.id, p.referenceImages, {
        ...(transport?.fetcher ? { fetcher: transport.fetcher } : {}),
        mirrors: transport?.mirrors ?? getConfig()?.github,
        log,
      })
      lookImport = {
        imported: resImport.imported,
        skipped: resImport.skipped,
        failed: resImport.failed,
      }
    }
    bridge.refresh()
    return {
      ok: true,
      persona: p,
      look: readLook(p.id),
      ...(lookImport ? { lookImport } : {}),
      message: '保存成功',
    }
  })
  route('/persona/delete', async (req, res) => {
    if (!personaPost(req, res)) return
    const { id, confirmDefault, expectDefault } = await readBody(req)
    const cards = listPersonas()
    if (typeof id !== 'string' || !id || safeId(id) !== id || !cards.some(p => p.id === id))
      return { ok: false, message: '没有这个人格' }
    const cfg = getConfig()
    const active = id === safeId(cfg.persona.current)
    const fallback = DEFAULTS.persona.current
    const reset = active && id === fallback
    if (!active && (expectDefault || confirmDefault !== undefined))
      return { ok: false, message: '默认人格已变化，请刷新后重试' }
    if (!active && cards.length < 2)
      return { ok: false, message: '至少保留一个人格' }
    const settings = cfg.ext?.persona
    const references = (value: unknown) => typeof value === 'string' && value.trim() === id
    if (!reset && Object.values(cfg.adapterChat ?? {}).some((row: { personaId?: string }) => references(row?.personaId)))
      return { ok: false, message: '这张卡仍被适配器使用，请先在对应机器人的对话设置中更换人格卡' }
    if (!reset && (references(settings?.personaId) || (Array.isArray(settings?.instances) &&
        settings.instances.some(row => references(row?.config?.personaId)))))
      return { ok: false, message: '这张卡仍被人格插件使用，请先在对应分组更换人格卡' }
    if (!reset && usesPersona(id)) return { ok: false, message: '运行中的分组策略正在使用这张卡，请先更换人格卡' }
    if (active) {
      if (hub.busy()) return { ok: false, message: '机器人正在回复或执行任务，请稍后再删除默认人格' }
      const digest = fileDigest(join(personaDir(), id, id + '.md'))
      if (!digest) return { ok: false, message: '无法核对人格文件，请刷新后重试' }
      if (confirmDefault === undefined) {
        const next = readPersona(fallback)
        return { ok: false, code: 'CONFIRM_DEFAULT_DELETE', digest, reset,
          message: reset
            ? '这是框架默认人格。删除后将恢复内置原版，本地修改、人设图和人格补全将被重置。记忆和会话记录保留。'
            : '这是当前默认人格。删除后将' + (next ? '切回「' + (next.name || fallback) + '」' : '恢复并使用框架默认人格') + '，记忆和会话记录保留。' }
      }
      if (confirmDefault !== digest) return { ok: false, message: '人格内容已变化，请重新核对后再删除' }
      if (reset || !readPersona(fallback)) restoreBundledPersona(fallback, reset)
      if (!reset) {
        if (!readPersona(fallback)) throw Error('无法恢复框架默认人格')
        setConfig({ ...cfg, persona: { ...cfg.persona, current: fallback } })
      }
    }
    if (!reset) {
      try { deletePersona(id) } catch (error) {
        if (active && readPersona(id)) setConfig(cfg)
        throw error
      }
    }
    bridge.refresh()
    return { ok: true, list: listPersonas(), current: getConfig().persona.current, reset }
  })
  route('/persona/use', async (req) => {
    const b = await readBody(req)
    const id = safeId(b.id)
    if (!readPersona(id)) return { ok: false, message: '没有这个人格' }

    if (id !== safeId(getConfig().persona.current) && hub.busy())
      return { ok: false, message: '她正在回复或在忙后台的事，等这一轮结束再切' }
    setConfig({ ...getConfig(), persona: { ...getConfig().persona, current: id } })
    log.info(`切换人格 → ${id}`)
    return { ok: true, current: id, message: '已切换默认人格' }
  })

  route('/persona/polish', async (req) => {
    const b = await readBody(req)
    const title = String(b.title || '').slice(0, 30) || '开场（她是谁）'
    const text = String(b.text || '').slice(0, 4000)
    const others = (Array.isArray(b.others) ? b.others : [])
      .map((x) => String(x).slice(0, 30))
      .slice(0, 20)
    const system =
      '你在帮人改一个聊天角色的人设。人设按【标题】分节，你一次只改其中一节。' +
      '只输出这一节改好后的正文：不要写标题，不要加粗、不要 Markdown 标题，不要任何解释。原来是「- 」开头的条目就继续用条目，一条一行、短句。'
    const ask = [
      `角色：${String(b.name || '她').slice(0, 30)}`,
      `要改的这一节：${title}`,
      `人设里另外几节：${others.join('、') || '无'}（只是让你知道还有哪些，别把它们的内容写进这一节）`,
      text.trim()
        ? '要求：保留原来的设定和事实，不编新的身份信息；说得更具体、更像真人；删掉重复和空话；长度别超过原来的 1.5 倍。'
        : '要求：这一节还是空的，按这个角色和这一节的标题写 4 到 8 条。',
      text.trim() ? `原文：\n${text}` : '',
    ]
      .filter(Boolean)
      .join('\n')
    try {
      const out = String(
        (await generate({
          cfg: getConfig(),
          module: 'persona',
          system,
          text: ask,
          maxTokens: 1500,
          temperature: 0.6,
        })) || '',
      )
        .replace(/^```[a-z]*\n?|\n?```$/g, '')
        .replace(new RegExp('^【' + title.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '】\\s*'), '')
        .trim()
      return out ? { ok: true, text: out } : { ok: false, message: '模型没给出内容，再试一次' }
    } catch (error) {
      return { ok: false, message: '润色没成功：' + error.message }
    }
  })
}
