import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, readFileSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { TelegramBridge } from '../mini-services/po-trader/src/telegram.ts'

// Offline fixture only: no real Telegram token, network or customer files.
const token = '123456789:synthetic-test-token-123456789'
const chatId = '123456789'
function fixture() {
  const dir = mkdtempSync(join(tmpdir(), 'po-tg-'))
  const path = join(dir, 'cfg.json')
  const bridge = new TelegramBridge(path)
  const cleanup = () => rmSync(dir, { recursive: true, force: true })
  return { bridge, dir, path, cleanup }
}
test('explicit private binding, atomic 0600 persistence; UI readback excludes secrets', () => {
  const f = fixture()
  try {
    assert.equal(f.bridge.setConfig({ token, chatId }).ok, true)
    assert.equal(statSync(f.path).mode & 0o777, 0o600)
    assert.equal(JSON.parse(readFileSync(f.path,'utf8')).token, token)
    const config = f.bridge.config()
    assert.equal(config.token, token) // local log-redactor retains access
    assert.equal(config.chatId, chatId)
    assert.ok(!JSON.stringify(config).includes(token))
    assert.ok(!JSON.stringify(config).includes(chatId))
    assert.ok(!JSON.stringify(f.bridge.info()).includes(token))
    assert.ok(!JSON.stringify(f.bridge.info()).includes(chatId))
    assert.equal(f.bridge.info().configured, true)
    assert.equal(f.bridge.setConfig({ minConfidence: 82 }).ok, true)
    assert.equal(f.bridge.config().token, token)
    assert.equal(f.bridge.config().chatId, chatId)
    assert.equal(f.bridge.config().minConfidence, 82)
  } finally { f.cleanup() }
})
test('reject auto-adopt, group or malformed credential configuration without network', () => {
  const f = fixture()
  try {
    assert.equal(f.bridge.setConfig({enabled:true, token}).ok,false)
    assert.equal(f.bridge.setConfig({token,chatId:'-100123456'}).ok,false)
    assert.equal(f.bridge.setConfig({token:'../escape',chatId}).ok,false)
    assert.equal(f.bridge.info().configured,false)
    assert.equal(f.bridge.info().polling,false)
  } finally { f.cleanup() }
})
test('failed save does not replace live configuration or falsely ACK', () => {
  const f = fixture()
  try {
    assert.equal(f.bridge.setConfig({ token, chatId }).ok,true)
    f.cleanup()
    assert.equal(f.bridge.setConfig({minConfidence:90}).ok,false)
    assert.equal(f.bridge.config().minConfidence,75)
    assert.equal(f.bridge.config().token,token)
  } finally { f.cleanup() }
})
test('remote /start is confined to local demo simulation and chat must be explicit', () => {
  const f = fixture()
  let started = 0
  try {
    const b = f.bridge as unknown as { host: unknown; cfg: Record<string, unknown>; status:Record<string,unknown>; onMessage: (msg:unknown)=>void; handleCommand:(cmd:string)=>string; send:(s:string)=>void }
    let mode='live'; let accountType='real'
    b.host = { snapshot:()=>({ mode, accountType }), startBot:()=>{started++;return true}, broadcast:()=>{}, log:()=>{} }
    b.cfg = { token, chatId, enabled:true }
    b.status.polling=true
    b.send=()=>{}
    const message={chat:{id:chatId,type:'private'},from:{id:chatId,is_bot:false},text:'/start'}
    b.onMessage(message)
    assert.equal(started,0)
    mode='simulation';accountType='demo'
    b.onMessage({...message,chat:{...message.chat,type:'group'}})
    b.onMessage({...message,from:{id:'987654321',is_bot:false}})
    assert.equal(started,0)
    b.onMessage(message)
    assert.equal(started,1)
  } finally { f.cleanup() }
})
