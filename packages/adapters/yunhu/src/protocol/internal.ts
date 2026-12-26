import { setTimeout as sleep } from 'node:timers/promises'
import { GroupManagement } from './group-management.ts'

const getMediaProxyUrl = (url, type, bot) => url && bot.proxy(url, type)
const clearMsg = (bot, msg) => bot.decode(msg)
export class Internal extends GroupManagement {

  apiendpoint
  imageUploader
  videoUploader
  fileUploader
  audioUploader

  constructor(token, apiendpoint, bot) {
    super(token, bot)
    this.apiendpoint = apiendpoint

    this.imageUploader = bot.uploader('image')
    this.videoUploader = bot.uploader('video')
    this.fileUploader = bot.uploader('file')
    this.audioUploader = bot.uploader('audio')
  }
  async sendMessage(payload) {
    return this.bot.http.post(`/bot/send?token=${this.token}`, payload)
  }

  async sendStreamMessage(payload) {
    const { recvId, recvType, contentType, content } = payload
    const textContent = content.text
    const url = new URL(`${this.apiendpoint}/bot/send-stream`)
    url.searchParams.set('token', this.token)
    url.searchParams.set('recvId', recvId)
    url.searchParams.set('recvType', recvType)
    url.searchParams.set('contentType', contentType)
    if (payload.parentId) url.searchParams.set('parentId', payload.parentId)
    const signal = this.bot.deadline()
    const chars = Array.from(textContent)
    const step = Math.max(1, Math.ceil(chars.length / 40))
    const duration = (this.bot.config.streamDuration || 3) * 1000
    async function* chunks() {
      for (let i = 0; i < chars.length; i += step) {
        if (i) await sleep((duration * step) / chars.length, undefined, { signal })
        yield Buffer.from(chars.slice(i, i + step).join(''))
      }
    }
    try {
      const response = await fetch(url.toString(), {
        method: 'POST',
        headers: {
          'Content-Type': contentType === 'markdown' ? 'text/markdown' : 'text/plain',
        },
        body: chunks(),
        signal,
        redirect: 'error',

        duplex: 'half',
      })
      if (!response.ok) {
        const errorText = await response.text()
        this.bot.loggerError(`流式消息发送失败，状态码: ${response.status}: ${errorText}`)
        return { code: -response.status, msg: `HTTP Error: ${errorText}`, data: null }
      }
      return (await response.json()) as { code: number; data: { messageId?: string }; msg?: string }
    } catch (error) {
      this.bot.loggerError('流式消息发送时发生异常:', error)
      return { code: -1, msg: error.message, data: null }
    }
  }
  async editMessage(payload) {
    if (!payload || !payload.content || Object.keys(payload.content).length === 0) {
      this.bot.loggerError('editMessage 接口调用失败，content 内容不能为空', payload)
      throw new Error('editMessage: content 内容不能为空')
    }
    return this.bot.http.post(`/bot/edit?token=${this.token}`, payload)
  }

  async uploadImageKey(image) {
    return this.imageUploader.uploadGetKey(image)
  }

  async uploadVideoKey(video) {
    return this.videoUploader.uploadGetKey(video)
  }

  async uploadAudioKey(audio) {
    return this.audioUploader.uploadGetKey(audio)
  }

  async uploadFileKey(file, fileName) {
    return this.fileUploader.uploadGetKey(file, fileName)
  }

  async uploadImage(image) {
    return this.imageUploader.upload(image)
  }

  async uploadVideo(video) {
    return this.videoUploader.upload(video)
  }

  async uploadAudio(audio) {
    return this.audioUploader.upload(audio)
  }

  async uploadFile(fileData, fileName) {
    return this.fileUploader.upload(fileData, fileName)
  }
  async deleteMessage(chatId, msgId) {
    const [type, id] = chatId.split(':')
    const chatType = type === 'private' ? 'user' : type
    if (Array.isArray(msgId)) {
      const promises = msgId.map((messageId) => {
        const payload = { msgId: messageId, chatId: id, chatType }
        this.bot.logInfo(`批量撤回消息: ${JSON.stringify(payload)}`)
        return this.bot.http.post(`/bot/recall?token=${this.token}`, payload)
      })
      return Promise.all(promises)
    } else {
      const payload = { msgId, chatId: id, chatType }
      this.bot.logInfo(`撤回消息: ${JSON.stringify(payload)}`)
      return this.bot.http.post(`/bot/recall?token=${this.token}`, payload)
    }
  }
  async _getGuild(guildId) {
    return this.bot.http.get('/group/info', {
      params: { token: this.token, groupId: guildId },
    })
  }
  async getGuild(guildId) {
    try {
      const payload = await this._getGuild(guildId)
      if (payload.code !== 1) {
        throw new Error(`获取群组信息失败: ${payload.msg}`)
      }
      const group = payload.data
      return {
        id: group.groupId,
        name: group.name,
        avatar: getMediaProxyUrl(group.avatarUrl, 'image', this.bot),
      }
    } catch (error) {
      this.bot.loggerError('获取群组信息失败:', error)
      throw error
    }
  }
  async _getUser(userId) {
    return this.bot.http.getWeb('/user/homepage', { params: { userId } })
  }

