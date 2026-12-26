import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { cleanupDir } from '../helpers/cleanup.js'
import { registerPersonaRoutes } from '../../packages/app/panel/agent/personas.ts'
import { createCommunity } from '../../src/core/module/market/community.ts'
import { currentPersonaText, readPersona, savePersona } from '../../src/persona/personas.ts'

test('从市场预览、下载新卡，立即列出并切换，同时保留本机编辑', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'aura-persona-market-'))
  const previous = process.env.AURABOT_DATA_DIR
  process.env.AURABOT_DATA_DIR = root
  t.after(() => {
    if (previous === undefined) delete process.env.AURABOT_DATA_DIR
    else process.env.AURABOT_DATA_DIR = previous
    cleanupDir(root)
  })
  const raw = '---\nname: 海风\ndescription: 沿海旅行者\ntags: [海边]\n---\n\n你喜欢看海。\n'
  const id = 'seabreeze'
  const sha256 = createHash('sha256').update(raw).digest('hex')
  const source = 'https://github.com/tester/cards/blob/main/sea.md'
  const rawUrl = 'https://raw.githubusercontent.com/tester/cards/' + 'a'.repeat(40) + '/sea.md'
  const card = { id, name: '海风', sha256, size: Buffer.byteLength(raw), source, rawUrl }
  const plainText = '# 海岸笔记\n现在是 ${weekday}。'
  const plain = {
    ...card,
    id: 'card-123',
    name: '海岸',
    rawUrl: rawUrl.replace('sea.md', 'coast.md'),
    size: Buffer.byteLength(plainText),
    sha256: createHash('sha256').update(plainText).digest('hex'),
  }
  const builtin = { ...card, name: '大肥鱼', id: 'dafeiyu' }
  const requests = []
  const registryUrl = 'https://example.org/market.json'
  let file = raw
  let cfg = { persona: { current: 'dafeiyu' } }
  let refreshes = 0
  const community = createCommunity({
    registryUrl,
    getConfig: () => cfg,
    httpTransport: () => ({
      mirrors: { proxyEnabled: false },
      fetcher: async (url) => {
        if (String(url) === registryUrl)
          return Response.json({
            schema: 2,
            generatedAt: '2026-12-08T06:00:00.000Z',
            entries: [],
            personas: [builtin, card, plain],
          })
        requests.push(String(url))
        return new Response(String(url) === plain.rawUrl ? plainText : file)
      },
    }),
  })
  const routes = new Map()
  registerPersonaRoutes({
    http: {
      route: (path, fn) => routes.set(path, fn),
      query: (req) => req,
      readBody: (req) => req,
    },
    community,
    bridge: {
      refresh: () => {
        refreshes++
      },
    },
    hub: { busy: () => false },
    log: { info() {} },
    getConfig: () => cfg,
    setConfig: (next) => {
      cfg = next
    },
  })
  const call = (path, data = {}) => routes.get(path)({ method: 'POST', ...data })
  const marketRes = await call('/persona/market')
  assert.deepEqual(marketRes.cards.map((c) => c.id), [card.id, plain.id])
  await assert.rejects(call('/persona/market/preview', builtin), /市场条目已变化/)
  await assert.rejects(call('/persona/market/install', { ...builtin, localId: 'copy' }), /市场条目已变化/)
  assert.deepEqual(requests, [])
  assert.equal(marketRes.cards[0].installed, false)
  assert.equal(marketRes.generatedAt, '2026-12-08T06:00:00.000Z')
  assert.equal((await call('/persona/market/preview', card)).raw, raw)
  assert.deepEqual(requests, [rawUrl])
  file = raw.replace('看海', '听风')
  await assert.rejects(call('/persona/market/install', card))
  assert.equal(readPersona(id), null)
  file = raw
  assert.equal((await call('/persona/market/install', card)).ok, true)
  assert.equal(requests.at(-1), rawUrl)
  assert.equal(refreshes, 1)
  assert.equal(readPersona(id).raw, raw)
  assert.equal((await call('/persona/market')).cards[0].installed, true)
  assert.ok((await call('/personas')).list.some((p) => p.id === id))
  assert.equal(cfg.persona.current, 'dafeiyu')
  assert.equal((await call('/persona/use', { id })).ok, true)
  assert.equal(currentPersonaText(cfg.persona.current), '你喜欢看海。')
  const release = async text => {
    file = text
    card.sha256 = createHash('sha256').update(file).digest('hex')
    card.size = Buffer.byteLength(file)
    return (await call('/persona/market', { force: '1' })).cards[0]
  }
  const update = await release(raw.replace('看海', '听风'))
  assert.equal(update.update, true)
  assert.equal((await call('/persona/market/install', { ...card, from: update.installedSha256 })).ok, true)
  assert.equal(currentPersonaText(id), '你喜欢听风。')
  assert.equal((await call('/persona/market')).cards[0].update, false)
  const pending = await release(raw)
  assert.equal(pending.update, true)
  savePersona(id, { name: '海风', body: '本机修改' })
  assert.equal((await call('/persona/market/install', { ...card, from: pending.installedSha256 })).ok, false)
  const downloads = await Promise.all([
    call('/persona/market/install', card),
    call('/persona/market/install', card),
  ])
  assert.ok(downloads.every(result => !result.ok))
  assert.equal(readPersona(id + '-2'), null)
  const local = (await call('/persona/market')).cards[0]
  assert.equal(local.modified, true)
  assert.equal(local.update, false)
  assert.equal(cfg.persona.current, id)
  assert.equal(readPersona(id).description, '沿海旅行者')
  assert.equal(currentPersonaText(id), '本机修改')
  for (const localId of ['../other', 'CON', 'nul', '']) {
    assert.equal((await call('/persona/market/install', { ...card, localId })).ok, false)
  }
  const copy = { ...card, localId: 'seabreeze-copy' }
  const parallel = await Promise.all([
    call('/persona/market/install', copy),
    call('/persona/market/install', copy),
  ])
  assert.equal(parallel.filter((result) => result.ok).length, 1)
  assert.equal(readPersona(copy.localId).raw, raw)
  assert.equal(currentPersonaText(id), '本机修改')
  assert.equal((await call('/persona/market/preview', plain)).raw, plainText)
  assert.equal((await call('/persona/market/install', plain)).ok, true)
  assert.equal(readPersona(plain.id).name, '海岸')
  assert.equal(readPersona(plain.id).body, plainText)
  assert.match(currentPersonaText(plain.id), /现在是 （见本轮【当前本机时间】中的星期）。/)
})
