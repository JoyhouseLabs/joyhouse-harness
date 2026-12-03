import { DatabaseSync } from 'node:sqlite'
import { createHash, randomBytes } from 'node:crypto'

export const hash = data => createHash('sha256').update(data).digest('hex')
export class HttpError extends Error {
  constructor(status, code) { super(code); this.status = status }
}
export function validPath(path) {
  if (typeof path !== 'string' || Buffer.byteLength(path) > 1024 || path.includes('\\') || /[:<>"|?*\x00-\x1f\x7f]/.test(path)) return false
  const parts = path.split('/')
  return parts.length <= 16 && parts.every(s => s && !s.startsWith('.') && !/[. ]$/.test(s) && !/^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(s) && Buffer.byteLength(s) <= 255)
    && /\.(md|png|jpe?g|gif|webp|avif)$/i.test(path)
}
export function identifier(value) { return typeof value === 'string' && /^[a-zA-Z0-9_-]{1,80}$/.test(value) }

export class Store {
  constructor(path, { quota = 1024 ** 3 } = {}) {
    this.quota = quota
    this.db = new DatabaseSync(path)
    this.db.exec(`PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON; PRAGMA busy_timeout=5000;
      CREATE TABLE IF NOT EXISTS vaults (id TEXT PRIMARY KEY, account TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS devices (hash TEXT PRIMARY KEY, vault TEXT NOT NULL REFERENCES vaults(id), label TEXT NOT NULL, revoked INTEGER NOT NULL DEFAULT 0);
      CREATE TABLE IF NOT EXISTS versions (rev INTEGER PRIMARY KEY AUTOINCREMENT, vault TEXT NOT NULL REFERENCES vaults(id), path TEXT NOT NULL, hash TEXT, data BLOB, device TEXT NOT NULL, time INTEGER NOT NULL);
      CREATE INDEX IF NOT EXISTS history ON versions(vault,path,rev);
      CREATE TABLE IF NOT EXISTS heads (vault TEXT NOT NULL, path TEXT NOT NULL, rev INTEGER NOT NULL REFERENCES versions(rev), PRIMARY KEY(vault,path));`)
  }
  provision(account, vault, label) {
    if (!identifier(account) || !identifier(vault) || typeof label !== 'string' || !label || label.length > 100) throw new Error('INVALID_PROVISIONING')
    this.db.exec('BEGIN IMMEDIATE')
    try {
      const existing = this.db.prepare('SELECT account FROM vaults WHERE id=?').get(vault)
      if (existing && existing.account !== account) throw new Error('VAULT_ACCOUNT_MISMATCH')
      this.db.prepare('INSERT OR IGNORE INTO vaults VALUES (?,?)').run(vault, account)
      const token = randomBytes(32).toString('hex')
      this.db.prepare('INSERT INTO devices(hash,vault,label) VALUES (?,?,?)').run(hash(token), vault, label)
      this.db.exec('COMMIT')
      return token
    } catch (error) { this.db.exec('ROLLBACK'); throw error }
  }
  revoke(token) { this.db.prepare('UPDATE devices SET revoked=1 WHERE hash=?').run(hash(token)) }
  authorize(token, vault) {
    const device = typeof token === 'string' && this.db.prepare('SELECT hash,label FROM devices WHERE hash=? AND vault=? AND revoked=0').get(hash(token), vault)
    if (!device) throw new HttpError(401, 'SYNC_UNAUTHORIZED')
    return device
  }
  manifest(vault) {
    return this.db.prepare('SELECT v.path,v.rev,v.hash FROM heads h JOIN versions v ON v.rev=h.rev WHERE h.vault=? ORDER BY v.path').all(vault)
  }
  version(vault, path, rev) {
    if (!validPath(path) || !Number.isSafeInteger(rev) || rev <= 0) throw new HttpError(400, 'SYNC_INVALID_VERSION')
    const row = this.db.prepare('SELECT path,rev,hash,data,time FROM versions WHERE vault=? AND path=? AND rev=?').get(vault, path, rev)
    if (!row) throw new HttpError(404, 'SYNC_VERSION_NOT_FOUND')
    return { path: row.path, rev: row.rev, hash: row.hash, time: row.time, dataBase64: row.data === null ? null : Buffer.from(row.data).toString('base64') }
  }
  history(vault, path, before = Number.MAX_SAFE_INTEGER) {
    if (!Number.isSafeInteger(before) || before <= 0) throw new HttpError(400, 'SYNC_INVALID_CURSOR')
    if (path && !validPath(path)) throw new HttpError(400, 'SYNC_INVALID_PATH')
    return this.db.prepare(`SELECT v.path,v.rev,v.hash,v.time,d.label AS device FROM versions v JOIN devices d ON d.hash=v.device WHERE v.vault=? AND v.rev<? ${path ? 'AND v.path=?' : ''} ORDER BY v.rev DESC LIMIT 100`).all(...(path ? [vault, before, path] : [vault, before]))
  }
  commit(vault, device, input) {
    const { path, baseRev, dataBase64 } = input ?? {}
    if (!validPath(path) || !Number.isSafeInteger(baseRev) || baseRev < 0 || !(dataBase64 === null || typeof dataBase64 === 'string')) throw new HttpError(400, 'SYNC_INVALID_COMMIT')
    const data = dataBase64 === null ? null : Buffer.from(dataBase64, 'base64')
    if (data && (data.toString('base64') !== dataBase64 || data.length > (/\.md$/i.test(path) ? 2 : 10) * 1024 ** 2)) throw new HttpError(413, 'SYNC_FILE_TOO_LARGE_OR_INVALID')
    if (data && /\.md$/i.test(path)) {
      try { new TextDecoder('utf-8', { fatal: true }).decode(data) } catch { throw new HttpError(400, 'SYNC_INVALID_UTF8') }
    }
    const digest = data === null ? null : hash(data)
    this.db.exec('BEGIN IMMEDIATE')
    try {
      const current = this.db.prepare('SELECT v.rev,v.hash FROM heads h JOIN versions v ON v.rev=h.rev WHERE h.vault=? AND h.path=?').get(vault, path)
      // A lost acknowledgement must not duplicate a version on retry.
      if (current && current.hash === digest) { this.db.exec('COMMIT'); return { path, ...current } }
      if ((current?.rev ?? 0) !== baseRev) throw new HttpError(409, 'SYNC_CONFLICT')
      const used = this.db.prepare('SELECT coalesce(sum(length(data)),0) AS size FROM versions WHERE vault=?').get(vault).size
      if (used + (data?.length ?? 0) > this.quota) throw new HttpError(413, 'SYNC_QUOTA_EXCEEDED')
      const paths = this.db.prepare('SELECT path FROM heads WHERE vault=?').all(vault)
      if (paths.some(row => row.path !== path && (row.path.toLowerCase() === path.toLowerCase() || row.path.toLowerCase().startsWith(path.toLowerCase() + '/') || path.toLowerCase().startsWith(row.path.toLowerCase() + '/')))) throw new HttpError(409, 'SYNC_PATH_COLLISION')
      if (!current && this.db.prepare('SELECT count(*) AS count FROM heads WHERE vault=?').get(vault).count >= 10000) throw new HttpError(413, 'SYNC_TOO_MANY_FILES')
      const result = this.db.prepare('INSERT INTO versions(vault,path,hash,data,device,time) VALUES (?,?,?,?,?,?)').run(vault, path, digest, data, device.hash, Date.now())
      const rev = Number(result.lastInsertRowid)
      this.db.prepare('INSERT INTO heads VALUES (?,?,?) ON CONFLICT(vault,path) DO UPDATE SET rev=excluded.rev').run(vault, path, rev)
      this.db.exec('COMMIT')
      return { path, rev, hash: digest }
    } catch (error) { this.db.exec('ROLLBACK'); throw error }
  }
  close() { this.db.close() }
}
