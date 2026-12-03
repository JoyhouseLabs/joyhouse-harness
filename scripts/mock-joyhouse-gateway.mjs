import { randomBytes, randomUUID, timingSafeEqual } from 'node:crypto'
import { createServer } from 'node:http'

const configuredPort = Number.parseInt(process.env.JOYHOUSE_MOCK_PORT ?? '4400', 10)
if (!Number.isInteger(configuredPort) || configuredPort < 1 || configuredPort > 65_535) {
  throw new Error('JOYHOUSE_MOCK_PORT must be an integer between 1 and 65535')
}

const checkouts = new Map()

function sendJson(response, status, value) {
  response.writeHead(status, {
    'cache-control': 'no-store',
    'content-type': 'application/json; charset=utf-8',
    'x-content-type-options': 'nosniff',
  })
  response.end(`${JSON.stringify(value)}\n`)
}

function sendHtml(response, status, html) {
  response.writeHead(status, {
    'cache-control': 'no-store',
    'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'",
    'content-type': 'text/html; charset=utf-8',
    'x-content-type-options': 'nosniff',
  })
  response.end(html)
}

async function readJson(request) {
  const chunks = []
  let size = 0
  for await (const chunk of request) {
    size += chunk.length
    if (size > 64 * 1024) throw new Error('request body is too large')
    chunks.push(chunk)
  }
  return JSON.parse(Buffer.concat(chunks).toString('utf8'))
}

function checkoutPage(id, active) {
  const content = active
    ? '<h1>模拟支付已完成</h1><p>Joyhouse Life OS 会自动检测激活状态，现在可以关闭此页面。</p>'
    : `<h1>JoyHouse 本地模拟支付</h1>
       <p>此页面只用于桌面开发测试，不会产生真实扣款。</p>
       <form method="post" action="/checkout/${encodeURIComponent(id)}/complete">
         <button type="submit">完成模拟支付</button>
       </form>`
  return `<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>JoyHouse 模拟支付</title><style>body{max-width:620px;margin:12vh auto;padding:32px;font:16px/1.6 system-ui;color:#eaf7f4;background:#07171e}button{padding:12px 18px;border:0;border-radius:10px;font:inherit;font-weight:700;background:#7ee7ca;color:#06211f;cursor:pointer}p{color:#9eb6b2}</style><main>${content}</main></html>`
}

function authorizedCheckout(request) {
  const authorization = request.headers.authorization ?? ''
  if (!authorization.startsWith('Bearer joyhouse-dev-')) return undefined
  const id = authorization.slice('Bearer joyhouse-dev-'.length)
  const checkout = checkouts.get(id)
  return checkout?.active ? checkout : undefined
}

function validPollToken(request, checkout) {
  const authorization = request.headers.authorization ?? ''
  if (!authorization.startsWith('Bearer ')) return false
  const supplied = Buffer.from(authorization.slice('Bearer '.length))
  const expected = Buffer.from(checkout.pollToken)
  return supplied.length === expected.length && timingSafeEqual(supplied, expected)
}

function streamCompletion(response, model) {
  const created = Math.floor(Date.now() / 1000)
  const base = { id: `chatcmpl-${randomUUID()}`, object: 'chat.completion.chunk', created, model }
  response.writeHead(200, {
    'cache-control': 'no-cache, no-store',
    'content-type': 'text/event-stream; charset=utf-8',
    connection: 'keep-alive',
  })
  response.write(`data: ${JSON.stringify({ ...base, choices: [{ index: 0, delta: { role: 'assistant', content: '' }, finish_reason: null }] })}\n\n`)
  response.write(`data: ${JSON.stringify({ ...base, choices: [{ index: 0, delta: { content: 'JoyHouse 本地网关链路已连通。' }, finish_reason: null }] })}\n\n`)
  response.write(`data: ${JSON.stringify({ ...base, choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] })}\n\n`)
  response.end('data: [DONE]\n\n')
}

