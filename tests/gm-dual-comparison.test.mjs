import {test} from 'node:test'
import assert from 'node:assert/strict'
import {compareDualResearch} from '../mini-services/po-trader/src/dual-comparison.ts'
import {analyze} from '../mini-services/po-trader/src/signal-engine.ts'
import {analyzeChart} from '../mini-services/po-trader/vendor/po-dual/core/analyze.js'
const start=Date.UTC(2026,11,29,0,0)/1000
const make=(n=160)=>Array.from({length:n},(_,i)=>{
 const open=100+Math.sin(i*.33)*3+i*.008,close=open+Math.cos(i*.36)*.5;
 return {time:start+i*60,open,close,high:Math.max(open,close)+.25,low:Math.min(open,close)-.25}
})
test('eight vendor files exactly preserve independent engine behavior, same OHLC as core',()=>{
 const bars=make(),asOf=(bars.at(-1).time+60)*1000;
 const r=compareDualResearch(bars,'TEST','simulation',asOf);
 const original=analyzeChart(bars,[]),core=analyze(bars,'TEST',0,{asOfMs:asOf,minConfidence:65,expirySeconds:60,useNewsFilter:false})
 assert.equal(r.called,9);assert.equal(new Set(r.engines.map(e=>e.id)).size,9);
 assert.equal(r.dual,original.decision==='BUY'?'CALL':original.decision==='SELL'?'PUT':'WAIT')
 assert.equal(r.traderScore,core.score);assert.equal(r.actionable,false);assert.equal(r.probability,null);
 assert.equal(r.archivedRulesEvaluated,0);assert.equal(r.learningEnabled,false);assert.equal(r.entryAt,asOf)
 if(r.mc)assert.equal(r.mc.up+r.mc.down+r.mc.tie,10000)
})
test('reject incorrect source, stale, gaps, duplicates, bad geometry, unclosed, insufficient history',()=>{
 const b=make(),asOf=(b.at(-1).time+60)*1000
 assert.equal(compareDualResearch(b,'TEST','not-a-source',asOf),null)
 for(const bars of [b.slice(0,119),b.filter((_,i)=>i!==50),[...b,b.at(-1)],b.map((x,i)=>i===50?{...x,high:x.low-1}:x),b.map((x,i)=>i===b.length-1?{...x,time:x.time+60}:x)])assert.equal(compareDualResearch(bars,'TEST','deriv',asOf),null)
 assert.equal(compareDualResearch(b,'TEST','deriv',asOf+60000),null)
})
test('fixed same-prefix decisions cannot change from a future outcome',()=>{
 const b=make(),asOf=(b.at(-1).time+60)*1000;
 const a=compareDualResearch(b,'TEST','otcfeed-history',asOf),future={time:b.at(-1).time+60,open:100,high:110,low:90,close:109}
 const cases=[future,{...future,close:91}]
 for(const c of cases){const complete=[...b,c];assert.deepEqual(compareDualResearch(complete.slice(0,-1),'TEST','otcfeed-history',asOf),a)}
})
