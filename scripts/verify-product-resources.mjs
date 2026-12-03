import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'

const root = new URL('../', import.meta.url)

async function json(path) {
  return JSON.parse(await readFile(new URL(path, root), 'utf8'))
}

const [product, upstream, plugin, profile] = await Promise.all([
  json('apps/desktop/src-tauri/resources/joyhouse/product-manifest.json'),
  json('upstream.json'),
  json('packages/joyhouse-dsh-workbench/package.json'),
  json('integration/profile.manifest.json'),
])

assert.equal(product.schemaVersion, 3)
assert.equal(product.source.repository, upstream.repository)
assert.equal(product.source.commit, upstream.source.commit)
assert.equal(product.source.version, upstream.source.version)
assert.deepEqual(product.runtime, upstream.runtime)
assert.equal(product.plugin.package, plugin.name)
assert.equal(product.plugin.version, plugin.version)
assert.equal(product.profile.id, 'joyhouse')
assert.equal(product.profile.name, 'JoyHouse')
assert.equal(product.profile.package, profile.name)
assert.deepEqual(product.profile.bundles, profile.dsh.profile.bundles)
assert.deepEqual(product.gateway, {
  ...upstream.product.gateway,
  gatewayBaseUrl: process.env.JOYHOUSE_GATEWAY_BASE_URL?.trim()
    || upstream.product.gateway.gatewayBaseUrl,
  controlPlaneUrl: process.env.JOYHOUSE_CONTROL_PLANE_URL?.trim()
    || upstream.product.gateway.controlPlaneUrl,
})
assert.match(product.plugin.sha256, /^[0-9a-f]{64}$/)

// Run this in the normal JS check too: a valid archive must also be accepted by
// the native startup gate, even when the full Rust test suite is not run.
const nativeSource = await readFile(new URL('apps/desktop/src-tauri/src/config/product.rs', root), 'utf8')
const nativeList = nativeSource.match(/const ALLOWED_PRODUCT_PLUGINS: &\[&str\] = &\[([\s\S]*?)\];/)
assert.ok(nativeList, 'native product plugin allowlist must be inspectable')
const nativePlugins = new Set([...nativeList[1].matchAll(/"([^"]+)"/g)].map(match => match[1]))
for (const pin of [product.plugin, ...product.plugins]) {
  assert.ok(nativePlugins.has(pin.package), `native startup rejects packaged plugin: ${pin.package}`)
}

const artifact = await readFile(
  new URL(`apps/desktop/src-tauri/resources/joyhouse/${product.plugin.artifact}`, root),
)
const actualSha256 = createHash('sha256').update(artifact).digest('hex')
assert.equal(actualSha256, product.plugin.sha256)

console.log(
  `product resources verified: ${product.runtime.package}@${product.runtime.version} + ${product.plugin.package}@${product.plugin.version}`,
)

assert.equal(product.plugins.length, upstream.product.extensions.length)
for (const extension of upstream.product.extensions) {
  const manifest = await json(`${extension.path}/package.json`)
  const artifact = product.plugins.find(plugin => plugin.package === extension.plugin)
  assert.ok(artifact, 'every extension must have its own packaged artifact')
  assert.equal(artifact.version, extension.version)
  assert.equal(manifest.name, artifact.package)
  assert.equal(manifest.version, artifact.version)
  assert.equal(profile.dependencies[artifact.package], artifact.version)
  assert.ok(profile.dsh.profile.bundles.includes(artifact.package))
  const bytes = await readFile(new URL(`apps/desktop/src-tauri/resources/joyhouse/${artifact.artifact}`, root))
  assert.equal(createHash('sha256').update(bytes).digest('hex'), artifact.sha256)
}
