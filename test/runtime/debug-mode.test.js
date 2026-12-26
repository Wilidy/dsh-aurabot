import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { readClientSource } from '../helpers/client-source.js'
import { stickerBot, stickerHome } from '../helpers/stickers.js'

process.env.AURABOT_DATA_DIR = mkdtempSync(join(tmpdir(), 'aurabot-debug-'))

const { normalize } = await import('../../src/core/config/index.ts')
const { createMemoryStore } = await import('../helpers/memory-engine.js')
const { createStickerStore } = await import('../../packages/modules/stickers/store.ts')

const logs = []
const log = { info: (...a) => logs.push(a.join(' ')), warn() {}, debug() {} }

function memoryOf(over = {}) {
  const cfg = normalize({ enabled: true, ...over })
  const store = createMemoryStore({
    dsh: null,
    getConfig: () => cfg,
    hub: { chatLogDays: () => [], chatLogOf: () => [] },
    log,
  })
  return { store, cfg }
}

test('调试模式：自己记的、经历都不落盘', () => {
  const { store } = memoryOf({ debug: true })
  const r = store.add({ text: '主人喜欢白米饭', importance: 0.8 })
  assert.equal(r.ok, true)
  assert.equal(r.debug, true)
  assert.equal(store.list('').length, 0, '调试期间不该写进记忆库')

  store.addEvent({ text: '在B站看了《米饭大赛》' })
  assert.equal(store.list('').length, 0)
  assert.ok(
    logs.some((l) => l.includes('[调试] 不写记忆')),
    '至少要能在日志里看到',
  )
})

test('试运行（非调试）：照常写记忆 —— 这是和调试的关键区别', () => {
  const { store } = memoryOf({ debug: false })
  const r = store.add({ text: '主人喜欢白米饭' })
  assert.equal(r.ok, true)
  assert.equal(Boolean(r.debug), false)
  assert.equal(store.list('').length, 1, '试运行是「不真发但照写」，保持原样')
})

test('调试模式：不整理记忆（不然流水还是会被提炼进来）', async () => {
  const { store } = memoryOf({
    debug: true,
    memory: { enabled: true, dailyConsolidate: true, consolidateTimes: ['00:00'] },
  })
  const r = await store.tick()
  assert.equal(r, undefined, 'tick 直接返回，不做整理')
})

test('首页使用独立沙盒，只有日志插件控制 debug 输出', () => {
  const src = readClientSource()
  const overview = readFileSync(new URL('../../client/tabs/overview/Panel.tsx', import.meta.url), 'utf8')
  const loggerConfig = readFileSync(new URL('../../packages/modules/logger/config.ts', import.meta.url), 'utf8')
  const environment = readFileSync(new URL('../../packages/app/environment.ts', import.meta.url), 'utf8')
  assert.ok(src.includes("post('/companion/say'"))
  assert.ok(loggerConfig.includes('是否输出 debug 日志'))
  assert.ok(environment.includes('cfg.ext?.logger?.debug === true'))
  assert.match(overview, /<CompanionChat /)
  const updateNotes = readFileSync(new URL('../../client/tabs/overview/UpdateNotes.tsx', import.meta.url), 'utf8')
  assert.doesNotMatch(overview + '\n' + updateNotes, /DebugChat|调试对话|\/debug\//)
  assert.ok(!src.includes("toggleRun('debug', v)"))
})

test('调试模式：不收表情（不往表情库里添东西）', async () => {
  const cfg = normalize({ enabled: true, debug: true })
  const calls = []
  const store = createStickerStore({
    dsh: null,
    getConfig: () => cfg,
    onebot: {
      call: async (a) => {
        calls.push(a)
        return {}
      },
    },
    log,
  })
  const seg = {
    type: 'image',
    data: { url: 'https://example.com/x.jpg', sub_type: 1, summary: '[动画表情]' },
  }
  const r = await store.collect(seg, 'private:1#qq/adapter-onebot')
  assert.equal(r.ok, false)
  assert.match(r.reason, /调试/)
  assert.equal(store.library().items.length, 0)
  assert.equal(calls.length, 0, '不该去下载/收藏')
  assert.equal(
    existsSync(
      join(stickerHome(process.env.AURABOT_DATA_DIR, stickerBot('20000002')), 'index.json'),
    ),
    false,
  )
})
