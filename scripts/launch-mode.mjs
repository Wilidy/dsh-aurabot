// Source loading and hot compilation are independent of the runtime update policy.
export function launchMode([command, ...args]) {
  const checkout = command === 'dev' || command === 'demo'
  const mode = args.findLast(arg => arg.startsWith('--env='))?.slice(6) ?? 'production'
  if (!['development', 'production'].includes(mode)) throw Error('请指定 --env=development 或 --env=production')
  const development = checkout && mode === 'development'
  return { checkout, development, AURABOT_DEV: development ? '1' : '0' }
}
