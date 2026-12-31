import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { cleanupDir } from '../helpers/cleanup.js'
import { registerPersonaRoutes } from '../../packages/app/panel/agent/personas.ts'
import { personaDir, readPersona, savePersona } from '../../src/persona/personas.ts'

function setup(t) {
  const root = mkdtempSync(join(tmpdir(), 'aura-reset-'))
  const previous = process.env.AURABOT_DATA_DIR
  process.env.AURABOT_DATA_DIR = root
  t.after(() => {
    if (previous === undefined) delete process.env.AURABOT_DATA_DIR
    else process.env.AURABOT_DATA_DIR = previous
    cleanupDir(root)
  })
  const key = 'my-card'
  savePersona(key, { name: '本地卡', body: '自定义设置' })
  const routes = new Map()
  const ctx = {
    cfg: { persona: { current: key, dataOwner: key } }, busy: false, referenced: false,
    remove: (id, extra = {}) => routes.get('/persona/delete')({ method: 'POST', id, ...extra }),
  }
  registerPersonaRoutes({
    http: { route: (path, fn) => routes.set(path, fn), readBody: req => req },
    getConfig: () => ctx.cfg,
    setConfig: cfg => { ctx.cfg = cfg },
    bridge: { refresh() {} },
    usesPersona: id => ctx.referenced && id === key,
    hub: { busy: () => ctx.busy },
  })
  return ctx
}

test('删除自选默认卡前会恢复已移除的框架卡，不改变存储归属', async t => {
  const ctx = setup(t)
  assert.ok((await ctx.remove('dafeiyu')).ok)
  assert.equal(readPersona('dafeiyu'), null)
  const check = await ctx.remove('my-card', { expectDefault: true })
  assert.equal(check.code, 'CONFIRM_DEFAULT_DELETE')
  assert.equal(readPersona('dafeiyu'), null, '确认前不动用户数据')
  const result = await ctx.remove('my-card', { confirmDefault: check.digest })
  assert.ok(result.ok)
  assert.equal(result.current, 'dafeiyu')
  assert.equal(ctx.cfg.persona.dataOwner, 'my-card')
  assert.equal(readPersona('my-card'), null)
  assert.equal(readPersona('dafeiyu').raw, readFileSync(new URL('../../data/personas/dafeiyu/dafeiyu.md', import.meta.url), 'utf8'))
  assert.ok(existsSync(join(personaDir(), 'dafeiyu', 'look.json')))
})

test('二次确认会重新检查默认值、文件版本、任务与绑定，切回时保留原有的框架卡编辑', async t => {
  const ctx = setup(t)
  savePersona('dafeiyu', { name: '改过的小鲸鱼', body: '保留我的修改' })
  const id = 'my-card'
  assert.equal((await ctx.remove('MY-CARD')).ok, false)
  const check = await ctx.remove(id)
  const confirm = () => ctx.remove(id, { confirmDefault: check.digest })
  ctx.cfg.persona.current = 'dafeiyu'
  assert.match((await confirm()).message, /已变化/)
  ctx.cfg.persona.current = id
  ctx.busy = true
  assert.match((await confirm()).message, /任务/)
  ctx.busy = false
  ctx.referenced = true
  assert.match((await confirm()).message, /分组/)
  ctx.referenced = false
  ctx.cfg.adapterChat = { 'adapter-onebot@two': { personaId: id } }
  assert.match((await confirm()).message, /适配器/)
  ctx.cfg.adapterChat = {}
  ctx.cfg.ext = { persona: { instances: [{ config: { personaId: id } }] } }
  assert.match((await confirm()).message, /分组/)
  ctx.cfg.ext = {}
  writeFileSync(join(personaDir(), id, id + '.md'), '他处的修改')
  assert.match((await confirm()).message, /内容已变化/)
  assert.equal(ctx.cfg.persona.current, id)
  assert.equal(readPersona(id).body, '他处的修改')
  const again = await ctx.remove(id)
  assert.ok((await ctx.remove(id, { confirmDefault: again.digest })).ok)
  assert.equal(readPersona('dafeiyu').body, '保留我的修改')
})
