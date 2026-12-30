import { test } from 'node:test'
import assert from 'node:assert/strict'
import { memoryUpgradeHint, readLongTerm } from '../../packages/modules/memory/web/read-long-term.ts'

const filter = { q: '猫 & 鱼', offset: 40, kind: 'all', persona: '', similar: '0' }
const off = { ok: false, moduleOff: true, message: '该插件接口未启用' }
test('长期记忆接口缺失时只读旧版条目，保留查询和分页，恢复后立即回到可编辑表格', async () => {
  const paths = []
  let ready = false
  const get = async path => {
    paths.push(path)
    if (path.startsWith('/memory/long-term?')) return ready ? { ok: true, account: 'login', items: [] } : off
    return { ok: true, items: [{ id: 'a', text: '旧版记忆' }], total: 41 }
  }
  const result = await readLongTerm(get, filter, 40)
  assert.equal(result.readOnly, true)
  assert.equal(result.items[0].text, '旧版记忆')
  assert.equal(result.total, 41)
  assert.equal(paths[1], '/memories?' + new URLSearchParams({ q: filter.q, offset: '40', limit: '40' }))
  ready = true
  assert.equal((await readLongTerm(get, filter, 40)).account, 'login')
  assert.equal(paths.length, 3)
})
test('账号或鉴权错误、离开页面、自选人格、会话事实均不得回落到其他范围', async () => {
  for (const patch of [{ persona: 'abc' }, { kind: 'room' }, { similar: '1' }]) {
    const r = await readLongTerm(async path => { assert.match(path, /^\/memory\/long-term/); return off },
      { ...filter, ...patch }, 40)
    assert.equal(r.message, memoryUpgradeHint)
  }
  for (const result of [{ ok: false, message: '账号已改变' }, { ok: false, code: 'AUTH' }, off]) {
    let count = 0
    assert.equal(await readLongTerm(async () => { count++; return result }, filter, 40, () => result !== off), result)
    assert.equal(count, 1)
  }
  assert.match((await readLongTerm(async () => off, filter, 40)).message, /未运行/)
})
