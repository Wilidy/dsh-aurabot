import { registerExecutionTests } from './autotelic-exec-v5-execution.cases.js'
import test from 'node:test'
import assert from 'node:assert/strict'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createExecV5 } from '../../packages/modules/autotelic/impl/exec/index.ts'

function ticket(over = {}) {
  return {
    id: 't1',
    intent: '把 README 读一遍',
    tag: 'curious',
    ownerSide: false,
    steps: [{ desc: '读文件', level: 'read-only' }],
    budget: { maxSteps: 3, timeoutMs: 0 },
    ...over,
  }
}

registerExecutionTests({ ticket })

test('hub 通道抛错仍按失败走（含瞬态退避语义不变）', async () => {
  let n = 0
  const exec = createExecV5({
    hub: {
      runSystemTurn: async () => {
        n++
        throw new Error('这个后台会话的上一轮还没结束')
      },
    },
    hooks: {},
  })
  const out = await exec.run(ticket({ id: 'hub-err', steps: [{ desc: 'x', level: 'read-only' }] }))
  assert.equal(out.status, 'failed')
  assert.match(out.why, /还没结束/)
  assert.ok(n >= 1, '至少调用过一次')
})

test('工作间缺少 done 时不判成功', async () => {
  const exec = createExecV5({
    hub: { runSystemTurn: async () => ({ observation: '看过了，没问题' }) },
    hooks: {},
  })
  const out = await exec.run(ticket({ id: 'hub-obj' }))
  assert.equal(out.status, 'failed')
})

test('预算传给 hub 自管超时，exec 侧 race 只兜底不抢跑（2026-11-18 真机坑）', async () => {
  const seen = []
  const exec = createExecV5({
    hub: {
      runSystemTurn: async (name, title, prompt, opts) => {
        seen.push(opts)
        return '好'
      },
    },
    hooks: {},
  })
  await exec.run(ticket({ id: 'budget', budget: { maxSteps: 1, timeoutMs: 120_000 } }))
  assert.equal(seen.length, 1)
  assert.equal(seen[0].timeoutMs, 120_000, '预算应传给 hub（hubMs = min(budget,150s)）')
  await exec.run(ticket({ id: 'nobudget', budget: { maxSteps: 1, timeoutMs: 0 } }))
  assert.equal(seen[1].timeoutMs, 150_000, '无预算时 hub 默认 150s（低于 hub 内置 180s 上限）')
})

test('频控跨重启持久（lead 裁决 2026-11-17）：注入 feedback 后，换新执行器实例节流仍在', async () => {
  const { mkdtempSync: mtd, rmSync: rm, writeFileSync: dummy } = await import('node:fs')
  const { createFeedback } = await import('../../packages/modules/autotelic/impl/feedback/index.ts')
  const dir = mtd(join(tmpdir(), 'autotelic-exec-fb-'))
  const file = join(dir, 'feedback.json')
  dummy(file, '', 'utf8')
  let clock = 1_700_000_000_000
  const mkExec = (fb) =>
    createExecV5({
      settings: () => ({ autoConfirmOwner: true }),
      feedback: fb,
      now: () => clock,
      hooks: { execStep: async () => ({ ok: true }) },
    })
  await mkExec(createFeedback({ file, now: () => clock })).run(
    ticket({ ownerSide: true, steps: [{ desc: '主动分享', level: 'touch-owner' }] }),
  )

  const fb2 = createFeedback({ file, now: () => clock })
  assert.ok(fb2.lastSpokeOf('curious') > 0, '发言时刻写在 feedback.json')
  const out = await mkExec(fb2).run(
    ticket({ id: 'again', ownerSide: true, steps: [{ desc: '又想分享', level: 'touch-owner' }] }),
  )
  assert.equal(out.results[0].skipped, 'rate-limited', '重启后 24h 频控不重置')
  rm(dir, { recursive: true, force: true })
})

test('#696 工作间校验实际结果和每一步的账本状态', async () => {
  const { createBook } = await import('../../packages/modules/autotelic/impl/plan/book.ts')
  for (const [raw, expected] of [
    ['没有可用执行通道', 'failed'],
    ['{"done":false,"observation":"没做"}', 'failed'],
    ['{"done":true,"observation":"推理结果"}', 'done'],
    ['{"done":false,"waiting":true,"observation":"需要天气接口"}', 'blocked'],
  ]) {
    const book = createBook()
    const exec = createExecV5({ book, hub: { runSystemTurn: async () => raw } })
    const out = await exec.run(ticket())
    assert.equal(out.status, expected)
    assert.equal(book.list()[0].status, expected)
    assert.equal(book.list()[0].steps[0].status, expected === 'done' ? 'done' : 'failed')
  }
})
test('#696 投递未确认不记送达、不重复发送、不占用冷却，写入也需要回执', async () => {
  let sent = 0,
    noted = 0,
    delivered = 0
  const exec = createExecV5({
    settings: () => ({ autoConfirmOwner: true }),
    hub: {
      runSystemTurn: async () =>
        JSON.stringify({ done: true, content: '早点休息', observation: '完成' }),
    },
    feedback: {
      recordDelivery() {
        delivered++
      },
    },
    hooks: {
      selfCheck: () => ({ loss: '提醒' }),
      sendOwner: async () => (++sent === 1 ? {} : { sent: '早点休息' }),
      saveNote: () => ++noted > 1,
    },
  })
  const step = (level) => ticket({ steps: [{ desc: '提醒', level }] })
  assert.equal((await exec.run(step('touch-owner'))).status, 'blocked')
  assert.equal(sent, 1)
  assert.equal(delivered, 0)
  assert.equal((await exec.run(step('touch-owner'))).status, 'done')
  assert.equal(delivered, 1)
  assert.equal((await exec.run(step('write-data'))).status, 'failed')
  assert.equal((await exec.run(step('write-data'))).status, 'done')
})

test('#696 等待信号优先于完成声明，沉默标记不能充当实际发言', async () => {
  for (const [content, waiting, status] of [
    ['明早打卡', true, 'blocked'],
    ['[沉默]', false, 'failed'],
    ['/', false, 'failed'],
  ]) {
    let sends = 0
    const exec = createExecV5({
      settings: () => ({ autoConfirmOwner: true }),
      hub: {
        runSystemTurn: async () =>
          JSON.stringify({ done: true, content, waiting, observation: '已安排' }),
      },
      hooks: {
        sendOwner: async () => {
          sends++
          return { sent: content }
        },
      },
    })
    const out = await exec.run(ticket({ steps: [{ desc: '打卡', level: 'touch-owner' }] }))
    assert.equal(out.status, status)
    assert.equal(sends, 0)
  }
})
