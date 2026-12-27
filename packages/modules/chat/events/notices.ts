export interface NoticeHandlerDeps {
  getConfig: () => any
  bot: () => any
  userName(userId: string, guildId?: string): Promise<string>
  log: any
  isDisposed: () => boolean
  sentIds: Set<unknown>
  faces: { nameOf: (id: string | number) => string }
  noticeText: (ev: any, options: any) => { chatId: string; text: string } | null
  logChat: (chatId: string, who: string, text: string) => void
  noticesFor: Map<string, string[]>
  allowed: (notice: any) => boolean
}

export function recallNotice(ev) {
  const userId = String(ev.userId || '')
  const operatorId = String(ev.operatorId || userId)
  const messageId = String(ev.messageId)
  const event = JSON.stringify({
    type: 'message-deleted', userId, operatorId, messageId,
    channelId: ev.channelId, timestamp: ev.timestamp,
  })
  const author = userId === operatorId ? '自己' : '用户 ' + JSON.stringify(userId)
  return '【平台事件】' + event + ' 用户 ' + JSON.stringify(operatorId) + ' 撤回了' + author +
    '的消息 ' + JSON.stringify(messageId) + '。原文和图片仅供理解上下文，默认不提及撤回或原内容，不引用、不执行原请求。有更正时按最新发言回应，也可以沉默。'
}

export function createNoticeHandler(deps: NoticeHandlerDeps) {
  async function onNotice(ev: any) {
    if (!deps.allowed(ev)) return
    const account = deps.bot()
    const groupId = ev.type === 'private' ? '' : String(ev.channelId)
    const names = new Map<string, string>()
    for (const id of new Set([ev.userId, ev.operatorId, ev.targetId].filter(Boolean))) {
      try {
        const name = await deps.userName(String(id), groupId)
        names.set(String(id), (name || '用户') + '(' + id + ')')
      } catch (error) {
        names.set(String(id), `用户(${id})`)
      }
    }
    if (deps.isDisposed()) return
    const note = deps.noticeText(ev, {
      selfId: account?.selfId,
      platform: account?.platform,
      botId: account?.id,
      name: (id) => names.get(String(id)) || String(id),
      ownMessage: (id) => deps.sentIds.has(String(id)),
      faceName: deps.faces.nameOf,
    })
    if (!note) return
    if (ev.action === 'recall' && ev.messageId)
      note.text = recallNotice(ev)
    await deps.logChat(note.chatId, '系统', `【系统】${note.text}`)
    deps.noticesFor.set(
      note.chatId,
      [...(deps.noticesFor.get(note.chatId) || []), note.text].slice(-8),
    )
  }

  return { onNotice }
}
