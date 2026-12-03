import assert from 'node:assert/strict'
import { test } from 'node:test'
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { inspectRuntime } from './desktop-dev.mjs'

test('local npm runtime requires the pinned source, installed graph and CLI', () => {
  const root = mkdtempSync(join(tmpdir(), 'joyhouse-runtime-dev-'))
  function write(path, value) { writeFileSync(join(root, path), JSON.stringify(value)) }
  const version = '0.2.2-rc.1'
  const pin = { runtime: { version }, source: { commit: 'source-pin' } }
  const packages = { 'node_modules/@deepseek-ai/dsh': { version, integrity: 'sha512-test' } }
  try {
    mkdirSync(join(root, 'node_modules/@deepseek-ai/dsh/lib'), { recursive: true })
    write('package.json', { dependencies: { '@deepseek-ai/dsh': version } })
    write('runtime.json', { source: pin.source })
    write('package-lock.json', { packages })
    write('node_modules/.package-lock.json', { packages })
    write('node_modules/@deepseek-ai/dsh/package.json', { name: '@deepseek-ai/dsh', version })
    assert.throws(() => inspectRuntime(root, pin), /CLI entry is missing/)
    write('node_modules/@deepseek-ai/dsh/lib/bin.js', '')
    assert.equal(inspectRuntime(root, pin), version)
    assert.throws(() => inspectRuntime(root, { ...pin, source: { commit: 'changed' } }), /source differs/)
    write('node_modules/.package-lock.json', { packages: { 'node_modules/@deepseek-ai/dsh': { version: '0.1.1' } } })
    assert.throws(() => inspectRuntime(root, pin), /dependency version changed/)
    write('node_modules/.package-lock.json', { packages })
    write('node_modules/@deepseek-ai/dsh/package.json', { name: '@deepseek-ai/dsh', version: '0.1.1' })
    assert.throws(() => inspectRuntime(root, pin), /installed core differs/)
  }
  finally { rmSync(root, { recursive: true, force: true }) }
})
