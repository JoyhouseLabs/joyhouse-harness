import { readFile } from 'node:fs/promises'
import { randomUUID, createHash } from 'node:crypto'
import assert from 'node:assert/strict'

const config = JSON.parse(await readFile(process.argv[2], 'utf8'))
assert.match(config.vault, /^smoke-[a-zA-Z0-9_-]+$/, 'Use a dedicated smoke- test vault, never real personal data')
const base = new URL(config.endpoint)
assert.ok(base.protocol === 'https:' || (base.protocol === 'http:' && ['127.0.0.1','localhost','[::1]'].includes(base.hostname)))
assert.ok(!base.username && !base.password && !base.search && !base.hash)
const prefix = config.endpoint.replace(/\/$/, '') + `/v1/vaults/${config.vault}/`
async function request(action, data) {
  const response = await fetch(prefix + action, { redirect: 'error', signal: AbortSignal.timeout(20000), method: data ? 'POST' : 'GET', headers: { Authorization: `Bearer ${config.token}`, 'Content-Type': 'application/json' }, body: data && JSON.stringify(data) })
  assert.equal(response.status, 200, `HTTP ${response.status}`)
  return response.json()
}
const path = `probe-${randomUUID()}.md`, data = Buffer.from('# Joyhouse sync probe\n')
let version
try {
  version = await request('commit', { path, baseRev: 0, dataBase64: data.toString('base64') })
  const fetched = await request(`version?path=${encodeURIComponent(path)}&rev=${version.rev}`)
  assert.equal(fetched.hash, createHash('sha256').update(data).digest('hex'))
  assert.equal(fetched.dataBase64, data.toString('base64'))
  assert.ok((await request('manifest')).some(entry => entry.path === path))
  assert.ok((await request(`history?path=${encodeURIComponent(path)}`)).length > 0)
  console.log('HTTPS/HTTP sync probe passed: upload, download, hash, manifest, history.')
} finally {
  if (version) await request('commit', { path, baseRev: version.rev, dataBase64: null })
}
