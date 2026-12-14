import { messageLogOf } from '../../../src/core/store/messages.ts'
import { isHostOwner } from '../../../src/core/runtime/host-owner.ts'
import { personaDataRoots, safeId } from '../../../src/persona/personas.ts'
import { drainUsage } from '../../../src/core/llm/usage/usage.ts'
import { openDatabase } from './transfer.ts'
import { dataDir } from '../../../src/core/store/index.ts'
import type { IdentityDirectory } from '../../../src/core/store/identity.ts'
import type { BotProfiles } from '../../../src/core/store/bot-profiles.ts'
import type { PluginContext } from '../../../src/types/plugin/ctx.ts'
import type { DatabaseBackend } from './engine.ts'
import { openIdentityGroups } from './store.ts'
import { roomOf } from '../../../src/core/bot/room.ts'
import { isOwnerRoom } from '../../../src/core/config/owners.ts'

export const name = '数据库'
export const botScoped = false
export const usage = '选择数据表并使用筛选条件查找记录。编辑前可先确认平台、账号及记录所属的插件。'
export const description = '查看、筛选和编辑平台身份与插件数据。'
export const inject = ['identity-directory', 'database-backend']
export const kind = 'service'

export async function apply(ctx: PluginContext) {
  const directory = ctx.require<IdentityDirectory>('identity-directory')
  const { service, migrate, close } = await openDatabase(
    ctx.require<DatabaseBackend>('database-backend'),
    dataDir('identity.sqlite'),
    directory,
  )
  const botProfiles = ctx.services.get('bot-profiles') as BotProfiles | undefined
  const detachBotProfiles = botProfiles ? await botProfiles.attach(service) : undefined
  ctx.on('dispose', async () => {
    detachBotProfiles?.()
    await drainUsage()
    await close()
  })
  const database = await openIdentityGroups(service, dataDir('identity.sqlite'))
  await messageLogOf(service, '', dataDir('chatlog'))

  const scopes = new Set(personaDataRoots(ctx.root.config).slice(1).map(({ id }) => id))
  for (const { scope } of await service.select('chat_journal').groupBy('scope').execute()) {
    if (scope && safeId(scope) === scope) scopes.add(scope)
  }
  for (const id of scopes) {
    try {
      await messageLogOf(service, id, dataDir('persona-data', id, 'chatlog'))
    } catch (error) {
      ctx.logger.warn('无法读取旧版聊天流水', id, error)
    }
  }
  ctx.provide('database', service)
  const panel = { access: 'panel' as const }
  ctx.server.get(
    '/database/tables',
    async () => ({
      ok: true,
      tables: Object.keys(service.tables),
      groups: await database.groups(),
    }),
    panel,
  )
  function tableInfo(table: string) {
    const model = service.tables[table]
    if (!model) throw Error('数据表未注册')
    const primary = Array.isArray(model.primary) ? model.primary : [model.primary]
    const fields = Object.fromEntries(
      Object.entries(model.fields).map(([key, field]) => [key, field.deftype || field.type]),
    )
    return { primary, fields }
  }
  ctx.server.get(
    '/database/rows',
    async (req) => {
      const q = new URL(req.url, 'http://localhost').searchParams
      const table = q.get('table') || 'user'
      const offset = Math.max(0, Math.trunc(Number(q.get('offset'))) || 0)
      const info = tableInfo(table)
      const filter = q.get('q') || ''
      const fields = Object.keys(info.fields)
      const match = (value: any, text: string) =>
        String(
          value == null
            ? ''
            : typeof value === 'object'
              ? JSON.stringify(value, (_k, v) => (typeof v === 'bigint' ? String(v) : v))
              : value,
        ).includes(text)
      const filters = fields.map((k) => [k, q.get('field.' + k)]).filter(([, v]) => v)
      const sort = Object.fromEntries(info.primary.map((k) => [k, 'asc']))
      let rows: any[] = []
      if (!filter && !filters.length)
        rows = await service.get(table as never, {}, { sort, offset, limit: 31 } as never)
      else {
        let skip = offset
        for (let start = 0; rows.length < 31; start += 256) {
          const batch = await service.get(table as never, {}, {
            sort,
            offset: start,
            limit: 256,
          } as never)
          for (const row of batch) {
            if (
              (filter && !fields.some((k) => match(row[k], filter))) ||
              !filters.every(([k, v]) => match(row[k], v))
            )
              continue
            if (skip) {
              skip--
              continue
            }
            rows.push(row)
            if (rows.length === 31) break
          }
          if (batch.length < 256) break
        }
      }
      return { ok: true, ...info, rows: rows.slice(0, 30), more: rows.length > 30 }
    },
    panel,
  )
  ctx.server.post(
    '/database/edit',
    async (req) => {
      const { table, key, patch } = await ctx.server.body(req)
      if (
        table === 'bot_memory' ||
        table === 'persona_memory' ||
        table === 'chat_journal' ||
        table === 'chat_journal_day_import'
      )
        throw Error('此表由记忆或聊天服务维护')
      if (table === 'identity_subject') throw Error('请在用户或频道表修改身份')
      const info = tableInfo(table)
      if (
        !key ||
        !patch ||
        info.primary.some((k) => !Object.hasOwn(key, k)) ||
        Object.keys(patch).some((k) => info.primary.includes(k) || !Object.hasOwn(info.fields, k))
      )
        throw Error('请选择可编辑的字段')
      if (table === 'user' && Object.hasOwn(patch, 'auth')) {
        if (Object.keys(patch).length !== 1 || !isHostOwner(ctx.harness, req))
          throw Error('修改账号权限需要以部署者身份登录控制台')
        await directory.grantFromConsole(
          { platform: key.platform, botId: key.botId, kind: 'user', id: key.id },
          patch.auth,
        )
        return { ok: true }
      }
      await service.set(table as never, key, patch)
      return { ok: true }
    },
    panel,
  )
  ctx.server.post(
    '/database/groups',
    async (req) => {
      const { action, groupId, name, platform, id } = await ctx.server.body(req)
      await database.changeGroup(action, groupId, name, platform, id)
      return { ok: true }
    },
    panel,
  )
  ctx.tool(
    ({ chat, actors }) => {
      const room = roomOf(chat.chatId)
      if (!room) return []
      function sender() {
        if (room.kind === 'private') return room.id
        const ids = typeof actors === 'function' ? actors() : []
        return ids.length === 1 ? String(ids[0]) : ''
      }
      const tools = sender() ? [
        ctx.defineTool({
          name: 'set_my_nickname',
          description: '在对方明确说出希望使用的称呼时，记录当前发言用户的昵称。',
          properties: { nickname: { type: 'string', description: '对方指定的称呼' } },
          required: ['nickname'],
          execute: async ({ nickname }) => {
            const id = sender()
            return {
              ok: Boolean(
                id &&
                  (await directory.setNickname(
                    { platform: room.platform, botId: room.botId, kind: 'user', id },
                    nickname,
                  )),
              ),
            }
          },
        }),
      ] : []
      if (isOwnerRoom(ctx.root.config, chat.chatId))
        tools.push(
          ctx.defineTool({
            name: 'resolve_linked_account',
            description:
              '在主人私聊中查找主人自己已关联的其他平台账号。返回多个账号时先确认要使用哪个。',
            properties: { platform: { type: 'string' } },
            required: ['platform'],
            execute: async ({ platform }) => {
              const accounts = isOwnerRoom(ctx.root.config, chat.chatId)
                ? await database.linked(room.platform, room.id, platform)
                : []
              return {
                ok: true,
                accounts,
                message:
                  accounts.map((a) => a.platform + ' · ' + a.id).join('、') ||
                  '尚未关联此平台的账号',
              }
            },
          }),
        )
      return tools
    },
    ['set_my_nickname', 'resolve_linked_account'],
  )
  return {
    migrate,
    async testService() {
      await service.get('user' as never, {}, { limit: 1 })
      return { ok: true, message: '身份表查询成功' }
    },
  }
}
