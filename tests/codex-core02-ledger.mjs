// Node 24, isolated generated Prisma client + baseline SQLite DDL in CORE02_QA.
import { registerHooks,createRequire } from 'node:module'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { DatabaseSync } from 'node:sqlite'
import { readFileSync,mkdtempSync,writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { createServer } from 'node:http'
import { once } from 'node:events'
import { setTimeout as delay } from 'node:timers/promises'
import { test } from 'node:test'
import assert from 'node:assert/strict'
const require=createRequire(import.meta.url)
const qa=process.env.CORE02_QA
const worker=process.argv[2]==='--fault-worker'
const phase=worker?process.argv[3]:null
if(worker) assert.match(process.argv[4],/^fault-[a-zA-Z0-9]+$/)
const sqlite=join(worker?join(qa,process.argv[4]):mkdtempSync(join(qa,'test-')),'sim.db')
if(phase!=='restart'){
const raw=new DatabaseSync(sqlite)
raw.exec(readFileSync(join(qa,'base.sql'),'utf8'))
raw.exec("INSERT INTO Trade(id,asset,direction,amount,status,profit) VALUES('old','X','put',1,'win',999),('pending','X','call',200,'open',0)")
raw.exec("INSERT INTO Signal(id,asset,direction,confidence,indicators) VALUES('old','X','call',50,'{ \"original\": true }')")
raw.exec(readFileSync(new URL('../prisma/migrations/2026122902_receipts/migration.sql',import.meta.url),'utf8'))
raw.close()
}
process.env.DATABASE_URL='file:'+sqlite
process.env.NODE_ENV='production'
process.env.PO_TRADER_INTERNAL_TOKEN='local-fake-test'
const { PrismaClient }=require(join(qa,'generated'))
const db=globalThis.testDb=new PrismaClient()
if(phase!=='restart') await db.botConfig.create({data:{id:'main',ssid:'po-fake',derivToken:'deriv-fake',autoTrade:true}})

const { io }=require('socket.io-client')
globalThis.Server=require('socket.io').Server
globalThis.next=require('next/server')
globalThis.validator=require('zod').z
registerHooks({resolve(s,c,next) {
  const mock=code=>({url:'data:text/javascript,'+encodeURIComponent(code),shortCircuit:true})
  if(s==='socket.io')return mock('export const Server=globalThis.Server')
  if(s==='ws')return mock('export default class Offline{constructor(){throw Error("offline")}}')
  if(s==='./src/telegram')return mock(`export class TelegramBridge {
    config(){return {}} info(){return {}} boot(){} notifyBotStatus(){} notifySignal(){} notifyTradeOpened(){} notifyTradeSettled(){}
  }`)
  if(s==='next/server')return mock('export const {NextRequest,NextResponse}=globalThis.next')
  if(s==='zod')return mock('export const z=globalThis.validator')
  if(s==='@/lib/db')return mock('export const db=globalThis.testDb')
  if(s==='@/lib/owner-auth')return {url:new URL('../src/lib/owner-auth.ts',import.meta.url).href,shortCircuit:true}
  if(s.startsWith('.') && !s.endsWith('.ts') && c.parentURL?.startsWith(new URL('../',import.meta.url).href) && !c.parentURL.includes('node_modules')) return next(s+'.ts',c)
  return next(s,c)
}})
const routes={}
for(const name of ['signals','trades','trades/settle','stats','config']) routes['/api/'+name]=await import('../src/app/api/'+name+'/route.ts')
const start=1800000000000
let clock=start+(phase==='restart'?90000:1200)
Date.now=()=>clock
const requests=[]
let drop=false
let dropConfig=false
globalThis.fetch=async (url,init={})=>{
  const req=new next.NextRequest(url,init)
  const key=req.nextUrl.pathname
  if(init.headers instanceof Headers) assert.equal(init.headers.get('x-po-internal-token'),process.env.PO_TRADER_INTERNAL_TOKEN)
  if(key==='/api/news')return Response.json({ok:true,aiAvailable:false})
  if(dropConfig&&key==='/api/config'&&req.method==='PUT'){dropConfig=false;return Response.json({error:'fixture unavailable'},{status:503})}
  assert.ok(routes[key],key)
  if(init.body) requests.push([key,JSON.parse(init.body)])
  if (phase==='open-before' && key==='/api/trades' && req.method==='POST') process.exit(73)
  if (phase==='exit-before' && key==='/api/trades/settle') process.exit(73)
  const result=await routes[key][req.method](req)
  if (phase==='exit-after' && key==='/api/trades/settle' && result.ok) process.exit(73)
  if(drop && key==='/api/trades' && req.method==='POST'){drop=false;throw Error('lost reply')}
  return result
}
const internal={'x-po-internal-token':'local-fake-test'}
const post=(key,body,headers=internal)=>fetch('http://localhost'+key,{method:'POST',headers,body:JSON.stringify(body)})
const get=async path=>(await fetch('http://localhost/api/'+path,{headers:internal})).json()
const wait=async predicate=>{
  for(let i=0;i<500;i++){if(await predicate())return;await delay(10)}
  throw Error('timed out waiting for '+predicate)
}
function fixture(sign){
  let x=5,price=100
  const rand=()=>((x=x*16807%2147483647)/2147483647)
  return Array.from({length:420},(_,i)=>{
    const open=price
    price+=sign*(rand()-.42)*.1
    return {time:start/1000+(i-420)*60,open,high:Math.max(open,price)+rand()*.02,low:Math.min(open,price)-rand()*.02,close:price}
  })
}
const interval=globalThis.setInterval
globalThis.setInterval=(...a)=>interval(...a).unref()
const {bootEngine}=await import('../mini-services/po-trader/index.ts')
assert.throws(()=>bootEngine('/engine'),/authentication/)
const boot=bootEngine('/engine',(req,done)=>done(null,req.headers.owner==='yes'))
const e=boot.engine
const server=createServer()
boot.attach(server)
if(worker) {
  await wait(()=>e.ledgerState().ready)
  if(phase==='analytics'){
    const {DEMO_LEDGER}=await import('../mini-services/po-trader/src/types.ts')
    const openTime=new Date(start-120000),expiresAt=new Date(start-60000)
    const row=(n,status,closePrice,profit)=>({...DEMO_LEDGER,id:'sim-analytics-'+n,requestId:'analytics-'+n,signalId:'synthetic-analytics-'+n,
      source:'manual',asset:'EURUSD_otc',direction:'call',amount:1,payout:92,expirySeconds:60,openTime,quoteAt:openTime,expiresAt,
      closeTime:expiresAt,exitQuoteAt:expiresAt,closePrice,openPrice:100,lifecycle:'SETTLED',status,profit,confidence:70,isDemo:true})
    await db.trade.createMany({data:[row(1,'win',101,.92),row(2,'draw',100,0)]})
    let stats=await get('stats')
    assert.equal(stats.winRate,100);assert.equal(stats.direction.call.decided,1);assert.equal(stats.source.manual.decided,1)
    assert.equal(stats.risk.profitFactor,null);assert.equal(stats.risk.noLosses,true)
    await db.trade.create({data:row(3,'loss',99,-1)})
    stats=await get('stats')
    assert.equal(stats.totalTrades,3);assert.equal(stats.draws,1);assert.equal(stats.winRate,50)
    assert.equal(stats.direction.call.decided,2);assert.equal(stats.source.manual.decided,2)
    assert.equal(stats.risk.profitFactor,.92);assert.equal(stats.risk.noLosses,false)
    assert.equal(stats.calibration[0].trades,2);assert.equal(stats.calibration[0].wr,50)
    console.log('Simulation stats exclude draws consistently and no-loss ratio undefined')
    await db.$disconnect();process.exit(0)
  }
  if(phase==='journal-denial'){
    e.startSimulation();e.sim.stop();e.config.autoTrade=true
    e.sim.onTick('EURUSD_otc',100)
    const originalUrl=process.env.DATABASE_URL
    process.env.DATABASE_URL='file:'+join(qa,'missing-parent', 'blocked.db')
    const trade=e.placeTrade('EURUSD_otc','call',3,60,'manual')
    assert.ok(trade)
    assert.equal(trade.lifecycle,'REQUESTED')
    assert.equal(e.ledgerState().error,'Journal unavailable')
    assert.equal(requests.filter(([k])=>k==='/api/trades').length,0)
    assert.equal(await db.trade.count({where:{market:'simulation'}}),0)
    assert.equal(e.placeTrade('EURUSD_otc','put',3,60,'manual'),null)
    process.env.DATABASE_URL=originalUrl
    await wait(()=>trade.lifecycle==='OPEN')
    assert.equal(e.ledgerState().error,null)
    assert.equal(await db.trade.count({where:{market:'simulation'}}),1)
    assert.equal(e.ledgerState().reserved,3)
    assert.deepEqual(JSON.parse(readFileSync(sqlite+'.receipts.json','utf8')).writes,[])
    console.log('journal denied before send; same receipt automatically persisted once')
    await db.$disconnect();process.exit(0)
  }
  if(phase==='corrupt-journal'){
    const file=sqlite+'.receipts.json'
    const content=JSON.stringify({version:'unknown',writes:[]})
    writeFileSync(file,content,{mode:0o600})
    const fresh=new e.constructor()
    const before=requests.length
    await fresh.restoreLedger()
    assert.equal(fresh.ledgerState().ready,false)
    assert.equal(fresh.ledgerState().error,'Ledger recovery unavailable')
    assert.equal(requests.length,before)
    assert.equal(readFileSync(file,'utf8'),content)
    console.log('corrupt journal preserved, all ledger operations blocked')
    await db.$disconnect();process.exit(0)
  }
  if(phase==='restart') {
    const rows=await db.trade.findMany({where:{market:'simulation'}})
    assert.equal(rows.length,1)
    const row=rows[0]
    assert.equal(e.ledgerState().queued,0)
    if(process.argv[5]==='open-before'){
      assert.equal(row.lifecycle,'UNKNOWN')
      assert.equal(row.closePrice,null)
      assert.equal(e.ledgerState().reserved,3)
      assert.equal(e.simBalance.demo,10000)
    }else{
      assert.equal(row.lifecycle,'SETTLED')
      assert.equal(row.closePrice,101)
      assert.equal(row.closeTime.getTime(),start+61200)
      assert.equal(row.exitQuoteAt.getTime(),start+61100)
      assert.equal(row.profit,2.76)
      assert.equal(e.ledgerState().reserved,0)
      assert.equal(e.simBalance.demo,10002.76)
    }
    console.log('restored',row.lifecycle,row.profit,e.ledgerState().reserved)
    await db.$disconnect()
    process.exit(0)
  }
  e.startSimulation();e.sim.stop()
  e.config.autoTrade=true
  e.sim.onTick('EURUSD_otc',100)
  const trade=e.placeTrade('EURUSD_otc','call',3,60,'manual')
  assert.ok(trade)
  await wait(()=>trade.lifecycle==='OPEN')
  clock=start+61100
  e.sim.onTick('EURUSD_otc',101)
  clock=start+61250
  e.settleDueTrades()
  await delay(500)
  assert.fail('fault did not fire')
}else test('CORE02 fresh SQLite + engine Socket.IO',async t=>{
 server.listen(0,'127.0.0.1')
 await once(server,'listening')
 const client=owner=>io('http://127.0.0.1:'+server.address().port,{path:'/engine',extraHeaders:{owner},transports:['websocket'],forceNew:true,reconnection:false})
 const denied=client('no')
 await once(denied,'connect_error')
 denied.close()
 let socket=client('yes')
 t.after(async()=>{e.sim.stop();socket.close();boot.io.close();server.close();await db.$disconnect()})
 const [initial]=await once(socket,'state')
 assert.doesNotMatch(JSON.stringify(initial),/-fake/)
 assert.equal(initial.config.autoTrade,false)
 const send=(name,data={})=>socket.timeout(3500).emitWithAck(name,data)
 await wait(()=>e.ledgerState().ready)
 await t.test('legacy archive intact, internal auth required',async()=>{
   assert.equal((await get('trades')).trades.length,0)
   assert.equal((await get('trades?archive')).trades.length,2)
   assert.equal((await get('signals?archive')).signals[0].indicators,'{ "original": true }')
   assert.equal((await get('stats')).totalTrades,0)
   for(const k of ['/api/trades','/api/trades/settle','/api/signals'])assert.equal((await post(k,{},{})).status,403)
   assert.equal((await fetch('http://localhost/api/trades?recovery=1')).status,403)
 })
 await send('sim:start')
 e.sim.stop()
 const [a,b]=[...e.assets.keys()]
 const events=[]
 socket.on('signal',s=>events.push(s.id))
 const order={asset:a,direction:'call',amount:3,expiry:60}
 await t.test('owner, manual guard, backtest horizon and redaction',async()=>{
   assert.equal((await send('config:update',{demoMode:false})).ok,false)
   const beforeConfig=e.config.minConfidence
   assert.doesNotMatch(JSON.stringify(await get('config')),/-fake/)
   const invalid=[{minConfidence:101},{tradeAmount:0.101},{expirySeconds:90},{selectedAssets:['bogus']},{ssid:'should-not-store'},{adaptiveThresholds:true}]
   for(const patch of invalid)assert.equal((await send('config:update',patch)).ok,false)
   dropConfig=true
   assert.equal((await send('config:update',{minConfidence:81})).ok,false)
   assert.equal(e.config.minConfidence,beforeConfig)
   assert.equal((await get('config')).minConfidence,beforeConfig)
   const confirmed=await send('config:update',{minConfidence:81,newsFilter:false})
   assert.equal(confirmed.ok,true)
   assert.equal(confirmed.config.minConfidence,81)
   assert.equal((await get('config')).minConfidence,81)
   assert.equal((await send('config:update',{minConfidence:65})).ok,true)
   assert.equal((await routes['/api/config'].PUT(new next.NextRequest('http://localhost/api/config',{method:'PUT',headers:internal,body:JSON.stringify({ssid:'should-not-store'})}))).status,400)
   assert.equal((await db.botConfig.findUnique({where:{id:'main'}})).ssid,'po-fake')
   assert.doesNotMatch(JSON.stringify(confirmed),/-fake/)
   assert.doesNotMatch(JSON.stringify(await send('tg:config')),/-fake/)
   assert.equal((await send('backtest:run',{asset:a,expirySeconds:30})).ok,false)
   assert.equal((await send('backtest:run',{asset:a,count:310})).result.candles,310)
   assert.equal((await send('ledger:inspect')).reserved,0)
 })
 await t.test('WAIT on missing and stale M1',async()=>{
   e.candles.drop(a)
   assert.equal((await send('signal:scan',{asset:a})).decision,'WAIT')
   e.candles.seed(a,fixture(1).slice(0,-1))
   assert.equal((await send('signal:scan',{asset:a})).decision,'WAIT')
 })
 await t.test('manual scan + scheduled scan share CALL and PUT receipts at default threshold',async()=>{
   await send('config:update',{selectedAssets:[a,b],newsFilter:false})
   assert.equal(e.config.minConfidence,65)
   e.candles.seed(a,fixture(1));e.candles.seed(b,fixture(-1))
   e.sim.onTick(a,103);e.sim.onTick(b,97)
   const call=await send('signal:scan',{asset:a})
   assert.equal(call.decision,'CALL')
   assert.equal(call.saved,true)
   assert.equal(call.signal.entryAt,start)
   await send('bot:start')
   e.botTick()
   const put=await send('signal:scan',{asset:b})
   assert.equal(put.decision,'PUT')
   assert.equal(events.length,2)
   assert.equal(new Set(events).size,2)
   const writes=requests.filter(([k,v])=>k==='/api/signals' && v.id)
   assert.equal(writes.length,2)
   assert.equal((await post(...writes[0])).status,200)
   assert.equal((await post(writes[0][0],{...writes[0][1],direction:'put'})).status,409)
   const rows=(await get('signals')).signals
   assert.equal(rows.length,2)
   assert.equal(rows.every(r=>Date.parse(r.candleAt)===start-60000),true)
   assert.equal((await send('trade:manual',order)).ok,false)
   socket.emit('bot:stop')
 })
 await t.test('atomic signal link, duplicate retry, verified expiry settlement',async()=>{
   await send('config:update',{autoTrade:true})
   const signal=e.signals.find(s=>s.asset===a)
   assert.equal((await send('trade:manual',{...order,amount:-1})).ok,false)
   const result=await send('signal:take',{id:signal.id})
   assert.equal(result.ok,true)
   assert.equal((await send('signal:take',{id:signal.id})).ok,false)
   assert.equal((await send('trade:manual',order)).ok,false)
   e.simBalance.demo=1.50
   assert.equal((await send('trade:manual',{...order,asset:b,amount:1})).ok,false)
   e.simBalance.demo=10000
   const row=(await get('trades')).trades[0]
   assert.equal(row.signalId,signal.id)
   assert.equal((await db.signal.findUnique({where:{id:signal.id}})).acted,true)
   const [key,body]=requests.find(([k,v])=>k==='/api/trades' && v.id===row.id)
   assert.equal((await post(key,body)).status,200)
   assert.equal((await post(key,{...body,amount:9})).status,409)
   assert.equal((await post(key,{...body,payout:97})).status,400)
   assert.equal((await post(key,{...body,isDemo:false})).status,400)
   assert.equal((await post(key,{...body,market:'live'})).status,400)
   assert.equal((await post(key,{...body,quoteAt:body.openTime-2100})).status,400)
   clock+=59900
   e.sim.onTick(a,104)
   clock+=200
   e.sim.onTick(a,90)
   e.settleDueTrades();e.settleDueTrades()
   await wait(()=>e.trades[0].lifecycle==='SETTLED')
   const settled=(await get('trades')).trades[0]
   assert.equal(settled.status,'win')
   assert.equal(settled.closePrice,104)
   assert.equal(Date.parse(settled.closeTime),start+61200)
   assert.equal(Date.parse(settled.exitQuoteAt),start+61100)
   const [path,proof]=requests.find(([k,v])=>k==='/api/trades/settle' && v.id===row.id)
   assert.equal((await post(path,proof)).status,200)
   for(const mutation of [{source:'bot'},{engineVersion:'old'},{market:'deriv'},{accountMode:'real'},
       {expirySeconds:30},{expiresAt:clock},{signalId:null},{requestId:'wrong'},{direction:'put'},
       {asset:'OTHER'},{openTime:0},{exitQuoteAt:proof.exitQuoteAt-1},{closePrice:105}]) {
     assert.equal((await post(path,{...proof,...mutation})).status,409)
   }
   assert.equal((await post(path,{...proof,profit:999})).status,409)
   assert.equal((await post(path,{...proof,exitQuoteAt:clock})).status,400)
   assert.equal((await post(key,body)).status,200)
   const stats=await get('stats')
   assert.equal(stats.totalTrades,1)
   assert.equal(stats.calibration[0].expirySeconds,60)
 })
 await t.test('missing quote stays UNKNOWN; inspect and owner void leave stats unchanged',async()=>{
   const r=await send('trade:manual',{...order,asset:b,expiry:30})
   assert.equal(r.ok,false)
   e.sim.onTick(b,97)
   const {trade}=await send('trade:manual',{...order,asset:b,expiry:30})
   clock+=31000
   socket.close()
   socket=client('yes')
   await once(socket,'state')
   e.sim.onTick(b,200)
   e.settleDueTrades()
   await wait(()=>!e.ledgerState().queued)
   const row=await db.trade.findUnique({where:{id:trade.id}})
   assert.equal(row.lifecycle,'UNKNOWN')
   const [path,unknown]=requests.find(([k,v])=>k==='/api/trades/settle' && v.id===row.id)
   assert.equal((await post(path,unknown)).status,200)
   assert.equal((await post(path,{...unknown,resolution:'restart'})).status,409)
   assert.equal((await post(path,{...unknown,lifecycle:'SETTLED',closePrice:98,closeTime:unknown.expiresAt,exitQuoteAt:unknown.expiresAt,profit:2.76,status:'win'})).status,409)
   assert.equal(row.closePrice,null)
   assert.equal((await send('ledger:inspect')).reserved,3)
   assert.equal((await send('sim:reset')).ok,false)
   assert.equal((await send('sim:voidUnknown',{id:row.id,confirm:'wrong'})).ok,false)
   assert.equal((await send('sim:voidUnknown',{id:row.id,confirm:row.id})).ok,true)
   assert.equal((await send('ledger:inspect')).reserved,0)
   assert.equal((await get('stats')).totalTrades,1)
   e.sim.onTick(a,100)
 })
 await t.test('lost write reply, retry, restart quarantine and explicit void',async()=>{
   drop=true
   const pending=send('trade:manual',order)
   await wait(()=>e.ledgerState().error)
   assert.equal(e.ledgerState().reserved,3)
   await e.drainQueue()
   const result=await pending
   assert.equal(result.ok,true)
   assert.equal(await db.trade.count({where:{market:'simulation',status:'open'}}),1)
   await db.$disconnect()
   // Emulate an old process stopping before the new one takes ownership.
   // Separate subprocess fault cases below provide actual crash coverage.
   e.mode='disconnected'
   const fresh=new e.constructor()
   await fresh.restoreLedger()
   assert.equal(fresh.ledgerState().reserved,3)
   assert.equal(fresh.simBalance.demo,e.simBalance.demo)
   const id=result.trade.id
   assert.equal((await db.trade.findUnique({where:{id}})).lifecycle,'UNKNOWN')
   fresh.startSimulation();fresh.sim.stop()
   clock+=65000
   fresh.sim.onTick(a,500)
   fresh.settleDueTrades()
   assert.equal(await fresh.voidUnknown(id,'wrong'),false)
   assert.equal(await fresh.voidUnknown(id,id),true)
   assert.equal(fresh.ledgerState().reserved,0)
   assert.equal((await get('stats')).totalTrades,1)
   assert.equal((await db.trade.findUnique({where:{id}})).closePrice,null)
   assert.equal(await fresh.persistReset(),true)
   const restart=new e.constructor()
   await restart.restoreLedger()
   assert.equal(restart.simBalance.demo,10000)
   assert.equal(restart.ledgerState().reserved,0)
 })
})

if(!worker) for(const fault of ['open-before','exit-before','exit-after']) {
 test('fresh process replays exactly once: '+fault,()=>{
   const directory=mkdtempSync(join(qa,'fault-'))
   const run=stage=>spawnSync(process.execPath,[fileURLToPath(import.meta.url),'--fault-worker',stage,directory.split('/').at(-1),fault],
     {encoding:'utf8',timeout:10000,env:{PATH:process.env.PATH,NODE_PATH:process.env.NODE_PATH,CORE02_QA:qa}})
   const crash=run(fault)
   assert.equal(crash.status,73,crash.stderr+crash.stdout)
   const file=join(directory,'sim.db.receipts.json')
   const journal=readFileSync(file,'utf8')
   assert.doesNotMatch(journal,/local-fake-test|po-fake|deriv-fake|token|ssid/i)
   assert.equal(JSON.parse(journal).writes.length,1)
   for(let i=0;i<2;i++){
     const reboot=run('restart')
     assert.equal(reboot.status,0,reboot.stderr+reboot.stdout)
     assert.deepEqual(JSON.parse(readFileSync(file,'utf8')).writes,[])
   }
 })
}

if(!worker) for(const phase of ['journal-denial','corrupt-journal','analytics']){
 test('isolated production data guard: '+phase,()=>{
  const directory=mkdtempSync(join(qa,'fault-'))
  const result=spawnSync(process.execPath,[fileURLToPath(import.meta.url),'--fault-worker',phase,directory.split('/').at(-1)],
    {encoding:'utf8',timeout:10000,env:{PATH:process.env.PATH,NODE_PATH:process.env.NODE_PATH,CORE02_QA:qa}})
  assert.equal(result.status,0,result.stderr+result.stdout)
 })
}
