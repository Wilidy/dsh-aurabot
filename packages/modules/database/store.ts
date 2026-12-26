import type { Database } from 'minato'
import { randomUUID } from 'node:crypto'
import type { LinkAccount } from '../../../src/core/store/link-codes.ts'
import { importLegacyTables } from '../../../src/core/store/migrations/sqlite.ts'

interface IdentityGroup {
  id: number
  name: string
}
interface LinkedAccount {
  platform: string
  id: string
  groupId: number
}
declare module 'minato' {
  interface Tables {
    identity_group: IdentityGroup
    linked_account: LinkedAccount
  }
}

export async function openIdentityGroups(db: Database, legacyFile: string) {
  db.extend(
    'identity_group',
    { id: 'unsigned', name: 'string' },
    { primary: 'id', autoInc: true, unique: ['name'] },
  )
  db.extend(
    'linked_account',
    { platform: 'string', id: 'string', groupId: 'unsigned' },
    { primary: ['platform', 'id'] },
  )
  await db.prepared()
  await importLegacyTables(db, legacyFile, 'identity-groups-v1', {
    identity_groups: (row, tx) => tx.create('identity_group', { id: row.id, name: row.name }),
    linked_accounts: (row, tx) =>
      tx.create('linked_account', { platform: row.platform, id: row.id, groupId: row.groupId }),
  })

  return {
    async linkVerified(source: LinkAccount, target: LinkAccount) {
      if (source.platform === target.platform || !source.id || !target.id)
        throw Error('需要两个不同平台的账号。')
      await db.withTransaction(async tx => {
        const [first] = await tx.get('linked_account', source)
        const [second] = await tx.get('linked_account', target)
        if (second) {
          if (first?.groupId === second.groupId) return
          throw Error('该账号已有其他身份分组，请先在控制台核对。')
        }
        if (first && !(await tx.get('identity_group', { id: first.groupId })).length)
          throw Error('原身份分组已变更。')
        const groupId = first?.groupId ?? (await tx.create('identity_group', {
          name: '私聊关联 · ' + randomUUID().slice(0, 8),
        })).id
        if (!first) await tx.create('linked_account', { ...source, groupId })
        await tx.create('linked_account', { ...target, groupId })
      })
    },
    async groups() {
      const groups = await db.get('identity_group', {}, { sort: { name: 'asc' } })
      const accounts = await db.get('linked_account', {}, { sort: { platform: 'asc', id: 'asc' } })
      const members = new Map<number, { platform: string; id: string }[]>()
      for (const { groupId, platform, id } of accounts) {
        const group = members.get(groupId) ?? []
        group.push({ platform, id })
        members.set(groupId, group)
      }
      return groups.map((group) => ({ ...group, accounts: members.get(group.id) ?? [] }))
    },
    async changeGroup(action: string, groupId: number, name: string, platform: string, id: string) {
      await db.withTransaction(async (tx) => {
        if (action === 'create' || action === 'rename') {
          if (typeof name !== 'string' || !name.trim() || name.length > 128)
            throw Error('请输入 1 至 128 字的身份名称')
          if (action === 'create') await tx.create('identity_group', { name: name.trim() })
          else await tx.set('identity_group', { id: groupId }, { name: name.trim() })
        } else if (action === 'link') {
          if (!(await tx.get('identity_group', { id: groupId })).length)
            throw Error('请选择已存在的身份分组')
          if (!(await tx.get('user' as never, { platform, id } as never, { limit: 1 })).length)
            throw Error('请选择已登记的用户账号')
          await tx.upsert('linked_account', [{ platform, id, groupId }])
        } else if (action === 'unlink') {
          await tx.remove('linked_account', { platform, id, groupId })
        } else if (action === 'delete') {
          await tx.remove('linked_account', { groupId })
          await tx.remove('identity_group', { id: groupId })
        } else throw Error('未知的身份分组操作')
      })
    },
    async linked(platform: string, id: string, destination: string) {
      const [source] = await db.get('linked_account', { platform, id })
      return source
        ? db.get(
            'linked_account',
            { groupId: source.groupId, platform: destination },
            {
              fields: ['platform', 'id'],
              sort: { id: 'asc' },
            },
          )
        : []
    },
  }
}
