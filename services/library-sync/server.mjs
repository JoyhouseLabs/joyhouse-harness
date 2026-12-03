import { createServer } from 'node:http'
import { HttpError, identifier } from './store.mjs'
import { createWebHandler } from './web.mjs'

export function createSyncHandler(store, options = {}) {
  const handleWeb = createWebHandler(store, options)
  const attempts = new Map()
  return async (req, res) => {
    function reply(status, data) {
      res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' })
      res.end(JSON.stringify(data))
    }
    try {
      const url = new URL(req.url, 'http://localhost')
      if (await handleWeb(req,res,url)) return
      if (req.method === 'GET' && url.pathname === '/healthz') return reply(200, { ok: true, protocol: 1 })
      // Authentication is independent of cookies, model gateways and agent permissions.
      const match = /^\/v1\/vaults\/([^/]+)\/(manifest|version|history|commit)$/.exec(url.pathname)
      if (!match || !identifier(match[1])) throw new HttpError(404, 'SYNC_NOT_FOUND')
      const now = Date.now(), ip = req.socket.remoteAddress
      if (attempts.size > 10000) attempts.clear()
      let rate = attempts.get(ip)
      if (!rate || now - rate.start > 60000) { rate = { start: now, count: 0 }; attempts.set(ip, rate) }
      if (++rate.count > 1200) throw new HttpError(429, 'SYNC_RATE_LIMITED')
      const device = store.authorize(req.headers.authorization?.replace(/^Bearer /, ''), match[1])
      const vault = match[1], action = match[2]
      if (req.method === 'GET' && action === 'manifest') return reply(200, store.manifest(vault))
      if (req.method === 'GET' && action === 'version') return reply(200, store.version(vault, url.searchParams.get('path'), Number(url.searchParams.get('rev'))))
      if (req.method === 'GET' && action === 'history') return reply(200, store.history(vault, url.searchParams.get('path'), Number(url.searchParams.get('before') ?? Number.MAX_SAFE_INTEGER)))
      if (req.method !== 'POST' || action !== 'commit') throw new HttpError(405, 'SYNC_METHOD_NOT_ALLOWED')
      if (!req.headers['content-type']?.startsWith('application/json')) throw new HttpError(415, 'SYNC_JSON_REQUIRED')
      const chunks = []; let size = 0
      for await (const chunk of req) {
        size += chunk.length
        if (size > 14 * 1024 ** 2) throw new HttpError(413, 'SYNC_BODY_TOO_LARGE')
        chunks.push(chunk)
      }
      let body
      try { body = JSON.parse(Buffer.concat(chunks).toString()) } catch { throw new HttpError(400, 'SYNC_INVALID_JSON') }
      reply(200, store.commit(vault, device, body))
    } catch (error) {
      // Never return secrets, note bodies, SQL details or filesystem locations.
      reply(error instanceof HttpError ? error.status : 500, { error: error instanceof HttpError ? error.message : 'SYNC_INTERNAL_ERROR' })
    }
  }
}

export function createSyncServer(store) {
  const server = createServer(createSyncHandler(store))
  server.requestTimeout = 30000
  server.headersTimeout = 10000
  return server
}
