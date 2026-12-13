type ModuleRow = { id: string; name?: string; running?: unknown; databaseBackend?: boolean }

const label = (row: ModuleRow) =>
  row.name && row.name !== row.id ? `「${row.name}」（${row.id}）` : `「${row.id}」`

// 导入聊天记录需要「数据库」模块和一个存储驱动（默认 SQLite）同时在运行。
// 只说「请先启动数据库插件」时，用户看到数据库模块是开着的，会不知道该开哪个。
export function databaseMissing(rows: ModuleRow[]) {
  const database = rows.find((row) => row.id === 'database')
  const backends = rows.filter((row) => row.databaseBackend)
  // 存储驱动停了时「数据库」会跟着暂停，等驱动回来自动恢复，所以只提驱动。
  let missing: ModuleRow | undefined
  if (backends.length && !backends.some((row) => row.running))
    missing = backends.find((row) => row.id === 'database-sqlite') || backends[0]
  else if (database && !database.running) missing = database
  if (!missing) return ''
  return `导入聊天记录需要先在「模块」里启用${label(missing)}，启用后再导入。`
}
