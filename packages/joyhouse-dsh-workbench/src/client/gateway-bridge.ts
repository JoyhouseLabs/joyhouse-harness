/** Public, secret-free state returned by the desktop JoyHouse gateway host. */
export interface JoyHouseGatewayStatus {
  phase: 'configuration-required' | 'needs-checkout' | 'pending' | 'active'
  provider: string
  displayName: string
  accountLabel?: string
  plan?: string
  expiresAt?: string
}

export type JoyHouseGatewayMethod = 'status' | 'checkout' | 'sync'

interface GatewayRequestMessage {
  source: 'joyhouse-gateway-client'
  type: 'joyhouse://gateway/request'
  id: string
  method: JoyHouseGatewayMethod
}

interface GatewayResponseMessage {
  source: 'joyhouse-desktop-gateway'
  type: 'joyhouse://gateway/response'
  id: string
  ok: boolean
  status?: JoyHouseGatewayStatus
  error?: {
    code: string
    message: string
  }
}

/** Stable client-side failure with a machine-readable bridge code. */
export class JoyHouseGatewayBridgeError extends Error {
  constructor(readonly code: string, message: string) {
    super(message)
    this.name = 'JoyHouseGatewayBridgeError'
  }
}

function isGatewayResponse(value: unknown): value is GatewayResponseMessage {
  if (typeof value !== 'object' || value === null) return false
  const candidate = value as Partial<GatewayResponseMessage>
  return candidate.source === 'joyhouse-desktop-gateway'
    && candidate.type === 'joyhouse://gateway/response'
    && typeof candidate.id === 'string'
    && typeof candidate.ok === 'boolean'
}

function targetOrigin(): string {
  if (typeof document === 'undefined' || document.referrer === '') return '*'
  try {
    const origin = new URL(document.referrer).origin
    return origin === 'null' ? '*' : origin
  } catch {
    return '*'
  }
}

/** Whether this page is hosted inside the JoyHouse desktop shell iframe. */
export function hasJoyHouseDesktopHost(): boolean {
  return typeof window !== 'undefined' && window.parent !== window
}

/**
 * Ask the desktop host to inspect entitlement, open checkout, or provision the
 * gateway credential. No credential or payment payload travels through this API.
 */
export function requestJoyHouseGateway(
  method: JoyHouseGatewayMethod,
  timeoutMs = method === 'status' ? 4_000 : 20_000,
): Promise<JoyHouseGatewayStatus> {
  if (!hasJoyHouseDesktopHost()) {
    return Promise.reject(new JoyHouseGatewayBridgeError(
      'DESKTOP_BRIDGE_UNAVAILABLE',
      'JoyHouse desktop host is unavailable',
    ))
  }

  const id = crypto.randomUUID()
  const request: GatewayRequestMessage = {
    source: 'joyhouse-gateway-client',
    type: 'joyhouse://gateway/request',
    id,
    method,
  }

  return new Promise((resolve, reject) => {
    const timer = window.setTimeout(() => {
      window.removeEventListener('message', onMessage)
      reject(new JoyHouseGatewayBridgeError(
        'DESKTOP_BRIDGE_TIMEOUT',
        'JoyHouse desktop host did not answer in time',
      ))
    }, timeoutMs)

    function finish(): void {
      window.clearTimeout(timer)
      window.removeEventListener('message', onMessage)
    }

    function onMessage(event: MessageEvent<unknown>): void {
      if (event.source !== window.parent || !isGatewayResponse(event.data) || event.data.id !== id) return
      finish()
      if (!event.data.ok || event.data.status === undefined) {
        reject(new JoyHouseGatewayBridgeError(
          event.data.error?.code ?? 'DESKTOP_GATEWAY_FAILED',
          event.data.error?.message ?? 'JoyHouse desktop gateway request failed',
        ))
        return
      }
      resolve(event.data.status)
    }

    window.addEventListener('message', onMessage)
    window.parent.postMessage(request, targetOrigin())
  })
}
