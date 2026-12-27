import { splitReplies } from '../../tabs/system/adapter-reply-draft.ts'

interface PluginInfo {
  id: string
  name?: string
  settings?: { key: string; label?: string; type?: string }[]
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value)
}

export function describeChanges(
  base: unknown,
  draft: unknown,
  plugins: PluginInfo[],
  pageName: (id: string) => string | undefined,
) {
  const changes = new Set<string>()
  function visit(before: unknown, after: unknown, path: string[]) {
    if (changes.size >= 12 || JSON.stringify(before) === JSON.stringify(after)) return
    const [namespace, id, ...fieldPath] = path
    if (namespace === 'adapterChat' && id) {
      const name = pageName(id) || pageName(id.split('@')[0]) || id
      const sections = (entry: unknown) => {
        const value = isRecord(entry) ? entry : {}
        const { group, triggers, calls, messages } = splitReplies(value)
        return {
          对话设置: [value.model, value.personaId, value.timeContext],
          回复触发: [triggers, calls],
          群聊接话: group,
          消息处理: [messages, value.waitMode],
        }
      }
      const previous = sections(before)
      const next = sections(after)
      for (const key of Object.keys(next))
        if (JSON.stringify(previous[key]) !== JSON.stringify(next[key]))
          changes.add(name + ' › ' + key + ' · 已更改')
      return
    }
    const scoped = namespace === 'ext' || namespace === 'modules'
    const plugin = plugins.find((p) => p.id === (scoped ? id : namespace))
    const fields = scoped ? fieldPath : path.slice(1)
    const field = plugin?.settings?.find((f) => f.key === fields.join('.'))
    const privateField = field?.type === 'password' || field?.type === 'secret'
    const left = isRecord(before) ? before : {}
    const right = isRecord(after) ? after : {}
    const branch =
      (isRecord(before) && isRecord(after)) ||
      (scoped &&
        path.length <= 2 &&
        ((before == null && isRecord(after)) || (after == null && isRecord(before))))

    const hasChildren =
      !scoped ||
      fields.length === 0 ||
      plugin?.settings?.some((f) => f.key.startsWith(fields.join('.') + '.'))
    if (branch && !field && hasChildren) {
      const keys = new Set([...Object.keys(left), ...Object.keys(right)])
      if (keys.size) {
        for (const key of keys) visit(left[key], right[key], [...path, key])
        return
      }
    }
    let label = path.join(' › ')
    if (scoped || plugin) {
      const pluginId = scoped ? id : namespace
      const name = (pluginId && pageName(pluginId)) || plugin?.name || '插件配置'
      const setting =
        namespace === 'modules' && fields[0] === 'enabled'
          ? '插件总开关'
          : field?.label || (fields[0] === 'instances' ? '实例配置' : '')
      label = setting ? name + ' › ' + setting : name
    }
    const showValues =
      !privateField && [before, after].every((v) => typeof v === 'boolean' || typeof v === 'number')
    const display = (v: unknown) => (typeof v === 'boolean' ? (v ? '开启' : '关闭') : String(v))
    changes.add(
      label + (showValues ? '：' + display(before) + ' → ' + display(after) : ' · 已更改'),
    )
  }
  visit(base, draft, [])
  return [...changes].join('\n')
}
