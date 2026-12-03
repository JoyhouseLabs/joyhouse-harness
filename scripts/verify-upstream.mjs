import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { readFile } from 'node:fs/promises'

const rootUrl = new URL('../', import.meta.url)
const rootPath = decodeURIComponent(rootUrl.pathname.replace(/\/$/, ''))

async function text(path) {
  return readFile(new URL(path, rootUrl), 'utf8')
}

async function json(path) {
  return JSON.parse(await text(path))
}

function git(args, cwd = rootPath) {
  return execFileSync('git', args, { cwd, encoding: 'utf8' }).trim()
}

function catalogVersion(workspace, packageName) {
  const escaped = packageName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const match = workspace.match(new RegExp(`^  ['"]?${escaped}['"]?: ([^\\s]+)$`, 'm'))
  assert.ok(match, `catalog entry missing for ${packageName}`)
  return match[1]
}

const metadata = await json('upstream.json')
const plugin = await json('packages/joyhouse-dsh-workbench/package.json')
const upstreamPackage = await json(`${metadata.source.path}/package.json`)
const workspace = await text('pnpm-workspace.yaml')
const lockfile = await text('pnpm-lock.yaml')
const upstreamPath = new URL(`${metadata.source.path}/`, rootUrl)
const upstreamCwd = decodeURIComponent(upstreamPath.pathname.replace(/\/$/, ''))

assert.equal(metadata.schemaVersion, 1)
assert.match(metadata.source.commit, /^[0-9a-f]{40}$/)
assert.equal(git(['rev-parse', 'HEAD'], upstreamCwd), metadata.source.commit)
assert.equal(upstreamPackage.version, metadata.source.version)
assert.equal(git(['remote', 'get-url', 'origin'], upstreamCwd), metadata.repository)
assert.equal(git(['status', '--porcelain'], upstreamCwd), '', 'upstream submodule must be clean')

const gitlink = git(['ls-files', '--stage', metadata.source.path])
assert.match(gitlink, /^160000 [0-9a-f]{40} 0\t/, 'upstream must be tracked as a gitlink')
assert.match(gitlink, new RegExp(`^160000 ${metadata.source.commit} 0\\t`))

assert.equal(plugin.name, metadata.product.plugin)
assert.equal(plugin.version, metadata.product.version)
assert.equal(plugin.engines?.dsh, metadata.runtime.version)

assert.equal(metadata.runtime.release.repository, 'https://github.com/JoyhouseLabs/joyhouse-harness-runtime')
assert.equal(
  metadata.runtime.release.tag.match(/^dsh-(.+)-\d+$/)?.[1],
  metadata.runtime.version,
  'runtime release tag must match the pinned DSH version',
)
assert.match(metadata.runtime.release.commit, /^[0-9a-f]{40}$/)
assert.deepEqual(Object.keys(metadata.runtime.release.assets).sort(), [
  'deepseek-harness-pkg-linux.zip',
  'deepseek-harness-pkg-macos-arm64.zip',
  'deepseek-harness-pkg-macos-x64.zip',
  'deepseek-harness-pkg-windows.zip',
])
for (const digest of Object.values(metadata.runtime.release.assets)) {
  assert.match(digest, /^sha256:[0-9a-f]{64}$/)
}

const dshPeers = [
  '@deepseek-ai/dsh-client-ui-layout',
  '@deepseek-ai/dsh-client-ui-sidebar',
  '@deepseek-ai/dsh-client-ui-slots',
]

for (const packageName of dshPeers) {
  assert.equal(plugin.peerDependencies[packageName], metadata.runtime.version)
  assert.equal(plugin.devDependencies[packageName], 'catalog:')
  assert.equal(catalogVersion(workspace, packageName), metadata.runtime.version)
}

assert.match(lockfile, /^\s+autoInstallPeers: true$/m)
const lockPackages = lockfile.split('\nsnapshots:\n', 1)[0]
const lockedDshVersions = [
  ...lockPackages.matchAll(/^  '@deepseek-ai\/dsh-[^@']+@([^']+)':$/gm),
].map(match => match[1])
assert.ok(lockedDshVersions.length > 0, 'lockfile must contain the DSH peer graph')
assert.deepEqual(
  [...new Set(lockedDshVersions)],
  [metadata.runtime.version],
  'every DSH package in the development peer graph must use the pinned runtime family',
)

console.log(
  `upstream verified: ${metadata.source.commit.slice(0, 12)} source ${metadata.source.version}, runtime ${metadata.runtime.version}`,
)

for (const extension of metadata.product.extensions ?? []) {
  const packageJson = JSON.parse(await readFile(new URL(`${extension.path}/package.json`, rootUrl), 'utf8'))
  assert.equal(packageJson.name, extension.plugin)
  assert.equal(packageJson.version, extension.version)
  assert.equal(packageJson.engines?.dsh, metadata.runtime.version, `${extension.plugin} engine must match its peers`)
  for (const [name, version] of Object.entries(packageJson.peerDependencies))
    if (name.startsWith('@deepseek-ai/dsh-')) assert.equal(version, metadata.runtime.version)
}

assert.equal(plugin.peerDependencies['@deepseek-ai/dsh-client-ui-renderer'], metadata.runtime.version)
assert.equal(plugin.devDependencies['@deepseek-ai/dsh-client-ui-renderer'], metadata.runtime.version)
const shared = await json('packages/joyhouse-ui/package.json')
assert.equal(shared.peerDependencies['@deepseek-ai/dsh-client-ui-slots'], metadata.runtime.version)
const development = await json('package.json')
for (const [name, version] of Object.entries(development.devDependencies ?? {}))
  if (name.startsWith('@deepseek-ai/dsh-')) assert.equal(version, metadata.runtime.version)
