// Bun offline smoke. Replace fetch BEFORE loading the provider singleton.
import assert from 'node:assert/strict'
let calls=0
process.env.PO_TRADER_OWNER_USER='owner'
process.env.PO_TRADER_OWNER_PASSWORD='offline-test-only-passphrase'
process.env.OTCFEED_API_KEY='otcf_offline_mock_only_fixture'
globalThis.fetch=async()=>{
 calls++
 const t=Math.floor(Date.now()/60000)*60
 const candles=Array.from({length:181},(_,i)=>({time:t+(i-180)*60,complete:i<180,
  open:100,high:102,low:98,close:100+[1,1,-1,-1][i%4]}))
 return Response.json({ok:true,symbol:'po.EURUSD_otc',tf:'1m',tier:'free',broker:'pocketoption',candles},
   {headers:{'x-ratelimit-remaining-day':'47'}})
}
const {POST}=await import('../src/app/api/otcfeed/route.ts')
const headers=new Headers({host:'localhost',origin:'http://localhost'})
assert.equal((await POST({headers})).status,403)
assert.equal(calls,0)
headers.set('authorization','Basic '+Buffer.from('owner:'+process.env.PO_TRADER_OWNER_PASSWORD).toString('base64'))
const res=await POST({headers})
assert.equal(res.status,200)
assert.equal(res.headers.get('cache-control'),'no-store')
const {data,research}=await res.json()
assert.equal(data.decision,'WAIT')
assert.equal(research.nextM1.entryAt,data.lastClosedAt+60000)
assert.equal(research.nextM1.expiresAt,data.lastClosedAt+120000)
assert.equal(research.nextM1.simulation.paths,10000)
assert.equal(research.nextM1.direction,'call')
assert.equal(research.nextM1.actionable,false)
assert.deepEqual((await (await POST({headers})).json()).research,research)
assert.equal(calls,1)
console.log('PASS offline POST owner guard, one mock fetch, validated snapshot, Bun worker, distinct nextM1, no-store + reuse')
