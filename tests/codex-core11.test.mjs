import {test} from 'node:test'
import assert from 'node:assert/strict'
import {auditNext} from './codex-core11-replay.mjs'
const {replayM1}=await import('../mini-services/po-trader/src/monte-carlo.ts')
const {parseOtcSnapshot}=await import('../src/lib/otcfeed.ts')
const {createOtcResearch}=await import('../src/lib/otc-research.ts')
const start=Date.parse('2026-12-11T15:35:00+08:00')
function fixture(pattern,at=start){
 const bars=Array.from({length:180},(_,i)=>({time:at/1000+(i-180)*60,open:100,high:102,low:98,close:100+pattern[i%pattern.length],complete:true}))
 return {source:'OTCFeed',symbol:'po.EURUSD_otc',phase:'closed-M1',bars,asOfMs:at+38000}
}
test('15:35:38 targets 15:36–15:37, lag two reverses ++-- with no unobserved successor',()=>{
 for(const sign of [1,-1]){
  const x=fixture([sign,sign,-sign,-sign])
  const a=replayM1(x),r=a.nextM1
  assert.equal(a.entryAt,start)
  assert.deepEqual([r.asOfMs,r.entryAt,r.expiresAt],[start+38000,start+60000,start+120000])
  assert.equal(r.direction,sign===1?'call':'put')
  assert.equal(a.simulation.evidence,'uncertain')
  assert.equal(r.simulation.history[sign===1?'up':'down'],88)
  assert.equal(r.simulation.draws[sign===1?'up':'down'],10000)
  assert.equal(r.calibratedProbability,null);assert.equal(r.actionable,false)
  for(const offset of [0,59999])assert.deepEqual(replayM1({...x,asOfMs:start+offset}).nextM1.simulation,r.simulation)
  for(const offset of [-1,60000])assert.equal(replayM1({...x,asOfMs:start+offset}).status,'unavailable')
 }
})
test('WAIT on sparse matches and weak evidence, invalid prefixes unavailable',()=>{
 for(const [pattern,reason] of [[[0],'insufficient'],[[1,1,1,-1,-1,-1,1,-1],'uncertain']]){
  const r=replayM1(fixture(pattern)).nextM1
  assert.equal(r.direction,'wait');assert.equal(r.reason,reason)
 }
 const x=fixture([1,-1]),b=x.bars
 for(const bars of [b.slice(-119),b.filter((_,i)=>i!==60),[...b,b.at(-1)],[...b,{...b[0],time:start/1000,complete:false}]])
  assert.equal(replayM1({...x,bars}).status,'unavailable')
})
test('existing server snapshot → Bun worker returns distinct read-only target and ignores forming body',async()=>{
 const at=Math.floor(Date.now()/60000)*60000,x=fixture([1,1,-1,-1],at)
 const worker=createOtcResearch(process.env.GM_BUN_PATH)
 const results=[]
 for(const close of [99,101]){
  const s=parseOtcSnapshot({ok:true,symbol:x.symbol,tf:'1m',tier:'free',broker:'pocketoption',
   candles:[...x.bars,{...x.bars[0],time:at/1000,close,complete:false,forming:true}]},at,47)
  assert.equal(s.decision,'WAIT')
  const r=await worker(s)
  assert.equal(r.nextM1.entryAt,at+60000)
  assert.equal(r.nextM1.direction,'call')
  results.push(r)
 }
 assert.deepEqual(results[0],results[1])
})
test('walk-forward scores exact timestamp, never shifts a missing target onto a later bar',async()=>{
 const x=fixture([1,1,-1,-1])
 const check=candles=>auditNext({symbol:x.symbol,tf:'1m',broker:'pocketoption',candles}).full.candidate
 const b=x.bars.slice(0,122)
 assert.equal(check(b).correct,1)
 assert.equal(check(b.slice(0,121)).opportunities,0)
 assert.equal(check([...b.slice(0,120),x.bars[123]]).opportunities,0)
 assert.equal(check([...b.slice(0,121),{...b[121],close:100}]).tie,1)
})
