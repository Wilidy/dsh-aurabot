import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { testDatabase } from '../helpers/database.js'
import { parseCells, pasteCells, sheetRows, sheetChanges } from '../../packages/modules/memory/web/sheet.ts'
import { openPersonaMemories } from '../../packages/modules/memory/engine/store/store.ts'
import { roomMemory } from '../../packages/modules/memory/rooms.ts'
import { cleanupDir } from '../helpers/cleanup.js'

const root = (process.env.AURABOT_DATA_DIR = mkdtempSync(join(tmpdir(), 'aura-grid-')))
const { createMemoryStore } = await import('../../packages/modules/memory/engine/index.ts')
const { normalize } = await import('../../src/core/config/index.ts')
const cfg = normalize({ memory: { enabled: true, vector: { enabled: false } } })
function engine(extra = {}, options = {}) {
  let db = {
    items: [
      { id: 'legacy', text: '记住老朋友', about: 'test:@alex', tier: 2, at: Date.now(), source: 'auto' },
      { id: 'ignored', text: '停记', about: 'blocked' },
      { id: 'secret', text: '私密', cls: 'secret' },
    ],
    profiles: { blocked: { noMemory: true } },
    ...extra,
  }
  return createMemoryStore({
    storage: {
      load: () => structuredClone(db),
      save: (s) => {
        db = structuredClone(s)
      },
      close() {},
    },
    dsh: {},
    getConfig: () => cfg,
    directory: root,
    log: { debug() {}, info() {}, warn() {} },
    hub: { chatLogDays: () => [], chatLogOf: () => [], speakersOf: () => [] },
    ...options,
  })
}

test('手动修订冲突不覆盖，保留来源、隔离停记和私密记录，可归档恢复', () => {
  const s = engine()
  const page = () => s.longTermPage().items
  assert.equal(page().length, 1)
  const row = page()[0]
  const edit = { ...row, action: 'edit', patch: { text: '老朋友喜欢猫', tier: 5, importance: 0 } }
  assert.throws(() => s.saveLongTerm([edit, { action: 'new', patch: { text: ' ' } }]), /不能为空/)
  assert.equal(page()[0].text, row.text)
  s.saveLongTerm([edit])
  assert.throws(() => s.saveLongTerm([edit]), /其他地方/)
  assert.equal(page()[0].locked, true)
  assert.equal(page()[0].history[0].text, row.text)
  assert.equal(page()[0].source, 'auto')
  assert.equal(page()[0].importance, 0)
  assert.equal(page()[0].about, 'test:@alex')
  assert.equal(s.add({ text: '老朋友喜欢猫', about: row.about, source: 'auto' }).ok, false)
  s.saveLongTerm([{ ...page()[0], action: 'archive' }])
  assert.equal(page().length, 0)
  s.saveLongTerm([{ ...s.longTermPage({ kind: 'expired' }).items[0], action: 'restore' }])
  s.saveLongTerm([{ ...page()[0], action: 'delete' }])
  assert.equal(page().length, 0)
  assert.equal(s.inheritState().items.length, 2)
})

test('仅核验过身份的工作约定参与控制，可按人、会话、期限过滤和撤销', () => {
  const s = engine()
  const room = 'private:alice#qq/bot',
    group = 'group:x#qq/bot'
  const rule = '以后只要我跟你打招呼，你就停下手头所有工作'
  const read = (actor = 'alice', where = room) => s.workAgreements(where, actor)
  s.saveLongTerm([{ action: 'new', patch: { text: rule, tags: ['约定'], about: 'alice' } }])
  assert.deepEqual(read(), [])
  const agreement = s.setWorkAgreement(room, 'alice', { rule })
  assert.equal(read('alice', group)[0].rule, rule)
  assert.deepEqual(read('mallory'), [])
  assert.throws(() => s.setWorkAgreement(room, 'mallory', { revoke: agreement.id }))
  const row = s.longTermPage({ kind: 'agreement' }).items.find((a) => a.agreement)
  assert.throws(() => s.saveLongTerm([{ ...row, action: 'edit', patch: { about: 'other' } }]))
  s.saveLongTerm([{ ...row, action: 'edit', patch: { text: '问好时暂停', locked: false } }])
  assert.equal(read()[0].rule, '问好时暂停')
  s.setWorkAgreement(room, 'alice', { revoke: agreement.id })
  assert.deepEqual(read(), [])
  s.setWorkAgreement(room, 'alice', { rule, local: true })
  assert.deepEqual(read('alice', group), [])
  assert.throws(() => s.setWorkAgreement(room, 'alice', { rule, until: Date.now() - 200 }))
  assert.throws(() => s.setWorkAgreement(room, 'blocked', { rule }))
})

