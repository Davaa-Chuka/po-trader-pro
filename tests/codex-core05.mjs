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
const fake='42'+JSON.stringify(['auth',{session:'synthetic+session-only',isDemo:1,uid:'fixture'}])
const event=(ws,name,data)=>ws.emit('message',Buffer.from('42'+JSON.stringify([name,data])))

test('automatic SIGNAL ONLY waits for source final without repeating history or receipts',async t=>{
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

  await e.waitForSettings()
  const received=[]
  const register=e.registerSignal.bind(e)
  e.registerSignal=s=>{received.push(s);register(s)}
  for(const scenario of ['duplicate','partial','manual','stale quote','expiry','next minute','settings','stop','disconnect','deriv']){
   await t.test(scenario,async()=>{
    base+=120000
    Date.now=()=>base+1000
    e.config.selectedAssets=[asset]
    e.config.expirySeconds=scenario==='expiry'?30:60
    e.config.autoTrade=false
    e.botRunning=true
    const before=writes.length, calls=received.length, requests=historyCount()
    const deriv=scenario==='deriv'
    if(deriv){
      e.mode='deriv'
      e.deriv.connected=true
      e.deriv.watch=()=>{}
      e.assets.get(asset).open=true
    }
    let x=5,price=100
    const rand=()=>((x=x*16807%2147483647)/2147483647)
    const bars=Array.from({length:420},(_,i)=>{
     const open=price;price+=(rand()-.42)*.1
     return {time:base/1000+(i-420)*60,open,high:Math.max(open,price)+rand()*.02,low:Math.min(open,price)-rand()*.02,close:price}
    })
    const older=Array.from({length:100},(_,i)=>({...bars[0],time:bars[0].time-(100-i)*60}))
    e.candles.seed(asset,[...older,...bars.slice(0,-1)])

    const tick=()=>event(ws,'updateStream',[asset,Date.now()/1000,103])
    if(!deriv)tick()
    e.botTick()
    assert.equal(received.length,calls)
    const c=bars.at(-1)
    const data=[[c.time,c.open,c.close,c.high,c.low],[c.time+60,103,103,103,103]]
    const final=()=>deriv?e.deriv.emit('candles',asset,[c,{...c,time:c.time+60}],0):event(ws,'load_history_period',{asset,data})
    if(scenario==='stop'){e.stopBot();e.botRunning=true}
    if(scenario==='settings')assert.ok(await e.updateSettings({minConfidence:66}))
    if(scenario==='disconnect')e.disconnect()
    const delay=({'expiry':30000,'next minute':60000,'stale quote':8000})[scenario]??2000
    Date.now=()=>base+delay
    if(scenario==='partial'){
     event(ws,'load_history_period',{asset,data:data.slice(0,1)})
     e.botTick()
     assert.equal(received.length,calls)
    }
    final()
    if(['expiry','next minute','duplicate'].includes(scenario))tick()
    if(scenario==='duplicate')assert.ok(e.scanAsset(asset))
    if(scenario==='stale quote'){
      e.botTick()
      assert.equal(received.length,calls)
      tick()
    }
    if(scenario==='manual'){
      const manual=e.scanAsset(asset)
      assert.ok(manual)
      e.registerSignal(manual)
    }
    e.botTick()
    final()
    e.botTick()
    const expected=Number(['duplicate','partial','manual','stale quote','deriv'].includes(scenario))
    assert.equal(received.length-calls,expected)
    if(expected){
      const sig=received.at(-1)
      assert.equal(sig.entryAt,base)
      assert.equal(sig.provenance.source,deriv?'deriv':'live')
      assert.ok(await e.receiptSaved(sig.id))
      assert.equal(writes.at(-1).id,sig.id)
      assert.equal(e.signals.filter(s=>s.id===sig.id).length,1)
    }
    assert.equal(writes.length-before,expected)
    assert.equal(historyCount(),requests+(deriv?0:1))
    assert.equal(e.trades.length,0)
   })
  }
 }finally{Date.now=oldNow;e.po.close();await new Promise(resolve=>boot.io.close(resolve));if(server.listening)server.close();globalThis.setInterval=interval}
})
