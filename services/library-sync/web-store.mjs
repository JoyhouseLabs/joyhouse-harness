import { randomBytes } from 'node:crypto'
import { hash, HttpError, identifier, validPath } from './store.mjs'

export const SESSION_AGE = 12 * 60 * 60 * 1000

export class WebStore {
  constructor(store) {
    this.store = store
    this.db = store.db
    this.db.exec(`CREATE TABLE IF NOT EXISTS web_sessions (
      hash TEXT PRIMARY KEY, device TEXT NOT NULL REFERENCES devices(hash),
      csrf TEXT NOT NULL, expires INTEGER NOT NULL, created INTEGER NOT NULL
    ); CREATE INDEX IF NOT EXISTS web_sessions_device ON web_sessions(device);`)
  }
  login(vault, token, now = Date.now()) {
    if (!identifier(vault) || typeof token !== 'string' || !/^[a-f0-9]{64}$/i.test(token)) throw new HttpError(401, 'WEB_UNAUTHORIZED')
    const device = this.store.authorize(token, vault)
    const session = randomBytes(32).toString('hex'), csrf = randomBytes(32).toString('hex')
    this.db.prepare('DELETE FROM web_sessions WHERE expires<=?').run(now)
    this.db.prepare('DELETE FROM web_sessions WHERE hash IN (SELECT hash FROM web_sessions WHERE device=? ORDER BY created DESC LIMIT -1 OFFSET 9)').run(device.hash)
    this.db.prepare('INSERT INTO web_sessions VALUES (?,?,?,?,?)').run(hash(session), device.hash, csrf, now + SESSION_AGE, now)
    return { session, ...this.authorize(session, now) }
  }
  authorize(session, now = Date.now()) {
    if (typeof session !== 'string' || !/^[a-f0-9]{64}$/.test(session)) throw new HttpError(401, 'WEB_UNAUTHORIZED')
    const row = this.db.prepare(`SELECT s.hash AS sessionHash,s.csrf,s.expires,d.hash,d.label,d.vault,v.account
      FROM web_sessions s JOIN devices d ON s.device=d.hash JOIN vaults v ON v.id=d.vault
      WHERE s.hash=? AND s.expires>? AND d.revoked=0`).get(hash(session), now)
    if (!row) throw new HttpError(401, 'WEB_UNAUTHORIZED')
    return row
  }
  logout(session) { this.db.prepare('DELETE FROM web_sessions WHERE hash=?').run(hash(session)) }
  list(vault, { q = '', kind = 'all', offset = 0 } = {}) {
    if (typeof q !== 'string' || q.length > 200 || !['all','notes','images','logs','deleted'].includes(kind) || !Number.isSafeInteger(offset) || offset < 0 || offset > 10000) throw new HttpError(400, 'WEB_INVALID_QUERY')
    const conditions = ['h.vault=?'], values = [vault]
    conditions.push(kind === 'deleted' ? 'v.hash IS NULL' : 'v.hash IS NOT NULL')
    if (kind === 'notes') conditions.push("lower(v.path) LIKE '%.md'")
    if (kind === 'images') conditions.push("lower(v.path) NOT LIKE '%.md'")
    if (kind === 'logs') conditions.push("lower(v.path) LIKE '%work-log-%.md'")
    if (q) {
      conditions.push("(instr(lower(v.path),lower(?))>0 OR (lower(v.path) LIKE '%.md' AND instr(lower(CAST(v.data AS TEXT)),lower(?))>0))")
      values.push(q, q)
    }
    const from = `FROM heads h JOIN versions v ON h.rev=v.rev WHERE ${conditions.join(' AND ')}`
    const total = this.db.prepare(`SELECT count(*) AS count ${from}`).get(...values).count
    const rows = this.db.prepare(`SELECT v.path,v.rev,v.hash,v.time,coalesce(length(v.data),0) AS size,
      CASE WHEN lower(v.path) LIKE '%.md' THEN substr(CAST(v.data AS TEXT),1,400) ELSE '' END AS intro,
      CASE WHEN lower(v.path) LIKE '%.md' THEN substr(CAST(v.data AS TEXT),max(1,instr(lower(CAST(v.data AS TEXT)),lower(?))-40),160) ELSE '' END AS snippet
      ${from} ORDER BY v.time DESC,v.rev DESC LIMIT 50 OFFSET ?`).all(q, ...values, offset)
    const items = rows.map(({ intro, ...entry }) => ({ ...entry, title: /^#\s+(.+)$/m.exec(intro)?.[1]?.trim() || entry.path.split('/').at(-1).replace(/\.md$/i,''), kind: /\.md$/i.test(entry.path) ? 'note' : 'image' }))
    return { items, total, next: offset + rows.length < total ? offset + rows.length : null }
  }
  file(vault, path, revision) {
    if (!validPath(path)) throw new HttpError(400, 'WEB_INVALID_PATH')
    const current = this.db.prepare('SELECT rev FROM heads WHERE vault=? AND path=?').get(vault,path)
    if (revision === null && !current) throw new HttpError(404,'WEB_FILE_NOT_FOUND')
    const rev = revision === null ? current?.rev : Number(revision)
    const result = this.store.version(vault,path,rev)
    if (result.dataBase64 === null) throw new HttpError(410,'WEB_DELETED')
    return result
  }
  restore(auth, path, revision) {
    const source = this.file(auth.vault,path,revision)
    const slash = path.lastIndexOf('/'), dot = path.lastIndexOf('.')
    const stem = Array.from(path.slice(slash+1,dot)).slice(0,40).join('')
    const copy = `${path.slice(0,slash+1)}${stem}.restored-${source.rev}-${source.hash.slice(0,16)}${path.slice(dot)}`
    // Browser writes are limited to restoring an existing version to a new copy.
    return this.store.commit(auth.vault, { hash: auth.hash }, { path:copy, baseRev:0, dataBase64:source.dataBase64 })
  }
}
