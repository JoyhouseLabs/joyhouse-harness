import { createHash } from 'node:crypto'
import { parseMarketIndex } from '@deepseek-ai/dsh-plugin-market-index'
import { buildCatalog, type PackageManifest, type Release } from './catalog.ts'

/** Read-only npm protocol facade for one reviewed release; never proxies unknown packages. */
export function createRegistry(release: Release, bytes: Uint8Array, manifest: PackageManifest,
  files: readonly string[], options: { origin: string; allowLoopback?: boolean }) {
  const base = new URL(options.origin)
  if (base.username || base.password || base.pathname !== '/' || base.search || base.hash
    || !(base.protocol === 'https:' || (options.allowLoopback === true && base.protocol === 'http:' && base.hostname === '127.0.0.1')))
    throw new Error('REGISTRY_INVALID_ORIGIN')
  const artifact = Uint8Array.from(bytes)
  // Make a detached, verified publication snapshot; caller mutations cannot change served metadata.
  const snapshot = structuredClone(release)
  const catalog = buildCatalog(snapshot, artifact, structuredClone(manifest), [...files])
  const registry = `${base.origin}/registry/`
  const artifactPath = `/registry/artifacts/${snapshot.artifact.sha256}.tgz`
  const integrity = `sha512-${createHash('sha512').update(artifact).digest('base64')}`
  const version = {
    name: snapshot.name, version: snapshot.version, license: snapshot.license,
    main: manifest.main, dsh: structuredClone(manifest.dsh),
    peerDependencies: structuredClone(manifest.peerDependencies ?? {}),
    engines: { dsh: snapshot.compatibility.runtime },
    dist: { tarball: `${base.origin}${artifactPath}`, integrity,
      shasum: createHash('sha1').update(artifact).digest('hex') },
  }
  const packument = {
    _id: snapshot.name, name: snapshot.name, 'dist-tags': { latest: snapshot.version },
    versions: { [snapshot.version]: version },
  }
  const publishTimestamp = Date.parse(snapshot.publishedAt) / 1000
  if (!Number.isSafeInteger(publishTimestamp) || publishTimestamp < 0) throw new Error('REGISTRY_INVALID_RELEASE_TIME')
  const index = parseMarketIndex({ format: 1, title: catalog.title, plugins: [{
    name: snapshot.name, title: snapshot.title, description: snapshot.description,
    repository: { url: snapshot.repository }, versions: [{ version: snapshot.version,
      publishTimestamp,
      source: { type: 'npm', registry }, engines: { dsh: snapshot.compatibility.runtime },
    }],
  }] }, `${base.origin}/plugins/index.json`)
  const documents = new Map([
    ['/plugins/index.json', JSON.stringify(index)],
    [`/registry/${snapshot.name}`, JSON.stringify(packument)],
    [`/registry/${snapshot.name}/${snapshot.version}`, JSON.stringify(version)],
  ])
  function fetch(request: Request): Response {
    const url = new URL(request.url)
    let path: string
    try { path = decodeURIComponent(url.pathname) } catch { return new Response(null, { status: 404 }) }
    if (url.origin !== base.origin || url.search) return new Response(null, { status: 404 })
    const document = documents.get(path)
    const isArtifact = path === artifactPath
    if (document === undefined && !isArtifact) return new Response(null, { status: 404 })
    if (!['GET', 'HEAD'].includes(request.method)) return new Response(null, { status: 405, headers: { allow: 'GET, HEAD' } })
    const etag = `"${isArtifact ? snapshot.artifact.sha256 : createHash('sha256').update(document!).digest('hex')}"`
    const headers = {
      'content-type': isArtifact ? 'application/octet-stream' : 'application/json; charset=utf-8',
      'x-content-type-options': 'nosniff', etag,
      'cache-control': isArtifact ? 'public, max-age=31536000, immutable' : 'public, max-age=300',
    }
    const tags = (request.headers.get('if-none-match') ?? '').split(',').map(tag => tag.trim().replace(/^W\//, ''))
    if (tags.includes('*') || tags.includes(etag)) return new Response(null, { status: 304, headers })
    return new Response(request.method === 'HEAD' ? null : isArtifact ? artifact.slice() : document!, { headers })
  }
  return { fetch, index, registry, integrity }
}
