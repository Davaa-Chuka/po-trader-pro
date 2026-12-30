import {test} from 'node:test'
import assert from 'node:assert/strict'
import {registerHooks} from 'node:module'
registerHooks({resolve(s,c,next){return next(s.startsWith('.')&&!s.endsWith('.ts')?s+'.ts':s,c)}})
const {createOtcFeed,parseOtcSnapshot}=await import('../src/lib/otcfeed.ts')
const {OTC_TRIAL_PAIRS}=await import('../mini-services/po-trader/src/otc-symbols.ts')
const {inspectSnapshot}=await import('../mini-services/po-trader/src/monte-carlo.ts')
const key='otcf_synthetic_local_fixture_123456'
const make=(symbol,t)=>({ok:true,broker:'pocketoption',tier:'free',tf:'1m',symbol,candles:Array.from({length:180},(_,i)=>({time:Math.floor(t/60000)*60-(180-i)*60,open:100,high:102,low:98,close:100+[1,1,-1,-1][i%4],complete:true}))})
test('five catalog pairs: strict provenance and independent cached data, no request for unsupported symbols',async()=>{
 let now=Date.now();const paths=[];const load=createOtcFeed(async url=>{const p=new URL(url);const symbol=p.searchParams.get('symbol');paths.push(symbol);assert.equal(p.origin,'https://otcfeed.com');return Response.json(make(symbol,now),{headers:{'x-ratelimit-remaining-day':String(50-paths.length)}})},()=>now)
 for(const symbol of Object.keys(OTC_TRIAL_PAIRS)){
  const a=await load(key,symbol);assert.equal(a.symbol,symbol);assert.equal(a.decision,'WAIT');assert.equal(a.closed.length,180)
  assert.deepEqual(await load(key,symbol),a)
  const r=inspectSnapshot(a);assert.equal(r.status,'research');assert.equal(r.symbol,symbol);assert.equal(r.nextM1.actionable,false)
 }
 assert.equal(paths.length,5);await assert.rejects(()=>load(key,'po.XSS_otc'),/Unsupported/);assert.equal(paths.length,5)
 assert.throws(()=>parseOtcSnapshot(make('po.EURUSD_otc',now),now,45,'po.USDJPY_otc'),/mismatched/)
 now=(Math.floor(now/60000)+1)*60000+1000
 assert.equal((await load(key,'po.EURUSD_otc')).symbol,'po.EURUSD_otc');assert.equal(paths.length,6)
})
test('different pair while upstream is pending cannot receive another symbol or spend extra request',async()=>{
 const now=Date.now();let release,calls=0
 const load=createOtcFeed(async url=>{calls++;await new Promise(r=>release=r);const symbol=new URL(url).searchParams.get('symbol');return Response.json(make(symbol,now),{headers:{'x-ratelimit-remaining-day':'49'}})},()=>now)
 const first=load(key,'po.EURUSD_otc');const same=load(key,'po.EURUSD_otc');await assert.rejects(()=>load(key,'po.GBPUSD_otc'),/Another pair/);release();assert.deepEqual(await first,await same);assert.equal(calls,1)
})
