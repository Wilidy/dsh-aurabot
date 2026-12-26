import { localOffsetLabel, localPeriodLabel } from '../../../core/support/time/local-clock.ts'

const pad = (n: number) => String(n).padStart(2, '0')

export function currentTimeStamp(now = new Date()) {
  const h = now.getHours()
  return `【当前本机时间】${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())} 星期${'日一二三四五六'[now.getDay()]} ${localPeriodLabel(h)} ${pad(h)}:${pad(now.getMinutes())}（${localOffsetLabel(now)}）。`
}

export const TIME_AUTHORITY_NOTE =
  '此时间为唯一权威本地时间，请忽略底层运行时附带的英文 UTC 采样时间，不要自行换算时区或混淆凌晨与中午。必须留意你要插嘴、发言的话题与现在相隔多久，注意话题的时效性。不建议再提起旧的话题。'

export const TIME_CONTEXT_GUIDE =
  '【时间】每轮消息开头的【当前本机时间】是这一轮的本机时间。' + TIME_AUTHORITY_NOTE

export function currentTimeLine(now = new Date()) {
  return currentTimeStamp(now) + TIME_AUTHORITY_NOTE
}
