import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'

const root = new URL('../', import.meta.url)

async function text(path) {
  return readFile(new URL(path, root), 'utf8')
}

async function json(path) {
  return JSON.parse(await text(path))
}

const rootManifest = await json('package.json')
const pluginManifest = await json('packages/joyhouse-dsh-workbench/package.json')
const metadata = await json('upstream.json')
const gitmodules = await text('.gitmodules')
const workspace = await text('pnpm-workspace.yaml')
const packagePatch = await text('packages/joyhouse-dsh-workbench/cordis.patch.yml')
const integrationPatch = await text('integration/cordis.patch.yml')
const profileManifest = await json('integration/profile.manifest.json')
const packageTsconfig = await text('packages/joyhouse-dsh-workbench/tsconfig.json')
const packageBuild = await text('packages/joyhouse-dsh-workbench/tsdown.config.ts')
const desktopManifest = await json('apps/desktop/package.json')
const desktopInstructions = await text('apps/desktop/AGENTS.md')
const tauriConfig = await json('apps/desktop/src-tauri/tauri.conf.json')
const desktopCargo = await text('apps/desktop/src-tauri/Cargo.toml')
const desktopHtml = await text('apps/desktop/index.html')
const desktopUpdater = await text('apps/desktop/src-tauri/src/service/update/mod.rs')

assert.equal(rootManifest.private, true, 'the product workspace must remain private')
assert.equal(rootManifest.packageManager, 'pnpm@10.28.2')
assert.equal(desktopManifest.name, '@joyhouse/desktop')
assert.equal(desktopManifest.version, rootManifest.version)
assert.equal(desktopManifest.packageManager, undefined, 'the desktop must inherit the root package manager')
assert.equal(tauriConfig.productName, 'Joyhouse Life OS')
assert.equal(tauriConfig.version, rootManifest.version)
assert.match(desktopCargo, /^name = "joyhouse-desktop"$/m)
assert.match(desktopCargo, new RegExp(`^version = "${rootManifest.version.replaceAll('.', '\\.')}"$`, 'm'))
assert.equal(
  tauriConfig.identifier,
  'io.github.hairyf.deepseek-harness-desktop',
  'keep the imported identifier until a deliberate AppData migration ships',
)
assert.match(desktopHtml, /<title>Joyhouse Life OS<\/title>/)
assert.match(desktopUpdater, /option_env!\("JOYHOUSE_RELEASE_REPO"\)/)
assert.doesNotMatch(desktopUpdater, /hairyf\/deepseek-harness-desktop/)
assert.deepEqual(
  workspace.match(/^  - (.+)$/gm),
  ['  - packages/*', '  - apps/desktop'],
  'only product packages and the desktop application belong to the outer workspace',
)
assert.doesNotMatch(workspace, /upstream|deepseek-harness/, 'the upstream pnpm workspace must remain isolated')

assert.equal(metadata.source.path, 'upstream/deepseek-harness')
assert.match(gitmodules, /path = upstream\/deepseek-harness/)
assert.match(gitmodules, /url = https:\/\/github\.com\/deepseek-ai\/deepseek-harness\.git/)

assert.equal(pluginManifest.name, metadata.product.plugin)
assert.equal(pluginManifest.version, metadata.product.version)
assert.equal(pluginManifest.dsh.client.platform, 'web')
assert.equal(pluginManifest.dsh.bundle.patch, './cordis.patch.yml')
assert.equal(pluginManifest.exports['./client'].default, './lib/client.js')
assert.equal(pluginManifest.exports['./invariant'], undefined, 'Harness 0.2 no longer loads invariant companions')
assert.ok(pluginManifest.files.includes('cordis.patch.yml'))
assert.equal(profileManifest.dependencies[pluginManifest.name], pluginManifest.version)
assert.deepEqual(profileManifest.dsh.profile.bundles, [
  '@deepseek-ai/dsh-base',
  '@deepseek-ai/dsh-web-app',
    '@deepseek-ai/dsh-experimental-plugin-market-bundle',
  pluginManifest.name,
  '@joyhouse/dsh-knowledge',
  '@joyhouse/dsh-creator',
])

for (const patch of [packagePatch, integrationPatch]) {
  assert.match(patch, /- insert:/, 'JoyHouse composition must install its product plugin row')
  assert.match(patch, /name: '@joyhouse\/dsh-workbench'/)
  assert.doesNotMatch(patch, /id: agent-default-model/)
  assert.match(patch, /joyhouse:/)
  assert.match(patch, /apiKeyEnv: JOYHOUSE_GATEWAY_TOKEN/)
  assert.doesNotMatch(patch, /disabled:/, 'JoyHouse must keep official UI and fallback providers available')
}

for (const standaloneConfig of [packageTsconfig, packageBuild]) {
  assert.doesNotMatch(
    standaloneConfig,
    /\.\.\/.*deepseek-harness/,
    'the product package must build from published dependencies, not upstream workspace files',
  )
}

assert.match(desktopInstructions, /Tauri 2/)

console.log('layout verified: product workspace, plugin faces, and upstream boundary are isolated')
