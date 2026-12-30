// Disposable local PostgreSQL only. No broker or market requests.
import assert from 'node:assert/strict'
import {spawn} from 'node:child_process'
import {once} from 'node:events'
import {setTimeout as sleep} from 'node:timers/promises'
import {existsSync} from 'node:fs'
import {createRequire} from 'node:module'
const require=createRequire(import.meta.url)
const {io}=require('socket.io-client')
assert.ok(process.env.PO_TRADER_POSTGRES_URL==='postgresql://fixture@127.0.0.1:55724/postgres?sslmode=disable')
assert.equal(process.env.HOST,'127.0.0.1')
const db=new (require('po-pg-client').PrismaClient)()
const base='http://127.0.0.1:'+process.env.PORT
const headers={authorization:'Basic '+Buffer.from('owner:'+process.env.PO_TRADER_OWNER_PASSWORD).toString('base64')}
const token='local-synthetic-internal-only-12345'
let child,socket
async function request(path,body,internal=false,method='POST',status=200){
 const res=await fetch(base+'/api/'+path,{method:body?method:'GET',
  headers:{...(internal?{'x-po-internal-token':token}:headers),'content-type':'application/json'},
  body:body?JSON.stringify(body):undefined})
 const data=await res.json()
 assert.equal(res.status,status,path+' '+res.status+' '+(data.error||data.errors||''))
 return data
}
async function stop(){
 socket?.close()
 if(child?.exitCode===null&&child.signalCode===null){
  const done=once(child,'exit');child.kill('SIGTERM');await done
 }
}
async function boot(){
 child=spawn('sh',['scripts/start-production.sh'],{env:{...process.env,PO_TRADER_INTERNAL_TOKEN:token},stdio:'inherit'})
 for(let n=0;n<150;n++){
  assert.equal(child.exitCode,null,'startup failed')
  try{if((await fetch(base+'/healthz')).ok)break}catch{}
  await sleep(100)
 }
 assert.equal((await fetch(base+'/api/config')).status,401)
 assert.equal((await fetch(base+'/',{headers})).status,200)
 for(let i=0;i<40;i++){
  socket=io(base,{path:'/engine',extraHeaders:headers,transports:['websocket'],reconnection:false,forceNew:true})
  const state=await new Promise((resolve,reject)=>{
   socket.once('state',resolve);socket.once('connect_error',reject)
  })
  if(state.ledger.ready){
    assert.equal(state.botRunning,false);assert.equal(state.config.autoTrade,false)
    assert.equal(state.config.ssid,null)
    return state
  }
  socket.close();await sleep(250)
 }
 throw Error('Ledger startup incomplete')
}
try{
 const first=await boot()
 assert.equal(first.config.minConfidence,65)
 const result=await socket.timeout(8000).emitWithAck('config:update',{minConfidence:77,tradeAmount:3.25})
 assert.ok(result.ok)
 const strategy={name:'Fixture strategy',rules:{call:{all:[{left:'close',op:'>',right:1}]},expirySeconds:60}}
 const saved=(await request('strategies',{strategy})).strategy
 assert.ok(saved.id)
 await request('strategies/'+saved.id,{strategy:{...saved,name:'Edited fixture'}},false,'PUT')
 const entry=Math.floor(Date.now()/60000)*60000-180000
 const identity={market:'simulation',accountMode:'demo',engineVersion:'core02-m1',asset:'EURUSD_otc',direction:'call',expirySeconds:60}
 const signal={...identity,id:['core02-m1','simulation','demo','EURUSD_otc',entry,60].join(':'),confidence:70,
   price:1,entryAt:entry,expiresAt:entry+60000,candleAt:entry-60000,createdAt:entry,
   indicators:JSON.stringify({_price:1,_provenance:{source:'simulation',mode:'demo',version:'core02-m1',expirySeconds:60,payoutVerified:false}})}
 await request('signals',signal,false,'POST',403)
 await request('signals',signal,true)
 assert.equal((await request('signals',signal,true)).created,false)
 const order={...identity,id:'sim-fixture',requestId:'fixture',signalId:signal.id,source:'bot',amount:2,payout:92,
  confidence:70,quoteAt:entry,openTime:entry,expiresAt:entry+60000,openPrice:1,isDemo:true,lifecycle:'OPEN',status:'open'}
 await request('trades',order,true)
 const settle={...order,lifecycle:'SETTLED',closeTime:order.expiresAt,exitQuoteAt:order.expiresAt,closePrice:2,profit:1.84,status:'win'}
 await request('trades/settle',settle,true)
 await request('trades/settle',settle,true)
 await request('trades/settle',{...settle,closePrice:3},true,'POST',409)
 for(const event of ['sim:start','sim:reset'])assert.ok((await socket.timeout(8000).emitWithAck(event,{})).ok,event)
 assert.equal(await db.receiptQueue.count(),0)
 const pending={...order,id:'sim-pending',requestId:'pending',signalId:null,source:'manual',confidence:0}
 await request('trades',pending,true)
 const before=await db.trade.findUnique({where:{id:order.id}})
 const receipt=await db.signal.findUnique({where:{id:signal.id}})
 assert.ok(receipt.acted)
 await stop()
 // Simulate a lost ACK and persisted opt-in before a completely new process.
 await db.receiptQueue.create({data:{key:'lost-ack',version:'core02-m1',path:'/signals',body:JSON.stringify(signal)}})
 await db.botConfig.update({where:{id:'main'},data:{autoTrade:true}})
 const second=await boot()
 assert.equal(second.config.minConfidence,77);assert.equal(second.config.tradeAmount,3.25)
 assert.equal(await db.receiptQueue.count(),0)
 assert.deepEqual(await db.trade.findUnique({where:{id:order.id}}),before)
 assert.deepEqual(await db.signal.findUnique({where:{id:signal.id}}),receipt)
 assert.equal((await request('strategies')).strategies.find(s=>s.id===saved.id).name,'Edited fixture')
 const recovery=await request('trades?recovery=1',null,true)
 assert.equal(recovery.balance,10000)
 assert.equal(recovery.pending.length,1)
 assert.equal(recovery.pending[0].lifecycle,'UNKNOWN')
 assert.equal(recovery.pending[0].resolution,'restart')
 assert.equal((await db.demoCheckpoint.findUnique({where:{id:'core02-m1'}})).offset,1.84)
 assert.equal(await db.signal.count(),1)
 assert.equal(await db.trade.count(),2)
 assert.ok(!existsSync(process.env.DATABASE_URL.slice(5)))
 console.log('PASS two production boots, owner HTTP + socket, config, disabled autoTrade, exact receipts, duplicate/conflict, UNKNOWN, journal replay, checkpoint and strategy')
}finally{await stop();await db.$disconnect()}
