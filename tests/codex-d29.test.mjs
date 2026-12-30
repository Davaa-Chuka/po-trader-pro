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
const bars=Array.from({length:420},(_,i)=>({time:900000+i*60,open:100+i,high:102+i,low:99+i,close:101+i}))
const opts={minConfidence:0,expirySeconds:60}
test('flat RSI neutral after 14 changes',()=>{
 const a=rsi(Array(16).fill(1))
 assert.ok(Number.isNaN(a[13]))
 assert.equal(a[14],50)
})
test('only complete aligned buckets',()=>assert.equal(aggregateCandles(bars.slice(1,14),5).length,1))
test('gapped replay rejected',()=>assert.throws(()=>backtest([...bars.slice(0,100),...bars.slice(101)],'X',92,opts),/M1/))
test('subminute unsupported',()=>assert.throws(()=>backtest(bars,'X',92,{...opts,expirySeconds:30}),/60/))
test('forming never enters analysis',()=>{
 const m=new CandleManager()
 m.tick('X',1,900000000)
 assert.equal(m.analysisWindow('X').length,0)
})
const {adjustMagnitude}=await core('signal-engine')
const {parseStrategy}=await import('../src/lib/strategy-schema.ts')
const {backtestStrategy}=await import('../src/lib/strategy-backtest.ts')
test('mirrored macro penalty, DI boost and zero floor',()=>{
 for(const sign of [-1,1]) {
  assert.ok(Math.abs(adjustMagnitude(sign*.6,-.048)-sign*.552)<1e-10)
  assert.equal(adjustMagnitude(sign*.6,.04),sign*.64)
  assert.equal(Math.abs(adjustMagnitude(sign*.02,-.08)),0)
 }
})
test('EMA50 warmup, signed down slope, doji',()=>{
 const down=bars.map(c=>({...c,open:1000-c.open,close:1000-c.close,high:1000-c.low,low:1000-c.high}))
 assert.equal(analyze(down.slice(0,245),'X',92,opts).components.mtf,0)
 assert.ok(analyze(down,'X',92,opts).components.mtf<-.5)
 assert.equal(analyze(bars.map(c=>({...c,open:c.close})),'X',92,opts).components.momentum,0)
})
test('one sided rules, 120s exit, no phantom PUT',()=>{
 const rule=right=>parseStrategy({name:'long',rules:{call:{all:[{left:'close',op:'>',right}]},expirySeconds:120}})
 const long=rule('open')
 assert.ok(long.ok,JSON.stringify(long))
 const result=backtestStrategy(bars,long.strategy)
 assert.ok(result.trades>0)
 assert.equal(result.wins,result.trades)
 assert.ok(result.tradeList.every(t=>t.direction==='call' && t.closePrice===t.openPrice+2))
 assert.equal(backtestStrategy(bars,rule(9999).strategy).trades,0)
 assert.equal(parseStrategy({name:'empty',rules:{}}).ok,false)
})
test('exact 300s exit and complete bins',()=>{
 const down=bars.map(c=>({...c,open:1000-c.open,close:1000-c.close,high:1000-c.low,low:1000-c.high}))
 const r=backtest(down,'X',92,{...opts,expirySeconds:300})
 assert.ok(r.trades>0)
 assert.equal(r.confidenceBins.reduce((s,b)=>s+b.trades,0),r.trades)
 for(const t of r.tradeList) assert.equal(t.closePrice,down[t.index+4].close)
})
test('poll update wins over previous forming value, no backfill rewind',()=>{
 const now=Date.now
 try {
  const m=new CandleManager()
  Date.now=()=>900001000
  m.mergeCandles('X',[bars[0]])
  Date.now=()=>900061000
  m.mergeCandles('X',[{...bars[0],close:102},bars[1]])
  m.mergeCandles('X',[bars[0]])
  assert.equal(m.closedCandles('X')[0].close,102)
  assert.equal(m.formingCandle('X').time,bars[1].time)
 } finally { Date.now=now }
})
test('pivot divergence requires two confirmation bars',async()=>{
 const {rsiDivergence}=await core('indicators')
 const cs=[5,4,2,3,4,3,1,2,3], rs=[50,40,20,35,45,42,30,40,50]
 assert.equal(rsiDivergence(cs.slice(0,-1),rs.slice(0,-1)),0)
 assert.equal(rsiDivergence(cs,rs),1)
})
test('schema preserves EMA slots and rejects mixed units',()=>{
 const parse=right=>parseStrategy({name:'ordered',rules:{indicators:{emaPeriods:[50,9]},call:{all:[{left:'close',op:'>',right}]}}})
 assert.equal(parse('rsi').ok,false)
 assert.deepEqual(parse('ema0').strategy.rules.indicators.emaPeriods,[50,9])
})
test('future mutations cannot change historical decisions',()=>{
 const down=bars.map(c=>({...c,open:1000-c.open,close:1000-c.close,high:1000-c.low,low:1000-c.high}))
 const replay=cs=>backtest(cs,'X',92,opts).tradeList.filter(t=>t.index<400)
 const before=replay(down)
 assert.ok(before.length>0)
 assert.deepEqual(before,replay(down.map((c,i)=>i<400?c:{...c,close:c.high})))
})
