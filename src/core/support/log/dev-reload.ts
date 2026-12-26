export function reloadLine(
  action: string,
  path: string,
  { now = new Date(), failed = false }: { now?: Date; failed?: boolean } = {},
) {
  const pad = (n: number) => String(n).padStart(2, '0')
  const date = [now.getFullYear(), pad(now.getMonth() + 1), pad(now.getDate())].join('-')
  const time = [now.getHours(), now.getMinutes(), now.getSeconds()].map(pad).join(':')
  const file = path.replaceAll('\\', '/').replace(/[\x00-\x1f\x7f-\x9f]/g, '?')
  return `${date} ${time} [${failed ? 'E' : 'I'}] hmr ${action}  ${file}`
}

export function reloadLines(
  action: string,
  paths: readonly string[],
  { now = new Date(), failed = false }: { now?: Date; failed?: boolean } = {},
) {
  return paths.map((path) => reloadLine(action, path, { now, failed })).join('\n')
}

export function changedInputs(before: Map<string, string>, after: Map<string, string>) {
  const files = new Set([...before.keys(), ...after.keys()])
  return [...files].filter((file) => before.get(file) !== after.get(file))
}

export function colorReloadLine(line: string) {
  return line.replace(
    /^(\d{4}-\d\d-\d\d \d\d:\d\d:\d\d) (\[[IE]\]) hmr (.+?)  (.+)$/,
    '\x1b[90m$1\x1b[0m $2 \x1b[91mhmr\x1b[0m $3  \x1b[91m$4\x1b[0m',
  )
}

export function shouldLogReload() {
  return process.env.AURABOT_HMR_LOG === '1'
}

export function isReloadLogLine(line: string) {
  return /\s\[[IE]\]\s+hmr\s/.test(line)
}

export function shouldDisplayReloadLine(line: string) {
  return shouldLogReload() || !isReloadLogLine(line) || /\[E\]\s+hmr\s/.test(line)
}
