import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createHash } from 'node:crypto'

const root = mkdtempSync(join(tmpdir(), 'ab-sticker-names-'))
process.env.AURABOT_DATA_DIR = root
after(() => rmSync(root, { recursive: true, force: true }))
const { createStickerStore } = await import('../../packages/modules/stickers/store.ts')
const { createImageNotes } = await import('../../packages/modules/chat/media/image-notes.ts')
const { normalize } = await import('../../src/core/config/index.ts')
const { savePersona, personaScope } = await import('../../src/persona/personas.ts')
const { saveLookImage } = await import('../../src/persona/persona-look.ts')

const png = n => Buffer.concat([Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=', 'base64'
), Buffer.from([n])])
const actor = { subject: '蓝发女孩', traits: ['蓝色头发', '鲸尾'], confidence: 0.96, action: '挥手' }
const label = { description: '蓝发女孩在挥手', subject: actor.subject, category: '开心', tags: ['问好'], subjects: [actor] }
const role = { enabled: true, name: '阿澜', aliases: '小澜、澜澜', traits: '蓝发、鲸尾、星形发夹' }

function fixture(t, generate = () => label, override = {}) {
  const cfg = normalize({ stickers: { naming: { blue: { ...role, ...override }, red: {
    enabled: true, name: '小红', traits: '红发、红围巾',
  } } } })
  cfg.persona.current = 'blue'
  const directory = mkdtempSync(join(root, 'account-'))
  const calls = []
  const open = () => {
    const store = createStickerStore({
      dsh: {}, getConfig: () => cfg, directory, log: { info() {}, warn() {}, debug() {} },
      generate: async req => { calls.push(req); return JSON.stringify(await generate(req)) },
    })
    t.after(() => store.dispose())
    return store
  }
  const store = open()
  const read = () => JSON.parse(readFileSync(join(directory, 'index.json'), 'utf8'))
  const add = async (i, extra = {}) => {
    const result = await store.addFromBuffer(png(i), { upload: false, ...extra })
    assert.equal(result.ok, true, result.reason)
    if (!extra.deferLabel) await t.waitFor(() =>
      assert.ok(store.library().items.find(it => it.md5 === result.item.md5)?.description))
    return result.item.md5
  }
  return { store, cfg, calls, directory, open, add, read }
}

test('#830 未启用的旧配置保持原有行为，规则按人格分开并清理异常值', async t => {
  const { store, cfg, calls, add } = fixture(t)
  assert.deepEqual(normalize({}).stickers.naming, {})
  cfg.stickers.naming = normalize({ stickers: { naming: JSON.parse(
    '{"__proto__":{"enabled":true},"constructor":{},"bad/id":{},"blue":{"enabled":"true","format":"无角色"}}'
  ) } }).stickers.naming
  assert.deepEqual(Object.keys(cfg.stickers.naming), ['blue'])
  assert.equal(cfg.stickers.naming.blue.enabled, false)
  assert.equal(cfg.stickers.naming.blue.format, '{角色}·{动作}')
  await add(1)
  assert.equal(store.available()[0].name, label.description)
  assert.doesNotMatch(calls[0].text, /subjects/)
})

test('#830 聊天与入库共用单次识图，名字只属于当前人格，切换和重启都保留中性缓存', async t => {
  const { store, open, cfg, calls, directory, add } = fixture(t)
  const bytes = png(2)
  const notes = createImageNotes()
  notes.remember(bytes, bytes, true, '[表情包]')
  const [result, id] = await Promise.all([
    notes.prepare([{ type: 'image', data: bytes }], store.library(), store), add(2),
  ])
  assert.equal(calls.length, 1)
  assert.doesNotMatch(calls[0].text, /阿澜|小澜/)
  assert.match(result.blocks[0].text, /蓝发女孩在挥手/)
  const row = store.library().items[0]
  assert.equal(row.name, '阿澜·挥手')
  assert.equal(row.subject, '阿澜')
  assert.equal(row.description, label.description)
  assert.deepEqual(row.tags, ['问好', '挥手', '开心'])
  assert.equal(store.match('小澜').md5, id)
  assert.equal(store.match('阿澜·挥手').md5, id)
  assert.equal(personaScope.run('red', () => store.match('小澜')), null)
  assert.equal(personaScope.run('red', () => store.available()[0].name), label.description)
  assert.doesNotMatch(JSON.stringify(personaScope.run('red', () => store.library())), /阿澜|澜澜/)
  assert.doesNotMatch(readFileSync(join(directory, 'recognition.json'), 'utf8'), /阿澜|小澜/)
  store.dispose()
  const next = open()
  assert.equal(next.library().items[0].name, '阿澜·挥手')
  cfg.persona.current = 'red'
  assert.equal((await next.recognize(bytes)).name, label.description)
  assert.equal(next.library().items[0].subject, actor.subject)
  assert.equal(calls.length, 1)
})

