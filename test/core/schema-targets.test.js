import test from 'node:test'
import assert from 'node:assert/strict'
import { Schema, validateSchema, schemaToField, schemaToJSONSchema } from '../../src/core/config/shape/schema.ts'
import { compileCondition } from '../../src/core/config/shape/condition.ts'
import { DynamicSchemas } from '../../src/core/module/context/dynamic-schema.ts'
import { targetOptions } from '../../packages/app/panel/system/targets.ts'

const bot = { adapterId: '01234567-1111-4444-8000-000000000000', platform: 'qq', selfId: '90071992547409931' }
const channel = { ...bot, type: 'group', channelId: '091234567890123456789' }

test('机器人和频道 Schema 可用于表单、数组和表格，并校验所有标识', () => {
  const schema = Schema.object({
    sender: Schema.bot().required(),
    receivers: Schema.array(Schema.channel()),
    rules: Schema.array(Schema.object({ target: Schema.channel().required() })).role('table'),
  })
  const config = { sender: bot, receivers: [channel], rules: [{ target: channel }] }
  const [result] = Schema.resolve(structuredClone(config), schema, {}, true)
  assert.deepEqual(result, config)
  assert.deepEqual(validateSchema(schema, config).value, config)
  const [sender, receivers, rules] = schemaToField(schema, '').fields
  assert.equal(sender.dynamic.source, 'aurabot.bot')
  assert.equal(receivers.item.dynamic.source, 'aurabot.channel')
  assert.equal(rules.item.fields[0].dynamic.source, 'aurabot.channel')
  assert.equal(schemaToJSONSchema(schema).properties.sender.additionalProperties, false)
  const known = new Set([bot.adapterId])
  for (const patch of [{ adapterId: 'adapter1' }, { type: 'text' }, { pending: true }, { label: 'name' },
    { selfId: 1 }, { channelId: '' }, { guildId: ' x' }, { platform: null }]) {
    const bad = { ...channel, ...patch }
    assert.equal(validateSchema(Schema.channel(), bad).ok, false)
    assert.throws(() => Schema.resolve(bad, Schema.channel(), {}, true))
    assert.throws(() => compileCondition({ field: 'channel', op: 'eq', value: bad }, known))
  }
  const api = new DynamicSchemas().forPlugin({}, () => {})
  assert.equal(api.bot().type, 'bot')
  assert.throws(() => api.set('aurabot.bot', schema), /保留/)
  assert.throws(() => api.set('aurabot.channel', schema), /保留/)
})

function fixtures() {
  const one = {
    ...bot, user: { nick: '小猫' }, id: 'first', protocol: 'onebot', status: 'online',
    async getGuildList() { return [{ id: channel.channelId, name: '开发群' }, { id: '2', name: '开发群' }] },
    async getFriendList() { return [{ id: '2', nick: '小兔' }] },
  }
  const two = { ...one, platform: 'sandbox', adapterId: '12345678-1111-4444-8000-000000000000',
    id: 'second', protocol: 'satori',
    async getGuildList() { return [{ id: 'g', name: '沙盒' }] },
    async getChannelList() { return [{ id: '2', name: '沙盒频道', type: 'text' }] },
  }
  const all = [one, two, { ...one, id: 'third', status: 'offline' }]
  const lists = {
    bots: { list: () => all },
    adapterUuid: (platform, id) => all.find(row => row.id === id && row.platform === platform)?.adapterId,
    conversations: (_, id) => id === 'first' ? [{ kind: 'group', id: '3' }] : [],
  }
  return { lists, one, two }
}

test('在线机器人和频道选项隔离同名、同号跨平台、群聊与私聊，列表无名称回退原 ID', async () => {
  const { lists } = fixtures()
  const { options } = await targetOptions(lists, 'aurabot.bot', {})
  assert.equal(options.length, 2)
  assert.notEqual(options[0].label, options[1].label)
  assert.deepEqual(options[0].value, bot)
  const first = (await targetOptions(lists, 'aurabot.channel', { bot })).options
  assert.equal(first.length, 4)
  assert.deepEqual(first.find(row => row.value.channelId === channel.channelId).value, channel)
  assert.equal(new Set(first.map(row => row.label)).size, 4)
  assert.equal(first.find(row => row.value.channelId === '3').label, '3')
  const other = options[1].value
  const second = (await targetOptions(lists, 'aurabot.channel', { bot: other })).options
  assert.equal(second.length, 2)
  assert.deepEqual(second.find(row => row.label === '沙盒频道').value,
    { ...other, type: 'group', channelId: '2', guildId: 'g' })
  assert.equal((await targetOptions(lists, 'aurabot.channel', { bot: { ...other, platform: 'qq' } })).ok, false)
})

test('换号、断线和权限错误均不覆盖原选择，不返回上个登录的列表', async () => {
  const { lists, one } = fixtures()
  const ask = () => targetOptions(lists, 'aurabot.channel', { bot })
  one.getFriendList = async () => { throw Error('private token') }
  const limited = await ask()
  assert.match(limited.message, /权限/)
  assert.doesNotMatch(JSON.stringify(limited), /private token/)
  one.getGuildList = async () => { one.selfId = 'new'; return [{ id: '99' }] }
  assert.equal((await ask()).ok, false)
  one.selfId = bot.selfId
  one.status = 'offline'
  assert.equal((await ask()).ok, false)
})

test('批量选会话先查本机目录，重名保留原始名称和别名，手动刷新再访问平台', async () => {
  const { lists, one } = fixtures()
  let requests = 0
  one.getGuildList = async () => { requests++; return [] }
  lists.conversations = () => [
    { kind: 'channel', id: '0009', name: '同名', aliases: ['读书会'] },
    { kind: 'channel', id: '教室:A', name: '同名' },
  ]
  const cached = await targetOptions(lists, 'aurabot.channel', { bot, cached: true })
  assert.equal(requests, 0)
  assert.deepEqual(cached.options.map(o => o.value.channelId), ['0009', '教室:A'])
  assert.deepEqual(cached.options[0].aliases, ['读书会'])
  assert.notEqual(cached.options[0].label, cached.options[1].label)
  assert.equal(cached.options[1].name, '同名')
  await targetOptions(lists, 'aurabot.channel', { bot })
  assert.equal(requests, 1)
})
