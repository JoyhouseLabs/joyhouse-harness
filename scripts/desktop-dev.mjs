import assert from 'node:assert/strict'
import { execFileSync, spawn } from 'node:child_process'
import { readFileSync, existsSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const root = fileURLToPath(new URL('../', import.meta.url))

function readJson(path) {
  return JSON.parse(readFileSync(path, 'utf8'))
}

export function inspectRuntime(directory, pin) {
  const packageJson = readJson(join(directory, 'package.json'))
  const metadata = readJson(join(directory, 'runtime.json'))
  const lock = readJson(join(directory, 'package-lock.json'))
  assert.equal(packageJson.dependencies['@deepseek-ai/dsh'], pin.runtime.version, 'runtime package differs from product pin')
  assert.equal(metadata.source.commit, pin.source.commit, 'runtime source differs from product pin')
  assert.equal(lock.packages['node_modules/@deepseek-ai/dsh'].version, pin.runtime.version)
  const installed = readJson(join(directory, 'node_modules/@deepseek-ai/dsh/package.json'))
  assert.equal(installed.name, '@deepseek-ai/dsh')
  assert.equal(installed.version, pin.runtime.version, 'installed core differs from product pin')
  const installedLock = readJson(join(directory, 'node_modules/.package-lock.json'))
  for (const [name, entry] of Object.entries(installedLock.packages)) {
    assert.ok(lock.packages[name], `unexpected installed dependency: ${name}`)
    assert.equal(entry.version, lock.packages[name].version, `dependency version changed: ${name}`)
    assert.equal(entry.integrity, lock.packages[name].integrity, `dependency integrity changed: ${name}`)
    assert.ok(existsSync(join(directory, name, 'package.json')), `missing installed dependency: ${name}`)
  }
  for (const [name, entry] of Object.entries(lock.packages)) {
    if (name && !entry.dev && !entry.optional && !entry.link) {
      assert.ok(installedLock.packages[name], `required dependency is missing: ${name}`)
    }
  }
  assert.ok(installedLock.packages['node_modules/@deepseek-ai/dsh'], 'installed dependency graph is missing')
  assert.ok(existsSync(join(directory, 'node_modules/@deepseek-ai/dsh/lib/bin.js')), 'CLI entry is missing')
  return installed.version
}

function run(command, args, options = {}) {
  return execFileSync(command, args, { cwd: root, stdio: 'inherit', ...options })
}

function prepare(checkOnly, force = false) {
  const [major, minor] = process.versions.node.split('.').map(Number)
  assert.ok(major > 24 || (major === 24 && minor >= 9), 'Node >=24.9.0 is required')
  const sharedRuntime = process.env.JOYHOUSE_SHARED_RUNTIME_DIR
  const directory = sharedRuntime ? resolve(sharedRuntime) : join(root, 'runtime')
  const pin = readJson(join(root, 'upstream.json'))
  try {
    if (force) throw new Error('Explicit dependency repair requested')
    inspectRuntime(directory, pin)
  }
  catch (error) {
    // An explicitly shared runtime is read-only; never repair another product's installation.
    if (sharedRuntime) throw new Error(`Shared runtime validation failed: ${error.message}`)
    if (checkOnly) throw error
    console.log(`Preparing the pinned official npm runtime: ${error.message}`)
    const npm = process.platform === 'win32' ? 'npm.cmd' : 'npm'
    const npmVersion = run(npm, ['--version'], { encoding: 'utf8', stdio: 'pipe', shell: process.platform === 'win32' }).trim()
    assert.equal(npmVersion, readJson(join(directory, 'runtime.json')).npmVersion, 'Install the npm version pinned in runtime/runtime.json before preparing dependencies')
    run(npm, ['ci', '--omit=dev', '--include=optional'], { cwd: directory, shell: process.platform === 'win32' })
    inspectRuntime(directory, pin)
  }
  const version = run(process.execPath, [join(directory, 'node_modules/@deepseek-ai/dsh/lib/bin.js'), '--version'], {
    encoding: 'utf8', stdio: 'pipe', timeout: 30000,
  }).trim()
  assert.equal(version, pin.runtime.version)
  run(process.execPath, [join(directory, 'scripts/native-smoke.cjs'), directory], { timeout: 25000 })
  console.log(`Local official Harness ${version}: ${directory}\nRuntime ZIP download is disabled for this development launch.`)
  return directory
}

function main() {
  const args = process.argv.slice(2)
  assert.ok(!args.includes('--release'), 'Use desktop:dev:packaged for a release-mode launch')
  const directory = prepare(args.includes('--check'), args.includes('--force'))
  if (args.includes('--check') || args.includes('--prepare')) return
  // Use pnpm's current JS entry when invoked through a package script; no shell interpolation.
  const pnpmEntry = process.env.npm_execpath
  assert.ok(pnpmEntry && existsSync(pnpmEntry), 'Start using pnpm desktop:dev')
  const child = spawn(process.execPath, [pnpmEntry, '--filter', '@joyhouse/desktop', 'tauri', 'dev', ...args], {
    cwd: root,
    stdio: 'inherit',
    env: { ...process.env, JOYHOUSE_DEV_RUNTIME_DIR: directory },
  })
  child.once('error', error => { console.error(error); process.exitCode = 1 })
  for (const signal of ['SIGINT', 'SIGTERM']) {
    process.on(signal, () => { if (!child.killed) child.kill(signal) })
  }
  child.once('exit', (code, signal) => { process.exitCode = code ?? (signal ? 1 : 0) })
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try { main() }
  catch (error) {
    console.error(`LOCAL_RUNTIME_PREPARE_FAILED: ${error.message}\nRun pnpm runtime:prepare --force to repair the local runtime. No ZIP download was attempted.`)
    process.exitCode = 1
  }
}
