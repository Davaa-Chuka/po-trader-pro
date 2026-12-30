// Offline protocol and source tests only. No broker account/session or network.
import {test} from 'node:test'
import assert from 'node:assert/strict'
import {EventEmitter,once} from 'node:events'
import {createServer} from 'node:http'
import {registerHooks,createRequire} from 'node:module'
import {mkdtempSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
const require=createRequire(import.meta.url)
const instances=[]
class FakeWS extends EventEmitter{
 static OPEN=1
 readyState=1
 sent=[]
 constructor(){super();instances.push(this)}
 send(s){this.sent.push(s)}
 close(){this.readyState=3;this.emit('close',1000,Buffer.from('fake-close'))}
}
globalThis.FakeWS=FakeWS
globalThis.LocalServer=require('socket.io').Server
registerHooks({resolve(s,c,next){
 const mock=code=>({url:'data:text/javascript,'+encodeURIComponent(code),shortCircuit:true})
 if(s==='ws')return mock('export default globalThis.FakeWS')
 if(s==='socket.io')return mock('export const Server=globalThis.LocalServer')
 if(s==='./src/telegram')return mock('export class TelegramBridge {config(){return {}} info(){return {}} boot(){} notifyBotStatus(){} notifySignal(){} notifyTradeOpened(){} notifyTradeSettled(){}}')
 if(s.startsWith('.')&&!s.endsWith('.ts'))return next(s+'.ts',c)
 return next(s,c)
}})
const {PocketOptionClient}=await import('../mini-services/po-trader/src/pocket-option.ts')
const {CandleManager}=await import('../mini-services/po-trader/src/candle-manager.ts')
const {liveQuoteAllowsSignal}=await import('../src/lib/signal-provenance.ts')
const fake='42'+JSON.stringify(['auth',{session:'synthetic+session-only',isDemo:1,uid:'fixture'}])
const event=(ws,name,data)=>ws.emit('message',Buffer.from('42'+JSON.stringify([name,data])))
test('offline Pocket Option connection validates frame, rejects preauth feed and real response',()=>{
 const p=new PocketOptionClient()
 const before=instances.length
 assert.equal(PocketOptionClient.validAuthFrame(encodeURIComponent(fake)),fake)
 assert.equal(PocketOptionClient.validAuthFrame('42["openOrder",{}]'),null)
 assert.equal(PocketOptionClient.validAuthFrame(fake.replace('"isDemo":1','"isDemo":0')),null)
 assert.equal(p.connect('invalid','api-l'),false)
 assert.equal(instances.length,before)
 const ticks=[];p.on('tick',(...args)=>ticks.push(args))
 assert.equal(p.connect(fake,'api-l'),true)
 const ws=instances.at(-1)
 assert.equal(p.status().phase,'connecting')
 ws.emit('open');ws.emit('message',Buffer.from('0{"sid":"fake"}'))
 assert.deepEqual(ws.sent.slice(0,2),['40',fake])
 const epoch=Math.floor(Date.now()/1000)
 event(ws,'updateStream',['EURUSD_otc',epoch,1.23])
 assert.equal(ticks.length,0)
 event(ws,'successauth','demo')
 assert.equal(p.status().phase,'authenticated')
 event(ws,'updateStream',['EURUSD_otc',epoch,1.23])
 assert.deepEqual(ticks,[['EURUSD_otc',1.23,epoch]])
 event(ws,'successauth','real')
 assert.equal(p.status().phase,'error')
 assert.equal(p.isAuthenticated,false)
 assert.equal(p.ssid,'')
 assert.equal(JSON.stringify(p.status()).includes('synthetic+session-only'),false)
})
test('reconnect exhaustion and failure are bounded, no infinite request loop',()=>{
 const p=new PocketOptionClient()
 p.connect(fake,'api-l')
 const ws=instances.at(-1)
 p.reconnectAttempts=3 // simulate prior three reconnect attempts without external I/O
 ws.emit('close',1006,Buffer.from('fake private reason'))
 assert.equal(p.status().phase,'error')
 assert.equal(p.reconnectTimer,null)
 assert.equal(p.ssid,'')
})
test('malformed history rows do not crash or fill missing OHLC',()=>{
 const m=new CandleManager()
 const t=Math.floor(Date.now()/60000)*60-60
 m.mergeHistory('x',[null,{},[t,1,1.2,1.3,.7],[t-60,'1',2,3,.5],[NaN,1,2,3,.5]])
 assert.equal(m.count('x'),1)
 assert.equal(m.closedCandles('x')[0].time,t)
})
test('live quote presentation requires fresh authenticated timestamp only',()=>{
 assert.equal(liveQuoteAllowsSignal('live','authenticated',1000,6000),true)
 assert.equal(liveQuoteAllowsSignal('live','authenticated',1000,6001),false)
 assert.equal(liveQuoteAllowsSignal('live','connecting',1000,1001),false)
 assert.equal(liveQuoteAllowsSignal('simulation','idle',undefined,1001),true)
})
test('actual engine with fake transport requires broker-timestamped recent tick, caps history retry',async()=>{
 process.env.NODE_ENV='production'
 process.env.PO_TRADER_INTERNAL_TOKEN='local-mock-only'
 process.env.DATABASE_URL='file:'+join(mkdtempSync(join(tmpdir(),'po-feed-')),'qa.db')
 globalThis.fetch=async(url,init)=>{
  const path=new URL(url).pathname
  if(path.endsWith('/config')){
    if(init?.method==='PUT')return Response.json({ok:true,...JSON.parse(init.body)})
    return Response.json({minConfidence:65})
  }
  if(path.endsWith('/trades'))return Response.json({pending:[],recent:[],receipts:[],balance:10000,daily:0})
  return Response.json({ok:true})
 }
 const interval=globalThis.setInterval
 globalThis.setInterval=(...args)=>interval(...args).unref()
 const {bootEngine}=await import('../mini-services/po-trader/index.ts')
 const boot=bootEngine('/engine',(_req,cb)=>cb(null,true))
 const server=createServer()
 boot.attach(server);server.listen(0,'127.0.0.1');await once(server,'listening')
 const e=boot.engine
 const oldNow=Date.now
 const base=Math.floor(Date.now()/60000)*60000
 Date.now=()=>base+1200
 try{
  for(let i=0;i<150&&!e.ledgerState().ready;i++)await new Promise(r=>setTimeout(r,10))
  assert.equal(e.ledgerState().ready,true)
  e.config.newsFilter=false
  assert.equal(e.connectLive(fake,'api-l'),true)
  const ws=instances.at(-1)
  ws.emit('open')
  event(ws,'successauth','demo')
  assert.equal(e.mode,'live')
  const historyCount=()=>ws.sent.filter(s=>s.includes('load_history_period')).length
  const asset=e.chartAsset
  assert.equal(historyCount(),1)
  e.backfill(asset,2000);assert.equal(historyCount(),1)
  event(ws,'load_history_period',{asset,data:[null,[base/1000,0,0,0,0]]})
  e.backfill(asset,2000);assert.equal(historyCount(),1) // lack of progress defers retry
  let x=5,price=100
  const rand=()=>((x=x*16807%2147483647)/2147483647)
  const bars=Array.from({length:420},(_,i)=>{
   const open=price;price+=(rand()-.42)*.1
   return {time:base/1000+(i-420)*60,open,high:Math.max(open,price)+rand()*.02,low:Math.min(open,price)-rand()*.02,close:price}
  })
  e.candles.seed(asset,bars)
  assert.equal(e.scanAsset(asset),null)
  event(ws,'updateStream',[asset,base/1000+1,103])
  const sig=e.scanAsset(asset)
  assert.ok(sig);assert.equal(sig.direction,'call');assert.equal(sig.provenance.source,'live')
  assert.equal(sig.payout,0);assert.equal(e.trades.length,0)
  Date.now=()=>base+7000
  assert.equal(e.scanAsset(asset),null)
  e.disconnect()
  assert.equal(e.scanAsset(asset),null)
 }finally{Date.now=oldNow;e.po.close();await new Promise(resolve=>boot.io.close(resolve));if(server.listening)server.close();globalThis.setInterval=interval}
})
