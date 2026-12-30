// Small shared-process boundary for the single-owner web deployment.
// No browser bundle imports this module. Never expose either secret to clients.
import { createHash, timingSafeEqual } from 'node:crypto'
import type { IncomingMessage } from 'node:http'

function equalSecret(actual: string | undefined, expected: string | undefined): boolean {
  if (!actual || !expected) return false
  const digest = (s: string) => createHash('sha256').update(s).digest()
  return timingSafeEqual(digest(actual), digest(expected))
}

const INTERNAL_ROUTES = new Set([
  '/api/config', '/api/trades', '/api/trades/settle', '/api/signals', '/api/news',
])

export function isInternalToken(value: string | null | undefined): boolean {
  return equalSecret(value ?? undefined, process.env.PO_TRADER_INTERNAL_TOKEN)
}

export function publicConfig<T extends Record<string, unknown>>(config: T) {
  const { ssid, derivToken, ...rest } = config
  // Keep the original keys but never serialize credential values to the browser.
  return { ...rest, ssid: null, derivToken: null }
}

function sameOrigin(req: IncomingMessage): boolean {
  const origin = req.headers.origin
  if (!origin) return true // non-browser clients still require owner credentials
  try {
    const parsed = new URL(origin)
    return (parsed.protocol === 'https:' || parsed.protocol === 'http:')
      && parsed.host === req.headers.host && parsed.origin === origin
  } catch { return false }
}

export function ownerBoundary(req: IncomingMessage): { ok: boolean; status: 401 | 403 | 503 } {
  let pathname: string
  try { pathname = new URL(req.url ?? '/', 'http://localhost').pathname }
  catch { return { ok: false, status: 403 } }
  // Only the isolated local engine can use this secret; never accepted on HTML/socket routes.
  const internal = req.headers['x-po-internal-token']
  const remote = req.socket.remoteAddress
  if (typeof internal === 'string' && INTERNAL_ROUTES.has(pathname)
      && (remote === '127.0.0.1' || remote === '::1' || remote === '::ffff:127.0.0.1')
      && isInternalToken(internal)) return { ok: true, status: 401 }
  const password = process.env.PO_TRADER_OWNER_PASSWORD
  if (!password || password.length < 16) return { ok: false, status: 503 }
  // Prevent authenticated browser credentials being used by a cross-origin page.
  if (!sameOrigin(req) || req.headers['sec-fetch-site'] === 'cross-site') {
    return { ok: false, status: 403 }
  }
  const username = process.env.PO_TRADER_OWNER_USER || 'owner'
  const expected = 'Basic ' + Buffer.from(username + ':' + password, 'utf8').toString('base64')
  if (!equalSecret(req.headers.authorization, expected)) return { ok: false, status: 401 }
  // Basic credentials can be cached by browsers. Require a valid Origin on
  // unsafe web requests, except trusted non-browser clients without fetch metadata.
  if (!['GET', 'HEAD', 'OPTIONS'].includes(req.method ?? 'GET')
      && !req.headers.origin && req.headers['sec-fetch-site']) return { ok: false, status: 403 }
  return { ok: true, status: 401 }
}

export function canWriteEngineRecord(headers: Headers): boolean {
  return isInternalToken(headers.get('x-po-internal-token'))
}

// Defence in depth for the quota-consuming market-data route, including a web-only
// start. No engine/internal-token access and no cross-site Basic-auth requests.
export function canRequestOtcSnapshot(headers:Headers):boolean {
  const password=process.env.PO_TRADER_OWNER_PASSWORD
  if(!password||password.length<16||headers.get('sec-fetch-site')==='cross-site')return false
  const origin=headers.get('origin')
  if(!origin&&headers.get('sec-fetch-site'))return false
  if(origin){
    try{
      const parsed=new URL(origin)
      if(!['https:','http:'].includes(parsed.protocol)||parsed.host!==headers.get('host')||parsed.origin!==origin)return false
    }catch{return false}
  }
  const user=process.env.PO_TRADER_OWNER_USER||'owner'
  return equalSecret(headers.get('authorization')??undefined,'Basic '+Buffer.from(user+':'+password,'utf8').toString('base64'))
}
