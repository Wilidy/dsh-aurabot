import { randomBytes } from 'node:crypto'
import type { IdentityDirectory } from './identity.ts'

export type LinkAccount = { platform: string; id: string }
type Ticket = {
  source: LinkAccount
  destination: string
  expires: number
  ready: boolean
  active: () => boolean
  link: (account: LinkAccount) => Promise<void>
}

const pending = new WeakMap<IdentityDirectory, Map<string, Ticket>>()
const ttl = 5 * 60_000
const textOf = (text: string) => text.replace(/[\u200b-\u200d\ufeff]/g, '').trim()
export function containsLinkCode(text: string) {
  return /AL-[\da-f]{24}/i.test(textOf(text))
}

export async function issueLinkCode(
  directory: IdentityDirectory,
  ticket: Omit<Ticket, 'expires' | 'ready'>,
  deliver: (text: string) => Promise<unknown>,
) {
  const { source, destination } = ticket
  if (!ticket.active() || !/^[a-z][a-z0-9_-]{0,62}$/.test(destination) ||
    destination === source.platform || destination === 'sandbox') throw Error('请选择另一个已接入的平台。')
  const entries = pending.get(directory) ?? new Map<string, Ticket>()
  pending.set(directory, entries)
  const now = Date.now()
  for (const [key, old] of entries) {
    if (old.expires <= now || (old.source.id === source.id && old.source.platform === source.platform))
      entries.delete(key)
  }
  if (entries.size >= 512) throw Error('请稍后再试。')
  const code = 'AL-' + randomBytes(12).toString('hex')
  const entry = { ...ticket, expires: now + ttl, ready: false }
  entries.set(code, entry)
  setTimeout(() => entries.delete(code), ttl).unref()
  try {
    const receipt = await deliver(
      '请在 ' + destination + ' 用自己的账号私聊机器人，单独发送以下验证码（5 分钟有效）：\n' +
      code + '\n请勿转发。关联仅用于识别账号，不会绑定主人或转移权限。',
    )
    if (receipt === false || (Array.isArray(receipt) && !receipt.length) ||
      entries.get(code) !== entry || !ticket.active()) throw Error()
    entry.ready = true
  } catch {
    entries.delete(code)
    throw Error('未能发送关联验证码，请稍后重试。')
  }
}

export async function redeemLinkCode(directory: IdentityDirectory, body: string, account: LinkAccount) {
  const code = textOf(body).toLowerCase().replace(/^al-/, 'AL-')
  const entries = pending.get(directory)
  const entry = entries?.get(code)
  if (!entry?.ready || entry.destination !== account.platform || !account.id) return false
  entries.delete(code)
  if (entry.expires <= Date.now() || !entry.active()) return false
  await entry.link(account)
  return true
}
