import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { readFile, writeFile } from 'node:fs/promises'

const rootUrl = new URL('../', import.meta.url)
const rootPath = decodeURIComponent(rootUrl.pathname.replace(/\/$/, ''))
const RUNTIME_RELEASE_REPOSITORY = 'https://github.com/JoyhouseLabs/joyhouse-harness-runtime'
const RUNTIME_ASSETS = [
  'deepseek-harness-pkg-linux.zip',
  'deepseek-harness-pkg-macos-arm64.zip',
  'deepseek-harness-pkg-macos-x64.zip',
  'deepseek-harness-pkg-windows.zip',
]

function argument(name) {
  const index = process.argv.indexOf(name)
  return index === -1 ? undefined : process.argv[index + 1]
}

function git(args, cwd = rootPath) {
  return execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'] }).trim()
}

async function readJson(path) {
  return JSON.parse(await readFile(new URL(path, rootUrl), 'utf8'))
}

async function writeJson(path, value) {
  await writeFile(new URL(path, rootUrl), `${JSON.stringify(value, null, 2)}\n`)
}

function validateRuntime(runtime) {
  assert.deepEqual(
    Object.keys(runtime).sort(),
    ['package', 'release', 'version'],
    'runtime release JSON must contain exactly package, version, and release',
  )
  assert.equal(runtime.package, '@deepseek-ai/dsh')
  assert.match(
    runtime.version ?? '',
    /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/,
    'runtime version must be an exact reviewed DSH artifact version',
  )
  assert.deepEqual(
    Object.keys(runtime.release ?? {}).sort(),
    ['assets', 'commit', 'repository', 'tag'],
    'runtime release must contain exactly repository, tag, commit, and assets',
  )
  assert.equal(runtime.release?.repository, RUNTIME_RELEASE_REPOSITORY)
  assert.equal(
    runtime.release?.tag?.match(/^dsh-(.+)-\d+$/)?.[1],
    runtime.version,
    'runtime release tag must match the reviewed DSH version',
  )
  assert.match(runtime.release?.commit ?? '', /^[0-9a-f]{40}$/, 'runtime release commit must be a full SHA')
  assert.deepEqual(
    Object.keys(runtime.release?.assets ?? {}).sort(),
    RUNTIME_ASSETS,
    'runtime release JSON must include exactly the four supported platform assets',
  )
  for (const [asset, digest] of Object.entries(runtime.release.assets)) {
    assert.match(digest, /^sha256:[0-9a-f]{64}$/, `${asset} must have a lowercase SHA-256 digest`)
  }
}

const requestedCommit = argument('--commit')
const runtimeReleasePath = argument('--runtime-release')

assert.match(requestedCommit ?? '', /^[0-9a-f]{40}$/, 'pass --commit with a full 40-character commit SHA')
assert.ok(runtimeReleasePath, 'pass --runtime-release with a reviewed runtime release JSON file')

const runtime = await readJson(runtimeReleasePath)
validateRuntime(runtime)

const metadata = await readJson('upstream.json')
const plugin = await readJson('packages/joyhouse-dsh-workbench/package.json')
const upstreamUrl = new URL(`${metadata.source.path}/`, rootUrl)
const upstreamPath = decodeURIComponent(upstreamUrl.pathname.replace(/\/$/, ''))

assert.equal(git(['status', '--porcelain'], upstreamPath), '', 'refusing to move a dirty upstream submodule')

try {
  git(['cat-file', '-e', `${requestedCommit}^{commit}`], upstreamPath)
}
catch {
  throw new Error('target commit is not available locally; fetch it in the upstream submodule first')
}

const canonicalCommit = git(['rev-parse', `${requestedCommit}^{commit}`], upstreamPath)
git(['checkout', '--detach', canonicalCommit], upstreamPath)

const upstreamPackage = await readJson(`${metadata.source.path}/package.json`)
metadata.source.commit = canonicalCommit
metadata.source.version = upstreamPackage.version
metadata.runtime = runtime
metadata.product.plugin = plugin.name
metadata.product.version = plugin.version

const products = [
  { path: '.', manifest: await readJson('package.json') },
  { path: 'packages/joyhouse-dsh-workbench', manifest: plugin },
  { path: 'packages/joyhouse-ui', manifest: await readJson('packages/joyhouse-ui/package.json') },
  ...await Promise.all((metadata.product.extensions ?? []).map(async extension => ({
    path: extension.path, manifest: await readJson(`${extension.path}/package.json`),
  }))),
]
let workspace = await readFile(new URL('pnpm-workspace.yaml', rootUrl), 'utf8')
for (const product of products) {
  // Published plugins must advertise the same runtime family as their peers.
  if (product.manifest.dsh?.bundle || product.manifest.engines?.dsh) {
    product.manifest.engines = { ...product.manifest.engines, dsh: runtime.version }
  }
  for (const group of ['peerDependencies', 'devDependencies']) {
    for (const [name, version] of Object.entries(product.manifest[group] ?? {})) {
      if (!name.startsWith('@deepseek-ai/dsh-')) continue
      if (!version.startsWith('catalog:')) product.manifest[group][name] = runtime.version
    }
  }
  await writeJson(`${product.path}/package.json`, product.manifest)
}
workspace = workspace.replace(/(^  ['"]?@deepseek-ai\/dsh-[^\n:]+['"]?: )[^\s]+$/gm, `$1${runtime.version}`)

await writeJson('upstream.json', metadata)
await writeJson('packages/joyhouse-dsh-workbench/package.json', plugin)
await writeFile(new URL('pnpm-workspace.yaml', rootUrl), workspace)

console.log(`pinned source ${metadata.source.version} @ ${canonicalCommit}`)
console.log(`pinned runtime ${runtime.package}@${runtime.version}`)
console.log(`pinned release ${runtime.release.tag} @ ${runtime.release.commit}`)
console.log('next: pnpm install && pnpm check; review the gitlink, runtime release, digests, dependencies, resources, and lockfile together')