async function handleRequest(request, response) {
  const url = new URL(request.url ?? '/', `http://127.0.0.1:${configuredPort}`)

  if (request.method === 'GET' && url.pathname === '/health') {
    sendJson(response, 200, { ok: true })
    return
  }

  if (request.method === 'POST' && url.pathname === '/v1/desktop/checkouts') {
    try {
      const body = await readJson(request)
      if (body.contractVersion !== 1 || body.product !== 'joyhouse-desktop' || body.provider !== 'joyhouse') {
        sendJson(response, 400, { error: 'unsupported desktop checkout contract' })
        return
      }
      const id = randomUUID()
      const pollToken = randomBytes(32).toString('base64url')
      checkouts.set(id, { active: false, models: body.models, pollToken })
      sendJson(response, 201, {
        checkoutId: id,
        checkoutUrl: `http://127.0.0.1:${configuredPort}/checkout/${id}`,
        pollToken,
      })
    } catch (error) {
      sendJson(response, 400, { error: error instanceof Error ? error.message : String(error) })
    }
    return
  }

  const checkoutMatch = url.pathname.match(/^\/v1\/desktop\/checkouts\/([0-9a-f-]+)$/)
  if (request.method === 'GET' && checkoutMatch) {
    const [_, id] = checkoutMatch
    const checkout = checkouts.get(id)
    if (!checkout) {
      sendJson(response, 404, { error: 'checkout not found' })
      return
    }
    if (!validPollToken(request, checkout)) {
      sendJson(response, 401, { error: 'invalid checkout poll token' })
      return
    }
    if (!checkout.active) {
      sendJson(response, 200, { status: 'pending' })
      return
    }
    sendJson(response, 200, {
      status: 'active',
      gatewayToken: `joyhouse-dev-${id}`,
      account: { displayName: 'Local Developer' },
      entitlement: { plan: 'Local Test', expiresAt: '2099-12-31T23:59:59Z' },
    })
    return
  }

  const pageMatch = url.pathname.match(/^\/checkout\/([0-9a-f-]+)$/)
  if (request.method === 'GET' && pageMatch) {
    const [_, id] = pageMatch
    const checkout = checkouts.get(id)
    sendHtml(response, checkout ? 200 : 404, checkoutPage(id, checkout?.active === true))
    return
  }

  const completeMatch = url.pathname.match(/^\/checkout\/([0-9a-f-]+)\/complete$/)
  if (request.method === 'POST' && completeMatch) {
    const [_, id] = completeMatch
    const checkout = checkouts.get(id)
    if (!checkout) {
      sendHtml(response, 404, checkoutPage(id, false))
      return
    }
    checkout.active = true
    sendHtml(response, 200, checkoutPage(id, true))
    return
  }

  if (request.method === 'POST' && url.pathname === '/v1/chat/completions') {
    if (!authorizedCheckout(request)) {
      sendJson(response, 401, { error: { message: 'JoyHouse subscription is not active', type: 'invalid_request_error' } })
      return
    }
    try {
      const body = await readJson(request)
      const model = typeof body.model === 'string' ? body.model : 'deepseek-chat'
      if (body.stream === true) {
        streamCompletion(response, model)
        return
      }
      sendJson(response, 200, {
        id: `chatcmpl-${randomUUID()}`,
        object: 'chat.completion',
        created: Math.floor(Date.now() / 1000),
        model,
        choices: [{ index: 0, message: { role: 'assistant', content: 'JoyHouse 本地网关链路已连通。' }, finish_reason: 'stop' }],
        usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
      })
    } catch (error) {
      sendJson(response, 400, { error: { message: error instanceof Error ? error.message : String(error) } })
    }
    return
  }

  sendJson(response, 404, { error: 'not found' })
}

const server = createServer((request, response) => {
  void handleRequest(request, response).catch((error) => {
    sendJson(response, 500, { error: error instanceof Error ? error.message : String(error) })
  })
})

server.listen(configuredPort, '127.0.0.1', () => {
  console.log(`JoyHouse mock control plane: http://127.0.0.1:${configuredPort}`)
  console.log(`JoyHouse mock model gateway: http://127.0.0.1:${configuredPort}/v1`)
})
