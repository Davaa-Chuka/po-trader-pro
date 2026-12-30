import {test} from 'node:test'
import assert from 'node:assert/strict'
import {walk,report} from './codex-core07-walk.mjs'
const {analyze,previewScore}=await import('../mini-services/po-trader/src/signal-engine.ts')
const {bollinger}=await import('../mini-services/po-trader/src/indicators.ts')
const rows=values=>values.map((close,i)=>({time:900000+i*60,open:close,close,high:close+1,low:close-1,complete:true}))
const opts={expirySeconds:60,minConfidence:65}
const evaluate=bars=>analyze(bars,'X',0,{...opts,asOfMs:(bars.at(-1).time+60)*1000+1000})
test('EMA crossover tie is neutral, not a weak PUT',()=>{
 // Last three perturbations have polynomial 55x²−94x+40 with roots 4/5 and 10/11.
 const a=evaluate(rows([...Array(117).fill(128),183,34,168]))
 assert.equal(a.indicatorSnapshot.ema9,128)
 assert.equal(a.indicatorSnapshot.ema21,128)
 assert.equal(a.components.ema,0)
})
for(const side of [1,-1])test('range contraction cannot reverse a body majority '+side,()=>{
 const bars=rows(Array.from({length:120},(_,i)=>100+i/100))
 bars.at(-3).open-=side*.1
 bars.at(-2).open+=side*.1
 const c=bars.at(-1)
 Object.assign(c,{open:c.close-side*.01,high:c.close+.02,low:c.close-.02})
 assert.equal(evaluate(bars).components.momentum,0)
 c.high+=1
 assert.ok(evaluate(bars).components.momentum*side>0)
})
test('constant decimal close window has exactly zero width and blocks scoring',()=>{
 const values=[...Array.from({length:100},(_,i)=>1.1+i*.00001),...Array(20).fill(1.1)]
 const b=bollinger(values)
 assert.equal(b.bandwidth.at(-1),0)
 assert.equal(b.mid.at(-1),1.1)
 const a=evaluate(rows(values))
 assert.equal(a.signal,null)
 assert.ok(a.reasons.some(x=>x.includes('dead market')))
 const near=bollinger([...values,1.10000001])
 assert.ok(near.bandwidth.at(-1)>0)
})
test('gaps, incomplete rows, duplicates and order are handled before replay',()=>{
 const a=rows(Array.from({length:365},(_,i)=>100+i/100))
 a[121].complete=false
 a.splice(243,1)
 assert.equal(walk(a).decisions.length,3)
 assert.throws(()=>walk([a[0],a[0]]),/order/)
 assert.throws(()=>walk([a[2],a[1]]),/order/)
})
test('decision is invariant to the target and suffix, tie excluded and splits exhaustive',()=>{
 let x=5,p=100
 const rand=()=>((x=x*16807%2147483647)/2147483647)
 const bars=Array.from({length:421},(_,i)=>{
  const open=p;p+=(rand()-.42)*.1
  return {time:900000+i*60,open,high:Math.max(open,p)+rand()*.02,low:Math.min(open,p)-rand()*.02,close:p,complete:true}
 })
 const a=walk(bars).decisions.at(-1)
 assert.equal(a.dir,'call')
 const t=bars.at(-1)
 t.close=t.open
 bars.push({...t,time:t.time+60,high:500,close:500})
 const b=walk(bars).decisions.at(-2)
 assert.deepEqual([b.dir,b.score,b.outcome],[a.dir,a.score,'tie'])
 const r=report(bars)
 assert.equal(r.total.opportunities,r.segments.reduce((n,s)=>n+s.opportunities,0))
 assert.equal(r.total.correct+r.total.wrong+r.total.tie+r.total.wait,r.total.opportunities)
 assert.equal(r.total.directionAccuracy,+(100*r.total.correct/(r.total.correct+r.total.wrong)).toFixed(2))
 assert.equal(r.scoreBands.reduce((n,b)=>n+b.opportunities,0),r.total.call+r.total.put)
 assert.equal(previewScore(bars.slice(0,419),bars[419],{...opts,asOfMs:bars[419].time*1000+39999}),undefined)
})
