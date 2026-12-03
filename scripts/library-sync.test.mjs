import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Store, hash, validPath } from '../services/library-sync/store.mjs'
import { Readable } from 'node:stream'
import { createSyncHandler } from '../services/library-sync/server.mjs'

test('sync service: two devices, CAS conflicts, history, tombstones, isolation, revocation, restart', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'joyhouse-sync-'))
  let store = new Store(join(dir, 'db.sqlite'))
  let handler = createSyncHandler(store)
  t.after(() => { store.close(); rmSync(dir, { recursive: true, force: true }) })
  const a = store.provision('alice', 'library', 'Laptop'), b = store.provision('alice', 'library', 'Desktop')
  const other = store.provision('bob', 'private', 'Other')
  async function request(action, token, data) {
    const req = Readable.from(data ? [Buffer.from(JSON.stringify(data))] : [])
    req.url = '/v1/vaults/library/' + action
    req.method = data ? 'POST' : 'GET'
    req.headers = { authorization: `Bearer ${token}`, 'content-type': 'application/json' }
    req.socket = { remoteAddress: '127.0.0.1' }
    let status, value
    await handler(req, { writeHead(code) { status = code }, end(body) { value = JSON.parse(body) } })
    return { status, value }
  }
  const content = text => Buffer.from(text).toString('base64')
  const first = await request('commit', a, { path: 'notes/day.md', baseRev: 0, dataBase64: content('# 日志\n\n![[attachments/a.png]]') })
  assert.equal(first.status, 200)
  const rev = first.value.rev
  assert.equal((await request('manifest', b)).value[0].rev, rev)
  assert.equal((await request('manifest', other)).status, 401)
  assert.equal((await request('manifest', '')).status, 401)
  const second = await request('commit', b, { path: 'notes/day.md', baseRev: rev, dataBase64: content('B edits') })
  assert.equal(second.status, 200)
  assert.equal((await request('commit', a, { path: 'notes/day.md', baseRev: rev, dataBase64: content('A offline') })).status, 409)
  const retry = await request('commit', b, { path: 'notes/day.md', baseRev: rev, dataBase64: content('B edits') })
  assert.equal(retry.value.rev, second.value.rev)
  const version = await request(`version?path=notes/day.md&rev=${rev}`, b)
  assert.equal(Buffer.from(version.value.dataBase64, 'base64').toString(), '# 日志\n\n![[attachments/a.png]]')
  const image = Buffer.from([137,80,78,71,13,10,26,10])
  const asset = await request('commit', a, { path: 'attachments/a.png', baseRev: 0, dataBase64: image.toString('base64') })
  assert.equal(asset.value.hash, hash(image))
  assert.equal((await request('commit', a, { path: '../secret.md', baseRev: 0, dataBase64: content('no') })).status, 400)
  assert.equal((await request('commit', a, { path: '.trash/a.md', baseRev: 0, dataBase64: null })).status, 400)
  const removed = await request('commit', a, { path: 'notes/day.md', baseRev: second.value.rev, dataBase64: null })
  assert.equal(removed.value.hash, null)
  assert.equal((await request('history?path=notes/day.md', b)).value.length, 3)
  assert.equal((await request(`history?path=notes/day.md&before=${removed.value.rev}`, b)).value[0].rev, second.value.rev)
  assert.equal((await request(`version?path=notes/day.md&rev=${rev}`, other)).status, 401)
  store.revoke(a)
  assert.equal((await request('manifest', a)).status, 401)
  store.close()
  store = new Store(join(dir, 'db.sqlite')); handler = createSyncHandler(store)
  assert.equal((await request('history?path=notes/day.md', b)).value.length, 3)
  assert.equal((await request('manifest', a)).status, 401)
})

test('sync quota counts historical versions and rejects malformed content without changes', () => {
  const store = new Store(':memory:', { quota: 5 })
  try {
    const token = store.provision('a', 'v', 'dev'), device = store.authorize(token, 'v')
    store.commit('v', device, { path: 'a.md', baseRev: 0, dataBase64: Buffer.from('12345').toString('base64') })
    assert.throws(() => store.commit('v', device, { path: 'b.md', baseRev: 0, dataBase64: 'YQ==' }), /QUOTA/)
    assert.throws(() => store.commit('v', device, { path: 'b.md', baseRev: 0, dataBase64: 'garbage' }), /INVALID/)
    assert.equal(store.manifest('v').length, 1)
    assert.throws(() => store.provision('b','v','device'), /ACCOUNT_MISMATCH/)
  } finally { store.close() }
  for (const path of ['/a.md', 'a/../b.md', '.hidden/a.md', 'a\\b.md','a.svg', 'a\0.md']) assert.equal(validPath(path), false)
})
