import type { CompanionRoom } from './protocol.ts'
import http from 'node:http'
import { once } from 'node:events'
import crypto from 'node:crypto'
import { openHistory } from './history.ts'
import { archiveMedia } from './media.ts'
import { fromSatori } from '../../../src/core/message/satori/satori.ts'
import {
  sandboxFeatures,
  WS_GUID,
  type SandboxServerOptions,
  type SocketConn,
  frame,
  decodeFrames,
  RequestError,
  type SatoriRoutes,
} from './server-protocol.ts'
import { createSandboxState } from './server-state.ts'
import { createSandboxRoutes } from './server-routes.ts'

export { type SandboxServerOptions, frame, decodeFrames, type SatoriRoutes } from './server-protocol.ts'

export type { SandboxMessage } from './protocol.ts'

export function createSandboxServer(options: SandboxServerOptions = {}) {
  const context = createSandboxState(options)
  const routes = createSandboxRoutes(context)
  const {
    runtime, host, boundPort, addressOf, token, selfId, selfName, platform, defaultUserId,
    defaultUserName, log, channels, directByUser, sockets, streams, browserMessage, browserPage,
    thinking, deliveries, watchers, changed, companionChannel, json, users, userOf,
  } = context
  const { submit, handler } = routes

  let satori: SatoriRoutes | undefined
  let removePage: (() => void) | undefined
  let starting: Promise<{ url: string; port: number }> | undefined
  let stopping: Promise<void> | undefined
  async function listen() {
    if (!options.storage) throw Error('聊天沙盒需要启用数据库服务')
    runtime.history = await openHistory(options.storage, options.storeScope || 'sandbox', options.database)
    for (const user of await runtime.history.users()) users.set(user.id, user)
    await userOf(defaultUserId, defaultUserName)
    for (const channel of await runtime.history.channels()) {
      channels.set(channel.id, channel)
      if (channel.directUser) directByUser.set(channel.directUser, channel.id)
    }
    if (runtime.closing) throw Error('沙盒启动已取消')
    runtime.server = http.createServer({ keepAliveTimeoutBuffer: 15_000 }, (req, res) => {
      if (satori && req.url?.startsWith('/satori/v1/')) return satori.request(req, res)
      handler(req, res).catch((error) => {
        log(`沙盒请求出错：${error?.message || error}`)
        if (!res.headersSent)
          json(res, error instanceof RequestError ? error.status : 500, {
            ok: false,
            message: error instanceof RequestError ? error.message : 'internal error',
          })
        else res.end()
      })
    })
    runtime.server.on('upgrade', (req, socket: any, head) => {
      if (satori && req.url?.startsWith('/satori/v1/')) return satori.upgrade(req, socket, head)
      if (
        req.url?.split('?')[0] !== '/v1/events' ||
        (req.headers.origin && req.headers.origin !== 'http://' + req.headers.host)
      ) {
        socket.destroy()
        return
      }
      const key = String(req.headers['sec-websocket-key'] || '')
      if (!key) {
        socket.destroy()
        return
      }
      const accept = crypto
        .createHash('sha1')
        .update(key + WS_GUID)
        .digest('base64')
      socket.write(
        'HTTP/1.1 101 Switching Protocols\r\n' +
          'Upgrade: websocket\r\n' +
          'Connection: Upgrade\r\n' +
          `Sec-WebSocket-Accept: ${accept}\r\n\r\n`,
      )
      const conn: SocketConn = { socket, pending: Buffer.alloc(0), authed: !token }
      sockets.add(conn)
      socket.on('data', (chunk: Buffer) => {
        conn.pending = Buffer.concat([conn.pending, chunk])
        const { frames, rest } = decodeFrames(conn.pending)
        conn.pending = rest
        for (const item of frames) {
          if (item.opcode === 0x8) {
            sockets.delete(conn)
            socket.end()
            continue
          }
          let packet: any = null
          try {
            packet = JSON.parse(item.text)
          } catch {
            continue
          }
          if (packet.op === 3) {
            const given = String(packet.body?.token ?? '')
            if (token && given !== token) {
              const reason = Buffer.from('沙盒登录令牌不正确')
              const header = Buffer.alloc(4)
              header[0] = 0x88
              header[1] = 2 + reason.length
              header.writeUInt16BE(1008, 2)
              sockets.delete(conn)
              socket.end(Buffer.concat([header, reason]))
              return
            }
            conn.authed = true
            socket.write(
              frame(
                JSON.stringify({
                  op: 4,
                  body: {
                    logins: [
                      {
                        user: { id: selfId, name: selfName, is_bot: true },
                        platform,
                        status: 1,
                        features: sandboxFeatures,
                      },
                    ],
                  },
                }),
              ),
            )
          } else if (packet.op === 1) {
            socket.write(frame(JSON.stringify({ op: 2 })))
          }
        }
      })
      socket.on('error', () => sockets.delete(conn))
      socket.on('close', () => sockets.delete(conn))
    })
    const listener = runtime.server
    try {
      if (options.publish) {
        removePage = (await options.publish(listener)).dispose
      } else {
        const ready = once(listener, 'listening')
        listener.listen(options.port ?? 0, host)
        await ready
      }
    } catch (error) {
      runtime.server = null
      throw error
    }
    if (runtime.closing) throw Error('沙盒启动已取消')
    log(`聊天沙盒已启动：${addressOf()}`)
    return { url: addressOf(), port: boundPort() }
  }

  async function stop() {
    if (starting) await starting.catch(() => {})
    if (!runtime.server) return
    for (const conn of sockets) {
      try {
        conn.socket.destroy()
      } catch {}
    }
    sockets.clear()
    for (const watch of watchers.values()) for (const wake of watch.subscribers) wake()
    watchers.clear()
    for (const stream of streams.keys()) {
      try {
        stream.end()
      } catch {}
    }
    streams.clear()
    const current = runtime.server
    runtime.server = null
    if (removePage) {
      removePage()
      removePage = undefined
      return
    }
    current.closeAllConnections?.()
    await new Promise<void>((resolve) => current.close(() => resolve()))
  }

  return {
    async companionAsset(room: CompanionRoom, messageId: string, id: string) {
      const channel = await companionChannel(room)
      if (!channel || !messageId || !id || !/^[a-zA-Z0-9_-]+$/.test(id)) return
      const message = await runtime.history.get(channel, messageId)
      const path = '/_sandbox/assets/' + id
      function references(nodes: ReturnType<typeof fromSatori>): boolean {
        return nodes.some(node => node.attrs.url === path || (node.children && references(node.children)))
      }
      if (!message || !(message.rich || message.direction === 'out') || !references(fromSatori(message.content))) return
      const asset = await runtime.history.asset(path)
      if (!asset) return
      return { mime: asset.mime, bytes: await runtime.history.bytes(path, 0, asset.size) }
    },
    async sendCompanion({ kind, role }: CompanionRoom, text: string, files: unknown) {
      const userId = role === 'admin' ? defaultUserId : role
      const message = await submit({ kind, userId, userName: role, text, files })
      return browserMessage(message)
    },
    async clearCompanion(room: CompanionRoom) {
      const channel = await companionChannel(room)
      await runtime.history.clearChannel(channel)
      const watch = watchers.get(channel)
      if (watch) watch.epoch = crypto.randomUUID()
      changed(channel)
    },
    beginDelivery(kind: string, id: string) {
      const channel = kind === 'private' ? directByUser.get(id) : id
      if (!channel || runtime.closing) return
      deliveries.set(channel, (deliveries.get(channel) ?? 0) + 1)
      changed(channel)
      return () => {
        const remaining = (deliveries.get(channel) ?? 1) - 1
        if (remaining) deliveries.set(channel, remaining)
        else {
          deliveries.delete(channel)
          changed(channel)
        }
      }
    },
    setThinking(kind: string, id: string, active: boolean) {
      const channel = kind === 'private' ? directByUser.get(id) : id
      if (!channel || runtime.closing || thinking.has(channel) === active) return
      if (active) thinking.add(channel)
      else thinking.delete(channel)
      changed(channel)
    },
    async companionSnapshot(room: CompanionRoom) {
      return browserPage('', await companionChannel(room))
    },
    async companionPage(room: CompanionRoom, after: string, before: string, response: http.ServerResponse) {
      const channel = await companionChannel(room)
      const watch = watchers.get(channel) ?? { revision: crypto.randomUUID(), epoch: undefined, subscribers: new Set<() => void>() }
      watchers.set(channel, watch)
      const activity = () => ({ thinking: thinking.has(channel), delivering: deliveries.has(channel), epoch: watch.epoch })
      const { subscribers } = watch
      if (!before && after === watch.revision && !runtime.closing && !response.destroyed) {
        await new Promise<void>(resolve => {
          function wake() {
            subscribers.delete(wake)
            response.off?.('close', wake)
            clearTimeout(timer)
            resolve()
          }
          const timer = setTimeout(wake, 20000)
          subscribers.add(wake)
          response.once?.('close', wake)
        })
        if (runtime.closing || response.destroyed) return { ok: false, message: '会话连接已关闭' }
        if (after === watch.revision) return { ok: true, revision: watch.revision, ...activity() }
      }
      const cursor = watch.revision
      const actorId = room.role === 'admin' ? defaultUserId : room.role
      return { ok: true, revision: cursor, actorId, ...activity(), ...await browserPage(before, channel) }
    },
    prepareMedia: (content: string) =>
      archiveMedia(content, runtime.history.putAsset, addressOf(), true, options.warn),
    async readAsset(url: string, limit: number) {
      const origin = addressOf()
      if (!origin || !url.startsWith(origin + '/_sandbox/assets/')) return
      const path = url.slice(origin.length)
      if (!/^\/_sandbox\/assets\/[\w-]+$/.test(path)) return
      const asset = await runtime.history.asset(path)
      if (!asset) throw Error('沙盒附件已不存在')
      if (asset.size > limit) throw Error('沙盒附件超过读取大小限制')
      return runtime.history.bytes(path, 0, asset.size)
    },
    mountSatori(routes: SatoriRoutes) {
      if (!boundPort()) throw Error('聊天沙盒尚未启动')
      if (satori) throw Error('Satori 服务端已挂载')
      satori = routes
      return () => {
        if (satori === routes) satori = undefined
      }
    },
    get url() {
      return addressOf()
    },
    get running() {
      return Boolean(boundPort())
    },
    start() {
      if (stopping) return Promise.reject(new Error('沙盒正在停止'))
      if (starting) return starting
      if (boundPort()) return Promise.resolve({ url: addressOf(), port: boundPort() })
      runtime.closing = false
      starting = listen().finally(() => {
        starting = undefined
      })
      return starting
    },
    close() {
      if (stopping) return stopping
      runtime.closing = true
      stopping = stop().finally(() => {
        stopping = undefined
      })
      return stopping
    },
  }

}
