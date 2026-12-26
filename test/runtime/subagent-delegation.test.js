import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createFakeDsh } from '../helpers/fake-dsh.js'
import { normalize } from '../../src/core/config/index.ts'
import { createHub } from '../helpers/hub.js'
import { cleanupDir } from '../helpers/cleanup.js'

import { withToolRequest } from '../../packages/modules/chat/subagent/plugin-turn.ts'

const OWNER = '10001'
const settle = async () => {
  for (let i = 0; i < 5; i++) await new Promise(setImmediate)
}

function setup(t, { subagents, capabilities, config } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'aurabot-subagent-'))
  const oldDir = process.env.AURABOT_DATA_DIR
  process.env.AURABOT_DATA_DIR = join(root, 'data')
  const fake = createFakeDsh({ brain: async () => '' })
  const cfg = normalize({
    enabled: true,
    owners: [{ platform: 'qq', userId: String(OWNER) }],
    subagentBackground: true,
    workspaceDir: join(root, 'workspace'),
    ...(config || {}),
  })
  const log = Object.fromEntries(
    ['info', 'warn', 'error', 'debug'].map((k) => [k, (...v) => fake.logs.push(v.join(' '))]),
  )
  const hub = createHub({
    dsh: fake.ctx,
    getConfig: () => cfg,
    log,
    onebot: {},
    buildTools: () => [{ name: 'system-probe' }],

    capabilitiesOf: (id) =>
      typeof capabilities === 'function'
        ? capabilities(id)
        : id === 'phone'
          ? ['network', 'plugin-internals']
          : [],
  })
  const calls = []
  const disposed = []
  if (subagents !== null) {
    fake.ctx.subagents = subagents || {
      async startActivation(args) {
        calls.push(args)
        return {
          result: Promise.resolve('子智能体办好了'),
          dispose: async () => {
            disposed.push(args.label)
          },
        }
      },
    }
  }
  t.after(() => {
    hub.dispose()
    fake.dispose()
    if (oldDir === undefined) delete process.env.AURABOT_DATA_DIR
    else process.env.AURABOT_DATA_DIR = oldDir
    cleanupDir(root)
  })

  const raw = (prompt = '任务书', opts = {}) =>
    hub.subagentFor('phone')('手机逛逛', '手机逛逛', prompt, opts)
  const run = (...args) => withToolRequest('owner', () => true, () => raw(...args))
  return { fake, hub, calls, disposed, cfg, run, raw }
}

test('插件按当前请求授权，无人值守开关不放行群友，撤权打断运行中的委派', async t => {
  const started = Promise.withResolvers()
  const s = setup(t, { subagents: {
    async startActivation({ signal }) {
      started.resolve(signal)
      return { result: new Promise(() => {}), dispose() {} }
    },
  } })
  await assert.rejects(withToolRequest('guest', () => false, s.raw), { code: 'OWNER_REQUIRED' })
  s.cfg.subagentBackground = false
  let authorized = true
  const pending = withToolRequest('owner', () => authorized, s.raw)
  const signal = await started.promise
  authorized = false
  s.hub.recheckTasks()
  assert.ok(signal.aborted)
  await assert.rejects(pending, /授权/)
})

test('宿主没有 subagents 服务：明确报 SUBAGENT_UNAVAILABLE，不吞成空结果', async (t) => {
  const s = setup(t, { subagents: null })
  await assert.rejects(s.run(), (error) => {
    assert.equal(error.code, 'SUBAGENT_UNAVAILABLE')
    return true
  })
})

test('委派契约：spawn + delivery:"caller" + 显式 agentPreset，父级常驻并复用', async (t) => {
  const s = setup(t)
  const first = await s.run('打开手机，刷十分钟，回来告诉我看到了什么')
  assert.equal(first, '子智能体办好了')

  const call = s.calls[0]
  assert.equal(call.provider, 'spawn')
  assert.equal(call.delivery, 'caller')
  assert.equal(call.parent, call.request.parent)
  assert.equal(call.agentPreset, call.request.agentPreset)
  assert.deepEqual(call.prompt, call.request.prompt)
  assert.equal(
    call.request.agentPreset,
    'aurabot-subagent',
    '不显式指定就会继承 aurabot-social（零本地工具）',
  )
  assert.equal(call.request.prompt[0].text, '打开手机，刷十分钟，回来告诉我看到了什么')
  assert.equal(call.label, '手机逛逛')
  assert.ok(call.signal instanceof AbortSignal)

  const parent = call.request.parent
  assert.ok(parent && typeof parent.id === 'string' && parent.id, 'parent 必须是 agent 句柄')
  const second = await s.run('再刷五分钟')
  assert.equal(second, '子智能体办好了')
  assert.equal(s.calls[1].request.parent.id, parent.id, '父级会话复用，不能每趟新建')
  assert.equal(s.calls[1].request.parent.preset, 'aurabot-social')

  await settle()
  assert.deepEqual(s.disposed, ['手机逛逛', '手机逛逛'])
})

