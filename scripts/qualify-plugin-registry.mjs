import { spawn } from 'node:child_process'
import { createServer } from 'node:http'
import { once } from 'node:events'
import { mkdtempSync, readFileSync, writeFileSync, mkdirSync, rmSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { randomUUID, createHash } from 'node:crypto'
import assert from 'node:assert/strict'
import { marketInstallTarget } from '@deepseek-ai/dsh-plugin-market-index'
import { loadKnowledgeArtifact } from '../services/plugin-catalog/artifact.ts'
import { knowledgeRelease } from '../services/plugin-catalog/catalog.ts'
import { createRegistry } from '../services/plugin-catalog/registry.ts'

const [archivePath, reportPath] = process.argv.slice(2)
assert.ok(archivePath && reportPath && process.env.DSH_CLI, 'Usage: DSH_CLI=... node scripts/qualify-plugin-registry.mjs RELEASE.tgz REPORT.json')
const cli = resolve(process.env.DSH_CLI)
const artifact = loadKnowledgeArtifact(archivePath)
const home = mkdtempSync(join(tmpdir(), 'joyhouse-registry-qualification-'))
const vault = join(home, 'vault')
const env = { ...process.env }
for (const key of Object.keys(env)) if (/^(JOYHOUSE|OPENAI|ANTHROPIC|DEEPSEEK)_/.test(key)) delete env[key]
Object.assign(env, {
  DSH_HOME: home, JOYHOUSE_KNOWLEDGE_ROOT: vault,
  NPM_CONFIG_USERCONFIG: join(home, '.npmrc'), NPM_CONFIG_IGNORE_SCRIPTS: 'true',
  // A restored CI pnpm cache must not satisfy the first artifact download silently.
  npm_config_store_dir: join(home, 'pnpm-store'), npm_config_cache_dir: join(home, 'pnpm-cache'),
})
writeFileSync(env.NPM_CONFIG_USERCONFIG, '')
const report = { runtime: knowledgeRelease.compatibility.runtime, package: knowledgeRelease.name,
  version: knowledgeRelease.version, artifactSha256: knowledgeRelease.artifact.sha256,
  platform: `${process.platform}-${process.arch}`, node: process.version, checks: {}, requests: { metadata: 0, tarball: 0 } }
let web, registry, handler
const children = new Set()
function run(args) {
  return new Promise((resolveRun, reject) => {
    const child = spawn(process.execPath, [cli, ...args], { env, cwd: home, stdio: ['ignore', 'pipe', 'pipe'] })
    children.add(child)
    let output = ''
    for (const stream of [child.stdout, child.stderr]) stream.on('data', bytes => { output = (output + bytes).slice(-32000) })
    const timer = setTimeout(() => child.kill('SIGKILL'), 180000)
    child.once('error', error => { clearTimeout(timer); reject(error) })
    child.once('close', code => {
      clearTimeout(timer); children.delete(child)
      if (code === 0) resolveRun(output)
      else reject(new Error(`Official CLI ${args[0]} failed (${code}): ${output.replace(/https?:\/\/\S+/g, '[URL redacted]').slice(-2500)}`))
    })
  })
}
async function stop(child) {
  if (child && child.exitCode === null && child.signalCode === null) {
    child.kill('SIGTERM')
    const exit = once(child, 'close')
    const timer = setTimeout(() => child.kill('SIGKILL'), 5000)
    await exit; clearTimeout(timer)
  }
}
async function startWeb() {
  let output = ''
  web = spawn(process.execPath, [cli, 'web', '--no-open', '--host', '127.0.0.1', '--port', '0'], { env, cwd: home, stdio: ['ignore', 'pipe', 'pipe'] })
  children.add(web)
  for (const stream of [web.stdout, web.stderr]) stream.on('data', bytes => { output = (output + bytes).slice(-100000) })
  const started = Date.now()
  while (Date.now() - started < 45000) {
    if (web.exitCode !== null) throw new Error('Official Web exited before authentication')
    const launch = [...output.matchAll(/http:\/\/127\.0\.0\.1:\d+\/[^\s\x1b]*/g)].map(match => match[0]).find(url => url.includes('token='))
    if (launch) {
      const url = new URL(launch)
      const auth = await fetch(url, { redirect: 'manual', signal: AbortSignal.timeout(10000) })
      const cookie = auth.headers.get('set-cookie')?.split(';')[0]
      assert.ok(cookie)
      return { origin: url.origin, cookie }
    }
    await new Promise(resolveWait => setTimeout(resolveWait, 100))
  }
  throw new Error('Official Web startup timed out')
}
async function rpc(auth, method, params = {}, anonymous = false) {
  const response = await fetch(`${auth.origin}/api/joyhouse-vault/call`, { method: 'POST',
    headers: { 'content-type': 'application/json', origin: auth.origin, ...anonymous ? {} : { cookie: auth.cookie } },
    body: JSON.stringify({ type: 'client-request', rpcId: randomUUID(), method: 'joyhouse-vault/call', payload: { method, params } }),
    signal: AbortSignal.timeout(10000),
  })
  if (anonymous) { assert.ok([401, 403].includes(response.status)); return }
  assert.equal(response.status, 200)
  const value = await response.json(); assert.equal(value.result.ok, true)
  return value.result
}
try {
  registry = createServer(async (req, res) => {
    try {
      const response = handler(new Request(`http://127.0.0.1:${registry.address().port}${req.url}`, { method: req.method, headers: req.headers }))
      if (response.status === 200 && req.method === 'GET') {
        if (req.url.includes('/artifacts/')) report.requests.tarball++
        else if (req.url.startsWith('/registry/')) report.requests.metadata++
      }
      res.writeHead(response.status, Object.fromEntries(response.headers))
      res.end(Buffer.from(await response.arrayBuffer()))
    } catch { res.writeHead(500); res.end() }
  })
  registry.listen(0, '127.0.0.1'); await once(registry, 'listening')
  const origin = `http://127.0.0.1:${registry.address().port}`
  const service = createRegistry(knowledgeRelease, artifact.bytes, artifact.manifest, artifact.files, { origin, allowLoopback: true })
  handler = service.fetch
  const index = await (await fetch(`${origin}/plugins/index.json`)).json()
  const target = marketInstallTarget(index.plugins[0].name, index.plugins[0].versions[0])
  assert.equal(target.registry, `${origin}/registry/`)
  assert.equal((await run(['--version'])).trim(), report.runtime)
  report.checks.officialVersion = 'passed'
  // Bootstrap official profile from the ordinary public registry before choosing our plugin source.
  await run(['--profile', 'web', '--dump-config'])
  const flags = ['--ignore-scripts', '--config.auto-install-peers=false', `--registry=${target.registry}`]
  await run(['plugin', '--profile', 'web', 'add', target.spec, ...flags])
  const installedPath = join(home, 'profiles/web/node_modules', knowledgeRelease.name, 'package.json')
  assert.equal(JSON.parse(readFileSync(installedPath)).version, report.version)
  assert.ok(report.requests.metadata > 0 && report.requests.tarball > 0, 'actual registry and artifact downloads required')
  assert.ok((await run(['--profile', 'web', '--dump-config'])).includes('joyhouse-knowledge'))
  report.checks.indexToRegistryInstall = 'passed'
  let auth = await startWeb()
  await rpc(auth, 'status', {}, true)
  await rpc(auth, 'set-root')
  await rpc(auth, 'index')
  report.checks.authenticatedPlugin = 'passed'
  mkdirSync(join(vault, 'notes'), { recursive: true })
  const fixturePath = join(vault, 'notes/migration-fixture.md')
  const fixture = '# Synthetic qualification note\n\nDo not replace on reinstall.\n'
  writeFileSync(fixturePath, fixture)
  const hash = createHash('sha256').update(fixture).digest('hex')
  await stop(web); children.delete(web)
  await run(['plugin', '--profile', 'web', 'remove', knowledgeRelease.name, '--config.auto-install-peers=false'])
  assert.equal(existsSync(installedPath), false, 'uninstall must remove the profile package')
  assert.equal((await run(['--profile', 'web', '--dump-config'])).includes('joyhouse-knowledge'), false,
    'uninstall must remove the plugin from profile composition')
  assert.equal(createHash('sha256').update(readFileSync(fixturePath)).digest('hex'), hash)
  await run(['plugin', '--profile', 'web', 'add', target.spec, ...flags])
  auth = await startWeb(); await rpc(auth, 'index')
  assert.equal(createHash('sha256').update(readFileSync(fixturePath)).digest('hex'), hash)
  report.checks.uninstallReinstallPreservesVault = 'passed'
  report.status = 'passed'
} catch (error) {
  report.status = 'failed'; report.failure = error.message
  process.exitCode = 1
} finally {
  for (const child of children) await stop(child)
  if (registry?.listening) { registry.closeAllConnections(); await new Promise(resolveClose => registry.close(resolveClose)) }
  rmSync(home, { recursive: true, force: true })
  mkdirSync(resolve(reportPath, '..'), { recursive: true })
  writeFileSync(reportPath, JSON.stringify(report, null, 2) + '\n')
  console.log(JSON.stringify(report, null, 2))
}
