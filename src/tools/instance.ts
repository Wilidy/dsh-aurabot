const suffix = /__i[0-9a-f]{24}$/
export function originalToolName(name: string) {
  return name.replace(suffix, '')
}
