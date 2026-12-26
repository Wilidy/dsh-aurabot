import { logInfo, loggerError, loginfolive } from '../support.ts'
import { WSOperation } from './types.ts'
import * as zlib from 'node:zlib'
import { parseDanmuMsg, parseSendGift, parseWelcome, parseInteractWord } from './live-messages.ts'

export class LiveWebSocketManager {
  bot
  onMessage
  ws = null
  heartbeatTimer = null
  currentRoomId = null
  isConnected = false
  reconnectAttempts = 0
  maxReconnectAttempts = 5
  reconnectDelay = 3000
  liveRoomAPI
  disposed = false
  autoReconnect = false
  constructor(bot, onMessage) {
    this.bot = bot
    this.onMessage = onMessage

    this.liveRoomAPI = null
    this.disposed = false
  }

  dispose() {
    this.disposed = true
    this.autoReconnect = false

    if (this.currentRoomId) {
      const roomId = this.currentRoomId
      this.currentRoomId = null

      this.leaveRoom().catch((err) => loggerError('[LiveWebSocket] 销毁时退出房间失败:', err))
    }

    this.disconnect()
  }

  setLiveRoomAPI(liveRoomAPI) {
    this.liveRoomAPI = liveRoomAPI
  }

  async enterRoom(roomId) {
    if (this.disposed) {
      throw new Error('LiveWebSocketManager已被销毁，无法进入直播间')
    }

    if (this.currentRoomId && this.currentRoomId !== roomId) {
      await this.leaveRoom()
    }
    this.currentRoomId = roomId
    this.autoReconnect = true
    try {
      if (!this.liveRoomAPI) {
        const { LiveRoomAPI } = await import('./liveRoom.ts')
        this.liveRoomAPI = new LiveRoomAPI(this.bot)
      }

      const roomInfo = await this.liveRoomAPI.getRoomInfo(roomId)

      await this.liveRoomAPI.enterRoom(roomId)

      const danmakuInfo = await this.liveRoomAPI.getDanmakuInfo(roomId)

      if (!danmakuInfo) {
        throw new Error('获取弹幕服务器配置失败: danmakuInfo为空')
      }
      if (
        !danmakuInfo.host_list ||
        !Array.isArray(danmakuInfo.host_list) ||
        danmakuInfo.host_list.length === 0
      ) {
        throw new Error('获取弹幕服务器配置失败: host_list为空或无效')
      }
      if (!danmakuInfo.token) {
        throw new Error('获取弹幕服务器配置失败: token为空')
      }
      loginfolive(`弹幕服务器配置:`, {
        host_count: danmakuInfo.host_list.length,
        token_length: danmakuInfo.token.length,
      })

      await this.connectWebSocket(danmakuInfo, roomInfo)
      logInfo(`[LiveWebSocket] 成功进入直播间 ${roomId}`)
    } catch (error) {
      this.autoReconnect = false
      this.currentRoomId = null
      loggerError(`[LiveWebSocket] 进入直播间失败:`, error)
      throw error
    }
  }

  async leaveRoom() {
    if (!this.currentRoomId) return
    logInfo(`[LiveWebSocket] 退出直播间 ${this.currentRoomId}`)

    const roomId = this.currentRoomId
    this.currentRoomId = null
    this.autoReconnect = false

    this.disconnect()
    return Promise.resolve()
  }

