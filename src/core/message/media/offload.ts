// The session indexes images separately from text. Project the latest message
// before appending so a concurrent compaction cannot offload the same slot twice.
export function imageTargets(session, events, cutoff: number, include = (_block: any) => true) {
  const current = new Set(session.surface.nodes)
  const targets: { seq: number; imageIndexes: number[] }[] = []
  for (const event of events) {
    if (event.seq > cutoff || !current.has(event.seq) ||
        !['user/message', 'tool/result'].includes(event.type)) continue
    const message = session.surface.deriveEventMessage(event)
    const imageIndexes: number[] = []
    let imageIndex = 0
    for (const block of message?.content || []) {
      if (block.type !== 'image') continue
      if (block.offloaded !== true && include(block)) imageIndexes.push(imageIndex)
      imageIndex++
    }
    if (imageIndexes.length) targets.push({ seq: event.seq, imageIndexes })
  }
  return targets
}
