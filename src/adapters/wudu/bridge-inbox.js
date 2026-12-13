import { createHash, randomBytes, randomUUID } from 'node:crypto'
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { requireBridge, sequence, verifyMessage } from './bridge-api.js'

const hash = s => createHash('sha256').update(s).digest('hex')
const challengePrefix = '/wudu-bind '
const schema = `
  CREATE TABLE bridge (
    id INTEGER PRIMARY KEY CHECK(id=1), scope TEXT NOT NULL,
    generation INTEGER NOT NULL, cursor TEXT NOT NULL, lease TEXT
  );
  CREATE TABLE challenge (
    id INTEGER PRIMARY KEY CHECK(id=1), scope TEXT NOT NULL,
    generation INTEGER NOT NULL, cursor TEXT NOT NULL, digest TEXT NOT NULL, expires INTEGER NOT NULL
  );
  CREATE TABLE inbox (
    key TEXT PRIMARY KEY, seq TEXT UNIQUE NOT NULL, status TEXT NOT NULL, payload TEXT
  );
  CREATE INDEX by_status ON inbox(status);
  PRAGMA user_version=1;
`

// 每个实例一份库。令牌、挑战正文和已处理消息都不落盘。校验过的新代令牌可续读同一绑定。
export function createBridgeInbox({ dataDir, binding, now = Date.now }) {
  requireBridge(typeof dataDir === 'string' && dataDir, 'DATA_DIR_REQUIRED')
  const file = join(dataDir, 'private-bridge.sqlite')
  const { generation, ...identity } = binding
  const scope = hash(JSON.stringify(identity))
  const lease = randomUUID()
  function transaction(fn) {
    mkdirSync(dataDir, { recursive: true, mode: 0o700 })
    const db = new DatabaseSync(file)
    try {
      db.exec('PRAGMA busy_timeout=2000; PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; BEGIN IMMEDIATE')
      const version = db.prepare('PRAGMA user_version').get().user_version
      requireBridge(version <= 1, 'NEWER_BRIDGE_DATABASE')
      if (!version) db.exec(schema)
      const result = fn(db)
      db.exec('COMMIT')
      return result
    } finally {
      db.close() // 未提交的事务随连接关闭回滚。
    }
  }

  function active(db) {
    const row = db.prepare('SELECT * FROM bridge WHERE scope=? AND generation=? AND lease=?').get(scope, generation, lease)
    requireBridge(row, 'BINDING_INACTIVE')
    return row
  }
  function challenge(db) {
    const row = db.prepare('SELECT * FROM challenge WHERE scope=? AND generation=?').get(scope, generation)
    requireBridge(row, 'CHALLENGE_REQUIRED')
    requireBridge(row.expires > now(), 'CHALLENGE_EXPIRED')
    return row
  }
  function prepare(cursor) {
    sequence(cursor)
    const code = challengePrefix + randomBytes(18).toString('base64url')
    const expiresAt = now() + 300000
    transaction(db => {
      requireBridge(!db.prepare('SELECT 1 FROM bridge WHERE scope=?').get(scope), 'ALREADY_BOUND')
      db.prepare('INSERT OR REPLACE INTO challenge VALUES(1,?,?,?,?,?)').run(scope, generation, cursor, hash(code), expiresAt)
    })
    return { code, expiresAt }
  }
  function anchor(cursor) {
    sequence(cursor)
    return transaction(db => {
      const existing = db.prepare('SELECT 1 FROM bridge WHERE scope=?').get(scope)
      if (!existing) {
        db.exec('DELETE FROM challenge; DELETE FROM inbox')
        db.prepare('INSERT OR REPLACE INTO bridge VALUES(1,?,?,?,NULL)').run(scope, generation, cursor)
      }
      return cursor
    })
  }
  function challengeCursor() {
    return transaction(db => challenge(db).cursor)
  }
  function confirm(after, messages) {
    return transaction(db => {
      const row = challenge(db)
      requireBridge(row.cursor === after, 'CHALLENGE_CHANGED')
      for (const m of messages) {
        requireBridge(sequence(m.conversationSeq) === sequence(after) + 1n, 'SEQUENCE_GAP')
        after = m.conversationSeq
        if (verifyMessage(m, binding) && hash(m.content) === row.digest) {
          // 锚定挑战本身，随后同页的正常对话由 start 按此游标补回。
          db.exec('DELETE FROM challenge; DELETE FROM inbox')
          db.prepare('INSERT OR REPLACE INTO bridge VALUES(1,?,?,?,NULL)').run(scope, generation, after)
          return after
        }
      }
      db.prepare('UPDATE challenge SET cursor=?').run(after)
      return null
    })
  }
  function acquire() {
    transaction(db => {
      const row = db.prepare('SELECT * FROM bridge WHERE scope=?').get(scope)
      requireBridge(row && generation >= row.generation, 'BINDING_REQUIRED')
      db.prepare('UPDATE bridge SET generation=?, lease=?').run(generation, lease)
      // 上一进程可能在宿主接收后、写回回执前退出。绝不自动重放。
      db.exec("UPDATE inbox SET status='uncertain' WHERE status='dispatching'")
    })
  }
  function release() {
    transaction(db => {
      if (db.prepare('UPDATE bridge SET lease=NULL WHERE lease=?').run(lease).changes) {
        db.exec("UPDATE inbox SET status='uncertain' WHERE status='dispatching'")
      }
    })
  }
  function revoke() {
    transaction(db => {
      db.prepare('DELETE FROM challenge WHERE scope=? AND generation<=?').run(scope, generation)
      if (db.prepare('DELETE FROM bridge WHERE scope=? AND generation<=?').run(scope, generation).changes) {
        db.exec('DELETE FROM inbox')
      }
    })
  }
  function cursor() {
    return transaction(db => active(db).cursor)
  }
  function receive(after, messages) {
    return transaction(db => {
      requireBridge(active(db).cursor === after, 'CURSOR_CHANGED')
      const insert = db.prepare('INSERT INTO inbox(key,seq,status,payload) VALUES(?,?,?,?)')
      for (const m of messages) {
        const incoming = verifyMessage(m, binding)
        requireBridge(sequence(m.conversationSeq) === sequence(after) + 1n, 'SEQUENCE_GAP')
        const key = ['wudu', binding.serverId, binding.actorId, binding.peerActorId, m.messageId].join(':')
        const filtered = !incoming || /^\/wudu-bind/i.test(m.content.trimStart())
        const { messageId, conversationSeq, channel, fromActorId, toActorId, content, ts } = m
        const payload = filtered ? null : JSON.stringify({ messageId, conversationSeq, channel, fromActorId, toActorId, content, ts })
        insert.run(key, m.conversationSeq, filtered ? 'filtered' : 'pending', payload)
        after = m.conversationSeq
      }
      db.prepare('UPDATE bridge SET cursor=?').run(after)
      return after
    })
  }
  function take() {
    return transaction(db => {
      active(db)
      const row = db.prepare("SELECT key, payload FROM inbox WHERE status='pending' ORDER BY rowid LIMIT 1").get()
      if (!row) return null
      db.prepare("UPDATE inbox SET status='dispatching' WHERE key=?").run(row.key)
      return { key: row.key, binding, message: JSON.parse(row.payload) }
    })
  }
  function settle(key, status, from = 'dispatching') {
    requireBridge(['pending', 'acknowledged', 'uncertain'].includes(status), 'INVALID_DELIVERY_STATE')
    return transaction(db => {
      active(db)
      const r = db.prepare(`UPDATE inbox SET status=?, payload=CASE WHEN ?='acknowledged' THEN NULL ELSE payload END
        WHERE key=? AND status=?`).run(status, status, key, from)
      return r.changes === 1
    })
  }
  function inspect() {
    return transaction(db => {
      const row = db.prepare('SELECT * FROM bridge WHERE scope=? AND generation<=?').get(scope, generation)
      if (!row) return { confirmed: false }
      const counts = {}
      for (const entry of db.prepare('SELECT status, COUNT(*) AS n FROM inbox GROUP BY status').all()) counts[entry.status] = entry.n
      const uncertain = db.prepare("SELECT key FROM inbox WHERE status='uncertain' ORDER BY rowid LIMIT 100").all().map(r => r.key)
      return { confirmed: true, seq: row.cursor, counts, uncertain }
    })
  }
  return { anchor, prepare, challengeCursor, confirm, acquire, release, revoke, cursor, receive, take, settle, inspect }
}