  async connectWebSocket(danmakuInfo, roomInfo) {
    return new Promise<void>((resolve, reject) => {
      try {
        if (this.disposed) {
          reject(new Error('LiveWebSocketManager已被销毁，无法连接WebSocket'))
          return
        }

        const server = danmakuInfo.host_list[0]
        const wsUrl = `wss://${server.host}:${server.wss_port}/sub`
        loginfolive(`连接到: ${wsUrl}`)
        this.ws = this.bot.ctx.http.ws(wsUrl)
        this.ws.addEventListener('open', () => {
          loginfolive(`WebSocket连接已建立`)
          this.sendAuthPacket(danmakuInfo, roomInfo)
          this.isConnected = true
          this.reconnectAttempts = 0
          resolve()
        })
        this.ws.addEventListener('message', (event) => {
          const data = Buffer.from(event.data)
          this.handleMessage(data, roomInfo)
        })
        this.ws.addEventListener('close', (event) => {
          loginfolive(`连接关闭: ${event.code} ${event.reason}`)
          this.isConnected = false
          this.stopHeartbeat()

          if (this.disposed) {
            loginfolive(`实例已销毁，不进行重连`)
            return
          }

          if (
            this.currentRoomId &&
            this.autoReconnect &&
            this.reconnectAttempts < this.maxReconnectAttempts
          ) {
            this.reconnectAttempts++
            loginfolive(`尝试重连 (${this.reconnectAttempts}/${this.maxReconnectAttempts})`)
            this.bot.ctx.setTimeout(() => {
              if (this.currentRoomId && this.autoReconnect && !this.disposed) {
                this.connectWebSocket(danmakuInfo, roomInfo).catch((error) => {
                  loggerError(`[LiveWebSocket] 重连失败:`, error)
                })
              } else if (this.disposed) {
                loginfolive(`实例已销毁，取消重连`)
              } else if (!this.autoReconnect) {
                loginfolive(`自动重连已禁用，取消重连`)
              } else {
                loginfolive(`已退出直播间，取消重连`)
              }
            }, this.reconnectDelay)
          } else if (this.reconnectAttempts >= this.maxReconnectAttempts) {
            loggerError(`[LiveWebSocket] 达到最大重连次数，停止重连`)
          } else if (!this.currentRoomId) {
            loginfolive(`主动退出直播间，不进行重连`)
          } else if (!this.autoReconnect) {
            loginfolive(`自动重连已禁用，不进行重连`)
          }
        })
        this.ws.addEventListener('error', (error) => {
          loggerError(`[LiveWebSocket] WebSocket错误:`, error)
          reject(error)
        })
      } catch (error) {
        reject(error)
      }
    })
  }

  sendAuthPacket(danmakuInfo, roomInfo) {
    const uid = parseInt(this.bot.selfId) || 0

    const buvid = this.generateBuvid()
    const queueUuid = this.generateQueueUuid()
    const authData = {
      uid: uid,
      roomid: this.currentRoomId,
      protover: 3,
      buvid: buvid,
      support_ack: true,
      queue_uuid: queueUuid,
      scene: 'room',
      platform: 'web',
      type: 2,
      key: danmakuInfo.token,
    }
    const authJson = JSON.stringify(authData)
    const authBuffer = Buffer.from(authJson, 'utf8')

    const packet = this.createPacket(WSOperation.HANDSHAKE, authBuffer, 1)
    this.ws?.send(packet)
    loginfolive(`发送认证包 (uid: ${uid}, roomid: ${this.currentRoomId})`)
  }

  generateBuvid() {
    const chars = '0123456789ABCDEF'
    let result = ''
    for (let i = 0; i < 8; i++) {
      result += chars[Math.floor(Math.random() * 16)]
    }
    result += '-'
    for (let i = 0; i < 4; i++) {
      result += chars[Math.floor(Math.random() * 16)]
    }
    result += '-'
    for (let i = 0; i < 4; i++) {
      result += chars[Math.floor(Math.random() * 16)]
    }
    result += '-'
    for (let i = 0; i < 4; i++) {
      result += chars[Math.floor(Math.random() * 16)]
    }
    result += '-'
    for (let i = 0; i < 12; i++) {
      result += chars[Math.floor(Math.random() * 16)]
    }
    result += Math.floor(Math.random() * 100000) + 'infoc'
    return result
  }

  generateQueueUuid() {
    const chars = 'abcdefghijklmnopqrstuvwxyz0123456789'
    let result = ''
    for (let i = 0; i < 9; i++) {
      result += chars[Math.floor(Math.random() * chars.length)]
    }
    return result
  }

