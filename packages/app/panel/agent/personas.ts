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
  parsePersona,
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
  personaHeader,
} from '../../../../src/persona/frontmatter.ts'
import { fileDigest } from '../../../../src/core/module/market/fingerprint.ts'
import { existsSync, lstatSync, readFileSync, renameSync, linkSync, mkdirSync, rmdirSync, rmSync, writeFileSync } from 'node:fs'
import { randomUUID } from 'node:crypto'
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
  function cardStatus(id: string, upstream: string) {
    if (!isValidPersonaId(id)) return { installed: false, update: false }
    const folder = join(personaDir(), id)
    const file = join(folder, id + '.md')
    if (!existsSync(folder)) return { installed: false, update: false }
    try {
      if (lstatSync(folder).isDirectory()) {
        const source = JSON.parse(readFileSync(join(folder, '.aurabot-source.json'), 'utf8'))
        const digest = fileDigest(file)
        if (source.id === id && digest && source.localSha256 === digest && source.sha256)
          return { installed: true, update: source.sha256 !== upstream, installedSha256: source.sha256 }
      }
    } catch {}
    return { installed: true, update: false, modified: true }
  }
  route('/persona/market', async (req) => {
    const force = query(req).force === '1'
    const info =
      typeof community.listMarketPersonasInfo === 'function'
        ? await community.listMarketPersonasInfo(force)
        : { cards: await community.listMarketPersonas(force), generatedAt: '' }
    listPersonas()
    return {
      ok: true,
      current: getConfig().persona.current,
      generatedAt: info.generatedAt || '',
      cards: info.cards.map((card) => ({ ...card, ...cardStatus(card.id, card.sha256) })),
    }
  })
  route('/persona/market/preview', async (req) => {
    const { id, sha256 } = query(req)
    return { ok: true, raw: (await community.personaFile(id, sha256)).raw }
  })
  const conflict = { ok: false as const, message: '本机已有这个 ID 的人格，请换一个 ID' }
  function storeCard(base: string, raw: string, displayName: string, allowCopy: boolean, market?: { sha256: string; from?: string }) {
    const parsed = parsePersona('', raw)
    if (!parsed.body) throw Error('人格正文为空')
    let installed = raw
    if (!parsed.name && displayName) {
      const name = displayName.replace(/[\r\n]+/g, ' ')
      const text = raw.replace(/^\uFEFF/, '')
      const header = personaHeader(text)
      installed = header
        ? '---\n' + header[1] + '\nname: ' + name + '\n---\n' + text.slice(header[0].length)
        : '---\nname: ' + name + '\n---\n\n' + text
    }
    const root = personaDir()
    let localId = base
    let folder = join(root, localId)
    const updating = !!market?.from
    if (market) {
      const state = cardStatus(base, market.sha256)
      if (state.modified) return { ok: false as const, message: '本地人格已修改或同名，未覆盖。可另存为副本。' }
      if (updating && state.installedSha256 !== market.from) return conflict
      if (state.installed && !updating) return conflict
    }
    if (!updating) for (let number = 2; ; number++) {
      try {
        mkdirSync(folder)
        break
      } catch (error) {
        if (error.code !== 'EEXIST') throw error
        if (!allowCopy) return conflict
        const suffix = '-' + number
        localId = base.slice(0, 40 - suffix.length) + suffix
        folder = join(root, localId)
      }
    }
    const tmp = join(root, '.' + randomUUID() + '.tmp')
    try {
      writeFileSync(tmp, installed, { flag: 'wx' })
      const file = join(folder, localId + '.md')
      if (updating) renameSync(tmp, file)
      else linkSync(tmp, file)
      if (market) {
        const metadata = join(folder, '.aurabot-source.json')
        const source = { id: base, sha256: market.sha256, localSha256: fileDigest(file) }
        writeFileSync(tmp + '.json', JSON.stringify(source), { flag: 'wx' })
        renameSync(tmp + '.json', metadata)
      }
    } catch (error) {
      try {
        rmdirSync(folder)
      } catch (cleanupError) {
        if (cleanupError.code !== 'ENOTEMPTY') throw cleanupError
      }
      throw error
    } finally {
      rmSync(tmp, { force: true })
      rmSync(tmp + '.json', { force: true })
    }
    return { ok: true as const, localId, parsed }
  }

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
    const { id } = await readBody(req)
    if (typeof id !== 'string' || !id || safeId(id) !== id || !readPersona(id))
      return { ok: false, message: '没有这个人格' }
    const others = listPersonas().filter(p => p.id !== id)
    if (!others.length) return { ok: false, message: '至少保留一个人格' }
    const cfg = getConfig()
    const settings = cfg.ext?.persona
    const references = (value: unknown) => typeof value === 'string' && value.trim() === id
    if (Object.values(cfg.adapterChat ?? {}).some((row: { personaId?: string }) => references(row?.personaId)))
      return { ok: false, message: '这张卡仍被适配器使用，请先在对应机器人的对话设置中更换人格卡' }
    if (references(settings?.personaId) || (Array.isArray(settings?.instances) &&
        settings.instances.some(row => references(row?.config?.personaId))))
      return { ok: false, message: '这张卡仍被人格插件使用，请先在对应分组更换人格卡' }
    if (usesPersona(id)) return { ok: false, message: '运行中的分组策略正在使用这张卡，请先更换人格卡' }
    if (id === safeId(cfg.persona.current)) return { ok: false, message: '默认人格不能删除，请先切换默认人格' }

    deletePersona(id)
    return { ok: true, list: listPersonas(), current: getConfig().persona.current }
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
