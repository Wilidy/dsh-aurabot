const clock = new Intl.DateTimeFormat('zh-CN', { hour: '2-digit', minute: '2-digit', second: '2-digit' })

export function feedRow<T>(
  h: (tag: string, attrs: Record<string, string>, ...children: (T | string)[]) => T,
  row: { time: number; sender: string; userId: string; outgoing: boolean; account?: string; room?: string },
  content: T | string,
  actions?: T,
) {
  return h('article', { className: row.outgoing ? 'message me right' : 'message' },
    h('span', { className: 'feed-avatar' }, Array.from(row.sender)[0] || '？'),
    h('div', {},
      h('div', { className: 'feed-sender' },
        h('span', { title: row.userId }, row.sender),
        h('time', {}, clock.format(row.time)),
        ...(actions ? [actions] : [])),
      h('div', { dir: 'auto', className: 'feed-bubble bubble' }, content)))
}
