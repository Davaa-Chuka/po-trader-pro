// Fixture-only failure injection: pending DB insert during another acknowledged request.
import {test} from 'node:test'
import assert from 'node:assert/strict'
import {registerHooks,createRequire} from 'node:module'
const require=createRequire(import.meta.url)
const mock=code=>({url:'data:text/javascript,'+encodeURIComponent(code),shortCircuit:true})
globalThis.LocalServer=require('socket.io').Server
let attempts=0, writes=0
const db={async $queryRaw(){return []},async $executeRaw(){attempts++;throw Error('fixture database outage')}}
globalThis.mockPg=db
registerHooks({resolve(s,c,next){
 if(s==='socket.io')return mock('export const Server=globalThis.LocalServer')
 if(s==='ws')return mock('export default class Offline{}')
 if(s==='./src/telegram')return mock('export class TelegramBridge {config(){return {}} info(){return {}} boot(){} notifyBotStatus(){} notifySignal(){} notifyTradeOpened(){} notifyTradeSettled(){}}')
 if(s==='../../src/lib/db')return mock('export const db=globalThis.mockPg')
 if(s.startsWith('.')&&!s.endsWith('.ts'))return next(s+'.ts',c)
 return next(s,c)
}})
process.env.NODE_ENV='test';process.env.PO_TRADER_POSTGRES_URL='postgresql://fixture@127.0.0.1:55724/postgres?sslmode=disable'
globalThis.fetch=async(url,init)=>{const path=new URL(url).pathname;if(init?.method==='POST')writes++;if(path.endsWith('/config'))return Response.json({minConfidence:65});if(path.endsWith('/trades'))return Response.json({pending:[],recent:[],receipts:[],balance:10000,daily:0});return Response.json({ok:true})}
const interval=globalThis.setInterval;globalThis.setInterval=(...args)=>interval(...args).unref()
const {bootEngine}=await import('../mini-services/po-trader/index.ts')
test('background stage rejection is handled, ledger remains queued and not falsely acknowledged',async()=>{
 const boot=bootEngine();const e=boot.engine
 e.journalLoaded=true;e.posting=true
 void e.postToNext('/signals',{id:'fixture'})
 await new Promise(resolve=>setTimeout(resolve,50))
 assert.equal(attempts,1);assert.equal(writes,0)
 assert.equal(e.ledgerState().queued,1);assert.equal(e.ledgerState().error,'Journal unavailable')
})
