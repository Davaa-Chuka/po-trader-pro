import {test} from 'node:test'
import assert from 'node:assert/strict'
import {analyzeUnifiedScreenshot} from '../src/lib/unified-screenshot-analysis.ts'
import {detectScreenshotCandles,analyzeScreenshot} from '../src/lib/screenshot-analysis.ts'
import {coordinateResearch} from '../mini-services/po-trader/src/research-decision.ts'
import {analyze,analyzeGeometryResearch30} from '../mini-services/po-trader/src/signal-engine.ts'
function raster(n,hidden=[]){
 const width=1180,height=400,data=new Uint8ClampedArray(width*height*4)
 const set=(x,y,rgb)=>data.set([...rgb,255],(y*width+x)*4)
 for(let y=0;y<height;y++)for(let x=0;x<width;x++)set(x,y,[24,28,49])
 for(let i=0;i<n;i++){
  if(hidden.includes(i))continue
  const x=10+i*12,y=310-Math.floor(i*2.5);const rgb=i%5!==0?[72,183,55]:[253,63,31]
  for(let j=y-5;j<=y+12;j++)set(x,j,rgb)
  for(let j=y;j<=y+7;j++)for(let k=-3;k<=3;k++)set(x+k,j,rgb)
 }
 return {width,height,data}
}
test('30 closed observations run actual nine engines; unavailable MACD warmup is not fabricated',()=>{
 const r=analyzeUnifiedScreenshot(raster(31))
 assert.equal(r.closedCount,30);assert.equal(r.called,9);assert.equal(r.engines.length,9)
 assert.ok(r.missing.includes('MACD histogram/signal warmup'))
 assert.ok(!('MACD_px' in r.indicators))
 assert.ok(typeof r.score==='number');assert.equal(r.actionable,false);assert.equal(r.probability,null)
 assert.equal(r.worker.qualifiedDirection,'WAIT')
 const old=analyzeScreenshot(raster(31));assert.equal(old.decision,'WAIT')
 const small=analyzeUnifiedScreenshot(raster(30));assert.equal(small.closedCount,29);assert.equal(small.called,0);assert.equal(small.worker.decision,'WAIT')
})
test('original numeric 60 bar gate unchanged',()=>{
 const t=Math.floor(Date.now()/60000)*60, bars=Array.from({length:30},(_,i)=>({time:t-(30-i)*60,open:100+i,close:100.1+i,high:101+i,low:99+i}))
 assert.equal(analyze(bars,'x',0,{minConfidence:0,expirySeconds:60,asOfMs:t*1000}).signal,null)
 assert.ok(analyzeGeometryResearch30(bars).missing.includes('MACD histogram/signal warmup'))
})
test('reject single-gap stride alias and separated right-hand run, retain ordinary 75',()=>{
 assert.equal(detectScreenshotCandles(raster(75)).length,75)
 assert.equal(detectScreenshotCandles(raster(75,[37])).length,0)
 assert.equal(detectScreenshotCandles(raster(90,[70,71,72,73,74,75])).length,0)
})
const ids=['E1','E2','A1-CANDLE','A2-TREND','A3-INDICATOR','A4-PRICE-ACTION','A5-LIQUIDITY','A6-SIGNAL','A7-LEARNING']
const receipts=(dir)=>ids.map((id,i)=>({id,state:i===8?'EMPTY_JOURNAL':'EVALUATED',result:i===6||i===8?'NEUTRAL':dir}))
test('research worker considers families equally, does not double count aggregate/passive engines, no false confidence',()=>{
 const a=coordinateResearch({coreScore:20,engines:receipts('BUY'),dualDecision:'CALL',mcEvidence:'UNCERTAIN',horizon:'next-after-forming'})
 assert.equal(a.decision,'CALL');assert.equal(a.familyScores.monteCarlo,null);assert.equal(a.familyScores.dual,1);assert.equal(a.qualifiedDirection,'WAIT')
 const b=coordinateResearch({coreScore:20,engines:receipts('SELL'),dualDecision:'PUT',mcEvidence:'UNCERTAIN',horizon:'next-after-forming'})
 assert.equal(b.decision,'WAIT');assert.ok(b.conflicts)
 const c=coordinateResearch({coreScore:20,engines:receipts('BUY'),dualDecision:'CALL',mcEvidence:'PUT',horizon:'next-observed',coreQualified:true})
 assert.equal(c.decision,'WAIT');assert.equal(c.qualifiedDirection,'WAIT');assert.equal(c.actionable,false);assert.equal(c.probability,null)
 const d=coordinateResearch({coreScore:70,engines:receipts('BUY'),dualDecision:'CALL',mcEvidence:'CALL',horizon:'next-observed',coreQualified:true})
 assert.equal(d.qualifiedDirection,'CALL');assert.equal(d.actionable,false)
})

test('invalid or missing engine records cannot be bypassed by matching other families',()=>{
 const good=receipts('BUY')
 for(const bad of [good.slice(0,8),good.map((e,i)=>i===0?{...e,state:'INVALID'}:e),good.map((e,i)=>i===0?{...e,state:'NOT_CALLED'}:e)]){
  const w=coordinateResearch({coreScore:75,engines:bad,dualDecision:'CALL',mcEvidence:'CALL',coreQualified:true,horizon:'next-observed'})
  assert.equal(w.decision,'WAIT');assert.equal(w.qualifiedDirection,'WAIT');assert.equal(w.actionable,false)
 }
})
