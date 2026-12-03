import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
const read = path => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8')

test('embedded voice input is delegated only to the Harness frame source', () => {
  const view = read('apps/desktop/src/layout/components/webview.tsx')
  const allow = view.match(/allow="([^"]+)"/)[1].split(';').map(x => x.trim())
  assert.ok(allow.includes("microphone 'src'"))
  assert.ok(!allow.some(x => x.startsWith('camera') || x === 'microphone *'))
})

test('macOS microphone purpose and hardened-runtime entitlement ship together', () => {
  const config = JSON.parse(read('apps/desktop/src-tauri/tauri.conf.json'))
  assert.equal(config.bundle.macOS.entitlements, 'Entitlements.plist')
  assert.match(read('apps/desktop/src-tauri/Info.plist'), /<key>NSMicrophoneUsageDescription<\/key>\s*<string>[^<]+<\/string>/)
  const entitlement = read('apps/desktop/src-tauri/Entitlements.plist')
  assert.match(entitlement, /<key>com.apple.security.device.audio-input<\/key>\s*<true\/>/)
  assert.doesNotMatch(entitlement, /device.camera|disable-library-validation/)
})
