export function accountServicePreview(names: string[]) {
  const suffix = names[0]?.match(/\/\[.+\]$/)?.[0]
  if (!suffix || !names.every(name => name.endsWith(suffix) && name.length > suffix.length)) return
  try {
    const target = JSON.parse(suffix.slice(1))
    if (!Array.isArray(target) || target.length !== 2 || !target.every(value => typeof value === 'string')) return
    return names.map(name => name.slice(0, -suffix.length))
  } catch {
    return
  }
}

export function rendererGroups(row) {
  const info = row?.renderers
  if (!info) return []
  const groups: { title: string; names: string[]; usage: string }[] = []
  function add(title: string, tags: string[] | undefined, usage: string) {
    if (tags?.length) groups.push({ title, names: [...new Set(tags)].map((tag) => '<' + tag + '>'), usage })
  }
  add('XML 渲染器', info.components, '通过 ctx.component 注册')
  add('内置回复元素', info.reply, '由聊天发送流程处理')
  add('适配器标准元素', info.standard, '合并展示各会话类型支持的元素')
  add('适配器扩展元素', info.extensions, '由适配器声明')
  if (info.imageTool) groups.push({ title: '工具输出', names: [info.imageTool], usage: '返回图片，未注册生图 XML 标签' })
  return groups
}
