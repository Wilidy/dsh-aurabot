import { SongClipError } from '../audio/segment.ts'
import { SongDeliveryError, songFailureReason } from './vocal/audio.ts'

export function createFailureNotices({ sendText, say, log }) {
  const failNoticed = new Map()
  const FAIL_NOTICE_GAP = 60_000

  function noticeFail(job, error, why) {
    const text = (line) =>
      job.destination ? job.destination.text(line) : sendText?.(job.chatId, line)
    const title = job.title || job.query
    const now = Date.now()
    for (const [id, item] of failNoticed)
      if (now - item.at >= FAIL_NOTICE_GAP) failNoticed.delete(id)
    const last = failNoticed.get(job.chatId)
    if (last && now - last.at < FAIL_NOTICE_GAP) {
      log.info(
        `翻唱失败提示刚发过（${Math.round((now - last.at) / 1000)} 秒前），这次不重复：「${title}」`,
      )
      return
    }
    failNoticed.set(job.chatId, { at: now, why })

    const plain = `「${title}」：${songFailureReason(error)}`
    if (!say || error instanceof SongClipError || error instanceof SongDeliveryError) {
      Promise.resolve(text(plain)).catch(() => {})
      return
    }
    Promise.resolve()
      .then(() =>
        say({
          destination: job.destination,
          chatId: job.chatId,
          title,
          query: job.query,
          why: songFailureReason(error),
          error: songFailureReason(error),
        }),
      )
      .catch((e) => {
        log.warn('翻唱失败提示没说出来，退回一句短的：', e?.message || e)
        Promise.resolve(text(plain)).catch(() => {})
      })
  }

  return { noticeFail, clearFailures: () => failNoticed.clear() }
}