test('大量旧记忆按整份档案排序后再分页，人物和标签都可搜索', () => {
  const at = Date.now()
  const s = engine({
    items: Array.from({ length: 1268 }, (_, i) => ({
      id: String(i),
      at,
      text: '事项' + i,
      aboutName: '人' + (1268 - i),
      tags: ['组' + (i + 1)],
      importance: i / 1268,
      tier: 0,
    })),
  })
  const page = (sort, query = {}) => s.longTermPage({ sort, limit: 40, reverse: '1', ...query })
  assert.equal(page('text').total, 1268)
  assert.equal(page('text', { offset: 40 }).items[0].text, '事项40')
  assert.equal(page('text', { offset: 1240 }).items.length, 28)
  assert.equal(page('tags', { offset: 99 }).items[0].text, '事项99')
  assert.equal(page('aboutName').items[0].text, '事项1267')
  assert.equal(page('importance', { reverse: '0' }).items[0].text, '事项1267')
  assert.equal(page('tags', { q: '组1268' }).total, 1)
  assert.equal(page('aboutName', { q: '人1268' }).total, 1)
})

test('表格粘贴 Excel 多列和多行，支持百分数，禁止越界和错误列', () => {
  const s = engine()
  const before = sheetRows(s.longTermPage().items)
  const rows = pasteCells(
    before,
    parseCells('喜欢橙汁\tAlex\t80%\t饮料、朋友\r\n下周去看电影\t朋友\t50\t约定\r\n'),
    0,
    0,
    false,
    () => ({ id: 'new' }),
  )
  assert.equal(before[0].text, '记住老朋友')
  s.saveLongTerm(sheetChanges(before, rows, false))
  assert.equal(s.longTermPage({ kind: 'agreement' }).items.length, 1)
  assert.equal(s.longTermPage({ q: '橙汁' }).items[0].importance, 0.8)
  assert.throws(() => pasteCells(before, [['a', 'b']], 0, 3, false, () => ({})), /列过多/)
  assert.throws(() => parseCells('test\n'.repeat(201)), /200/)
  assert.deepEqual(parseCells('"记下""周五""\r\n晚上"\t"小\t月"\t70%\t\r\n=2+2\t朋友\t20\t约定'), [
    ['记下"周五"\n晚上', '小\t月', '70%', ''],
    ['=2+2', '朋友', '20', '约定'],
  ])
  assert.throws(() => parseCells('"不完整\n下一行'), /引号/)
  assert.throws(() => parseCells('a'.repeat(513 * 1024)), /分批/)
  assert.throws(() => s.saveLongTerm([{ action: 'new', patch: { text: '正常', importance: 3 } }]), /重要度/)
})

for (const driver of ['sqlite', 'records'])
  test(driver + ' 会话事实同源读写，旧版本与越权批次回滚', async (t) => {
    const db = await testDatabase(t, driver)
    const facts = roomMemory(
      () => db,
      () => join(root, 'none.sqlite'),
      () => true,
    )
    const a = { user: 'user:1', persona: 'one', room: 'group:abc#test/bot' }
    await facts.remember(a, '苹果')
    await facts.remember({ ...a, user: 'user:2' }, '芒果')
    const list = async () => (await facts.editFacts('one', (row) => row.user === a.user, {})).items
    assert.equal((await list()).length, 1)
    const old = (await list())[0]
    const edit = { ...old, action: 'edit', patch: { text: '草莓' } }
    await assert.rejects(
      facts.editFacts('one', () => false, {}, [edit]),
      /已改变/,
    )
    await facts.editFacts('one', () => true, {}, [edit])
    await assert.rejects(
      facts.editFacts('one', () => true, {}, [edit]),
      /已改变/,
    )
    assert.equal((await facts.recall(a, '草莓', 3))[0].text, '草莓')
    const [, other] = [old, (await list())[0]]
    assert.equal(other.locked, true)
    await facts.remember(a, '草莓')
    assert.equal((await list())[0].version, other.version)
    await assert.rejects(
      facts.editFacts('one', () => true, {}, [{ ...other, action: 'delete' }, edit]),
      /已改变/,
    )
    assert.equal((await list()).length, 1)
    facts.close()
  })
