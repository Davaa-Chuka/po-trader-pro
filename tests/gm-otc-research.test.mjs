import {test} from 'node:test'
import assert from 'node:assert/strict'
import {registerHooks} from 'node:module'
registerHooks({resolve(s,c,next){return next(s.startsWith('.')&&!s.endsWith('.ts')?s+'.ts':s,c)}})
const {createOtcResearch}=await import('../src/lib/otc-research.ts')
const {parseOtcSnapshot}=await import('../src/lib/otcfeed.ts')
const {inspectSnapshot}=await import('../mini-services/po-trader/src/monte-carlo.ts')
const bun=process.env.GM_BUN_PATH
const fixture=(fetchedAt=Date.now())=>{
 const boundary=Math.floor(fetchedAt/60000)*60
 const candles=Array.from({length:180},(_,i)=>({time:boundary-(180-i)*60,open:100,high:102,low:98,close:100+[1,1,-1,1,0,1][i%6],complete:true}))
 return parseOtcSnapshot({ok:true,symbol:'po.EURUSD_otc',broker:'pocketoption',tf:'1m',tier:'free',candles},fetchedAt,47)
}
test('actual isolated Bun process: 10000 deterministic scenarios, known source only, shared work',async()=>{
 assert.ok(bun,'GM_BUN_PATH required')
 const s=fixture(),expected=inspectSnapshot(s)
 assert.equal(expected.status,'research')
 const worker=createOtcResearch(bun),[a,b]=await Promise.all([worker(s),worker(s)])
 assert.deepEqual(a,expected);assert.deepEqual(b,a);assert.deepEqual(await worker(s),a)
 assert.equal(a.simulation.paths,10000);assert.equal(a.actionable,false);assert.equal(a.calibratedProbability,null)
 assert.equal(a.simulation.draws.up+a.simulation.draws.down+a.simulation.draws.tie,10000)
 assert.equal(s.decision,'WAIT')
})
test('stale/short snapshot cannot run worker; failed runtime returns explicit unavailable',async()=>{
 const worker=createOtcResearch('/nonexistent/no-worker')
 assert.deepEqual(await worker(fixture(Date.now()-120000)),{status:'unavailable',reason:'stale',actionable:false})
 assert.deepEqual(await worker({...fixture(),historyReady:false}),{status:'unavailable',reason:'history',actionable:false})
 assert.deepEqual(await worker(fixture()),{status:'unavailable',reason:'worker',actionable:false})
})