test('宿主接单后不再响应启动信号，插件超时仍要退出并释放本次任务', async (t) => {
  const s = setup(t)
  t.mock.timers.enable({ apis: ['setTimeout'] })
  let disposed = 0
  let started
  s.fake.ctx.subagents = {
    async startActivation({ parent, signal }) {
      assert.ok(parent.id)
      started = signal
      return {
        result: new Promise(() => {}),
        async dispose() {
          disposed++
        },
      }
    },
  }
  const task = s.run('超时测试', { timeoutMs: 7200000 })
  await settle()
  assert.ok(started)
  t.mock.timers.tick(7199999)
  assert.equal(started.aborted, false)
  assert.equal(disposed, 0)
  t.mock.timers.tick(1)
  await assert.rejects(task, /子智能体超时（7200 秒）/)
  assert.equal(started.aborted, true)
  assert.equal(disposed, 1)
})

test('结果形状兜底：字符串 / 消息块数组 / 包着 output 的对象，都取最后一段有效文本', async (t) => {
  const shapes = [
    ['纯字符串', '直接给的答案', '直接给的答案'],
    [
      '消息块数组',
      [
        { type: 'text', text: '先想了下' },
        { type: 'text', text: '最终答案' },
      ],
      '最终答案',
    ],
    ['对象 output', { output: '对象里的答案' }, '对象里的答案'],
    ['对象 text', { text: 'text 字段的答案' }, 'text 字段的答案'],
  ]
  for (const [name, result, want] of shapes) {
    const s = setup(t)
    s.fake.ctx.subagents = {
      async startActivation() {
        return { result: Promise.resolve(result), dispose: async () => {} }
      },
    }
    assert.equal(await s.run(), want, name)
  }
})

test('结构化子智能体结果只返回 text 块，不能返回 reasoning 或工具块', async (t) => {
  let result
  const s = setup(t, {
    subagents: {
      async startActivation() {
        return { result: Promise.resolve(result), dispose: async () => {} }
      },
    },
  })
  result = {
    stopReason: 'completed',
    output: [
      { type: 'reasoning', text: '私密推理' },
      { type: 'text', text: '可见结果' },
      { type: 'reasoning', text: '后续私密推理' },
    ],
  }
  assert.equal(await s.run(), '可见结果')
  result = { stopReason: 'completed', output: [{ type: 'reasoning', text: '私密推理' }] }
  await assert.rejects(
    s.run(),
    (error) => error.code === 'SUBAGENT_EMPTY_OUTPUT' && !error.message.includes('私密推理'),
  )
  result = {
    stopReason: 'completed',
    output: [
      { type: 'tool-call', text: '内部工具参数', content: [{ type: 'text', text: '不能回传' }] },
    ],
  }
  await assert.rejects(
    s.run(),
    (error) => error.code === 'SUBAGENT_EMPTY_OUTPUT' && !error.message.includes('内部工具参数'),
  )
  result = {
    stopReason: 'completed',
    output: [
      { type: 'text', text: '调用工具之前的计划' },
      { type: 'tool-call', arguments: '内部参数' },
    ],
  }
  await assert.rejects(
    s.run(),
    (error) =>
      error.code === 'SUBAGENT_EMPTY_OUTPUT' && !error.message.includes('调用工具之前的计划'),
  )
})

test('子智能体非正常结束不能把未完成输出当成成功', async (t) => {
  let reason = 'aborted'
  const s = setup(t, {
    subagents: {
      async startActivation() {
        return {
          result: Promise.resolve({
            stopReason: reason,
            output: [{ type: 'text', text: '未完成内容' }],
          }),
          dispose: async () => {},
        }
      },
    },
  })
  for (reason of ['aborted', 'error', 'max-tokens', 'refusal']) {
    await assert.rejects(
      s.run(),
      (error) => error.code === 'SUBAGENT_INCOMPLETE' && !error.message.includes('未完成内容'),
    )
  }
})

