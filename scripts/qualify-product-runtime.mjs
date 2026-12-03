// Real CLI/profile/HTTP qualification; only temporary homes and synthetic data.
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve, basename } from 'node:path'
import { createHash, randomUUID } from 'node:crypto'

const [runtimeArg, resourcesArg, reportArg] = process.argv.slice(2)
assert.ok(runtimeArg && resourcesArg && reportArg, 'Usage: node qualify-product-runtime.mjs RUNTIME RESOURCES REPORT')
const runtime = resolve(runtimeArg), resources = resolve(resourcesArg), reportPath = resolve(reportArg)
const manifest = JSON.parse(readFileSync(join(resources, 'product-manifest.json')))
const cli = join(runtime, 'node_modules/@deepseek-ai/dsh/lib/bin.js')
const plugins = [manifest.plugin, ...manifest.plugins]
const home = mkdtempSync(join(tmpdir(), 'joyhouse-product-qualification-'))
const profile = join(home, 'dsh/profiles', manifest.profile.id)
mkdirSync(profile, { recursive: true })
const env = { PATH: process.env.PATH, HOME: home, LANG: 'C.UTF-8', DO_NOT_TRACK: '1',
  DSH_HOME: join(home, 'dsh'), JOYHOUSE_KNOWLEDGE_ROOT: join(home, 'vault'),
  NPM_CONFIG_USERCONFIG: join(home, '.npmrc'), NPM_CONFIG_IGNORE_SCRIPTS: 'true',
  npm_config_store_dir: join(home, 'store'), npm_config_cache_dir: join(home, 'cache') }
writeFileSync(env.NPM_CONFIG_USERCONFIG, 'auto-install-peers=false\nignore-scripts=true\n')
const report = { runtime: manifest.runtime.version, source: manifest.source.commit,
  edition: plugins.some(p => p.package === '@joyhouse/dsh-workos') ? 'work' : 'life',
  platform: `${process.platform}-${process.arch}`, packages: [], checks: {},
  realModelTested: false, realDesktopUITested: false }