  createPacket(operation, body, protocolVersion = 1) {
    const headerLength = 16
    const packetLength = headerLength + body.length
    const header = Buffer.alloc(headerLength)
    header.writeUInt32BE(packetLength, 0)
    header.writeUInt16BE(headerLength, 4)
    header.writeUInt16BE(protocolVersion, 6)
    header.writeUInt32BE(operation, 8)
    header.writeUInt32BE(1, 12)
    return Buffer.concat([header, body])
  }

  parseHeader(buffer) {
    return {
      packetLength: buffer.readUInt32BE(0),
      headerLength: buffer.readUInt16BE(4),
      protocolVersion: buffer.readUInt16BE(6),
      operation: buffer.readUInt32BE(8),
      sequenceId: buffer.readUInt32BE(12),
    }
  }

  handleMessage(data, roomInfo) {
    if (this.disposed) {
      return
    }
    let offset = 0
    while (offset < data.length) {
      if (offset + 16 > data.length) {
        loggerError(`[LiveWebSocket] 数据包头部不完整，剩余长度: ${data.length - offset}`)
        break
      }
      const header = this.parseHeader(data.slice(offset))
      if (header.packetLength < 16 || offset + header.packetLength > data.length) {
        loggerError(
          `[LiveWebSocket] 数据包长度异常: ${header.packetLength}, 剩余数据: ${data.length - offset}`,
        )
        break
      }
      const bodyBuffer = data.slice(offset + header.headerLength, offset + header.packetLength)
      this.processPacket(header, bodyBuffer, roomInfo)
      offset += header.packetLength
    }
  }

  processPacket(header, body, roomInfo) {
    loginfolive(
      `收到数据包 - 操作码: ${header.operation}, 协议版本: ${header.protocolVersion}, 包长度: ${header.packetLength}, 数据长度: ${body.length}`,
    )

    if (this.disposed) {
      return
    }
    switch (header.operation) {
      case WSOperation.HANDSHAKE_REPLY:
        loginfolive(`认证成功`)
        this.startHeartbeat()
        break
      case WSOperation.HEARTBEAT_REPLY:
        if (body.length >= 4) {
          const online = body.readUInt32BE(0)
          loginfolive(`在线人数: ${online}`)
        }
        break
      case WSOperation.SEND_MSG:
        loginfolive(`收到服务器消息数据包，开始处理`)
        this.handleLiveMessage(header, body, roomInfo)
        break
      case WSOperation.SEND_MSG_REPLY:
        loginfolive(`收到消息回复数据包，开始处理`)
        this.handleLiveMessage(header, body, roomInfo)
        break
      default:
        loginfolive(`未知操作码: ${header.operation}`)
        break
    }
  }

  handleLiveMessage(header, body, roomInfo) {
    if (this.disposed) {
      return
    }
    try {
      let decompressedData

      switch (header.protocolVersion) {
        case 0:
        case 1:
          decompressedData = body
          loginfolive(`未压缩数据，长度: ${body.length}`)
          break
        case 2:
          try {
            decompressedData = zlib.inflateSync(body, { maxOutputLength: 16 * 1024 * 1024 })
            loginfolive(
              `zlib解压成功，原始长度: ${body.length}, 解压后长度: ${decompressedData.length}`,
            )
          } catch (error) {
            loggerError(`[LiveWebSocket] zlib解压失败:`, error)
            return
          }
          break
        case 3:
          try {
            decompressedData = zlib.brotliDecompressSync(body, {
              maxOutputLength: 16 * 1024 * 1024,
            })
            loginfolive(
              `brotli解压成功，原始长度: ${body.length}, 解压后长度: ${decompressedData.length}`,
            )
          } catch (error) {
            loggerError(`[LiveWebSocket] brotli解压失败:`, error)
            return
          }
          break
        default:
          loggerError(`[LiveWebSocket] 不支持的协议版本: ${header.protocolVersion}`)
          return
      }

      if (header.protocolVersion >= 2) {
        loginfolive(`处理压缩数据，重新解析包`)
        this.handleMessage(decompressedData, roomInfo)
      } else {
        this.parseRawMessage(decompressedData, roomInfo)
      }
    } catch (error) {
      loggerError(`[LiveWebSocket] 处理直播消息失败:`, error)
    }
  }

