// Compare paths using the host's path form, even when the panel runs on a different OS.
export function sameWorkspaceFolder(first: string, second: string) {
  function canonical(value: string) {
    const path = value.trim()
    const windows = /^[a-z]:[\\/]/i.test(path) || path.startsWith('\\\\')
    const result = windows ? path.replace(/\\/g, '/').toLowerCase() : path
    return result.replace(/\/+$/, '') || (result ? '/' : '')
  }
  return canonical(first) === canonical(second)
}
