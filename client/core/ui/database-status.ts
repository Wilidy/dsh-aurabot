export function activeDatabaseDriver(row) {
  return row?.databaseBackend && row.running && row.services?.includes('database-backend')
}

export function databaseContribution(row, modules: any[]) {
  if (!activeDatabaseDriver(row)) return row
  const api = modules.find(item => item.id === 'database')
  const service = !!(api?.running && api.services?.includes('database'))
  const issue = row.serviceState === 'failed' ? row
    : api?.error || api?.serviceState === 'failed' ? api : undefined
  const serviceState = issue ? 'failed'
    : row.serviceState === 'testing' || api?.serviceState === 'testing' ? 'testing'
    : !service ? 'inactive'
    : api.serviceState ?? 'untested'
  const combine = key => Array.from(new Set([...(row[key] || []), ...(service ? api[key] || [] : [])]))
  return {
    ...row, serviceState, serviceError: issue?.serviceError || issue?.error,
    services: combine('services').filter(name => name !== 'database-backend'),
    tools: combine('tools'), commands: combine('commands'),
    databaseApi: service,
  }
}

export function dependencyRows(modules: any[]) {
  const driver = modules.find(activeDatabaseDriver)
  const api = modules.find(item => item.id === 'database')
  if (!driver || api?.hasUser) return modules
  return modules.filter(row => row !== api).map(row =>
    row === driver ? databaseContribution(row, modules) : row)
}
