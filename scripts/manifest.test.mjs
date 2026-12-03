import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'

const root = new URL('../', import.meta.url)

async function text(path) {
  return readFile(new URL(path, root), 'utf8')
}

async function json(path) {
  return JSON.parse(await text(path))
}

test('one package owns the JoyHouse Host, Client, and bundle faces', async () => {
  const manifest = await json('packages/joyhouse-dsh-workbench/package.json')

  assert.equal(manifest.name, '@joyhouse/dsh-workbench')
  assert.equal(manifest.exports['.'].default, './lib/index.js')
  assert.equal(manifest.exports['./client'].default, './lib/client.js')
  assert.equal(manifest.dsh.bundle.patch, './cordis.patch.yml')
  assert.deepEqual(manifest.dsh.client.inject, [
    '@deepseek-ai/dsh-client-ui-settings',
    '@deepseek-ai/dsh-client-locale',
    '@deepseek-ai/dsh-client-ui-sidebar',
    '@deepseek-ai/dsh-client-ui-layout',
  ])
})

test('JoyHouse contributes optional settings and workbench through documented slots', async () => {
  const client = await text('packages/joyhouse-dsh-workbench/src/client/index.ts')
  const workbench = await text('packages/joyhouse-dsh-workbench/src/client/workbench-action.tsx')
  const packagePatch = await text('packages/joyhouse-dsh-workbench/cordis.patch.yml')

  assert.match(client, /ctx\.slots\.inject\('sidebar\.footer\.action'/)
  assert.match(client, /ctx\.slots\.inject\('settings\.section'/)
  assert.match(client, /id: 'joyhouse-gateway'/)
  assert.doesNotMatch(client, /'settings.onboarding'/)
  assert.match(client, /id: 'joyhouse-workbench'/)
  assert.match(workbench, /JOYHOUSE LIFE OS/)
  assert.match(client, /ctx\.slots\.inject\('shell\.overlay'/)
  assert.match(client, /ctx\.slots\.inject\('joyhouse\.workspace'/)
  assert.match(workbench, /<ModulePane id="workbench"/)
  assert.doesNotMatch(workbench, /aria-modal|role="dialog"/)
  assert.match(packagePatch, /- insert:/)
  assert.doesNotMatch(packagePatch, /id: agent-default-model/)
  assert.match(packagePatch, /joyhouse:/)
  assert.match(packagePatch, /apiKeyEnv: JOYHOUSE_GATEWAY_TOKEN/)
  assert.match(packagePatch, /JOYHOUSE_GATEWAY_BASE_URL/)
  assert.doesNotMatch(packagePatch, /disabled:/)
})

test('source and runtime pins remain independently explicit', async () => {
  const metadata = await json('upstream.json')

  assert.match(metadata.source.commit, /^[0-9a-f]{40}$/)
  assert.equal(typeof metadata.source.version, 'string')
  assert.equal(metadata.runtime.package, '@deepseek-ai/dsh')
  assert.equal(typeof metadata.runtime.version, 'string')
  assert.match(metadata.runtime.release.commit, /^[0-9a-f]{40}$/)
  assert.equal(Object.keys(metadata.runtime.release.assets).length, 4)
  for (const digest of Object.values(metadata.runtime.release.assets))
    assert.match(digest, /^sha256:[0-9a-f]{64}$/)
  assert.equal(metadata.product.gateway.provider, 'joyhouse')
  assert.equal(metadata.product.gateway.credentialRef, 'JOYHOUSE_GATEWAY_TOKEN')
  assert.equal(metadata.product.gateway.gatewayBaseUrl, null)
  assert.equal(metadata.product.gateway.controlPlaneUrl, null)
})

test('the managed desktop profile composes official features before JoyHouse UI', async () => {
  const profile = await json('integration/profile.manifest.json')
  const metadata = await json('upstream.json')

  assert.deepEqual(profile.dsh.profile.bundles, [
    '@deepseek-ai/dsh-base',
    '@deepseek-ai/dsh-web-app',
    '@deepseek-ai/dsh-experimental-plugin-market-bundle',
    metadata.product.plugin,
    '@joyhouse/dsh-knowledge',
    '@joyhouse/dsh-creator',
    ])
  assert.equal(profile.dependencies[metadata.product.plugin], metadata.product.version)
})
