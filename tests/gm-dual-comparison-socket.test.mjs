import {test} from 'node:test'
import assert from 'node:assert/strict'
import {createServer} from 'node:http'
import {once} from 'node:events'
import {mkdtempSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {registerHooks} from 'node:module'
import {io} from 'socket.io-client'
registerHooks({resolve(s,c,next){
 if(s==='./src/telegram')return {url:'data:text/javascript,'+encodeURIComponent('export class TelegramBridge { config(){return {}} info(){return {}} boot(){} notifyBotStatus(){} notifySignal(){} notifyTradeOpened(){} notifyTradeSettled(){} }'),shortCircuit:true}
 try{return next(s,c)}catch(e){if(s.startsWith('.')&&!/\.[cm]?[jt]sx?$|\.json$/.test(s)&&!c.parentURL?.includes('/node_modules/'))return next(s+'.ts',c);throw e}
}})
test('authenticated socket compares actual server closed prefix without writing signal, trade or configuration',async()=>{
 process.env.NODE_ENV='test'
 process.env.PO_TRADER_INTERNAL_TOKEN='local-shadow-test-only'
 process.env.DATABASE_URL='file:'+join(mkdtempSync(join(tmpdir(),'po-dual-shadow-')),'qa.db')
 const writes=[]
 const originalFetch=globalThis.fetch,originalInterval=globalThis.setInterval,originalNow=Date.now
 globalThis.fetch=async(url,init)=>{
  const path=new URL(url).pathname
  if(init?.body)writes.push(path)
  if(path.endsWith('/config'))return Response.json({minConfidence:65})
  if(path.endsWith('/trades'))return Response.json({pending:[],recent:[],receipts:[],balance:10000,daily:0})
  return Response.json({ok:true})
 }
 globalThis.setInterval=(...a)=>originalInterval(...a).unref()
 const {bootEngine}=await import('../mini-services/po-trader/index.ts')
 const boot=bootEngine('/engine',(req,done)=>done(null,req.headers.owner==='yes'))
 const server=createServer();boot.attach(server);server.listen(0,'127.0.0.1');await once(server,'listening')
 const e=boot.engine
 const connect=owner=>io('http://127.0.0.1:'+server.address().port,{path:'/engine',extraHeaders:{owner},transports:['websocket'],reconnection:false,forceNew:true})
 const denied=connect('no'),client=connect('yes')
 const base=Math.floor(Date.now()/60000)*60000
 let now=base+1000;Date.now=()=>now
 try{
  await once(denied,'connect_error')
  if(!client.connected)await once(client,'connect')
  const send=asset=>client.timeout(5000).emitWithAck('research:dual-compare',{asset})
  assert.equal((await send(e.chartAsset)).ok,false)
  e.startSimulation()
  e.sim.stop()
  const asset=e.chartAsset
  const bars=Array.from({length:160},(_,i)=>{const open=100+Math.sin(i*.33)*3+i*.008,close=open+Math.cos(i*.36)*.5;return {time:base/1000+(i-160)*60,open,close,high:Math.max(open,close)+.25,low:Math.min(open,close)-.25}})
  e.candles.seed(asset,bars)
  now+=3100;e.recordQuote(asset,101,now)
  const baseline=writes.length
  const a=await send(asset);assert.equal(a.ok,true,JSON.stringify(a));assert.equal(a.result.called,9);assert.equal(a.result.actionable,false);assert.equal(a.result.source,'simulation')
  assert.equal((await send(asset)).ok,false) // rate limit
  now+=6100;assert.equal((await send(asset)).ok,false) // old quote
  now+=3100;e.recordQuote(asset,101,now);e.accountType='real'
  assert.equal((await send(asset)).ok,false) // no real account research path
  assert.equal(writes.length,baseline);assert.equal(e.signals.length,0);assert.equal(e.trades.length,0)
 }finally{Date.now=originalNow;client.close();denied.close();e.sim.stop();await new Promise(r=>boot.io.close(r));if(server.listening)server.close();globalThis.setInterval=originalInterval;globalThis.fetch=originalFetch}
})
