import { AsyncLocalStorage } from 'node:async_hooks'
import { randomUUID } from 'node:crypto'

process.env.AURABOT_REGISTRY_URL ||= 'http://127.0.0.1:9/index.json'

export function createFakeDsh({ brain }) {
  const toolProbe = new AsyncLocalStorage()
  const disposers = []
  const listeners = new Map()
  const routes = new Map()
  const variables = new Map()
  const agents = new Map()
  const workspaces = []
  const turns = []
  const logs = []

  const emit = (name, ...args) => {
    for (const fn of listeners.get(name) || []) fn(...args)
  }

  function makeAgent(sessionId, preset) {
    const tools = new Map()
    const contexts = new Map()
    const sections = new Map()
    const restrictions = new Map()
    const events = []
    let turn = 0
    let chain = Promise.resolve()
    const session = {
      id: sessionId,
      append: (type, data) => events.push({ type, data }),
    }
    const agent = {
      id: sessionId,
      preset,
      session,
      tools,
      contexts,
      sections,
      events,
      denied: new Set(),
      guestLocked: 0,
      ctx: {
        tools: {
          register: (t) => {
            if (tools.has(t.name))
              throw new Error(`tool "${t.name}" is already registered in this scope`)
            tools.set(t.name, t)
            let active = true
            return () => {
              if (active && tools.get(t.name) === t) tools.delete(t.name)
              active = false
            }
          },
          restrict: ({ deny = [], allow } = {}) => {
            if (allow !== undefined) {
              agent.guestLocked = (agent.guestLocked || 0) + 1
              let open = true
              return () => {
                if (open) {
                  open = false
                  agent.guestLocked -= 1
                }
              }
            }
            const names = [...new Set(deny)]
            for (const n of names) {
              restrictions.set(n, (restrictions.get(n) || 0) + 1)
              agent.denied.add(n)
            }
            let active = true
            return () => {
              if (!active) return
              active = false
              for (const n of names) {
                const count = restrictions.get(n) - 1
                if (count) restrictions.set(n, count)
                else {
                  restrictions.delete(n)
                  agent.denied.delete(n)
                }
              }
            }
          },
        },
        systemPrompt: {
          section: (c) => {
            if (sections.has(c.name)) throw new Error('duplicate prompt section ' + c.name)
            sections.set(c.name, c)
            return () => { if (sections.get(c.name) === c) sections.delete(c.name) }
          },
          context: (c) => {
            if (contexts.has(c.name))
              throw new Error(`prompt context "${c.name}" is already registered in this scope`)
            contexts.set(c.name, c)
            let active = true
            return () => {
              if (active && contexts.get(c.name) === c) contexts.delete(c.name)
              active = false
            }
          },
        },
      },
      steered: [],

      steer(msg) {
        agent.steered.push(msg)
        if (agent.inbox) {
          agent.inbox.nextStep.push(msg)
          return
        }
        return agent.followup(msg)
      },
      followup(msg) {
        agent.submitted = (agent.submitted || 0) + 1
        chain = chain.then(async () => {
          turn++
          const myTurn = turn
          for (;;) {
            emit('session/event', session, { type: 'user/message', data: msg })
            const text = msg.content
              .filter((c) => c.type === 'text')
              .map((c) => c.text)
              .join('\n')
            const inputText = msg.content.filter((c) => c.type === 'text').at(-1)?.text || ''
            const images = msg.content.filter((c) => c.type === 'image')
            const ctxText = [...sections.values(), ...contexts.values()]
              .map((c) => c.text())
              .filter(Boolean)
              .join('\n')
            const persona = variables.get('aurabot_persona')?.() || ''
            const calls = []
            const offeredTools = async (definitions = false) => {
              const request = { sessionId, messages: [], tools: [...tools.values()] }
              const hooks = [...(listeners.get('llm/stream') || [])]
              const probe = { offered: request.tools }
              await toolProbe.run(probe, async () => {
                // The real host pulls the stream lazily. An unconsumed iterator never
                // enters attention scheduling or forwards the filtered tool schema.
                const next = () => hooks.shift()?.(request, next) ?? []
                for await (const _chunk of next()) {
                  /* consume the probe */
                }
              })
              return definitions ? probe.offered : probe.offered.map((tool) => tool.name)
            }
            const callTool = async (name, args) => {
              const t = tools.get(name)
              if (!t) {
                calls.push({ name, args, result: { ok: false, message: 'no such tool' } })
                return null
              }
              const result = await t.execute(args, { agent })
              calls.push({ name, args, result })
              return result
            }
            const reply = await brain({
              sessionId,
              preset,
              text,
              inputText,
              images,
              ctxText,
              persona,
              callTool,
              offeredTools,
              toolNames: [...tools.keys()],
              source: msg.source,
            })
            turns.push({
              source: msg.source,
              sessionId,
              preset,
              userText: text,
              inputText,
              images: images.length,
              reply,
              toolCalls: calls,
              ctxText,
            })
            if (reply?.failure) {
              emit('session/event', session, {
                type: 'turn/end', data: { turn: myTurn, reason: { kind: 'failed', failure: reply.failure } },
              })
              return
            }
            emit('session/event', session, {
              type: 'assistant/message',
              data: { turn: myTurn, message: { content: [{ type: 'text', text: reply }] } },
            })
            const next = agent.inbox?.nextStep.shift()
            if (!next) break
            msg = next
          }
          emit('session/event', session, {
            type: 'turn/end',
            data: { turn: myTurn, reason: { kind: 'completed' } },
          })
        })
        return chain
      },
    }
    return agent
  }

  const guards = new Set()
  const globalTools = new Map()
  const provided = new Map()
  const ctx = {
    globalTools,
    guards,
    tools: {
      guard(fn) { guards.add(fn); return () => guards.delete(fn) },
      register: (t) => {
        if (globalTools.has(t.name)) throw new Error('dup ' + t.name)
        globalTools.set(t.name, t)
        let active = true
        return () => {
          if (active && globalTools.get(t.name) === t) globalTools.delete(t.name)
          active = false
        }
      },
    },
    provide(name, value) {
      provided.set(name, value)
      disposers.push(() => provided.delete(name))
    },
    logger: { info: (m) => logs.push(m), warn: (m) => logs.push(m), error: (m) => logs.push(m) },
    effect(fn) {
      const d = fn()
      if (typeof d === 'function') disposers.push(d)
    },
    on(name, fn) {
      if (!listeners.has(name)) listeners.set(name, new Set())
      listeners.get(name).add(fn)
      return () => listeners.get(name).delete(fn)
    },
    interval(fn, ms) {
      const t = setInterval(fn, ms)
      return () => clearInterval(t)
    },
    systemPrompt: {
      variable: (n, fn) => {
        variables.set(n, fn)
        return () => variables.delete(n)
      },
    },
    webServer: {
      register: (r) => {
        routes.set(r.path, r)
        return () => routes.delete(r.path)
      },
    },
    workspaceRegistry: {
      archivedSessionIds: [],
      archiveSession(id) {
        this.archivedSessionIds.push(id)
      },
      list: () => workspaces,
      async create(path, title) {
        const w = { id: randomUUID(), path, title, sessionIds: [] }
        workspaces.push(w)
        return w
      },
    },
    agents: { get: (id) => agents.get(id) },
    attachments: {
      async admitPromptContent(content) {
        return content.map((c) =>
          c.type === 'image'
            ? { type: 'image', attachment: { attachmentId: randomUUID() }, mediaType: c.mediaType }
            : c,
        )
      },
    },
    llm: {
      listProviders: () => ['fake'],
      async listModels() {
        return ['fake-1', 'm-pdef', 'm-gdef', 'm-owner', 'm-g777'].map((id) => ({ id, name: id }))
      },
      async *stream(request = {}) {
        const probe = toolProbe.getStore()
        if (probe) {
          probe.offered = request.tools
          return
        }
        const { system, sessionId } = request
        if (sessionId?.startsWith('system:')) {
          const blocks = request.messages.at(-1).content
          const text = blocks.map(b => b.text).join('\n\n')
          const offeredTools = () => (request.tools || []).map(tool => tool.name)
          const reply = await brain({ text, ctxText: system, offeredTools, toolNames: offeredTools() })
          turns.push({ sessionId, userText: text, inputText: blocks.at(-1).text, ctxText: system, request, reply, toolCalls: [] })
          yield { type: 'text-delta', text: reply }
          yield { type: 'finish', reason: { kind: 'stop' } }
          return
        }
        const text = system?.includes('人格输出风格审核器')
          ? 'true'
          : system?.includes('整理长期记忆')
            ? '[]'
            : system?.includes('整理表情包')
              ? JSON.stringify({
                  description: '可爱的小鲸鱼',
                  category: '开心',
                  subject: '鲸鱼',
                  tags: ['开心', '卖萌'],
                })
              : '可爱的小鲸鱼 #开心 #卖萌'
        yield { type: 'text-delta', text }
        yield { type: 'finish', reason: { kind: 'stop' } }
      },
    },
    services: {
      sessionController: {
        async create({ workspaceId, agentPreset }) {
          const id = randomUUID()
          agents.set(id, makeAgent(id, agentPreset))
          workspaces.find((w) => w.id === workspaceId)?.sessionIds.push(id)
          return { sessionId: id, agentPreset }
        },
        async rename() {
          return {}
        },
        async resolveAgent(id) {
          const a = agents.get(id)
          return a ? { agent: a } : { error: { code: 'session/not-found', message: 'not found' } }
        },
      },
      agentDefaultModel: { currentSelection: () => ({ provider: 'fake', model: 'fake-1' }) },
    },
    get(name) {
      return this.services[name] ?? provided.get(name) ?? this[name]
    },
  }

  async function call(path, body, headers = {}, socket, method) {
    const full = '/aurabot/api' + path.split('?')[0]

    const r =
      routes.get(full) ||
      [...routes.values()]
        .filter((x) => x.kind === 'prefix' && (full === x.path || full.startsWith(x.path + '/')))
        .sort((a, b) => b.path.length - a.path.length)[0]
    if (!r) throw new Error('no route ' + path)
    let out = ''
    let status = 200
    const req = {
      url: '/aurabot/api' + path,

      headers: { host: '127.0.0.1:5099', ...headers },

      method: method || (body != null ? 'POST' : 'GET'),
      async *[Symbol.asyncIterator]() {
        if (body) yield Buffer.isBuffer(body) ? body : JSON.stringify(body)
      },
    }

    if (socket) req.socket = { remoteAddress: socket }
    const res = {
      get statusCode() {
        return status
      },
      set statusCode(v) {
        status = v
      },
      setHeader() {},
      end(s) {
        out = s
      },
    }
    await r.handler(req, res)
    return { status, raw: () => out, json: () => JSON.parse(out) }
  }

  function dispose() {
    return Promise.all(
      disposers
        .splice(0)
        .reverse()
        .map(async (cleanup) => cleanup()),
    )
  }

  return { ctx, emit, routes, variables, agents, workspaces, turns, logs, call, dispose }
}
