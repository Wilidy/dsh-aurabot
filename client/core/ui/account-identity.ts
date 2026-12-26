const platformLabels: Record<string, string> = {
  sandbox: '聊天沙盒',
  qq: 'QQ',
  telegram: 'Telegram',
  discord: 'Discord',
  satori: 'Satori',
  yunhu: '云湖',
  iirose: '蔷薇花园',
  bilibili: '哔哩哔哩',
}

export function platformLabel(id: string) {
  return platformLabels[id] || id
}

export type BotIdentity = { nickname?: string; selfId?: string; appId?: string }

export function accountNumber(row: BotIdentity | undefined) {
  return row?.appId || row?.selfId || ''
}

function readableAccount(row) {
  if (row.nickname?.trim()) return row.nickname.trim()
  if (accountNumber(row)) return String(accountNumber(row))
  const id = String(row.instanceId || row.instance || row.id || '')
  const suffix = id.split('@')[1]
  if (suffix && !/^(?:bot-)?[0-9a-f-]{8,36}$/i.test(suffix)) return suffix
  return id.startsWith('adapter-') ? '未连接' : id || platformLabel(row.platform)
}

export function accountName(row, rows, config?: any) {
  const name = readableAccount(row)
  const same = rows.filter((other) => other.platform === row.platform && readableAccount(other) === name)
  if (same.length < 2) return name
  const number = accountNumber(row)
  if (number && number !== name && same.filter((item) => accountNumber(item) === number).length === 1)
    return name + '（' + number + '）'
  const [moduleId, instance] = String(row.instanceId || row.instance || '').split('@')
  if (!instance && same.some((other) => other.instanceId?.startsWith(moduleId + '@'))) return name
  const configured = config?.ext?.[moduleId]?.instances
  const index = instance && Array.isArray(configured)
    ? configured.findIndex((item) => item.id === instance)
    : -1
  const order = index >= 0 ? index : same.findIndex((item) => item === row || (item.id && item.id === row.id))
  return order < 0 ? name : name + '（实例 ' + (order + 1) + '）'
}
