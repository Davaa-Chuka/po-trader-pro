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
test('synthetic T-20 previews never create orders or receipts',async t=>{
 const writes=[]
 process.env.NODE_ENV='production'
 process.env.PO_TRADER_INTERNAL_TOKEN='local-mock-only'
 process.env.DATABASE_URL='file:'+join(mkdtempSync(join(tmpdir(),'po-feed-')),'qa.db')
 globalThis.fetch=async(url,init)=>{
  const path=new URL(url).pathname
  if(path.endsWith('/config')){
    if(init?.method==='PUT')return Response.json({ok:true,...JSON.parse(init.body)})
    return Response.json({minConfidence:65})
  }
  if(path.endsWith('/signals')){
   const signal=JSON.parse(init.body)
   writes.push(signal)
   return Response.json({ok:true,id:signal.id,signal})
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
 let base=Math.floor(Date.now()/60000)*60000
 Date.now=()=>base+1200
 try{
  for(let i=0;i<150&&!e.ledgerState().ready;i++)await new Promise(r=>setTimeout(r,10))
  assert.equal(e.ledgerState().ready,true)
  e.config.newsFilter=false
  await e.waitForSettings()
  e.startSimulation()
  e.sim.stop()
  const asset=e.chartAsset
  e.config.selectedAssets=[asset]
  e.config.newsFilter=false
  e.botRunning=true
  const events=[]
  const emit=e.broadcast.bind(e)
  e.broadcast=(name,data)=>{if(name==='preview:list')events.push(structuredClone(data));emit(name,data)}
  for(const scenario of ['call','put','gap','stale','missing','threshold','late','late history','risk','settings','stop','rollover','switch']){
   await t.test(scenario,async()=>{
    e.botRunning=true
    base=1800000000000+events.length*900000
    const sign=scenario==='put'?-1:1
    const seconds=scenario==='put'?120:scenario==='call'?60:300
    e.config.expirySeconds=seconds
    e.config.minConfidence=scenario==='threshold'?95:65
    let x=5,price=100
    const rand=()=>((x=x*16807%2147483647)/2147483647)
    const bars=Array.from({length:420},(_,i)=>{
      const open=price;price+=sign*(rand()-.42)*.1
      return {time:base/1000+(i-419)*60,open,high:Math.max(open,price)+rand()*.02,low:Math.min(open,price)-rand()*.02,close:price}
    })
    const c=bars.pop()
    const delayed=scenario==='late history'?bars.pop():null
    if(scenario==='missing')bars.pop()
    Date.now=()=>base
    e.candles.seed(asset,bars)
    const before=events.length
    for(let i=0;i<=40;i++){
      if((scenario==='gap'&&i>10&&i<24)||(scenario==='stale'&&i>30))continue
      Date.now=()=>base+i*1000
      e.sim.onTick(asset,[c.open,c.high,c.low][i]??c.close)
      if(i===39)e.botTick()
    }
    assert.equal(events.length,before)
    Date.now=()=>base+40000
    if(scenario==='late'){Date.now=()=>base+40200;e.sim.onTick(asset,999)}
    if(delayed){Date.now=()=>base+40400;e.candles.mergeCandles(asset,[delayed])}
    if(scenario==='risk')e.cooldownUntil.set(asset,base+50000)
    e.botTick();e.botTick()
    assert.equal(events.length,before+1)
    const p=events.at(-1)[0]
    assert.equal(p.entryAt,base+60000)
    assert.equal(p.expiresAt,p.entryAt+seconds*1000)
    assert.equal(p.asOf,base+40000)
    assert.equal(p.source,'simulation')
    assert.equal(p.decision,['gap','stale','missing','threshold','risk','late history'].includes(scenario)?'WAIT':sign===1?'CALL':'PUT')
    if(scenario==='late')assert.equal(p.price,c.close)
    assert.equal(writes.some(w=>w.id===p.id),false)
    assert.equal(e.trades.length,0)
    if(scenario==='rollover'){
      for(let i=41;i<=61;i++){
        Date.now=()=>base+i*1000
        e.sim.onTick(asset,c.close)
        e.botTick()
      }
      const final=e.scanAsset(asset)
      assert.ok(final)
      assert.equal(final.entryAt,p.entryAt)
      assert.notEqual(final.id,p.id)
      assert.equal(events.at(-1)[0].state,'ended')
      assert.equal(e.trades.length,0)
      return
    }
    if(scenario==='switch')e.disconnect()
    else if(scenario==='settings')await e.updateSettings({minConfidence:66})
    else if(scenario==='stop')e.stopBot()
    else {Date.now=()=>base+46000;e.botTick()}
    if(p.decision!=='WAIT'){
      assert.equal(events.at(-1)[0].state,'invalidated')
      assert.equal(events.at(-1)[0].id,p.id)
      assert.equal(events.at(-1)[0].decision,p.decision)
    }
    Date.now=()=>base+60000;e.botTick()
   })
  }
 }finally{Date.now=oldNow;e.sim.stop();await new Promise(resolve=>boot.io.close(resolve));if(server.listening)server.close();globalThis.setInterval=interval}
})
