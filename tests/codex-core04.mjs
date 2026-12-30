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
const start=1800000000000
const bar={time:start/1000,open:99,high:104,low:98,close:103}
for(const scenario of ['late','poll','gap','reconnect'])test(scenario+' cannot finalize a partial minute',t=>{
 const m=new CandleManager()
 t.mock.method(Date,'now',()=>start+50000)
 if(scenario==='poll')m.mergeCandles('X',[bar])
 if(scenario==='gap')m.tick('X',89,start)
 if(scenario==='reconnect')m.tick('X',89,start-125000)
 Date.now.mock.mockImplementation(()=>start+60000)
 m.tick('X',100,start+55000)
 m.tick('X',101,start+60000)
 assert.deepEqual(m.closedCandles('X'),[])
 m.mergeCandles('X',[bar])
 m.mergeCandles('X',[{...bar,close:100}])
 assert.deepEqual(m.analysisWindow('X'),[bar])
})
test('endpoint ticks alone cannot prove interior coverage or block final history',t=>{
 t.mock.method(Date,'now',()=>start+60000)
 const m=new CandleManager()
 for(const offset of [0,59000,60000])m.tick('X',100,start+offset)
 assert.deepEqual(m.analysisWindow('X'),[])
 m.mergeCandles('X',[bar])
 assert.deepEqual(m.analysisWindow('X'),[bar])
})
test('continuous local simulation includes elapsed startup prefix and rejects a pause',async t=>{
 const {MarketSimulator}=await import('../mini-services/po-trader/src/simulator.ts')
 const sim=new MarketSimulator(),m=new CandleManager(),a='EURUSD_otc'
 t.mock.method(Date,'now',()=>start+55000)
 sim.start()
 try{
  const seed=sim.history(a,120,true)
  m.seed(a,seed)
  assert.equal(m.formingCandle(a)?.time,start/1000)
  Date.now.mock.mockImplementation(()=>start+180000)
  for(let i=55500;i<=120000;i+=500)m.tick(a,sim.currentPrice(a),start+i,'simulation')
  assert.equal(m.analysisWindow(a).length,122)
  m.tick(a,1,start+179500,'simulation')
  m.tick(a,1,start+180000,'simulation')
  assert.equal(m.analysisWindow(a).length,122)
 }finally{sim.stop()}
})
test('engine waits for broker close, repairs full cache and refuses expired scan',async()=>{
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
  const older=Array.from({length:100},(_,i)=>({...bars[0],time:bars[0].time-(100-i)*60}))
  e.candles.seed(asset,[...older,...bars.slice(0,-1)])
  Date.now=()=>base-4000
  event(ws,'updateStream',[asset,base/1000-4,101])
  Date.now=()=>base+1000
  event(ws,'updateStream',[asset,base/1000+1,103])
  assert.equal(e.candles.count(asset),519)
  assert.equal(e.scanAsset(asset),null)
  Date.now=()=>base+32000
  e.backfill(asset,500)
  assert.equal(historyCount(),2)
  const c=bars.at(-1)
  event(ws,"load_history_period",{asset,data:[[c.time,99,99,99,99]]})
  assert.equal(e.candles.count(asset),519)
  event(ws,'load_history_period',{asset,data:[[c.time,c.open,c.close,c.high,c.low],[c.time+60,103,103,103,103]]})
  assert.deepEqual(e.candles.analysisWindow(asset).at(-1),c)
  event(ws,'updateStream',[asset,base/1000+32,103])
  e.config.expirySeconds=30
  assert.equal(e.scanAsset(asset),null)
  e.config.expirySeconds=60
  const signal=e.scanAsset(asset)
  assert.equal(signal?.entryAt,base)
  assert.equal(signal?.createdAt,base+32000)
  const bias=e.newsBiasForAsset
  e.newsBiasForAsset=()=>{Date.now=()=>base+60000;return null}
  assert.equal(e.scanAsset(asset)?.direction,undefined)
  e.newsBiasForAsset=bias
  Date.now=()=>base+60000
  event(ws,'updateStream',[asset,base/1000+60,103])
  assert.equal(e.scanAsset(asset),null)
 }finally{Date.now=oldNow;e.po.close();await new Promise(resolve=>boot.io.close(resolve));if(server.listening)server.close();globalThis.setInterval=interval}
})
test('delayed broker snapshot cannot finalize its own trailing open minute',t=>{
 t.mock.method(Date,'now',()=>start+60000)
 const m=new CandleManager()
 m.mergeCandles('X',[{...bar,close:99},{...bar,time:bar.time+60,low:999}],true)
 assert.equal(m.count('X'),0)
 m.mergeCandles('X',[bar,{...bar,time:bar.time+60}],true)
 assert.deepEqual(m.analysisWindow('X'),[bar])
})
test('simulation startup crossing a minute cannot silently close a stale prefix',t=>{
 t.mock.method(Date,'now',()=>start+60000)
 const m=new CandleManager()
 m.seed('X',[bar],start+55000)
 m.tick('X',101,start+60000,'simulation')
 assert.equal(m.count('X'),0)
})
