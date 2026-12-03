import { createHash } from 'node:crypto'

export interface Release {
  name: string
  version: string
  publishedAt: string
  title: { en: string; 'zh-cn': string }
  description: { en: string; 'zh-cn': string }
  license: string
  repository: string
  releaseUrl: string
  artifact: { url: string; sha256: string; bytes: number }
  compatibility: { runtime: string; platform: string; reportUrl: string }
}

export interface PackageManifest {
  name?: unknown
  version?: unknown
  private?: unknown
  license?: unknown
  main?: unknown
  dsh?: { bundle?: { patch?: unknown } }
  peerDependencies?: Record<string, unknown>
}

export const knowledgeRelease: Release = {
  name: '@joyhouse/dsh-knowledge', version: '0.5.0',
  publishedAt: '2026-11-12T02:42:49Z',
  title: { en: 'Personal Library', 'zh-cn': '资料中心' },
  description: { en: 'Local notes, work logs and images for DeepSeek Harness.', 'zh-cn': '在 DeepSeek Harness 中记录笔记、工作日志和图片，本地保存。' },
  license: 'MIT',
  repository: 'https://github.com/JoyhouseLabs/joyhouse-dsh-knowledge',
  releaseUrl: 'https://github.com/JoyhouseLabs/joyhouse-dsh-knowledge/releases/tag/v0.5.0',
  artifact: {
    url: 'https://github.com/JoyhouseLabs/joyhouse-dsh-knowledge/releases/download/v0.5.0/joyhouse-dsh-knowledge-0.5.0.tgz',
    sha256: '1446bf2917e25329cf8779625818539de025e085b42ff8b393a4c22dd4f1c3f8', bytes: 204743,
  },
  compatibility: {
    runtime: '0.2.2-rc.1', platform: 'linux-x64',
    reportUrl: 'https://github.com/JoyhouseLabs/joyhouse-dsh-knowledge/actions/runs/43142909870',
  },
}

function httpsUrl(value: string): void {
  const url = new URL(value)
  if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash)
    throw new Error('CATALOG_INVALID_URL')
}

/** Verifies reviewed release bytes before reading archive metadata; never executes package code. */
export function verifyArtifact(release: Release, bytes: Uint8Array): void {
  if (!/^[a-f0-9]{64}$/.test(release.artifact.sha256)
    || !Number.isSafeInteger(release.artifact.bytes) || release.artifact.bytes < 1
    || release.artifact.bytes > 20 * 1024 * 1024) throw new Error('CATALOG_INVALID_ARTIFACT')
  if (bytes.byteLength !== release.artifact.bytes
    || createHash('sha256').update(bytes).digest('hex') !== release.artifact.sha256)
    throw new Error('CATALOG_ARTIFACT_MISMATCH')
}

export function verifyManifest(release: Release, manifest: PackageManifest, files: readonly string[]): void {
  for (const value of [release.repository, release.releaseUrl, release.artifact.url, release.compatibility.reportUrl]) httpsUrl(value)
  if (manifest.private !== undefined && manifest.private !== false) throw new Error('CATALOG_PRIVATE_PACKAGE')
  if (manifest.name !== release.name || manifest.version !== release.version || manifest.license !== release.license)
    throw new Error('CATALOG_MANIFEST_MISMATCH')
  if (!release.title.en.trim() || !release.title['zh-cn'].trim()
    || !release.description.en.trim() || !release.description['zh-cn'].trim()) throw new Error('CATALOG_LOCALE_REQUIRED')
  const main = manifest.main
  const patch = manifest.dsh?.bundle?.patch
  if (typeof main !== 'string' || typeof patch !== 'string') throw new Error('CATALOG_NOT_BUILT_BUNDLE')
  for (const path of [main, patch]) {
    const normalized = path.replace(/^\.\//, '')
    if (normalized.startsWith('/') || normalized.includes('\\') || normalized.split('/').some(p => p === '..' || !p)
      || !files.includes(`package/${normalized}`)) throw new Error('CATALOG_NOT_BUILT_BUNDLE')
  }
  const peers = Object.entries(manifest.peerDependencies ?? {}).filter(([name]) => name === '@deepseek-ai/dsh' || name.startsWith('@deepseek-ai/dsh-'))
  // The first release has one exact qualified runtime. Wider ranges require a separately reviewed policy.
  if (!peers.length || peers.some(([, version]) => version !== release.compatibility.runtime))
    throw new Error('CATALOG_RUNTIME_NOT_QUALIFIED')
}

/** Prepared release download is distinct from the official market's npm/Git install sources. */
export function buildCatalog(release: Release, bytes: Uint8Array, manifest: PackageManifest, files: readonly string[]) {
  verifyArtifact(release, bytes)
  verifyManifest(release, manifest, files)
  return {
    schemaVersion: 1,
    title: { en: 'Joyhouse Life OS Plugins', 'zh-cn': 'Joyhouse Life OS 插件库' },
    plugins: [{
      id: release.name, version: release.version, title: release.title, description: release.description,
      license: release.license, repository: release.repository, releaseUrl: release.releaseUrl,
      artifact: { ...release.artifact, verification: 'sha256-verified' },
      compatibility: { ...release.compatibility, scope: 'qualified-runtime-only' },
      installation: {
        mode: 'verified-download', automatic: false,
        reason: 'OFFICIAL_INDEX_SOURCE_NOT_PUBLISHED',
        instructions: {
          en: 'Download the release package, verify its SHA-256, then follow the release installation guide. One-click installation is not available.',
          'zh-cn': '下载发布包并核对 SHA-256，按发布说明安装。当前尚未提供一键安装。',
        },
      },
    }],
  }
}

export type Catalog = ReturnType<typeof buildCatalog>

/** No pretend npm version or Git entry that depends on missing compiled files. */
export function buildOfficialIndex() {
  return { format: 1, title: { en: 'Joyhouse Life OS', 'zh-cn': 'Joyhouse Life OS' },
    description: { en: 'Qualified Joyhouse plugins. Install sources are being prepared.', 'zh-cn': '经过兼容验证的 Joyhouse 插件，安装源准备中。' },
    plugins: [] }
}