test('手工新建仅可指定本账号已知群和频道，明确解锁后允许自动整理', () => {
  const group = 'channel:foo%23bar#test/bot',
    other = 'group:77#qq/bot'
  const s = engine(
    { chats: { [group]: {}, [other]: {} } },
    { sheetAccount: { platform: 'test', botId: 'bot', selfId: 'self', persona: 'p' } },
  )
  const base = sheetRows(s.longTermPage().items)
  assert.deepEqual(s.longTermPage().groups, [{ value: group, label: 'foo#bar' }])
  const entry = (groupRoom) => ({ action: 'new', patch: { text: '周末活动', groupRoom } })
  assert.throws(() => s.saveLongTerm([entry(other)]), /当前账号/)
  assert.throws(() => s.saveLongTerm([{ ...base[0], action: 'edit', patch: { groupRoom: group } }]), /非个人/)
  s.saveLongTerm([entry(group)])
  assert.equal(s.longTermPage({ kind: 'group' }).items[0].channel, 'foo#bar')
  const rows = [{ ...base[0], text: '修改且解锁', lockChoice: false, locked: false }]
  s.saveLongTerm(sheetChanges(base, rows, false))
  assert.equal(s.longTermPage({ q: '修改且解锁' }).items[0].locked, false)
})
for (const driver of ['sqlite', 'records']) {
  test(driver + ' 旧档案原地编辑后可正确召回，重启保留保护、约定、人物和未知字段', async (t) => {
    const db = await testDatabase(t, driver)
    const dir = mkdtempSync(join(root, 'legacy-'))
    const original = {
      rev: 3,
      items: [
        {
          id: 'old-item',
          about: 'acct:é/团子',
          source: 'auto',
          text: '小团喜欢溜冰',
          at: Date.now(),
          tier: 0,
          custom: { old: true },
        },
      ],
      profiles: { 'acct:é/团子': { affinity: 68, tags: ['朋友'] } },
      extensions: { sample: [1, 2] },
    }
    const path = join(dir, 'memories.json')
    writeFileSync(path, JSON.stringify(original))
    const open = async () => {
      const repository = await openPersonaMemories(db, [{ scope: 'fish', dir }])
      const storage = repository.open('fish')
      const api = engine({}, { storage, directory: dir })
      const find = (query) => api.recall(query, { shown: false }).map((row) => row.it.text)
      return { storage, api, find }
    }
    const { api, storage, find } = await open()
    assert.deepEqual(find('溜冰'), ['小团喜欢溜冰'])
    const row = api.longTermPage().items[0]
    await storage.write(() =>
      api.saveLongTerm([{ ...row, action: 'edit', patch: { text: '小团最爱天文摄影' } }]),
    )
    assert.deepEqual(find('天文摄影'), ['小团最爱天文摄影'])
    assert.ok(!find('溜冰').includes('小团喜欢溜冰'))
    const room = 'private:acct%3A%C3%A9%2F%E5%9B%A2%E5%AD%90#test/bot'
    await storage.write(() => api.setWorkAgreement(room, row.about, { rule: '跟我打招呼就先停一下' }))
    api.close()
    const restart = await open()
    const updated = restart.api.longTermPage({ kind: 'person' }).items[0]
    assert.equal(updated.locked, true)
    assert.equal(updated.about, row.about)
    assert.equal(updated.history[0].text, row.text)
    assert.ok(restart.find('天文摄影').includes('小团最爱天文摄影'))
    assert.equal(restart.api.workAgreements(room, row.about)[0].rule, '跟我打招呼就先停一下')
    const saved = restart.storage.load()
    assert.deepEqual(saved.items.find((item) => item.id === row.id).custom, { old: true })
    assert.deepEqual(saved.extensions, original.extensions)
    assert.equal(saved.profiles[row.about].affinity, 68)
    assert.deepEqual(JSON.parse(readFileSync(path, 'utf8')), original)
    restart.api.close()
  })
}

test.after(() => cleanupDir(root))