const children = new Set()
let web, logs = '', auth
const redact = text => String(text).replace(/([?&]token=)[^\s"'&]+/g, '$1[REDACTED]')
async function run(args) {
  return new Promise((ok, bad) => {
    const child = spawn(process.execPath, [cli, ...args], { env, cwd: home, stdio: ['ignore', 'pipe', 'pipe'] })
    children.add(child); let output = ''
    for (const stream of [child.stdout, child.stderr]) stream.on('data', b => { output = (output + b).slice(-60000) })
    const timer = setTimeout(() => child.kill('SIGKILL'), 180000)
    child.once('error', e => { clearTimeout(timer); bad(e) })
    child.once('close', code => { clearTimeout(timer); children.delete(child); code === 0 ? ok(output) : bad(Error(redact(`CLI ${args[0]} (${code}): ${output.slice(-6000)}`))) })
  })
}
async function stop(child) {
  if (child && child.exitCode === null && child.signalCode === null) {
    const closed = once(child, 'close'); child.kill('SIGTERM')
    const timer = setTimeout(() => child.kill('SIGKILL'), 5000)
    await closed; clearTimeout(timer)
  }
  children.delete(child)
}
async function start() {
  logs = ''; auth = undefined
  web = spawn(process.execPath, [cli, '--profile', manifest.profile.id, '--host', '127.0.0.1', '--port', '0', '--no-open'], { env, cwd: home, stdio: ['ignore', 'pipe', 'pipe'] })
  children.add(web)
  for (const stream of [web.stdout, web.stderr]) stream.on('data', b => { logs = (logs + b).slice(-100000) })
  for (let i = 0; i < 600; i++) {
    if (web.exitCode !== null) throw Error(redact(`Web exited: ${logs.slice(-6000)}`))
    const launch = logs.replace(/\x1b\[[0-9;]*m/g, '').match(/dsh web: (http:\/\/127\.0\.0\.1:\d+\/\?token=[A-Za-z0-9_-]+)/)?.[1]
    if (launch) {
      const url = new URL(launch)
      const response = await fetch(url, { redirect: 'manual', signal: AbortSignal.timeout(10000) })
      assert.equal(response.status, 303)
      const cookie = response.headers.get('set-cookie')?.split(';')[0]; assert.ok(cookie)
      auth = { origin: url.origin, cookie }; break
    }
    await new Promise(r => setTimeout(r, 100))
  }
  assert.ok(auth, redact(`Web timeout: ${logs.slice(-6000)}`))
  assert.equal((await fetch(auth.origin, { headers: { cookie: auth.cookie } })).status, 200)
}
async function rpc(endpoint, method, params = {}, anonymous = false) {
  const response = await fetch(`${auth.origin}/api/${endpoint}/call`, { method: 'POST',
    headers: { 'content-type': 'application/json', origin: auth.origin, ...anonymous ? {} : { cookie: auth.cookie } },
    body: JSON.stringify({ type: 'client-request', rpcId: randomUUID(), method: `${endpoint}/call`, payload: { method, params } }), signal: AbortSignal.timeout(10000) })
  if (anonymous) { assert.ok([401, 403].includes(response.status)); return }
  assert.equal(response.status, 200, `${endpoint} route`)
  const result = (await response.json()).result
  assert.equal(result.ok, true, JSON.stringify(result.error)); return result.value
}
try {
  assert.equal((await run(['--version'])).trim(), manifest.runtime.version)
  const official = manifest.profile.bundles.filter(name => !plugins.some(p => p.package === name))
  writeFileSync(join(profile, 'package.json'), JSON.stringify({ name: manifest.profile.package, private: true, dsh: { profile: { bundles: official } } }))
  await run(['--profile', manifest.profile.id, '--dump-config'])
  for (const plugin of plugins) {
    assert.equal(basename(plugin.artifact), plugin.artifact)
    const archive = join(resources, plugin.artifact)
    assert.equal(createHash('sha256').update(readFileSync(archive)).digest('hex'), plugin.sha256)
    await run(['plugin', '--profile', manifest.profile.id, 'add', archive, '--ignore-scripts', '--config.auto-install-peers=false'])
    const installed = JSON.parse(readFileSync(join(profile, 'node_modules', plugin.package, 'package.json')))
    assert.equal(installed.version, plugin.version)
    assert.equal(installed.engines.dsh, manifest.runtime.version)
    report.packages.push({ name: installed.name, version: installed.version, sha256: plugin.sha256 })
  }
  const composition = await run(['--profile', manifest.profile.id, '--dump-config'])
  for (const plugin of plugins) assert.ok(composition.includes(plugin.package), plugin.package)
  report.checks.officialInstallAndComposition = 'passed'
  await start(); report.checks.authenticatedWeb = 'passed'
  if (report.edition === 'life') {
    await rpc('joyhouse-vault', 'status', {}, true)
    await rpc('joyhouse-creator', 'state', {}, true)
    await rpc('joyhouse-vault', 'set-root')
    const note = await rpc('joyhouse-vault', 'create', { dir: 'notes', name: 'upgrade-synthetic' })
    const content = '# Upgrade qualification\n\nKeep this writing.\n'
    await rpc('joyhouse-vault', 'write', { path: note, content })
    assert.equal((await rpc('joyhouse-vault', 'read', { path: note })).content, content)
    const state = await rpc('joyhouse-creator', 'state')
    await rpc('joyhouse-creator', 'identity.save', { version: state.version, operationId: randomUUID(), profile: { name: 'Synthetic', positioning: 'Synthetic', audience: 'Test', tone: 'Clear', boundaries: 'No invented facts', platform: 'Article', style: '' } })
    await stop(web); await start()
    assert.equal((await rpc('joyhouse-vault', 'read', { path: note })).content, content)
    assert.equal((await rpc('joyhouse-creator', 'state')).identities[0].name, 'Synthetic')
    report.checks.vaultAndCreatorRestartPersistence = 'passed'
  } else {
    await rpc('joyhouse-workos', 'list', {}, true)
    const draft = await rpc('joyhouse-workos', 'save', { plan: { title: 'Synthetic upgrade', projectId: 'research', objective: 'Local qualification', sources: ['https://example.org/'], steps: ['Read evidence'], criteria: ['Cite sources'] } })
    await stop(web); await start()
    const state = await rpc('joyhouse-workos', 'list')
    assert.equal(state.tasks[0].id, draft.id)
    assert.equal(state.tasks[0].plan.title, 'Synthetic upgrade')
    assert.equal(state.connection.configured, false)
    assert.ok(!composition.includes('@joyhouse/dsh-knowledge') && !composition.includes('@joyhouse/dsh-creator'))
    report.checks.enterpriseIsolationAndDraftRestart = 'passed'
  }
  report.checks.anonymousDenied = 'passed'
  await stop(web)
  // The original official profile must remain usable independently of the product profile.
  const original = await run(['--profile', 'web', '--dump-config'])
  assert.ok(!original.includes('@joyhouse/dsh-'))
  report.checks.originalProfileUnchanged = 'passed'
  report.status = 'passed'
} catch (error) { report.status = 'failed'; report.failure = redact(error.message); process.exitCode = 1 }
finally {
  for (const child of children) await stop(child)
  rmSync(home, { recursive: true, force: true }); report.temporaryHomeRemoved = true
  mkdirSync(resolve(reportPath, '..'), { recursive: true })
  writeFileSync(reportPath, JSON.stringify(report, null, 2) + '\n')
  console.log(JSON.stringify(report, null, 2))
}
