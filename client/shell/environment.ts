export interface Machine {
  version: string
  harnessVersion?: string
  runtime: {
    node: string
    electron?: string
    chrome?: string
    v8?: string
    modules?: string
    napi?: string
    uv?: string
    openssl?: string
    icu?: string
  }
  system: string
  arch: string
  cpuModel: string
  logicalCpus: number
  cpu: number | null
  memory: number
  total: number
  uptime: number
}

const gib = (bytes: number) => (bytes / 2 ** 30).toFixed(1) + ' GiB'

export function hostUptime(seconds: number) {
  if (!Number.isFinite(seconds) || seconds < 0) return '未知'
  if (seconds < 60) return Math.floor(seconds) + ' 秒'
  const minutes = Math.floor(seconds / 60)
  const hours = Math.floor(minutes / 60)
  const days = Math.floor(hours / 24)
  return [
    days && days + ' 天',
    hours % 24 && hours % 24 + ' 小时',
    minutes % 60 && minutes % 60 + ' 分钟',
  ].filter(Boolean).join(' ')
}

export function memoryUsage(machine: Machine) {
  const { memory, total } = machine
  return total > 0
    ? `${gib(memory)} / ${gib(total)}（${Math.round((memory / total) * 100)}%）`
    : '未知'
}

export function issueEnvironment(machine: Machine) {
  const rt = machine.runtime
  const components = [
    ['V8', rt.v8],
    ['Node ABI', rt.modules],
    ['Node-API', rt.napi],
    ['libuv', rt.uv],
    ['OpenSSL', rt.openssl],
    ['ICU', rt.icu],
  ]
    .filter(([, version]) => version)
    .map(([name, version]) => name + ' ' + version)
  return [
    'AuraBot：' + machine.version,
    'DeepSeek Harness：' + (machine.harnessVersion || '未识别'),
    '操作系统：' + machine.system + ' · ' + machine.arch,
    '宿主运行时：' +
      (rt.electron ? 'Electron ' + rt.electron + ' 内置 ' : '') +
      'Node.js ' +
      rt.node,
    rt.chrome && '宿主 Chromium：' + rt.chrome,
    components.length && '运行库：' + components.join(' · '),
    'CPU：' +
      (machine.cpuModel || '未知型号') +
      (machine.logicalCpus ? ' · ' + machine.logicalCpus + ' 个逻辑处理器' : '') +
      (machine.cpu == null ? '' : ' · 占用 ' + machine.cpu + '%'),
    '系统内存：' + memoryUsage(machine),
    '宿主已运行：' + hostUptime(machine.uptime),
  ]
    .filter(Boolean)
    .map((line) => '- ' + line)
    .join('\n')
}