test('子智能体失败：result 带 error 时抛错，但子树仍然释放（不泄漏挂载）', async (t) => {
  const s = setup(t)
  const disposed = []
  s.fake.ctx.subagents = {
    async startActivation() {
      return {
        result: Promise.resolve({ error: '模型超时' }),
        dispose: async () => {
          disposed.push(1)
        },
      }
    },
  }
  await assert.rejects(s.run(), /子智能体执行失败：模型超时/)
  await settle()
  assert.equal(disposed.length, 1, '失败路径也要 dispose')
})

test('能力声明：模块没在 module.json 声明 plugin-internals 就不许委派', async (t) => {
  const s = setup(t)
  await assert.rejects(s.hub.subagentFor('other')('别的模块', '别的模块', '任务书'), (error) => {
    assert.equal(error.code, 'CAPABILITY_REQUIRED')
    return true
  })
  assert.equal(s.calls.length, 0, '被拒时不能真的 spawn')
})

test('来源由宿主判断：调用方伪造 source/moduleId 无效，后台开关关着就拒绝', async (t) => {
  const s = setup(t, { config: { subagentBackground: false } })

  await assert.rejects(
    s.raw('任务书', {
      moduleId: 'phone',
      source: { kind: 'owner', chatId: `private:${OWNER}#qq/adapter-onebot` },
    }),
    (error) => error.code === 'OWNER_REQUIRED',
  )
  assert.equal(s.calls.length, 0)
})

test('旧后台开关不再替代本轮真实授权', async (t) => {
  const s = setup(t)
  await assert.rejects(s.raw('任务书'), { code: 'OWNER_REQUIRED' })
  const out = await s.run('任务书')
  assert.equal(out, '子智能体办好了')
  assert.equal(s.calls.length, 1)
})

test('模块可见的 core：委派原始入口被遮蔽，原型链也摸不回去（三审 #177）', async (t) => {
  const { scopeCoreForModule } = await import('../../src/core/module/index.ts')
  const s = setup(t)
  const core = { hub: s.hub }
  const scoped = scopeCoreForModule(core, 'phone')

  const out = await withToolRequest('owner', () => true, () => scoped.hub.runSubagentTurn('手机逛逛', '手机逛逛', '任务书'))
  assert.equal(out, '子智能体办好了')
  assert.equal(s.calls.length, 1)

  assert.equal(scoped.hub.subagentFor, undefined, 'subagentFor 不对模块可见')

  assert.equal(
    Object.getPrototypeOf(scoped.hub).runSubagentTurn,
    undefined,
    '原型链上不能有原始 runSubagentTurn',
  )
  assert.equal(
    Object.getPrototypeOf(scoped.hub).subagentFor,
    undefined,
    '原型链上不能有原始 subagentFor',
  )
  assert.equal(
    Object.getPrototypeOf(scoped),
    null,
    'core 的原型链要掐断（getPrototypeOf(api.core).hub 绕回）',
  )

  assert.equal(typeof scoped.hub.sendText, 'function', 'hub 其余方法照常下发')
  assert.equal(scoped.extra, undefined, 'core 上没有的属性不凭空出现')

  assert.equal(typeof core.hub.runSubagentTurn, 'function')
  assert.equal(typeof core.hub.subagentFor, 'function')
})

test('cordis.patch.yml 里有专给子级的 aurabot-subagent preset：本机工具 + 无 QQ 人格', () => {
  const yml = readFileSync(new URL('../../cordis.patch.yml', import.meta.url), 'utf8')
  assert.match(yml, /id:\s*preset-aurabot-subagent/, 'preset 条目必须存在')
  const block = yml.slice(yml.indexOf('id: preset-aurabot-subagent'))
  const body = block.slice(
    0,
    block.indexOf('- id: preset-aurabot-social') > 0
      ? block.indexOf('- id: preset-aurabot-social')
      : block.length,
  )
  assert.match(body, /id:\s*aurabot-subagent/, 'preset id 与 hub 指定的一致')
  assert.match(body, /dsh-tool-pwsh/, 'Windows 上要能跑命令')
  assert.match(body, /dsh-tool-fs/, '要能读写文件')
  assert.doesNotMatch(body, /aurabot_persona/, '子级不带 QQ 人格')
})
