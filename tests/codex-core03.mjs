import {registerHooks} from 'node:module'
import {test} from 'node:test'
import assert from 'node:assert/strict'
registerHooks({resolve(s,c,next){
  if(s.startsWith('.') && !s.endsWith('.ts')) return next(s+'.ts',c)
  return next(s,c)
}})
const core = name=>import('../mini-services/po-trader/src/'+name+'.ts')
const {rsi}=await core('indicators')
const {aggregateCandles,analyze}=await core('signal-engine')
const {backtest}=await core('backtest')
const {CandleManager}=await core('candle-manager')
const start=1800000000000
function fixture(sign){
  let x=5,price=100
  const rand=()=>((x=x*16807%2147483647)/2147483647)
  return Array.from({length:420},(_,i)=>{
    const open=price
    price+=sign*(rand()-.42)*.1
    return {time:start/1000+(i-420)*60,open,high:Math.max(open,price)+rand()*.02,low:Math.min(open,price)-rand()*.02,close:price}
  })
}
const opts={minConfidence:65,expirySeconds:60}
const bars=fixture(1)
const last=bars.at(-1)
const next={...last,time:start/1000}
function clock(t,ms=start){t.mock.method(Date,'now',()=>ms)}
test('late tick cannot replace closed history',t=>{
 clock(t)
 const m=new CandleManager()
 m.mergeCandles('X',bars)
 m.tick('X',88,start-1000)
 m.tick('X',90,start)
 assert.deepEqual(m.closedCandles('X').at(-1),last)
})
test('reseed drops pending ticks from previous stream',t=>{
 clock(t)
 const m=new CandleManager()
 m.tick('X',88,start)
 m.seed('X',bars)
 assert.equal(m.lastPrice('X'),last.close)
})
test('partial poll cannot fill a missing close, later final history repairs it',t=>{
 clock(t,start-30000)
 const m=new CandleManager()
 m.mergeCandles('X',[...bars.slice(0,-1),{...last,close:last.low}])
 Date.now.mock.mockImplementation(()=>start)
 m.mergeCandles('X',[next])
 assert.equal(m.analysisWindow('X').at(-1).time,last.time-60)
 m.mergeCandles('X',[last])
 assert.deepEqual(m.analysisWindow('X').at(-1),last)
})
test('sparse or duplicate replay fails closed',t=>{
 clock(t)
 for(const i of [0,100,419]){
  const a=bars.slice()
  delete a[i]
  assert.equal(analyze(a,'X',92,opts).signal,null)
  assert.throws(()=>backtest(a,'X',92,opts),/M1/)
 }
 assert.throws(()=>backtest([...bars,last],'X',92,opts),/M1/)
})
test('no signal at expiry or on stale M1 prefix',t=>{
 clock(t)
 for(const seconds of [30,60,120,300]){
  const decision=delay=>analyze(bars,'X',92,{...opts,expirySeconds:seconds,asOfMs:start+delay}).signal
  assert.ok(decision(0))
  assert.equal(decision(Math.min(seconds,60)*1000)?.direction,undefined)
 }
})
test('Wilder DI needs 14 transitions and ADX 14 DX values',async()=>{
 const {adx}=await core('indicators')
 const c=Array.from({length:28},(_,i)=>100+i)
 const a=adx(c.map(x=>x+1),c.map(x=>x-1),c)
 assert.equal(a.plusDI.findIndex(Number.isFinite),14)
 assert.equal(a.plusDI[14],50)
 assert.equal(a.adx.findIndex(Number.isFinite),27)
 assert.equal(a.adx[27],100)
})
test('same-prefix CALL/PUT parity, tie excluded, exact entry and expiry',t=>{
 clock(t,start+300000)
 for(const sign of [1,-1])for(const expirySeconds of [60,120,300]){
  const prefix=fixture(sign),o={...opts,expirySeconds,warmup:420}
  const s=analyze(prefix,'X',92,{...o,asOfMs:start}).signal
  assert.equal(s?.direction,sign===1?'call':'put')
  for(const delta of [0,sign,-sign]){
   const after=Array.from({length:expirySeconds/60},(_,i)=>({time:start/1000+i*60,open:101,high:103,low:99,close:i===expirySeconds/60-1?101+delta:100}))
   const r=backtest([...prefix,...after],'X',92,o)
   const [a]=r.tradeList
   assert.equal(r.trades,1)
   assert.deepEqual([a.direction,a.confidence,a.time*1000,a.openPrice,a.closePrice],[s.direction,s.confidence,s.entryAt,101,101+delta])
   assert.equal(s.expiresAt,(after.at(-1).time+60)*1000)
   assert.equal(r.confidenceBins.reduce((n,b)=>n+b.decided,0),delta?1:0)
   assert.equal(r.winRate,delta===sign?100:0)
   assert.equal(r.draws,delta?0:1)
  }
 }
})
test('tick rollover skips partial poll but closes the subsequent tick bar once',t=>{
 clock(t,start-30000)
 const m=new CandleManager(), closed=[]
 m.onClose=(_,bar)=>closed.push(bar)
 m.mergeCandles('X',[last])
 Date.now.mock.mockImplementation(()=>start+60000)
 m.tick('X',100,start)
 m.tick('X',101,start+59000)
 m.tick('X',102,start+60000)
 assert.deepEqual(closed,[{time:start/1000,open:100,high:101,low:100,close:101}])
 assert.deepEqual(m.closedCandles('X'),closed)
})
