// Manual CLI only. One source per file. No network, runtime engine or ledger.
import {readFileSync} from 'node:fs'
import {createHash} from 'node:crypto'
import {pathToFileURL} from 'node:url'
import {performance} from 'node:perf_hooks'
import assert from 'node:assert/strict'
import './codex-core07-walk.mjs'
const {replayM1}=await import('../mini-services/po-trader/src/monte-carlo.ts')
const {validSeries}=await import('../mini-services/po-trader/src/signal-engine.ts')

export function metrics(d){
 const bins=Array.from({length:10},(_,i)=>({low:i/10,count:0,sum:0,up:0}))
 let brier=0,exact=0,n=0,errors=0,mcSE=0,width=0,correct=0,wrong=0,tie=0,call=0,put=0,simulated=0
 const runs=[]
 for(const x of d){
  if(x.sim){
   simulated++
   if(x.target){
    const p=x.sim.upGivenMove,y=Number(x.target>0)
    const bin=bins[Math.min(9,Math.floor(p*10))]
    bin.count++;bin.sum+=p;bin.up+=y
    brier+=(p-y)**2
    exact+=(x.sim.empiricalUpGivenMove-y)**2
    mcSE+=x.sim.monteCarloSE
    width+=x.sim.historicalWilson[1]-x.sim.historicalWilson[0]
    n++
   }
  }
  if(x.dir==='wait')continue
  if(x.dir==='call')call++;else put++
  if(!x.target){tie++;continue}
  if((x.dir==='call'?1:-1)===x.target){
   if(errors)runs.push(errors)
   errors=0;correct++
  }else{errors++;wrong++}
 }
 if(errors)runs.push(errors)
 const ratio=(a,b)=>b?a/b:null
 return {opportunities:d.length,call,put,wait:d.length-call-put,correct,wrong,tie,
  coverage:ratio(call+put,d.length),accuracy:ratio(correct,correct+wrong),
  maxWrong:Math.max(0,...runs),over3:runs.filter(r=>r>3).length,runs,
  simulated,draws:10000*simulated,n,excluded:d.length-n,brier:ratio(brier,n),exactBrier:ratio(exact,n),
  referenceBrier:n ? 0.25 : null,meanMcSE:ratio(mcSE,n),meanWilsonWidth:ratio(width,n),
  ece:ratio(bins.reduce((s,b)=>s+Math.abs(b.sum-b.up),0),n),
  bins:bins.map(({low,count,sum,up})=>({low,count,mean:ratio(sum,count),observed:ratio(up,count)}))}
}

function segment(d){
 const issued=d.filter(x=>x.dir!=='wait')
 return {first:d[0]?.entry,last:d.at(-1)?.entry,coreUnchanged:metrics(d),issued:metrics(issued),
  strata:Object.fromEntries(['agree','disagree','inconclusive'].map(key=>[key,metrics(issued.filter(x=>x.label===key))]))}
}

export function audit(data){
 const {symbol,candles}=data
 assert.ok(data.tf==='1m'&&data.broker==='pocketoption'&&['po.EURUSD_otc','po.GBPUSD_otc'].includes(symbol))
 const source=data.sandbox===true?'OTCFeed-sandbox':'OTCFeed'
 const h=[],d=[],times=[]
 let prev=-1,gaps=0
 for(const c of candles){
  assert.ok(typeof c.complete==='boolean' && Number.isSafeInteger(c.time)&&c.time%60===0&&c.time>prev)
  if(prev>=0&&c.time!==prev+60){gaps++;h.length=0}
  prev=c.time
  if(!c.complete){h.length=0;continue}
  if(h.length>=120){
   const start=performance.now()
   const r=replayM1({bars:h,source,symbol,phase:'closed-M1',asOfMs:c.time*1000+1000})
   times.push(performance.now()-start)
   assert.ok(r.status==='research'&&r.entryAt===c.time*1000&&r.expiresAt===r.entryAt+60000)
   d.push({entry:r.entryAt,dir:r.core.direction,sim:r.simulation,label:r.consensus,target:Math.sign(c.close-c.open)})
  }
  assert.ok(!c.forming&&validSeries([c]))
  h.push(c)
  if(h.length>1000)h.shift()
 }
 const cut=Math.floor(.6*d.length)
 times.sort((a,b)=>a-b)
 return {symbol,source,gaps,cut,ms:{p50:times[Math.floor(.5*times.length)],p95:times[Math.floor(.95*times.length)],max:times.at(-1)},
  early:segment(d.slice(0,cut)),late:segment(d.slice(cut)),full:segment(d)}
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
 assert.ok(process.argv.length>2,'Pass one or more authorized OTCFeed JSON files')
 const start=performance.now(),cpu=process.cpuUsage()
 const samples=process.argv.slice(2).map(path=>{
  const bytes=readFileSync(path)
  return {digest:createHash('sha256').update(bytes).digest('hex'),...audit(JSON.parse(bytes))}
 })
 console.log(JSON.stringify({samples,elapsedMs:performance.now()-start,cpuMicros:process.cpuUsage(cpu),
  processPeakKiB:process.resourceUsage().maxRSS},null,2))
}
