export class GroupManagement {
  token
  bot

  constructor(token, bot) {
    this.token = token
    this.bot = bot
  }

  async muteGuildMember(guildId, userId, duration) {
    const numericDuration = Number(duration)

    const durationSeconds = numericDuration < 0 ? -1 : Math.ceil(numericDuration / 1000)
    const gagDuration = this.normalizeGagDuration(durationSeconds)
    if (gagDuration !== durationSeconds) {
      this.bot.logInfo(
        `禁言时长 ${numericDuration} 毫秒已归一化为云湖支持的档位: ${gagDuration} 秒`,
      )
    }
    const payload = {
      groupId: guildId,
      userId: userId,
      gag: gagDuration,
    }
    const response = await this.bot.http.post(`/group/gag-member?token=${this.token}`, payload)
    if (response.code !== 1) {
      throw new Error(`禁言失败: ${response.msg}`)
    }
  }

  normalizeGagDuration(duration) {
    if (duration === 0) {
      return 0
    }

    if (duration < 0) {
      return -1
    }

    if (duration <= 600) {
      return 600
    }
    if (duration <= 3600) {
      return 3600
    }
    if (duration <= 21600) {
      return 21600
    }
    if (duration <= 43200) {
      return 43200
    }

    return -1
  }

  async kickGuildMember(guildId, userId) {
    const payload = {
      groupId: guildId,
      userId: userId,
    }
    const response = await this.bot.http.post(`/group/remove-member?token=${this.token}`, payload)
    if (response.code !== 1) {
      throw new Error(`移除群成员失败: ${response.msg}`)
    }
  }

  async setGroupMessageTypeLimit(guildId, types) {
    const payload = {
      groupId: guildId,
      type: types.join(','),
    }
    const response = await this.bot.http.post(`/group/msg-type-limit?token=${this.token}`, payload)
    if (response.code !== 1) {
      throw new Error(`设置消息类型限制失败: ${response.msg}`)
    }
  }

  async setGuildMemberRole(guildId, userId, roleId) {
    const payload = {
      groupId: guildId,
      userId: userId,
      tag: roleId,
    }
    const response = await this.bot.http.post(`/group/tag/user-relate?token=${this.token}`, payload)
    if (response.code !== 1) {
      throw new Error(`设置群组成员角色失败: ${response.msg}`)
    }

    const session = this.bot.session()
    session.type = 'guild-role-created'
    session.platform = 'yunhu'
    session.selfId = this.bot.selfId
    session.guildId = guildId
    session.userId = userId
    session.event.role = {
      id: roleId,
      name: roleId,
    }
    this.bot.dispatch(session)
  }

  async unsetGuildMemberRole(guildId, userId, roleId) {
    const payload = {
      groupId: guildId,
      userId: userId,
      tag: roleId,
    }
    const response = await this.bot.http.post(
      `/group/tag/user-relate-cancel?token=${this.token}`,
      payload,
    )
    if (response.code !== 1) {
      throw new Error(`取消群组成员角色失败: ${response.msg}`)
    }

    const session = this.bot.session()
    session.type = 'guild-role-deleted'
    session.platform = 'yunhu'
    session.selfId = this.bot.selfId
    session.guildId = guildId
    session.userId = userId
    session.event.role = {
      id: roleId,
      name: roleId,
    }
    this.bot.dispatch(session)
  }

  async getGuildRoleList(guildId, next) {
    const payload = {
      groupId: guildId,
    }
    const response = await this.bot.http.post(`/group/tag/list?token=${this.token}`, payload)
    if (response.code !== 1) {
      throw new Error(`获取群组角色列表失败: ${response.msg}`)
    }
    const roles = (response.data?.list || []).map((tag) => ({
      id: tag.tag,
      name: tag.tag,
    }))
    return {
      data: roles,
      next: undefined,
    }
  }

  async createGuildRole(guildId, data) {
    const payload = {
      groupId: guildId,
      tag: data.name || data.id,
      color: '#FF5733',
      desc: '通过API创建的标签',
      sort: 1,
    }
    const response = await this.bot.http.post(`/group/tag/create?token=${this.token}`, payload)
    if (response.code !== 1) {
      throw new Error(`创建群组角色失败: ${response.msg}`)
    }
    const role = {
      id: payload.tag,
      name: payload.tag,
    }

    const session = this.bot.session()
    session.type = 'guild-role-created'
    session.platform = 'yunhu'
    session.selfId = this.bot.selfId
    session.guildId = guildId
    session.event.role = role
    this.bot.dispatch(session)
    return role
  }

  async updateGuildRole(guildId, roleId, data) {
    const payload = {
      groupId: guildId,
      tag: roleId,
      ...(data.name && data.name !== roleId && { newTag: data.name }),
    }
    const response = await this.bot.http.post(`/group/tag/edit?token=${this.token}`, payload)
    if (response.code !== 1) {
      throw new Error(`修改群组角色失败: ${response.msg}`)
    }

    const session = this.bot.session()
    session.type = 'guild-role-updated'
    session.platform = 'yunhu'
    session.selfId = this.bot.selfId
    session.guildId = guildId
    session.event.role = {
      id: data.name || roleId,
      name: data.name || roleId,
    }
    this.bot.dispatch(session)
  }

  async deleteGuildRole(guildId, roleId) {
    const payload = {
      groupId: guildId,
      tag: roleId,
    }
    const response = await this.bot.http.post(`/group/tag/delete?token=${this.token}`, payload)
    if (response.code !== 1) {
      throw new Error(`删除群组角色失败: ${response.msg}`)
    }

    const session = this.bot.session()
    session.type = 'guild-role-deleted'
    session.platform = 'yunhu'
    session.selfId = this.bot.selfId
    session.guildId = guildId
    session.event.role = {
      id: roleId,
      name: roleId,
    }
    this.bot.dispatch(session)
  }
}
