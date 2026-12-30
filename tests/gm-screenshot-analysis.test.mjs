import {test} from 'node:test'
import assert from 'node:assert/strict'
import {registerHooks} from 'node:module'
registerHooks({resolve(s,c,next){return next(s.startsWith('.')&&!s.endsWith('.ts')?s+'.ts':s,c)}})
const {analyzeScreenshot,detectScreenshotCandles}=await import('../src/lib/screenshot-analysis.ts')
function raster(n, missing=-1, reverse=false){
 const width=840,height=300,data=new Uint8ClampedArray(width*height*4)
 const set=(x,y,r,g,b)=>{const i=(y*width+x)*4;data.set([r,g,b,255],i)}
 for(let y=0;y<height;y++)for(let x=0;x<width;x++)set(x,y,24,28,49)
 for(let i=0;i<n;i++){
  if(i===missing)continue
  const x=8+i*12,y=reverse?25+i*2:250-i*2
  const up=reverse?i%5===0:i%5!==0
  const [r,g,b]=up?[72,183,55]:[253,63,31]
  for(let k=y-4;k<=y+12;k++)set(x,k,r,g,b)
  for(let k=y;k<=y+(i%6===0?1:7);k++)for(let j=x-3;j<=x+3;j++)set(j,k,r,g,b)
 }
 return {width,height,data}
}
test('one regular detector reads short and long candles, colors, wicks and closes',()=>{
 const r=analyzeScreenshot(raster(44))
 assert.equal(r.candles.length,44);assert.equal(r.closedCount,43)
 assert.equal(r.candles[0].direction,'down');assert.equal(r.candles[1].direction,'up')
 assert.equal(r.candles[0].bodyBottom-r.candles[0].bodyTop,1)
 assert.ok(r.candles[0].top<r.candles[0].bodyTop)
 assert.ok(r.candles[0].bottom>r.candles[0].bodyBottom)
 assert.equal(r.actionable,false);assert.equal(r.probability,null);assert.equal(r.source,'screenshot')
 assert.equal(Object.keys(r.indicators).length,7)
})
test('sparse and missing series never fabricate candles or actionable orders',()=>{
 const small=analyzeScreenshot(raster(15))
 assert.equal(small.decision,'WAIT');assert.equal(small.closedCount,14)
 const missing=analyzeScreenshot(raster(44,21))
 assert.equal(missing.decision,'WAIT');assert.ok(missing.candles.length<44);assert.equal(missing.probability,null)
})
test('invalid pixels rejected safely',()=>assert.deepEqual(detectScreenshotCandles({width:200,height:200,data:new Uint8ClampedArray(1)}),[]))
test('both chart directions use same detection',()=>{const r=analyzeScreenshot(raster(44,-1,true));assert.equal(r.candles.length,44);assert.equal(r.candles[1].direction,'down');assert.equal(r.actionable,false)})
test('Monte Carlo resamples actual observed closed signs 10,000 times, never claims probability',()=>{
 const a=analyzeScreenshot(raster(44)),b=analyzeScreenshot(raster(44))
 assert.deepEqual(a.monteCarlo,b.monteCarlo)
 assert.equal(a.monteCarlo.paths,10000)
 assert.equal(Object.values(a.monteCarlo.draws).reduce((x,y)=>x+y,0),10000)
 assert.ok(Object.values(a.monteCarlo.history).reduce((x,y)=>x+y,0)<=a.closedCount-2)
 assert.equal(a.probability,null);assert.equal(a.actionable,false)
 assert.equal(typeof a.indicatorScore,'number')
})
test('uncertain Monte Carlo evidence cannot manufacture a directional vote',()=>{
 const a=analyzeScreenshot(raster(36))
 if(a.monteCarlo?.evidence==='UNCERTAIN')assert.equal(a.monteCarlo.weight,0)
 assert.equal(a.probability,null)
})

test('screenshot calls the main core confluence weights and exposes missing inputs without fabricated price or times',async()=>{
 const {analyzeGeometry}=await import('../mini-services/po-trader/src/signal-engine.ts')
 const r=analyzeScreenshot(raster(44))
 const bars=r.candles.slice(0,-1).map(b=>({open:-(b.direction==='up'?b.bodyBottom:b.bodyTop),close:-(b.direction==='up'?b.bodyTop:b.bodyBottom),high:-b.top,low:-b.bottom}))
 const core=analyzeGeometry(bars)
 assert.deepEqual(r.votes,core.components);assert.equal(r.score,Math.round(core.score))
 assert.equal(core.signal,null); assert.equal(r.decision,'WAIT');assert.equal(r.coreDirection,'WAIT')
 assert.ok(r.missing.includes('EMA50')&&r.missing.includes('verified-time')&&r.missing.includes('60-closed-bar-market-gate'))
 assert.ok(r.missing.includes('M5')&&r.missing.includes('M15'))
 assert.equal(r.consensus,'inconclusive')
 const translated=analyzeGeometry(bars.map(b=>Object.fromEntries(Object.entries(b).map(([k,v])=>[k,3*v+1000]))))
 assert.ok(Math.abs(core.score-translated.score)<1e-7)
})
test('shared Monte Carlo reproduces screenshot resampling without lowering numeric market history gate',async()=>{
 const {sampleBodySigns}=await import('../mini-services/po-trader/src/monte-carlo.ts')
 const r=analyzeScreenshot(raster(44))
 const signs=r.candles.slice(0,-1).map(c=>c.bodyBottom-c.bodyTop<=1?0:c.direction==='up'?1:-1)
 let seed=2166136261;for(const s of signs)seed=Math.imul(seed^(s+2),16777619)
 const small=sampleBodySigns(signs,seed||1,2,true)
 assert.deepEqual(r.monteCarlo.history,small.history);assert.deepEqual(r.monteCarlo.draws,small.draws)
 if(small.history.up+small.history.down<30)assert.equal(sampleBodySigns(signs,seed||1,2),null)
})
