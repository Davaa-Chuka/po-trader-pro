import { test } from 'node:test'
import assert from 'node:assert/strict'
import type { IncomingMessage } from 'node:http'
import { ownerBoundary, isInternalToken, publicConfig, canWriteEngineRecord } from '../src/lib/owner-auth.ts'

const examplePassword = 'local-test-password-not-a-real-credential'
const exampleToken = 'local-test-internal-token-not-a-real-credential'
const authorization = 'Basic ' + Buffer.from('owner:' + examplePassword).toString('base64')
function req(headers: Record<string, string> = {}, url = '/', remoteAddress = '192.0.2.1', method = 'GET') {
  return { headers: { host: 'example.test', ...headers }, url, socket: { remoteAddress }, method } as unknown as IncomingMessage
}
test('owner boundary is closed when password is absent or too short', () => {
  delete process.env.PO_TRADER_OWNER_PASSWORD
  assert.equal(ownerBoundary(req()).status, 503)
  process.env.PO_TRADER_OWNER_PASSWORD = 'short'
  assert.equal(ownerBoundary(req({ authorization })).ok, false)
  process.env.PO_TRADER_OWNER_PASSWORD = examplePassword
})
test('reject missing or invalid credentials; accept correct credential', () => {
  assert.deepEqual(ownerBoundary(req()), { ok: false, status: 401 })
  assert.equal(ownerBoundary(req({ authorization: 'Basic Zm9vOmJhcg==' })).ok, false)
  assert.equal(ownerBoundary(req({ authorization })).ok, true)
})
test('browser cross-origin requests and socket handshake fail closed', () => {
  assert.equal(ownerBoundary(req({ authorization, origin: 'https://evil.test' }, '/engine')).status, 403)
  assert.equal(ownerBoundary(req({ authorization, 'sec-fetch-site': 'cross-site' }, '/api/config')).status, 403)
  assert.equal(ownerBoundary(req({ authorization, origin: 'https://example.test' }, '/engine')).ok, true)
})
test('browser unsafe request must include same-origin evidence', () => {
  assert.equal(ownerBoundary(req({ authorization, 'sec-fetch-site': 'same-origin' }, '/api/config', '192.0.2.1', 'PUT')).ok, false)
  assert.equal(ownerBoundary(req({ authorization, 'sec-fetch-site': 'same-origin', origin: 'https://example.test' }, '/api/config', '192.0.2.1', 'PUT')).ok, true)
})
test('internal token permits only loopback engine routes; never browser or socket', () => {
  process.env.PO_TRADER_INTERNAL_TOKEN = exampleToken
  const h = { 'x-po-internal-token': exampleToken }
  assert.equal(ownerBoundary(req(h, '/api/config', '127.0.0.1')).ok, true)
  assert.equal(ownerBoundary(req(h, '/api/config', '192.0.2.1')).ok, false)
  assert.equal(ownerBoundary(req(h, '/engine', '127.0.0.1')).ok, false)
  assert.equal(ownerBoundary(req(h, '/api/strategy/generate', '127.0.0.1')).ok, false)
  assert.equal(isInternalToken('wrong'), false)
  assert.equal(canWriteEngineRecord(new Headers(h)), true)
  assert.equal(canWriteEngineRecord(new Headers({ authorization })), false)
})
test('public settings response preserves nonsecret fields without secret values', () => {
  const raw = { ssid: 'synthetic-secret-a', derivToken: 'synthetic-secret-b', demoMode: true, minConfidence: 70 }
  const publicData = publicConfig(raw)
  assert.deepEqual(publicData, { ssid: null, derivToken: null, demoMode: true, minConfidence: 70 })
  assert.equal(raw.ssid, 'synthetic-secret-a')
})
test('invalid request URL fails closed without throwing', () => {
  assert.deepEqual(ownerBoundary(req({ authorization }, 'http://[')), { ok: false, status: 403 })
})
