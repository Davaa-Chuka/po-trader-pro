import {test} from 'node:test'
import assert from 'node:assert/strict'
import {registerHooks} from 'node:module'
registerHooks({resolve(s,c,next){if(s.startsWith('.')&&!s.endsWith('.ts'))return next(s+'.ts',c);return next(s,c)}})
const {parseOtcSnapshot,createOtcFeed}=await import('../src/lib/otcfeed.ts')
const base=1800000000000
const key='otcf_SYNTHETIC_TEST_KEY_123456'
const series=(n=150)=>Array.from({length:n},(_,i)=>({time:base/1000-(n-i)*60,open:1.062,high:1.064,low:1.060,close:1.061+(i%7)*0.0001,complete:true}))
const sample=(candles=series())=>({ok:true,tier:'free',symbol:'po.EURUSD_otc',broker:'pocketoption',tf:'1m',candles})
const forming={time:base/1000,open:1.061,high:1.063,low:1.060,close:1.062,complete:false,forming:true}
test('source is exact; partial never included in closed analysis and no order signal',()=>{
 const s=parseOtcSnapshot(sample([...series(),forming]),base+1000,49)
 assert.equal(s.contiguous,150); assert.equal(s.closedCount,150); assert.equal(s.forming.time,base/1000);assert.equal(s.latestClosed,true);assert.equal(s.decision,'WAIT')
})
test('strict rejection of wrong provenance, future, duplicate, invalid OHLC and sandbox',()=>{
 for(const p of [{...sample(),broker:'quotex'},{...sample(),tier:'preview'},{...sample(),sandbox:true},
 sample([...series(),{...forming,complete:true}]),sample([...series(),series().at(-1)]),
 sample([{...series()[0],high:0.01}]),sample([...series(),{...forming,time:forming.time+60}])]){
 assert.throws(()=>parseOtcSnapshot(p,base+1000,49),/Invalid or mismatched/)
 }
})
test('latest uninterrupted suffix only, not all observed bars',()=>{
 const b=series();b.splice(-9,1);const s=parseOtcSnapshot(sample([...b,forming]),base+1500,48)
 assert.equal(s.contiguous,8);assert.equal(s.historyReady,false);assert.equal(s.gapCount,1);assert.equal(s.decision,'WAIT')
})
test('stale and missing forming not represented as fresh',()=>{
 const s=parseOtcSnapshot(sample(series().slice(0,-2)),base+1000,49)
 assert.equal(s.latestClosed,false);assert.equal(s.forming,null);assert.match(s.reason,/Stale/)
})
test('secret stays in authenticated fixed upstream request; parallel and minute cache use one request',async()=>{
 let requests=0;const load=createOtcFeed(async (url,init)=>{
 requests++;assert.match(url,/^https:\/\/otcfeed\.com\/v1\/candles\?symbol=po\.EURUSD_otc/);assert.equal(init.headers.Authorization,'Bearer '+key);assert.equal(init.redirect,'error');
 return Response.json(sample(),{headers:{'x-ratelimit-remaining-day':'48'}})
 },()=>base+1000)
 const [a,b]=await Promise.all([load(key),load(key)])
 assert.equal(requests,1);assert.deepEqual(a,b);assert.equal(a.dailyRemaining,48)
 await load(key);assert.equal(requests,1);assert.ok(!JSON.stringify(a).includes(key))
 await assert.rejects(()=>load(undefined),/not configured/)
})
test('provider quota exhausted blocks subsequent request, including concurrent retry',async()=>{
 let n=0;const load=createOtcFeed(async()=>{n++;return Response.json(sample(),{headers:{'x-ratelimit-remaining-day':'0'}})},()=>base+1000)
 assert.equal((await load(key)).dailyRemaining,0)
 await assert.rejects(()=>load(key),/quota/);assert.equal(n,1)
})
test('429 does not loop and response with no free quota is rejected',async()=>{
 let n=0;const load=createOtcFeed(async()=>{n++;return new Response('no',{status:429,headers:{'retry-after':'5'}})},()=>base)
 await assert.rejects(()=>load(key),/quota/);await assert.rejects(()=>load(key),/quota/);assert.equal(n,1)
 const missing=createOtcFeed(async()=>Response.json(sample()),()=>base)
 await assert.rejects(()=>missing(key),/quota could not be verified/)
})
test('quota-consuming endpoint has independent owner-only same-origin guard', async()=>{
 const {canRequestOtcSnapshot}=await import('../src/lib/owner-auth.ts')
 process.env.PO_TRADER_OWNER_PASSWORD='local-test-password-not-real'
 process.env.PO_TRADER_OWNER_USER='owner'
 const headers={host:'test.example',authorization:'Basic '+Buffer.from('owner:local-test-password-not-real').toString('base64')}
 assert.equal(canRequestOtcSnapshot(new Headers(headers)),true)
 assert.equal(canRequestOtcSnapshot(new Headers({...headers,origin:'https://evil.example'})),false)
 assert.equal(canRequestOtcSnapshot(new Headers({...headers,'sec-fetch-site':'same-origin'})),false)
 assert.equal(canRequestOtcSnapshot(new Headers({...headers,'sec-fetch-site':'same-origin',origin:'https://test.example'})),true)
 assert.equal(canRequestOtcSnapshot(new Headers({host:'test.example','x-po-internal-token':'whatever'})),false)
})
