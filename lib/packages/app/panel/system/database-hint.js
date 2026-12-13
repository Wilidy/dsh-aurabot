const label = (row) => row.name && row.name !== row.id ? `「${row.name}」（${row.id}）` : `「${row.id}」`;
export function databaseMissing(rows) {
    const database = rows.find((row) => row.id === 'database');
    const backends = rows.filter((row) => row.databaseBackend);
    let missing;
    if (backends.length && !backends.some((row) => row.running))
        missing = backends.find((row) => row.id === 'database-sqlite') || backends[0];
    else if (database && !database.running)
        missing = database;
    if (!missing)
        return '';
    return `导入聊天记录需要先在「模块」里启用${label(missing)}，启用后再导入。`;
}
