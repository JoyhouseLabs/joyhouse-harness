import test from 'node:test'
import assert from 'node:assert/strict'
import { configureVaultConnection, requestJoyHouseVault, vaultCapabilities } from '../packages/joyhouse-dsh-knowledge/src/client/vault-bridge.ts'

test('original Harness uses owner RPC without a native bridge', async t => {
  const calls = []
  const dispose = configureVaultConnection({ call: async (_endpoint, _wireMethod, { method }) => {
    calls.push(method)
    return { ok: true, value: method === 'capabilities' ? { desktopBridge: false } : { configured: false, root: '/test/vault', noteCount: 0 } }
  } })
  t.after(dispose)
  assert.deepEqual(await vaultCapabilities(), { folderPicker: false, sync: false })
  assert.equal((await requestJoyHouseVault('status')).root, '/test/vault')
  assert.deepEqual(calls, ['capabilities', 'status'])
})

test('Desktop keeps its existing native vault and never retries a failed write in Host storage', async t => {
  const oldWindow = globalThis.window, calls = [], listeners = new Set()
  const parent = { postMessage(request) {
    queueMicrotask(() => {
      const ok = request.method !== 'write'
      const data = { source: 'joyhouse-desktop-vault', type: 'joyhouse://vault/response', id: request.id, ok,
        data: { configured: true, root: '/existing/user/library', noteCount: 3 }, error: { code: 'VAULT_WRITE_CONFLICT', message: 'Conflict' } }
      for (const listener of listeners) listener({ source: parent, data })
    })
  } }
  globalThis.window = { parent, setTimeout, clearTimeout, addEventListener: (_type, fn) => listeners.add(fn), removeEventListener: (_type, fn) => listeners.delete(fn) }
  const dispose = configureVaultConnection({ call: async (_endpoint, _wireMethod, { method }) => {
    calls.push(method); return { ok: true, value: { desktopBridge: true } }
  } })
  t.after(() => { dispose(); if (oldWindow === undefined) delete globalThis.window; else globalThis.window = oldWindow })
  assert.deepEqual(await vaultCapabilities(), { folderPicker: true, sync: true })
  assert.equal((await requestJoyHouseVault('status')).root, '/existing/user/library')
  await assert.rejects(requestJoyHouseVault('write', { path: 'note.md', content: 'new' }), { code: 'VAULT_WRITE_CONFLICT' })
  assert.deepEqual(calls, ['capabilities'], 'failed native write must not switch to a different vault')
  assert.equal(listeners.size, 0)
})
