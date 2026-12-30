import {test} from 'node:test'
import assert from 'node:assert/strict'
import {metrics,audit} from './codex-core09-replay.mjs'
const {replayM1,inspectSnapshot}=await import('../mini-services/po-trader/src/monte-carlo.ts')
const {analyze}=await import('../mini-services/po-trader/src/signal-engine.ts')
const {parseOtcSnapshot}=await import('../src/lib/otcfeed.ts')
const bars=Array.from({length:180},(_,i)=>({time:900000+i*60,open:100,high:102,low:98,close:100+[1,1,-1,1,0,1][i%6],complete:true}))
const input={bars,source:'OTCFeed',symbol:'po.EURUSD_otc',phase:'closed-M1',asOfMs:910801000}
const raw={ok:true,symbol:input.symbol,broker:'pocketoption',tf:'1m',tier:'free',candles:bars}
test('fixed seed golden 10000 draws, empirical denominator and uncertainty',()=>{
 const a=replayM1(input),s=a.simulation
 assert.deepEqual(a,replayM1(input))
 assert.equal(s.seed,164436542)
 assert.equal(s.paths,10000)
 assert.deepEqual(s.history,{up:59,down:30,tie:30})
 assert.deepEqual(s.draws,{up:4865,down:2540,tie:2595})
 assert.equal(s.upGivenMove,4865/7405)
 assert.equal(s.empiricalUpGivenMove,59/89)
 assert.ok(s.monteCarloSE<.006 && s.historicalWilson[0]>.5 && s.historicalWilson[1]>.75)
 assert.equal(a.actionable,false)
 assert.equal(a.calibratedProbability,null)
 assert.equal(a.expiresAt-a.entryAt,60000)
 assert.equal(a.consensus,'core-wait')
})
test('one transition per eligible predecessor, never an unobserved successor',()=>{
 const rows=bars.map((c,i)=>({...c,close:i%2?99:101}))
 const a=replayM1({...input,bars:rows})
 assert.deepEqual(a.simulation.history,{up:89,down:0,tie:0})
 assert.equal(a.simulation.draws.up,10000)
 assert.ok(a.simulation.historicalWilson[0]<1)
})
test('short, oversized, stale, sparse, duplicate, future, wrong source and T-20 rejected',()=>{
 const sparse=bars.slice();delete sparse[7]
 for(const patch of [{bars:sparse},{bars:bars.slice(-119)},{bars:Array(1001).fill(bars[0])},
  {bars:[...bars.slice(0,30),...bars.slice(31)]},{bars:[bars[0],...bars]},
  {bars:[...bars.slice(0,-1),{...bars.at(-1),low:110}]},
  {bars:[...bars.slice(0,-1),{...bars.at(-1),complete:false}]},
  {phase:'preview'},{symbol:'X'},{source:'simulation'},{asOfMs:910799999},{asOfMs:910860000}]){
  assert.equal(replayM1({...input,...patch}).status,'unavailable')
 }
})
test('flat history or unsupported latest sign yields no model estimate',()=>{
 for(const b of [bars.map(c=>({...c,close:100})),bars.map((c,i)=>({...c,close:i===179?100:101}))]){
  const r=replayM1({...input,bars:b})
  assert.equal(r.simulation,null)
  assert.equal(r.core.direction,'wait')
 }
})
test('GM validated REST snapshot ignores forming updates and expires at rollover',t=>{
 t.mock.method(Date,'now',()=>input.asOfMs)
 const parse=close=>parseOtcSnapshot({...raw,candles:[...bars,{...bars[0],time:910800,complete:false,forming:true,close}]},Date.now(),49)
 const snap=parse(99),a=inspectSnapshot(snap)
 assert.deepEqual(a,replayM1(input))
 assert.deepEqual(a,inspectSnapshot(parse(101)))
 assert.equal(snap.decision,'WAIT')
 assert.equal(inspectSnapshot({...snap,fetchedAt:Date.now()+1}).status,'unavailable')
 Date.now.mock.mockImplementation(()=>910860000)
 assert.equal(inspectSnapshot(snap).status,'unavailable')
})
test('original closed signal preserved even when comparing correlated evidence',()=>{
 let x=5,p=100
 const rand=()=>((x=x*16807%2147483647)/2147483647)
 const rows=Array.from({length:420},(_,i)=>{
  const open=p;p+=(rand()-.42)*.1
  return {time:900000+i*60,open,high:Math.max(open,p)+rand()*.02,low:Math.min(open,p)-rand()*.02,close:p,complete:true}
 })
 const asOfMs=925201000
 const ref=analyze(rows,'EURUSD_otc',0,{minConfidence:65,expirySeconds:60,asOfMs,useNewsFilter:false})
 const r=replayM1({...input,bars:rows,asOfMs})
 assert.equal(ref.signal.direction,'call')
 assert.equal(r.core.direction,ref.signal.direction)
 assert.deepEqual(r.core.components,ref.components)
 assert.equal(r.core.score,ref.score)
 assert.ok(['agree','disagree','inconclusive'].includes(r.consensus))
 assert.equal('signal' in r,false)
})
test('Brier uses upward outcomes, ties excluded, waits do not erase losses',()=>{
 const sim={upGivenMove:.75,empiricalUpGivenMove:.75,monteCarloSE:.01,historicalWilson:[.4,.9]}
 const sample=metrics([{dir:'put',target:1,sim},{dir:'wait',target:-1,sim},{dir:'put',target:0,sim},{dir:'put',target:1,sim}])
 assert.equal(sample.brier,(.0625+.5625+.0625)/3)
 assert.equal(sample.n,3);assert.equal(sample.maxWrong,2)
 assert.equal(sample.bins[7].observed,2/3)
 assert.equal(sample.tie,1)
 assert.equal(metrics([]).brier,null)
})
test('replay never bridges gaps or validates reversed time',()=>{
 const mixed=bars.slice();mixed.splice(130,1)
 assert.equal(audit({...raw,candles:mixed}).full.coreUnchanged.opportunities,10)
 assert.throws(()=>audit({...raw,candles:[...bars].reverse()}))
})
