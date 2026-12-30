// Offline development diagnostics. Score by exact target time, never row position.
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {createHash} from 'node:crypto'
import {pathToFileURL} from 'node:url'
import {metrics} from './codex-core09-replay.mjs'
const {replayM1}=await import('../mini-services/po-trader/src/monte-carlo.ts')
const {validSeries}=await import('../mini-services/po-trader/src/signal-engine.ts')
function reference(bars){
 const n=bars.filter(c=>c.close!==c.open).length
 if(n<30)return {dir:'wait',p:null}
 const p=bars.filter(c=>c.close>c.open).length/n
 // Invert Wilson interval at p0 = .5.
 return {dir:Math.abs(p-.5)*2*Math.sqrt(n)<=1.96?'wait':p>.5?'call':'put',p}
}
function report(rows){
 const candidate=metrics(rows)
 const {call,put,wait,correct,wrong,tie,accuracy,coverage,maxWrong,over3}=
   metrics(rows.map(x=>({dir:x.base.dir,target:x.target})))
 const paired=rows.filter(x=>x.target&&x.sim&&x.base.p!==null)
 const loss=f=>paired.length?paired.reduce((s,x)=>s+(f(x)-Number(x.target>0))**2,0)/paired.length:null
 return {first:rows[0]?.entry,last:rows.at(-1)?.entry,candidate,
  unconditional:{call,put,wait,correct,wrong,tie,accuracy,coverage,maxWrong,over3},
  paired:{n:paired.length,baselineBrier:loss(x=>x.base.p),modelBrier:loss(x=>x.sim.upGivenMove),neutral:loss(()=>.5)}}
}
export function auditNext(data){
 const {symbol,candles}=data,source=data.sandbox===true?'OTCFeed-sandbox':'OTCFeed'
 assert.ok(data.tf==='1m'&&data.broker==='pocketoption'&&['po.EURUSD_otc','po.GBPUSD_otc'].includes(symbol))
 const bars=[],rows=[],pending=new Map()
 let prev=-1,gaps=0,issued=0
 for(const c of candles){
  assert.ok(typeof c.complete==='boolean'&&Number.isSafeInteger(c.time)&&c.time%60===0&&c.time>prev)
  if(prev>=0&&c.time!==prev+60){gaps++;bars.length=0}
  prev=c.time
  if(!c.complete){bars.length=0;continue}
  assert.ok(!c.forming&&validSeries([c]))
  const t=c.time*1000,prior=pending.get(t)
  if(prior){rows.push({...prior,target:Math.sign(c.close-c.open)});pending.delete(t)}
  bars.push(c)
  if(bars.length>500)bars.shift()
  if(bars.length<120)continue
  const r=replayM1({bars,symbol,source,phase:'closed-M1',asOfMs:t+98000}).nextM1
  assert.ok(r&&r.entryAt===t+120000&&r.expiresAt===t+180000)
  pending.set(r.entryAt,{entry:r.entryAt,sim:r.simulation,dir:r.direction,base:reference(bars)})
  issued++
 }
 const cut=Math.floor(.6*rows.length)
 return {symbol,source,gaps,issued,missing:pending.size,cut,early:report(rows.slice(0,cut)),late:report(rows.slice(cut)),full:report(rows)}
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
 assert.ok(process.argv.length>2)
 console.log(JSON.stringify(process.argv.slice(2).map(path=>{
  const raw=readFileSync(path)
  return {digest:createHash('sha256').update(raw).digest('hex'),...auditNext(JSON.parse(raw))}
 }),null,2))
}
