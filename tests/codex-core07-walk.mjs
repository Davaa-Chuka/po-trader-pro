// Run with node tests/codex-core07-walk.mjs path/to/private-sample.json ...
import {readFileSync} from 'node:fs'
import {createHash} from 'node:crypto'
import {registerHooks} from 'node:module'
import {pathToFileURL} from 'node:url'
import assert from 'node:assert/strict'
registerHooks({resolve(s,c,next){return next(s.startsWith('.')&&!s.endsWith('.ts')?s+'.ts':s,c)}})
const {analyze,validSeries}=await import('../mini-services/po-trader/src/signal-engine.ts')

export function walk(rows){
 const history=[], decisions=[]
 let prev=-1,gaps=0,complete=0
 for(const bar of rows){
  assert.ok(typeof bar.complete==='boolean' && Number.isSafeInteger(bar.time) && bar.time>prev && bar.time%60===0,'Bad row or order')
  if(prev>=0 && bar.time!==prev+60){gaps++;history.length=0}
  prev=bar.time
  if(!bar.complete){history.length=0;continue}
  assert.ok(validSeries([bar]),'Invalid or future OHLC')
  complete++
  const entry=bar.time*1000
  if(history.length>=120){
   const {signal:s,components:c,regime,indicatorSnapshot:snap}=analyze(history,'EURUSD_otc',0,{
    asOfMs:entry+1000,minConfidence:65,expirySeconds:60,useNewsFilter:false})
   if(s)assert.ok(s.entryAt===entry && s.expiresAt===entry+60000 && s.createdAt===entry+1000)
   const bodies=history.slice(-3).reduce((n,b)=>n+Math.sign(b.close-b.open),0)
   const dir=s?.direction??'wait'
   const target=Math.sign(bar.close-bar.open)
   decisions.push({entry,dir,score:s?.confidence,regime,target,
    outcome:!s?'wait':!target?'tie':target===(dir==='call'?1:-1)?'correct':'wrong',
    momentumInversion:c.momentum*bodies<0,emaTie:snap.ema9===snap.ema21,
    flatBand:history.slice(-20).every(b=>b.close===history.at(-1).close),
    ema:Math.sign(c.ema),mtf:Math.sign(c.mtf)})
  }
  history.push(bar)
  if(history.length>1000)history.shift()
 }
 return {complete,gaps,decisions}
}
function stats(d){
 const count=fn=>d.filter(fn).length
 const call=count(x=>x.dir==='call'),put=count(x=>x.dir==='put'),n=call+put
 const correct=count(x=>x.outcome==='correct'),wrong=count(x=>x.outcome==='wrong')
 const pct=(a,b)=>b?+(100*a/b).toFixed(2):null
 return {opportunities:d.length,call,put,wait:d.length-n,correct,wrong,tie:n-correct-wrong,
  coverage:pct(n,d.length),directionAccuracy:pct(correct,correct+wrong),
  targetUp:count(x=>x.target>0),targetDown:count(x=>x.target<0),
  emaUp:count(x=>x.ema>0),emaDown:count(x=>x.ema<0),m5Up:count(x=>x.mtf>0),m5Down:count(x=>x.mtf<0),
  inversions:count(x=>x.momentumInversion),inversionSignals:count(x=>x.momentumInversion&&x.dir!=='wait'),
  emaTies:count(x=>x.emaTie),flatBands:count(x=>x.flatBand)}
}
export function report(rows){
 const {complete,gaps,decisions:d}=walk(rows)
 const cuts=[0,Math.floor(d.length/2),Math.floor(d.length*.75),d.length]
 const segments=cuts.slice(1).map((end,i)=>{
  const part=d.slice(cuts[i],end)
  return {first:part[0]?.entry,last:part.at(-1)?.entry,...stats(part)}
 })
 const group=(key,values)=>Object.fromEntries(values.map(v=>[v,stats(d.filter(x=>x[key]===v))]))
 return {rows:rows.length,complete,gaps,total:stats(d),segments,regimes:group('regime',['trending','ranging']),
  directions:group('dir',['call','put']),
  scoreBands:[65,75,85,95].map(lo=>({lo,...stats(d.filter(x=>x.score>=lo&&x.score<lo+10))})),
  signature:createHash('sha256').update(JSON.stringify(d.map(x=>[x.entry,x.dir,x.score]))).digest('hex')}
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
 console.log(JSON.stringify(process.argv.slice(2).map(path=>{
  const bytes=readFileSync(path),sample=JSON.parse(bytes)
  assert.equal(sample.symbol,'po.EURUSD_otc')
  return {sha256:createHash('sha256').update(bytes).digest('hex'),...report(sample.candles)}
 }),null,2))
}
