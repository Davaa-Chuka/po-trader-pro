import {registerHooks} from 'node:module'
import {test} from 'node:test'
import assert from 'node:assert/strict'
registerHooks({resolve(s,c,next){return s.startsWith('.')&&!s.endsWith('.ts')?next(s+'.ts',c):next(s,c)}})
const {parseStrategy}=await import('../src/lib/strategy-schema.ts')
const {backtestStrategy}=await import('../src/lib/strategy-backtest.ts')
const {calculateReplayStats,readStoredStats,statsForSave}=await import('../src/lib/strategy-replay-proof.ts')
const raw={name:'Synthetic test',rules:{call:{all:[{left:'close',op:'>',right:1}]},expirySeconds:60}}
const strategy=parseStrategy(raw).strategy
const candles=Array.from({length:420},(_,i)=>({time:900000+i*60,open:100+i,high:102+i,low:99+i,close:101+i}))
const input={candles,asset:'EURUSD_otc',source:'simulation',payout:92}
test('server recomputes identical replay metrics with source and evidence identity',()=>{
 const result=backtestStrategy(candles,strategy,92,input.asset)
 const receipt=calculateReplayStats(strategy,input)
 assert.ok(result.trades>0)
 assert.equal(receipt.trades,result.trades)
 assert.equal(receipt.winRate,result.winRate)
 assert.equal(receipt.profit,result.totalProfit)
 assert.equal(receipt.sourceVerified,false)
 assert.equal(receipt.calculation,'server-replay-v1')
 assert.match(receipt.inputSha256,/^[a-f0-9]{64}$/)
 assert.deepEqual(readStoredStats(receipt),receipt)
 assert.notEqual(calculateReplayStats(strategy,{...input,payout:90}).inputSha256,receipt.inputSha256)
 assert.equal(readStoredStats({...receipt,profit:receipt.profit+10}).calculation,'legacy-unverified')
})
test('imported numbers are never trusted and old proof cannot be replaced by an unverified claim',()=>{
 const imported={...strategy,stats:{trades:500,winRate:99.9,profit:250,calculation:'server-replay-v1'}}
 assert.equal(statsForSave(imported,undefined).calculation,'unverified-import')
 const saved=calculateReplayStats(strategy,input)
 const prior={rules:JSON.stringify(strategy.rules),stats:JSON.stringify(saved)}
 assert.deepEqual(statsForSave(imported,undefined,prior),saved)
 assert.equal(statsForSave(imported,input).calculation,'server-replay-v1')
 const changed={...strategy,rules:{...strategy.rules,expirySeconds:120}}
 assert.throws(()=>statsForSave(changed,undefined,prior),/Rules changed/)
})
test('invalid or incomplete history, payout, oversized rules and incorrect indicators are rejected',()=>{
 assert.throws(()=>calculateReplayStats(strategy,{...input,candles:candles.slice(0,99)}))
 assert.throws(()=>calculateReplayStats(strategy,{...input,candles:candles.filter((_,i)=>i!==100)}))
 assert.throws(()=>calculateReplayStats(strategy,{...input,payout:110}))
 const now=(candles.at(-1).time+59)*1000
 assert.throws(()=>calculateReplayStats(strategy,input,now),/unfinished/)
 assert.equal(parseStrategy({...raw,rules:{...raw.rules,indicators:{rsiPeriod:100}}}).ok,false)
 assert.equal(parseStrategy({...raw,rules:{...raw.rules,call:{all:Array(9).fill({left:'close',op:'>',right:1})}}}).ok,false)
})
