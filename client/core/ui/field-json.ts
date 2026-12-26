export function jsonFieldError(type: string | undefined, value: unknown): string {
  if (value === null) return ''
  switch (type) {
    case 'password':
    case 'string':
    case 'textarea':
      return typeof value === 'string' ? '' : '请输入双引号包裹的字符串，或用 null 清空。'
    case 'number':
      return Number.isFinite(value) ? '' : '请输入数字，或用 null 清空。'
    case 'boolean':
    case 'switch':
      return typeof value === 'boolean' ? '' : '请选择 true 或 false，或用 null 清空。'
    case 'array':
    case 'tuple':
      return Array.isArray(value) ? '' : '请用方括号填写数组，或用 null 清空。'
    case 'dict':
    case 'object':
      return typeof value === 'object' && !Array.isArray(value) ? '' : '请用大括号填写对象，或用 null 清空。'
    default:
      return ''
  }
}

export function parseFieldJson(input: string, type?: string) {
  let value: unknown
  try {
    value = JSON.parse(input)
  } catch (error) {
    const location = /\(line (\d+) column (\d+)\)$/.exec(error instanceof Error ? error.message : '')
    const at = location ? '第 ' + location[1] + ' 行第 ' + location[2] + ' 列附近的 ' : ''
    return { error: at + 'JSON 格式不正确，请检查双引号、括号和逗号。' }
  }
  return { value, error: jsonFieldError(type, value) }
}