  parseRawMessage(data, roomInfo) {
    if (this.disposed) {
      return
    }
    try {
      const msgStr = data.toString('utf8')
      if (!msgStr.trim()) {
        loginfolive(`收到空消息，跳过`)
        return
      }
      loginfolive(`收到原始消息: ${msgStr.substring(0, 100)}${msgStr.length > 100 ? '...' : ''}`)
      const message = JSON.parse(msgStr)
      this.processLiveMessage(message, roomInfo)
    } catch (error) {
      loggerError(`[LiveWebSocket] 解析原始消息失败:`, error)
      loggerError(`[LiveWebSocket] 原始数据长度: ${data.length}`)
      loggerError(`[LiveWebSocket] 原始数据内容: ${data.toString('utf8').substring(0, 200)}...`)
    }
  }

  processLiveMessage(message, roomInfo) {
    if (this.disposed || !this.currentRoomId) {
      return
    }
    if (!message || !message.cmd) {
      return
    }

    if (message.cmd === 'DANMU_MSG') {
      if (message.info && Array.isArray(message.info)) {
        const eventData = {
          roomId: this.currentRoomId,
          roomInfo: {
            title: roomInfo?.title || '',
            uname: roomInfo?.anchor_info?.base_info?.uname || '',
            face: roomInfo?.anchor_info?.base_info?.face || '',
            area_name: roomInfo?.area_name || '',
            online: roomInfo?.online || 0,
          },
          message: {
            type: 'danmaku',
            data: this.parseDanmuMsg(message.info),
            timestamp: Date.now(),
            raw: message,
          },
        }
        loginfolive(
          `收到弹幕: ${eventData.message.data.text} - 用户: ${eventData.message.data.uname}`,
        )

        try {
          this.onMessage(eventData)
        } catch (error) {
          loggerError(`[LiveWebSocket] 发送事件失败:`, error)
        }
      }
    }
  }

  parseDanmuMsg(info) {
    return parseDanmuMsg(info)
  }

  parseSendGift(data) {
    return parseSendGift(data)
  }

  parseWelcome(data) {
    return parseWelcome(data)
  }

  parseInteractWord(data) {
    return parseInteractWord(data)
  }

  startHeartbeat() {
    if (this.disposed) {
      return
    }
    this.heartbeatTimer = this.bot.ctx.setInterval(async () => {
      if (this.disposed || !this.ws || !this.isConnected || !this.currentRoomId) {
        this.stopHeartbeat()
        return
      }

      const heartbeatPacket = this.createPacket(WSOperation.HEARTBEAT, Buffer.alloc(0), 1)
      this.ws.send(heartbeatPacket)

      try {
        await this.liveRoomAPI?.heartbeat(this.currentRoomId)
      } catch (error) {
        loggerError(`[LiveWebSocket] HTTP心跳上报失败:`, error)
      }
    }, 30000)
  }

  stopHeartbeat() {
    if (this.heartbeatTimer) {
      this.heartbeatTimer()
      this.heartbeatTimer = null
    }
  }

  disconnect() {
    this.isConnected = false
    this.stopHeartbeat()

    this.reconnectAttempts = 0
    if (this.ws) {
      this.ws.close()
      this.ws = null
    }
    loginfolive(`WebSocket连接已断开`)
  }

  getCurrentRoomId() {
    return this.currentRoomId
  }

  isConnectedToRoom() {
    return this.isConnected && this.currentRoomId !== null
  }
}