test('#830 不按别名、单一发色、跨主体拼接、低置信度或含糊多人画面命名', async t => {
  const single = { ...actor, subject: '小澜', traits: ['蓝发', '蓝色头发'] }
  const examples = [
    [single], [single, { ...actor, traits: ['鲸尾'] }], [{ ...actor, confidence: 0.89 }],
    [{ ...actor, confidence: '1' }], [{ ...actor, confidence: 99 }], [actor, actor], [],
  ]
  let n = 0
  const { add, store } = fixture(t, () => ({ ...label, subjects: examples[n++] }))
  for (let i = 0; i < examples.length; i++) await add(i)
  assert.ok(store.available().every(it => it.name === label.description && it.subject === actor.subject))
})

test('#830 多人画面保留其他角色，遵循自定义格式并尊重上传时填写的字段', async t => {
  const { store, add } = fixture(t, () => ({
    ...label, subjects: [actor, { subject: '白猫', traits: ['白毛'], confidence: 1 }],
  }), { format: '{角色}的{情绪}{动作}' })
  await add(1, { tags: ['收藏', '不随机'] })
  await add(2, { name: '手填名字' })
  const [first, second] = store.available()
  assert.equal(first.subject, '阿澜、白猫')
  assert.equal(first.name, '阿澜的开心挥手')
  assert.deepEqual(first.tags, ['收藏', '不随机'])
  assert.equal(second.name, '手填名字')
})

test('#830 关联人设图需明确同一角色；不满足外观阈值、未勾选参考图时都不套用', async t => {
  savePersona('blue', { name: '小蓝', body: '测试人格' })
  const ref = png(20)
  saveLookImage('blue', ref)
  let n = 0
  const examples = [[{ ...actor, sameReference: true }], [actor], [{ ...actor, traits: ['蓝发'], sameReference: true }]]
  const { store, calls, add } = fixture(t, () => ({ ...label, subjects: examples[n++] }), { name: '', reference: true })
  for (let i = 0; i < 3; i++) await add(i)
  assert.equal(calls[0].images.length, 2)
  assert.equal(calls[0].images[1].data, ref.toString('base64'))
  assert.deepEqual(store.available().map(i => i.name), ['小蓝·挥手', label.description, label.description])
})

test('#830 识别进行中手改角色和标签，迟到的后台结果不能覆盖人工数据或缓存', async t => {
  const entered = Promise.withResolvers()
  const wait = Promise.withResolvers()
  const { store, calls } = fixture(t, async () => { entered.resolve(); await wait.promise; return label })
  const buf = png(1)
  const { item } = await store.addFromBuffer(buf)
  await entered.promise
  const done = store.recognize(buf)
  store.edit(item.md5, { name: '保留', description: '自定义', subject: '自定义角色', tags: ['不随机'] })
  wait.resolve()
  await done
  await new Promise(setImmediate)
  assert.equal(store.library().items[0].name, '保留')
  assert.deepEqual(store.available()[0].tags, ['不随机'])
  assert.equal((await store.recognize(buf)).subject, '自定义角色')
  await store.captionLibrary({ all: true })
  await t.waitFor(() => assert.equal(store.captionStatus().running, false))
  assert.equal(store.available()[0].subject, '自定义角色')
  assert.equal(store.available()[0].description, '自定义')
  assert.equal(store.available()[0].name, '保留')
  assert.equal((await store.recognize(buf)).subject, '自定义角色')
  assert.equal(calls.length, 2)
})

