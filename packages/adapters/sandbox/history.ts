import type { Database } from 'minato'
import { randomUUID } from 'node:crypto'
import { HISTORY_LIMIT, type SandboxMessage } from './protocol.ts'
import { importLegacyTables } from '../../../src/core/store/migrations/sqlite.ts'

export const PAGE_SIZE = 100
const prefix = '/_sandbox/assets/'
const chunkSize = 256 * 1024
type Channel = { id: string; name: string; type: number; directUser?: string }
type User = { id: string; name: string }
declare module 'minato' {
  interface Tables {
    sandbox_message: {
      scope: string
      id: string
      seq: number
      channel: string
      body: SandboxMessage
    }
    sandbox_channel: { scope: string; id: string; body: Channel }
    sandbox_user: { scope: string; id: string; body: User }
    sandbox_asset: { scope: string; id: string; name: string; mime: string; size: number }
    sandbox_asset_chunk: { scope: string; asset: string; part: number; bytes: ArrayBuffer }
    sandbox_attachment: { scope: string; message: string; asset: string }
  }
}

export async function openHistory(db: Database, scope: string, file?: string) {
  const fields = { scope: 'string', id: 'string' } as const
  db.extend(
    'sandbox_message',
    { ...fields, seq: 'double', channel: 'string', body: 'json' },
    {
      primary: ['scope', 'id'],
      unique: [['scope', 'seq']],
      indexes: [['scope', 'channel', 'seq']],
    },
  )
  db.extend('sandbox_channel', { ...fields, body: 'json' }, { primary: ['scope', 'id'] })
  db.extend('sandbox_user', { ...fields, body: 'json' }, { primary: ['scope', 'id'] })
  db.extend(
    'sandbox_asset',
    { ...fields, name: 'text', mime: 'string', size: 'unsigned' },
    { primary: ['scope', 'id'] },
  )
  db.extend(
    'sandbox_asset_chunk',
    { scope: 'string', asset: 'string', part: 'unsigned', bytes: 'binary' },
    { primary: ['scope', 'asset', 'part'] },
  )
  db.extend(
    'sandbox_attachment',
    { scope: 'string', message: 'string', asset: 'string' },
    { primary: ['scope', 'message', 'asset'], indexes: [['scope', 'asset']] },
  )
  await db.prepared()

  async function putBytes(tx: Database, id: string, bytes: Buffer, mime: string, name: string) {
    await tx.create('sandbox_asset', { scope, id, size: bytes.length, mime, name })
    for (let offset = 0; offset < bytes.length; offset += chunkSize) {
      const chunk = Uint8Array.from(bytes.subarray(offset, offset + chunkSize))
      await tx.create('sandbox_asset_chunk', {
        scope,
        asset: id,
        part: offset / chunkSize,
        bytes: chunk.buffer,
      })
    }
  }
  if (file)
    await importLegacyTables(db, file, 'sandbox-v1:' + scope, {
      messages: (r, tx) =>
        tx.create('sandbox_message', {
          scope,
          id: r.id,
          seq: r.seq,
          channel: r.channel,
          body: JSON.parse(r.body),
        }),
      channels: (r, tx) =>
        tx.create('sandbox_channel', { scope, id: r.id, body: JSON.parse(r.body) }),
      users: (r, tx) => tx.create('sandbox_user', { scope, id: r.id, body: JSON.parse(r.body) }),
      assets: (r, tx) => putBytes(tx, r.id, Buffer.from(r.bytes), r.mime, r.name),
      message_assets: (r, tx) =>
        tx.create('sandbox_attachment', { scope, message: r.message, asset: r.asset }),
    })
  async function releaseUnused(tx: Database, links: { asset: string }[]) {
    for (const asset of new Set(links.map(link => link.asset))) {
      if ((await tx.get('sandbox_attachment', { scope, asset }, { limit: 1 })).length) continue
      await tx.remove('sandbox_asset_chunk', { scope, asset })
      await tx.remove('sandbox_asset', { scope, id: asset })
    }
  }
  async function removeMessages(tx: Database, ids: string[]) {
    const links = await tx.get('sandbox_attachment', { scope, message: ids })
    await tx.remove('sandbox_attachment', { scope, message: ids })
    await tx.remove('sandbox_message', { scope, id: ids })
    await releaseUnused(tx, links)
  }
  async function trim(tx: Database) {
    for (;;) {
      const overflow = await tx.get('sandbox_message', { scope }, {
        sort: { seq: 'desc' }, offset: HISTORY_LIMIT, limit: PAGE_SIZE, fields: ['id', 'channel'],
      })
      if (!overflow.length) return
      await removeMessages(tx, overflow.map(row => row.id))
      if (overflow.length < PAGE_SIZE) return overflow[0].channel
    }
  }
  const overflow = await db.get('sandbox_message', { scope }, { offset: HISTORY_LIMIT, limit: 1, fields: ['id'] })
  if (overflow.length) await db.withTransaction(async tx => { await trim(tx) })
  async function write(id: string, message?: SandboxMessage) {
    let expired: string | undefined
    await db.withTransaction(async (tx) => {
      const previous = await tx.get('sandbox_attachment', { scope, message: id })
      await tx.remove('sandbox_attachment', { scope, message: id })
      if (message) {
        const [old] = await tx.get('sandbox_message', { scope, id }, ['seq'])
        const seq =
          old?.seq ??
          ((
            await tx.get(
              'sandbox_message',
              { scope },
              { sort: { seq: 'desc' }, limit: 1, fields: ['seq'] },
            )
          )[0]?.seq ?? 0) + 1
        await tx.upsert('sandbox_message', [
          { scope, seq, id, channel: message.channelId, body: message },
        ])
        if (message.direction === 'out' || message.rich) {
          const assets = new Set(
            Array.from(
              message.content.matchAll(/\bsrc="\/_sandbox\/assets\/([\w-]+)"/g),
              (m) => m[1],
            ),
          )
          for (const asset of assets)
            await tx.create('sandbox_attachment', { scope, message: id, asset })
        }
      } else await tx.remove('sandbox_message', { scope, id })
      await releaseUnused(tx, previous)
      if (message) expired = await trim(tx)
    })
    return expired
  }
  async function slice(limit: number, cursor: string, channel: string, after: boolean) {
    const room = { scope, ...(channel && { channel }) }
    const pivot = cursor && (await db.get('sandbox_message', { ...room, id: cursor }, ['seq']))[0]
    if (cursor && !pivot) return { messages: [], more: false }
    const rows = await db.get(
      'sandbox_message',
      { ...room, ...(pivot && { seq: after ? { $gt: pivot.seq } : { $lt: pivot.seq } }) },
      { sort: { seq: after ? 'asc' : 'desc' }, limit: limit + 1 },
    )
    const messages = rows.slice(0, limit).map((row) => row.body)
    return { messages: after ? messages : messages.reverse(), more: rows.length > limit }
  }

  return {
    save: (message: SandboxMessage) => write(message.id, message),
    async get(channel: string, id: string) {
      return (await db.get('sandbox_message', { scope, channel, id }))[0]?.body
    },
    remove: (id: string) => write(id),
    async clearChannel(channel: string) {
      if (!channel) throw Error('未指定聊天频道')
      await db.withTransaction(async tx => {
        for (;;) {
          const batch = await tx.get('sandbox_message', { scope, channel }, { fields: ['id'], limit: PAGE_SIZE })
          if (!batch.length) return
          await removeMessages(tx, batch.map(row => row.id))
          if (batch.length < PAGE_SIZE) return
        }
      })
    },
    async page(limit: number, before = '', channel = '') {
      const { messages, more } = await slice(limit, before, channel, false)
      return { messages, hasEarlier: more }
    },
    async messageList(
      channel: string,
      limit: number,
      cursor: string,
      direction: string,
      order: string,
    ) {
      const after = direction === 'after'
      if ((after || direction === 'around') && !cursor) throw Error('此查询方向需要消息游标')
      let data: SandboxMessage[]
      if (direction === 'around') {
        const [center] = await db.get('sandbox_message', { scope, channel, id: cursor })
        if (!center) return { data: [] }
        const older = (await slice(Math.floor((limit - 1) / 2), cursor, channel, false)).messages
        data = [
          ...older,
          center.body,
          ...(await slice(limit - 1 - older.length, cursor, channel, true)).messages,
        ]
      } else data = (await slice(limit, cursor, channel, after)).messages
      const first = data[0]?.id,
        last = data.at(-1)?.id
      const prev =
        first && (await slice(1, first, channel, false)).messages.length ? first : undefined
      const next = last && (await slice(1, last, channel, true)).messages.length ? last : undefined
      return { data: order === 'desc' ? data.reverse() : data, prev, next }
    },
    channels: async () => (await db.get('sandbox_channel', { scope })).map((r) => r.body),
    users: async () => (await db.get('sandbox_user', { scope })).map((r) => r.body),
    saveChannel: (body: Channel) => db.upsert('sandbox_channel', [{ scope, id: body.id, body }]),
    saveUser: (body: User) => db.upsert('sandbox_user', [{ scope, id: body.id, body }]),
    async putAsset(bytes: Buffer, mime: string, name: string) {
      const id = randomUUID()
      await db.withTransaction((tx) => putBytes(tx, id, bytes, mime, name))
      return prefix + id
    },
    async asset(path: string) {
      return (await db.get('sandbox_asset', { scope, id: path.slice(prefix.length) }))[0]
    },
    async bytes(path: string, start: number, count: number) {
      if (count <= 0) return Buffer.alloc(0)
      const rows = await db.get(
        'sandbox_asset_chunk',
        {
          scope,
          asset: path.slice(prefix.length),
          part: {
            $gte: Math.floor(start / chunkSize),
            $lte: Math.floor((start + count - 1) / chunkSize),
          },
        },
        { sort: { part: 'asc' } },
      )
      return Buffer.concat(rows.map((r) => Buffer.from(r.bytes))).subarray(
        start % chunkSize,
        (start % chunkSize) + count,
      )
    },
  }
}
