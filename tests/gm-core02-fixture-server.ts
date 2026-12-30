// TEST ONLY: actual production server + deterministic synthetic input. Never deploy this entrypoint.
import { writeFileSync } from 'node:fs'
const marker=process.env.PO_TRADER_TEST_MARKER
if(process.env.PO_TRADER_TEST_FIXTURE!=='1'||process.env.HOST!=='127.0.0.1'||
   !process.env.DATABASE_URL?.startsWith('file:/tmp/po-trader-fixture-')||!marker?.startsWith('/tmp/po-trader-fixture-'))
  throw Error('Fixture requires disposable loopback-only QA environment')
await import('../server')
const { bootEngine }=await import('../mini-services/po-trader/index')
const sleep=(ms:number)=>new Promise(r=>setTimeout(r,ms))
for(let i=0;i<100;i++){
  try { if((await fetch('http://127.0.0.1:'+process.env.PORT+'/healthz')).ok)break }catch{}
  await sleep(100)
}
const {engine:e}=bootEngine('/engine',(_req,done)=>done('test only',false))
for(let i=0;i<400;i++){
  if(e.mode==='simulation' && e.ledgerState().ready)break
  await sleep(50)
}
if(e.mode!=='simulation'||!e.ledgerState().ready)throw Error('Simulation did not start')
e.sim.stop()
e.config.newsFilter=false
if(e.config.autoTrade||e.config.minConfidence!==65)throw Error('Default guard changed')
const remaining=60000-Date.now()%60000
if(remaining<12000)await sleep(remaining+100)
const start=Math.floor(Date.now()/60000)*60000
function fixture(sign:number){
 let x=5,price=100
 const rand=()=>((x=x*16807%2147483647)/2147483647)
 const history=Array.from({length:420},(_,i)=>{
  const open=price;price+=sign*(rand()-.42)*.1
  return {time:start/1000+(i-420)*60,open,high:Math.max(open,price)+rand()*.02,low:Math.min(open,price)-rand()*.02,close:price}
 })
 // At least 500 rows prevents chart selection from reseeding the simulation.
 const prefix=Array.from({length:80},(_,i)=>({time:start/1000+(i-500)*60,open:100,high:100.01,low:99.99,close:100}))
 return [...prefix,...history]
}
const a=e.chartAsset
const [b,c]=[...e.assets.keys()].filter(x=>x!==a)
e.candles.seed(a,fixture(1));e.candles.seed(b,fixture(-1));e.candles.seed(c,fixture(1).map(row=>({...row,time:row.time-60})))
e.sim.onTick(a,103);e.sim.onTick(b,97)
e.setChartAsset(a)
await sleep(400)
writeFileSync(marker,JSON.stringify([a,b,c].map(asset=>({asset,name:e.assets.get(asset)?.name}))),{mode:0o600})
console.log('Fixture seeded closed M1 bars for two synthetic directions; third stale')
