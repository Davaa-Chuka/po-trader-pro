// Node 24. No broker transport or Telegram reads. Real loopback Socket.IO.
import {registerHooks,createRequire} from 'node:module'
import {mkdtempSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {setTimeout as delay} from 'node:timers/promises'
import {createServer} from 'node:http'
import {once} from 'node:events'
import assert from 'node:assert/strict'
import {test} from 'node:test'
const require=createRequire(import.meta.url)
const {io}=require('socket.io-client')
const serverModule=require('socket.io')
globalThis.mockServer=serverModule.Server
registerHooks({resolve(s,c,next) {
 const mock=source=>({url:'data:text/javascript,'+encodeURIComponent(source),shortCircuit:true})
 if(s==='socket.io') return mock('export const Server=globalThis.mockServer')
 if(s==='ws') return mock('export default class Blocked { constructor(){throw Error("offline")} }')
 if(s==='./src/telegram') return mock(`export class TelegramBridge {
  config(){return {token:'tg-fake'}}
  info(){return {config:this.config()}}
  boot(){} notifyBotStatus(){} notifySignal(){} notifyTradeOpened(){} notifyTradeSettled(){}
 }`)
 if(s.startsWith('.')&&!s.endsWith('.ts')) return next(s+'.ts',c)
 return next(s,c)
}})
test('owner boundary, signal-only scan, isolated simulation order and expiry',async t=>{
 process.env.NODE_ENV='production'
 process.env.PO_TRADER_INTERNAL_TOKEN='internal-fake'
 process.env.DATABASE_URL='file:'+join(mkdtempSync(join(tmpdir(),'d29-socket-')),'fixture.db')
 const headers=[],orders=new Map(),receipts=new Map()
 const valid={pending:[],recent:[],receipts:[],balance:10000,daily:0}
 let recovery={}
 const wait=async predicate=>{
   for(let i=0;i<200;i++){if(predicate())return;await delay(5)}
   assert.fail('timeout: '+predicate)
 }
 globalThis.fetch=async(url,init)=>{
  headers.push(init.headers.get('x-po-internal-token'))
  if(url.endsWith('/trades?recovery=1')) return Response.json(recovery)
  if(!init.body) return Response.json(url.endsWith('/config')?{ssid:'po-fake',derivToken:'deriv-fake',autoTrade:true}:{})
  const row=JSON.parse(init.body)
  if(url.endsWith('/config')) return Response.json({ok:true,...row,ssid:null,derivToken:null})
  if(url.endsWith('/signals')){
    receipts.set(row.id,row)
    return Response.json({ok:true,id:row.id,signal:row})
  }
  if(url.endsWith('/trades/settle')) assert.ok(orders.has(row.id))
  else assert.equal(row.lifecycle,'OPEN')
  const trade={...orders.get(row.id),...row}
  orders.set(row.id,trade)
  return Response.json({ok:true,id:trade.id,trade})
 }
 const interval=globalThis.setInterval
 globalThis.setInterval=(...a)=>interval(...a).unref()
 const {bootEngine}=await import('../mini-services/po-trader/index.ts')
 assert.throws(()=>bootEngine('/engine'),/authentication/)
 const boot=bootEngine('/engine',(req,done)=>done(null,req.headers.owner==='yes'))
 const e=boot.engine
 const server=createServer()
 boot.attach(server)
 server.listen(0,'127.0.0.1')
 await once(server,'listening')
 const client=owner=>io('http://127.0.0.1:'+server.address().port,{path:'/engine',extraHeaders:{owner},transports:['websocket'],reconnection:false,forceNew:true})
 const denied=client('no')
 const now=Date.now
 const boundary=1800000000000
 Date.now=()=>boundary+1500
 t.after(()=>{Date.now=now;e.sim.stop();denied.close();boot.io.close();server.close()})
 await new Promise(resolve=>denied.once('connect_error',resolve))
 const socket=client('yes')
 t.after(()=>socket.close())
 const [state]=await once(socket,'state')
 assert.equal(state.config.autoTrade,false)
 assert.doesNotMatch(JSON.stringify(state),/-fake/)
 const send=(name,data={})=>socket.timeout(3000).emitWithAck(name,data)
 assert.equal((await send('sim:start')).ok,true)
 const asset=e.chartAsset
 const update=await send('config:update',{selectedAssets:[asset],newsFilter:false,minConfidence:50})
 assert.doesNotMatch(JSON.stringify(update),/-fake/)
 assert.doesNotMatch(JSON.stringify(await send('tg:config')),/-fake/)
 assert.equal((await send('config:update',{demoMode:false})).ok,false)
 const bars=Array.from({length:420},(_,i)=>({time:boundary/1000+(i-420)*60,open:940-i,high:941-i,low:939-i,close:939-i}))
 e.sim.stop()
 e.candles.seed(asset,bars)
 e.sim.onTick(asset,520)
 await wait(()=>!e.recovering)
 assert.equal(e.ledgerState().ready,false)
 await send('config:update',{autoTrade:true})
 assert.equal((await send('trade:manual',{asset,direction:'call'})).ok,false)
 assert.equal((await send('signal:scan',{asset})).decision,'WAIT')
 recovery={...valid,pending:[{id:'broken'}]}
 assert.equal((await send('ledger:retry')).ready,false)
 assert.equal(orders.size,0)
 recovery=valid
 assert.equal((await send('ledger:retry')).ready,true)
 await send('config:update',{autoTrade:false})
 assert.equal((await send('bot:start')).ok,true)
 e.botTick()
 await wait(()=>e.signals.length>0)
 assert.equal(receipts.size,1)
 assert.ok(e.signals.length,'expected a synthetic signal')
 assert.equal(e.trades.length,0)
 assert.equal(e.signals[0].entryAt,boundary)
 assert.equal((await send('backtest:run',{asset,expirySeconds:30})).ok,false)
 assert.equal((await send('backtest:run',{asset,count:310})).result.candles,310)
 const order={asset,direction:'call',amount:1,expiry:60}
 assert.equal((await send('trade:manual',order)).ok,false)
 assert.equal((await send('config:update',{autoTrade:true})).ok,true)
 assert.equal((await send('trade:manual',{...order,amount:-1})).ok,false)
 assert.equal((await send('trade:manual',order)).ok,true)
 assert.equal((await send('trade:manual',order)).ok,false)
 const second=[...e.assets.keys()].find(a=>a!==asset)
 e.sim.onTick(second,100)
 e.simBalance.demo=1.5
 assert.equal((await send('trade:manual',{...order,asset:second})).ok,false)
 e.simBalance.demo=10000
 Date.now=()=>boundary+61000
 e.sim.onTick(asset,521)
 Date.now=()=>boundary+62000
 e.sim.onTick(asset,500)
 e.settleDueTrades()
 e.settleDueTrades()
 await wait(()=>e.trades[0].lifecycle==='SETTLED')
 assert.equal(orders.get(e.trades[0].id).closePrice,521)
 assert.equal(e.trades[0].closePrice,521)
 assert.equal(e.trades[0].lifecycle,'SETTLED')
 assert.equal(e.simBalance.demo,10000+e.trades[0].payout/100)
 const unknown=e.placeTrade(asset,'call',1,30,'manual')
 assert.ok(unknown)
 await wait(()=>unknown.lifecycle==='OPEN')
 Date.now=()=>boundary+95000
 e.settleDueTrades()
 await wait(()=>orders.get(unknown.id)?.lifecycle==='UNKNOWN')
 assert.equal(unknown.lifecycle,'UNKNOWN')
 assert.equal(unknown.closePrice,undefined)
 assert.ok(headers.length && headers.every(h=>h==='internal-fake'))
})

test('offline broker mocks ignore ambiguous ticks and lock order transports',async()=>{
 const {PocketOptionClient}=await import('../mini-services/po-trader/src/pocket-option.ts')
 const {DerivClient}=await import('../mini-services/po-trader/src/deriv.ts')
 const po=new PocketOptionClient(), deriv=new DerivClient()
 const received=[]
 po.on('tick',(...args)=>received.push(args))
 po.handleSocketIOMessage('42["updateStream",["X",1.2]]')
 po.handleSocketIOMessage('42["updateStream",["X",120,1.2]]')
 assert.equal(received.length,0)
 const epoch=Math.floor(Date.now()/1000)
 const tick='42'+JSON.stringify(['updateStream',['X',epoch,1.2]])
 po.handleSocketIOMessage(tick)
 assert.equal(received.length,0)
 po.handleSocketIOMessage('42["successauth","demo"]')
 po.handleSocketIOMessage(tick)
 assert.deepEqual(received,[['X',1.2,epoch]])
 const rejected=[]
 po.on('orderFailed',r=>rejected.push(r.reason))
 po.openOrder({requestId:5,isDemo:true,asset:'X',amount:1,time:60,action:'call'})
 assert.deepEqual(rejected,['Broker orders locked'])
 await assert.rejects(deriv.raw({buy:1}),/locked/)
 assert.equal(deriv.reqQueue.length,0)
})