test('#830 已有素材先预览再选择，保留原始描述，跳过手改、改规则和过期或跨账号的提交', async t => {
  const { store, add, calls, cfg, read } = fixture(t)
  cfg.stickers.naming.blue.enabled = false
  const a = await add(1), b = await add(2), c = await add(3), d = await add(4)
  cfg.stickers.naming.blue.enabled = true
  store.edit(c, { name: '主人手改' })
  const before = read()
  const p = await store.previewNames([a, b, c, d])
  assert.deepEqual(read(), before)
  assert.equal(calls.length, 4)
  assert.equal(p.rows[0].after, '阿澜·挥手')
  assert.equal(p.rows[2].token, undefined)
  assert.equal(fixture(t).store.applyNames([p.rows[0].token]).changed.length, 0)
  store.edit(b, { subject: '别改我' })
  const applied = store.applyNames(p.rows.slice(0, 2).map(r => r.token))
  assert.equal(applied.changed.length, 1)
  assert.equal(applied.skipped, 1)
  assert.equal(store.applyNames([p.rows[0].token]).changed.length, 0)
  cfg.stickers.naming.blue.name = '改过的规则'
  assert.equal(store.applyNames([p.rows[3].token]).changed.length, 0)
  assert.deepEqual(store.library().items.map(row => row.name), ['阿澜·挥手', label.description, '主人手改', label.description])
  assert.equal(store.available()[0].description, label.description)
  cfg.persona.current = 'red'
  assert.equal(store.available()[0].name, label.description)
})

test('#830 旧缓存只含描述时不猜测，明确选择补识别后可核对再写入', async t => {
  const { store, calls, add } = fixture(t)
  const id = await add(1, { deferLabel: true })
  const hash = createHash('sha256').update(png(1)).digest('hex')
  store.labels.set(hash, { name: '旧缓存', subject: '女孩', tags: [] })
  const before = await store.previewNames([id])
  assert.equal(before.rows[0].missing, true)
  assert.equal(calls.length, 0)
  const preview = await store.previewNames([id], true, before.ruleVersion)
  assert.equal(calls.length, 1)
  assert.ok(preview.rows[0].token)
  assert.equal(store.library().items[0].name, '')
  assert.equal(store.applyNames([preview.rows[0].token]).changed.length, 1)
  assert.equal(store.library().items[0].name, '阿澜·挥手')
  assert.equal(store.library().items[0].description, label.description)
})

test('#830 编辑器和后台对同义、包含关系和非法特征的处理一致', async t => {
  const { stickerTraitKeys, independentTraits } = await import('../../src/core/config/sticker-naming.ts')
  assert.equal(independentTraits(stickerTraitKeys('蓝发、蓝色头发、长蓝发')), false)
  assert.equal(independentTraits(stickerTraitKeys('蓝发、蓝色头发、长蓝发、鲸尾')), true)
  const { store, cfg, add, calls } = fixture(t, undefined, { traits: '蓝发、蓝色头发、长蓝发', aliases: {} })
  assert.equal(cfg.stickers.naming.blue.aliases, '')
  await add(10)
  assert.doesNotMatch(calls[0].text, /subjects/)
  assert.equal(store.library().items[0].name, label.description)
})

test('#830 同名人格、账号或规则切换后，过期预览不能把图片发去补识别', async t => {
  const { store, cfg, calls, add } = fixture(t)
  const other = fixture(t)
  const id = await add(11, { deferLabel: true })
  await other.add(11, { deferLabel: true })
  const { ruleVersion } = await store.previewNames([id])
  cfg.stickers.naming.red = { ...cfg.stickers.naming.blue }
  cfg.persona.current = 'red'
  assert.equal((await store.previewNames([id], true, ruleVersion)).ok, false)
  cfg.persona.current = 'blue'
  cfg.stickers.naming.blue.traits = '蓝眼、眼镜'
  assert.equal((await store.previewNames([id], true, ruleVersion)).ok, false)
  assert.equal((await other.store.previewNames([id], true, ruleVersion)).ok, false)
  assert.equal((await other.store.previewNames([id], true)).ok, false)
  assert.equal(calls.length + other.calls.length, 0)
})

test('#830 预览后重复收录补写的名称不可覆盖，发送计数不影响确认，过期令牌无效', async t => {
  const { store, add, calls } = fixture(t)
  const ids = await Promise.all([12, 13, 14].map(i => add(i, { deferLabel: true })))
  const { ruleVersion } = await store.previewNames(ids)
  const tokens = []
  for (const id of ids) {
    const p = await store.previewNames([id], true, ruleVersion)
    tokens.push(p.rows[0].token)
  }
  assert.equal((await store.previewNames([ids[0]], true, ruleVersion)).rows[0].after, '阿澜·挥手')
  assert.equal(calls.length, 3, '补识别应当复用已有的通用画面证据')
  await add(12, { name: '稍后补填', deferLabel: true })
  store.markUsed(ids[1])
  const applied = store.applyNames([tokens[0], tokens[1], tokens[1]])
  assert.equal(applied.changed.length, 1)
  assert.equal(applied.skipped, 1)
  assert.equal(applied.changed[0].md5, ids[1])
  assert.equal(store.library().items[0].name, '稍后补填')
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() })
  t.mock.timers.tick(15 * 60_000)
  assert.equal(store.applyNames([tokens[2]]).skipped, 1)
})

