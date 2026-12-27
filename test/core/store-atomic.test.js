import { test } from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { closeSync, openSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, dirname, basename } from 'node:path'
import { Worker } from 'node:worker_threads'
import { writeJson } from '../../src/core/store/index.ts'
import { createSessionStore } from '../../packages/modules/chat/store/sessions.ts'
import { tempV2Dir } from '../helpers/v2-data.js'

function fixture(t) {
  const root = tempV2Dir(join(tmpdir(), 'aurabot-session-atomic-'))
  const previous = process.env.AURABOT_DATA_DIR
  process.env.AURABOT_DATA_DIR = root
  t.after(() => {
    if (previous === undefined) delete process.env.AURABOT_DATA_DIR
    else process.env.AURABOT_DATA_DIR = previous
  })
  return { root, file: join(root, 'sessions.json') }
}

test('读取句柄短暂占用时仍能完整替换 JSON，不覆盖同进程的旧临时文件', async (t) => {
  const { root, file } = fixture(t)
  const other = file + '.tmp-' + process.pid
  writeFileSync(other, 'other')
  writeJson(file, { old: true })
  const reader = new Worker(`
    const { parentPort, workerData } = require('node:worker_threads')
    const fs = require('node:fs')
    const fd = fs.openSync(workerData, 'r')
    parentPort.postMessage('ready')
    setTimeout(() => fs.closeSync(fd), 35)
  `, { workerData: file, eval: true, execArgv: [] })
  await once(reader, 'message')
  const done = once(reader, 'exit')
  writeJson(file, { updated: true })
  assert.deepEqual(await done, [0])
  assert.deepEqual(JSON.parse(readFileSync(file, 'utf8')), { updated: true })
  assert.equal(readFileSync(other, 'utf8'), 'other')
  assert.equal(readdirSync(root).length, 2)
})

test('写入失败保留原文件并清理临时文件，释放占用后可以重试', (t) => {
  const { root, file } = fixture(t)
  writeJson(file, { old: true })
  const fd = openSync(file, 'r')
  try {
    if (process.platform === 'win32') {
      assert.throws(() => writeJson(file, { bad: true }), { code: 'EPERM', syscall: 'rename' })
    } else {
      assert.throws(() => writeJson(root, { bad: true }), { syscall: 'rename' })
    }
    assert.deepEqual(JSON.parse(readFileSync(file, 'utf8')), { old: true })
    assert.deepEqual(readdirSync(root), ['sessions.json'])
    assert.deepEqual(readdirSync(dirname(root)), [basename(root)])
  } finally {
    closeSync(fd)
  }
  writeJson(file, { updated: true })
  assert.deepEqual(JSON.parse(readFileSync(file, 'utf8')), { updated: true })
})

test('四个工作线程同时登记机器人，同一份会话映射保留所有账号', { timeout: 20000 }, async (t) => {
  const { file } = fixture(t)
  const workers = Array.from({ length: 4 }, (_, workerData) =>
    new Worker(new URL('../helpers/session-map-worker.mjs', import.meta.url), { workerData }),
  )
  t.after(() => Promise.all(workers.map((worker) => worker.terminate())))
  await Promise.all(workers.map((worker) => once(worker, 'message')))
  const done = Promise.all(workers.map((worker) => once(worker, 'exit')))
  for (const worker of workers) worker.postMessage('start')
  for (const [code] of await done) assert.equal(code, 0)
  const { chats } = JSON.parse(readFileSync(file, 'utf8'))
  for (let i = 0; i < workers.length; i++) {
    for (let j = 0; j < 20; j++) {
      const botId = i + '-' + j
      assert.equal(chats['private:100#qq/' + botId].sessionId, botId)
    }
  }
})

test('会话映射更新中断会释放锁，原文件损坏时拒绝以空映射覆盖', (t) => {
  const { file } = fixture(t)
  const store = createSessionStore({ getConfig: () => ({}), scope: { platform: 'qq', botId: 'a' } })
  assert.throws(() => store.updateMap((state) => {
    state.chats.bad = {}
    throw Error('中止写入')
  }), /中止写入/)
  assert.deepEqual(store.map().chats, {})
  store.updateMap((state) => {
    state.chats.good = { sessionId: '100' }
    return true
  })
  assert.deepEqual(store.map().chats, { good: { sessionId: '100' } })
  writeFileSync(file, '{')
  assert.throws(() => store.updateMap(() => true), SyntaxError)
  assert.equal(readFileSync(file, 'utf8'), '{')
})
