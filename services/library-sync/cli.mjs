import { mkdirSync, writeFileSync, readFileSync, chmodSync } from 'node:fs'
import { resolve, dirname } from 'node:path'
import { Store } from './store.mjs'
import { createSyncServer } from './server.mjs'

process.umask(0o077)
const dbPath = resolve(process.env.JOYHOUSE_SYNC_DB ?? './data/library-sync.sqlite')
mkdirSync(dirname(dbPath), { recursive: true, mode: 0o700 })
const quota = Number(process.env.JOYHOUSE_SYNC_QUOTA_BYTES ?? 1024 ** 3)
if (!Number.isSafeInteger(quota) || quota < 1 || quota > 1024 ** 4) throw new Error('Invalid quota')
const store = new Store(dbPath, { quota })
chmodSync(dbPath, 0o600)
const [command, account, vault, label, output] = process.argv.slice(2)
if (command === 'provision' && output) {
  const endpoint = process.env.JOYHOUSE_SYNC_PUBLIC_URL
  const url = new URL(endpoint)
  if ((url.protocol !== 'https:' && !(url.protocol === 'http:' && ['localhost','127.0.0.1','[::1]'].includes(url.hostname))) || url.username || url.password || url.search || url.hash) throw new Error('Invalid public URL')
  const token = store.provision(account, vault, label)
  writeFileSync(output, JSON.stringify({ protocol: 1, endpoint, vault, account, token }, null, 2), { mode: 0o600, flag: 'wx' })
  store.close()
  console.log('Device connection file created. Import it in the desktop library; do not commit or share it publicly.')
} else if (command === 'revoke' && account) {
  store.revoke(JSON.parse(readFileSync(account, 'utf8')).token); store.close()
  console.log('Device credential revoked.')
} else if (command === 'backup' && account) {
  store.db.prepare('VACUUM INTO ?').run(resolve(account))
  store.close()
  console.log('Consistent SQLite backup created; it contains private notes and images.')
} else if (command === 'serve') {
  const host = process.env.JOYHOUSE_SYNC_HOST ?? '127.0.0.1'
  const port = Number(process.env.JOYHOUSE_SYNC_PORT ?? 4410)
  const server = createSyncServer(store)
  server.listen(port, host, () => console.log(`Library sync listening on ${host}:${port}`))
  for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => server.close(() => { store.close(); process.exit(0) }))
} else {
  store.close()
  console.error('Usage: node services/library-sync/cli.mjs serve | provision ACCOUNT VAULT DEVICE OUTPUT.json | revoke CONNECTION.json | backup OUTPUT.sqlite')
  process.exitCode = 1
}