  async getUser(userId) {
    if (!userId) {
      throw new Error('用户 ID 不能为空')
    }
    if (userId === this.bot.selfId) {
      const botPayload = await this.getBotInfo()
      if (botPayload.code !== 1) {
        throw new Error(`获取机器人信息失败: ${botPayload.msg}`)
      }
      return {
        id: botPayload.data.botId,
        name: botPayload.data.nickname,
        avatar: getMediaProxyUrl(botPayload.data.avatarUrl, 'image', this.bot),
        isBot: true,
      }
    }
    try {
      const userPayload = await this._getUser(userId)
      if (userPayload.code !== 1 || !userPayload.data?.user?.userId) {
        throw new Error(`获取用户信息失败: ${userPayload.msg}`)
      }
      return {
        id: userPayload.data.user.userId,
        name: userPayload.data.user.nickname,
        avatar: getMediaProxyUrl(userPayload.data.user.avatarUrl, 'image', this.bot),
        isBot: false,
      }
    } catch (error) {
      this.bot.loggerError(`获取用户信息失败 (ID: ${userId}):`, error)
      throw error
    }
  }
  async getGuildMember(guildId, userId) {
    try {
      const user = await this.getUser(userId)
      return {
        ...user,
      }
    } catch (error) {
      this.bot.loggerError('获取群成员信息失败:', error)
      throw error
    }
  }

  async getBotInfo() {
    return this.bot.http.get('/bot/info', {
      params: { token: this.token },
    })
  }

  async getBotGroups(page = 1, size = 20) {
    const response = await this.bot.http.get('/bot/groups', {
      params: { token: this.token, page, size },
    })
    if (response.code !== 1) {
      throw new Error(`获取机器人所在群列表失败: ${response.msg}`)
    }
    const { list, total, page: currentPage, size: currentSize } = response.data
    return {
      data: list.map((group) => ({
        id: group.groupId,
        name: group.name,
        avatar: getMediaProxyUrl(group.avatarUrl, 'image', this.bot),
      })),
      next: currentPage * currentSize < total ? String(currentPage + 1) : undefined,
    }
  }

  async getGuildMembers(guildId, page = 1, size = 100) {
    return this.bot.http.get('/group/members', {
      params: { token: this.token, groupId: guildId, page, size },
    })
  }
  async getMessageList(channelId, messageId, options: { before?: number; after?: number } = {}) {
    const [type, id] = channelId.split(':')
    const chatType = type === 'private' ? 'user' : type
    const { before, after } = options
    this.bot.logInfo(`获取消息列表，channelId: ${channelId}`)
    return this.bot.http.get('/bot/messages', {
      params: {
        token: this.token,
        'chat-id': id,
        'chat-type': chatType,
        'message-id': messageId,
        before: before ?? 1,
        after: after ?? 1,
      },
    })
  }
  async _getMessage(channelId, messageId) {
    const response = await this.getMessageList(channelId, messageId)
    this.bot.logInfo(`获取历史消息记录 `, JSON.stringify(response))
    if (response.code === 1 && response.data?.list) {
      response.data.list = response.data.list.filter((item) => item.msgId === messageId)
    }
    return response
  }
  async toUniversalMessage(msg) {
    const sender = {
      senderId: msg.senderId,
      senderNickname: msg.senderNickname,
      senderAvatarUrl: void 0,
      senderType: msg.senderType,
      senderUserLevel: 'unknown',
    }
    const content = await clearMsg(this.bot, msg)
    return {
      id: msg.msgId,
      content,
      user: {
        id: msg.senderId,
        name: msg.senderNickname,
      },
      timestamp: msg.sendTime,
    }
  }
  async getMessage(channelId, messageId) {
    const res = await this._getMessage(channelId, messageId)
    if (res.code === 1 && res.data.list.length > 0) {
      const msg = res.data.list[0]
      const sender = {
        senderId: msg.senderId,
        senderNickname: msg.senderNickname,
        senderAvatarUrl: void 0,

        senderType: msg.senderType,
        senderUserLevel: 'unknown',
      }
      const content = await clearMsg(this.bot, msg)
      return {
        id: msg.msgId,
        content: content,
        user: {
          id: msg.senderId,
          name: msg.senderNickname,
        },
        timestamp: msg.sendTime,
      }
    }
  }
  async setBoard(chatId, contentType, content, options = {}) {
    const [type, id] = chatId.split(':')
    const chatType = type === 'private' ? 'user' : type
    const payload = {
      chatId: id,
      chatType,
      contentType,
      content,
      ...options,
    }
    return this.bot.http.post(`/bot/board?token=${this.token}`, payload)
  }

  async setAllBoard(contentType, content, options = {}) {
    const payload = {
      contentType,
      content,
      ...options,
    }
    return this.bot.http.post(`/bot/board-all?token=${this.token}`, payload)
  }
  async getChannel(channelId, guildId) {
    try {
      const [type, id] = channelId.split(':')
      if (type === 'private') return { id: channelId, type: 1 }
      if (type === 'group') {
        const guild = await this.getGuild(guildId || id)
        return {
          id: channelId,
          name: guild.name,
          type: 0,
        }
      }
    } catch (error) {
      this.bot.loggerError('获取频道信息失败:', error)
      throw error
    }
  }
  async dismissBoard(chatId, chatType, memberId) {
    const payload = {
      chatId,
      chatType,
      ...(memberId && chatType === 'group' && { memberId }),
    }
    return this.bot.http.post('/bot/board-dismiss', payload, {
      params: { token: this.token },
    })
  }
  async dismissAllBoard() {
    return this.bot.http.post(
      '/bot/board-all-dismiss',
      {},
      {
        params: { token: this.token },
      },
    )
  }

}
