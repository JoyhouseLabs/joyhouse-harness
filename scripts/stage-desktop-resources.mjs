import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { copyFile, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('../', import.meta.url))
const packageDir = join(root, 'packages/joyhouse-dsh-workbench')
const resourceDir = join(root, 'apps/desktop/src-tauri/resources/joyhouse')

async function json(path) {
  return JSON.parse(await readFile(path, 'utf8'))
}

function runPnpm(args) {
  const pnpmScript = process.env.npm_execpath
  if (pnpmScript) {
    execFileSync(process.execPath, [pnpmScript, ...args], { cwd: root, stdio: 'inherit' })
    return
  }
  execFileSync('corepack', ['pnpm', ...args], { cwd: root, stdio: 'inherit' })
}

const [metadata, plugin, profile] = await Promise.all([
  json(join(root, 'upstream.json')),
  json(join(packageDir, 'package.json')),
  json(join(root, 'integration/profile.manifest.json')),
])

function optionalUrl(environmentName, fallback) {
  const value = process.env[environmentName] ?? fallback
  return typeof value === 'string' && value.trim() !== '' ? value.trim() : null
}

const tarballName = `${plugin.name.replace(/^@/, '').replaceAll('/', '-')}-${plugin.version}.tgz`
const temporaryDir = await mkdtemp(join(tmpdir(), 'joyhouse-dsh-workbench-'))

try {
  runPnpm(['--dir', packageDir, 'pack', '--pack-destination', temporaryDir])
  const packedPath = join(temporaryDir, tarballName)
  const packed = await readFile(packedPath)
  const sha256 = createHash('sha256').update(packed).digest('hex')

  const manifest = {
    schemaVersion: 3,
    profile: {
      id: 'joyhouse',
      name: 'JoyHouse',
      package: profile.name,
      bundles: profile.dsh.profile.bundles,
    },
    source: {
      repository: metadata.repository,
      commit: metadata.source.commit,
      version: metadata.source.version,
    },
    runtime: metadata.runtime,
    plugin: {
      package: plugin.name,
      version: plugin.version,
      artifact: basename(packedPath),
      sha256,
    },
    plugins: [],
    gateway: {
      ...metadata.product.gateway,
      gatewayBaseUrl: optionalUrl(
        'JOYHOUSE_GATEWAY_BASE_URL',
        metadata.product.gateway.gatewayBaseUrl,
      ),
      controlPlaneUrl: optionalUrl(
        'JOYHOUSE_CONTROL_PLANE_URL',
        metadata.product.gateway.controlPlaneUrl,
      ),
    },
  }

  const extensionArtifacts = []
  for (const extension of metadata.product.extensions ?? []) {
    const directory = join(root, extension.path)
    const entry = await json(join(directory, 'package.json'))
    if (entry.name !== extension.plugin || entry.version !== extension.version)
      throw new Error(`Extension pin mismatch: ${extension.plugin}`)
    runPnpm(['--dir', directory, 'pack', '--pack-destination', temporaryDir])
    const artifact = `${entry.name.replace(/^@/, '').replaceAll('/', '-')}-${entry.version}.tgz`
    const bytes = await readFile(join(temporaryDir, artifact))
    manifest.plugins.push({ package: entry.name, version: entry.version, artifact,
      sha256: createHash('sha256').update(bytes).digest('hex') })
    extensionArtifacts.push(artifact)
  }

  await mkdir(resourceDir, { recursive: true })
  for (const existing of await readdir(resourceDir)) {
    if (/^joyhouse-dsh-(workbench|knowledge|creator|workos)-.+\.tgz$/.test(existing) && existing !== tarballName && !extensionArtifacts.includes(existing)) {
      await rm(join(resourceDir, existing))
    }
  }
  await copyFile(packedPath, join(resourceDir, tarballName))
  for (const artifact of extensionArtifacts)
    await copyFile(join(temporaryDir, artifact), join(resourceDir, artifact))
  await writeFile(
    join(resourceDir, 'product-manifest.json'),
    `${JSON.stringify(manifest, null, 2)}\n`,
    'utf8',
  )

  console.log(`staged ${tarballName} (${sha256.slice(0, 12)})`)
} finally {
  await rm(temporaryDir, { recursive: true, force: true })
}