test('#830 同一画面中的其他主体即使没有特征也不能丢失，无法列全主体时保留原始描述', async t => {
  const examples = [[actor, { subject: '白猫' }], [actor, {}], [actor, ...Array(6).fill({ subject: '小猫' })]]
  const { store, add } = fixture(t, () => ({ ...label, subjects: examples.shift() }))
  for (const i of [15, 16, 17]) await add(i)
  assert.deepEqual(store.available().map(it => it.subject), ['阿澜、白猫', actor.subject, actor.subject])
})

test('#830 后台队列等待期间切换人格，不能给旧素材附上新人格参考图', async t => {
  savePersona('red', { name: '小红', body: '另一个人格' })
  saveLookImage('red', png(24))
  const started = Promise.withResolvers()
  const resume = Promise.withResolvers()
  const { store, calls, cfg } = fixture(t, async () => {
    started.resolve()
    await resume.promise
    return label
  })
  cfg.stickers.naming.red.reference = true
  await store.addFromBuffer(png(15), { upload: false })
  await started.promise
  await store.addFromBuffer(png(16), { upload: false })
  cfg.persona.current = 'red'
  resume.resolve()
  await t.waitFor(() => assert.ok(store.library().items[1].description))
  assert.equal(calls.length, 2)
  assert.equal(calls[1].images.length, 1)
  assert.doesNotMatch(calls[1].text, /红发|红围巾/)
  cfg.persona.current = 'blue'
  assert.ok(store.available().every(item => item.name === label.description))
})

test('#830 补识别失败暂停且不写库，重新发起仍可使用原有预览', async t => {
  let failed = true
  const { store, calls, add, read } = fixture(t, () => failed ? null : label)
  const id = await add(18, { deferLabel: true })
  const before = read()
  const { ruleVersion } = await store.previewNames([id])
  const result = await store.previewNames([id], true, ruleVersion)
  assert.equal(result.ok, false)
  assert.match(result.message, /暂停/)
  assert.deepEqual(before, read())
  failed = false
  assert.equal((await store.previewNames([id], true, ruleVersion)).rows[0].after, '阿澜·挥手')
  assert.equal(calls.length, 2)
})

test('#830 一批 150 张中只改符合条件的 50 张，不重复请求视觉模型', async t => {
  const { directory, store, calls, read } = fixture(t)
  const items = Array.from({ length: 150 }, (_, i) => {
    const bytes = png(i)
    const md5 = createHash('md5').update(bytes).digest('hex')
    const file = md5 + '.png'
    writeFileSync(join(directory, file), bytes)
    const traits = i % 3 === 0 ? actor.traits : ['蓝发']
    return { md5, file, ...label, name: label.description, subjects: [{ ...actor, traits }] }
  })
  writeFileSync(join(directory, 'index.json'), JSON.stringify({ items }))
  const { rows } = await store.previewNames(items.map(it => it.md5))
  assert.equal(rows.length, 150)
  const selected = rows.filter(row => row.token)
  assert.deepEqual(selected.map(row => row.md5), items.filter((_, i) => i % 3 === 0).map(it => it.md5))
  const saved = store.applyNames(selected.map(row => row.token))
  assert.equal(saved.changed.length, 50)
  assert.equal(saved.skipped, 0)
  assert.equal(store.library().items.filter(item => item.personaNamed).length, 50)
  assert.ok(read().items.every(item => item.name === label.description))
  assert.equal(calls.length, 0)
})

test('#830 旧版人工修正没有逐字段标记，批量重做仍保留原有资料', async t => {
  const { directory, read, add, store } = fixture(t)
  const id = await add(9, { deferLabel: true })
  const lib = read()
  Object.assign(lib.items[0], { name: '旧名', description: '旧描述', subject: '旧角色', tags: ['自订'], edited: 'old-edit' })
  delete lib.items[0].manualFields
  writeFileSync(join(directory, 'index.json'), JSON.stringify(lib))
  assert.equal((await store.previewNames([id])).rows[0].reason, '保留人工标注')
  await store.captionLibrary({ md5s: [id] })
  await t.waitFor(() => assert.equal(store.captionStatus().running, false))
  const row = store.available()[0]
  assert.equal(row.description, '旧描述')
  assert.equal(row.name, '旧名')
  assert.deepEqual(row.tags, ['自订'])
})
