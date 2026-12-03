import { createHash } from 'node:crypto'
import { buildOfficialIndex, type Catalog } from './catalog.ts'

/** Read-only preview adapter. No authentication, install, proxy, database or filesystem operations. */
export function createCatalogHandler(catalog: Catalog): (request: Request) => Response {
  const representations = new Map<string, { body: string; etag: string }>()
  const entries: [string, unknown][] = [
    ['/api/v1/plugins', catalog], ['/plugins/index.json', buildOfficialIndex()],
    ...catalog.plugins.map(plugin => [`/api/v1/plugins/${encodeURIComponent(plugin.id)}`, plugin] as [string, unknown]),
  ]
  for (const [path, document] of entries) {
    const body = JSON.stringify(document)
    representations.set(path, { body, etag: `"${createHash('sha256').update(body).digest('hex')}"` })
  }
  return request => {
    const url = new URL(request.url)
    const resource = representations.get(url.pathname)
    const headers = { 'content-type': 'application/json; charset=utf-8', 'x-content-type-options': 'nosniff' }
    if (!resource || url.search) return new Response(null, { status: 404, headers })
    if (!['GET', 'HEAD'].includes(request.method)) return new Response(null, { status: 405, headers: { ...headers, allow: 'GET, HEAD' } })
    const cache = { ...headers, etag: resource.etag, 'cache-control': 'public, max-age=300' }
    const tags = (request.headers.get('if-none-match') ?? '').split(',').map(value => value.trim().replace(/^W\//, ''))
    if (tags.includes('*') || tags.includes(resource.etag)) return new Response(null, { status: 304, headers: cache })
    return new Response(request.method === 'HEAD' ? null : resource.body, { headers: cache })
  }
}
