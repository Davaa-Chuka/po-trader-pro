// Production mobile UI, locally supplied synthetic bars and actual SQLite strategy records.
import assert from 'node:assert/strict'
import {existsSync} from 'node:fs'
import {createRequire} from 'node:module'
const {chromium}=createRequire(import.meta.url)('playwright')
const url='http://127.0.0.1:'+process.env.PORT
const browser=await chromium.launch({executablePath:process.env.GM_CHROME_PATH,headless:true,args:['--no-sandbox']})
try{
 const page=await browser.newPage({viewport:{width:390,height:844},httpCredentials:{username:'owner',password:process.env.PO_TRADER_OWNER_PASSWORD}})
 const errors=[];page.on('pageerror',e=>errors.push(String(e)))
 await page.route('**/*',r=>new URL(r.request().url()).hostname==='127.0.0.1'?r.continue():r.abort())
 assert.equal((await page.goto(url,{waitUntil:'domcontentloaded'})).status(),200)
 await page.getByRole('button',{name:'Connect',exact:true}).click()
 await page.getByRole('button',{name:'Start Simulation',exact:true}).click()
 await page.getByText('Ledger ready',{exact:true}).waitFor({timeout:30000})
 const marker=process.env.PO_TRADER_TEST_MARKER
 for(let i=0;i<250&&!existsSync(marker);i++)await new Promise(r=>setTimeout(r,100))
 assert.ok(existsSync(marker))
 const name='Synthetic replay test'
 const rule={name,rules:{call:{all:[{left:'close',op:'>',right:1}]},expirySeconds:60},stats:{trades:999,winRate:99.9,profit:9999,calculation:'server-replay-v1'}}
 await page.getByRole('tab',{name:'Upload',exact:true}).click()
 await page.getByPlaceholder(/paste strategy JSON here/).fill(JSON.stringify(rule))
 await page.getByRole('button',{name:'Validate & Save to Library'}).click()
 await page.getByText('Strategy uploaded to library',{exact:true}).waitFor()
 await page.getByRole('tab',{name:/^Library/}).click()
 const card=page.getByRole('button').filter({hasText:name}).filter({hasText:'Unverified history'})
 await card.waitFor()
 const get=async()=>(await (await page.request.get(url+'/api/strategies')).json()).strategies
 let rows=await get();assert.equal(rows.length,1);assert.equal(rows[0].stats.calculation,'unverified-import')
 await card.click()
 await page.getByRole('button',{name:/Backtest on/}).click()
 await page.getByText(/Synthetic simulation replay/).waitFor({timeout:20000})
 await page.getByRole('button',{name:'Save stats',exact:true}).click()
 await page.getByText('Stats saved',{exact:true}).waitFor({timeout:20000})
 rows=await get();assert.equal(rows.length,1)
 const saved=rows[0],stats=saved.stats
 assert.equal(stats.calculation,'server-replay-v1')
 assert.equal(stats.source,'simulation');assert.equal(stats.sourceVerified,false)
 assert.ok(stats.trades>0&&stats.trades<999);assert.equal(stats.trades,stats.wins+stats.losses+stats.draws)
 assert.match(stats.inputSha256,/^[a-f0-9]{64}$/)
 const resp=await page.request.post(url+'/api/strategies',{data:{strategy:{...saved,stats:rule.stats}},headers:{origin:url}})
 assert.equal(resp.status(),200);assert.deepEqual((await resp.json()).strategy.stats,stats)
 const changed=await page.request.put(url+'/api/strategies/'+saved.id,{data:{strategy:{...saved,rules:{...saved.rules,expirySeconds:120}}},headers:{origin:url}})
 assert.equal(changed.status(),400)
 assert.equal((await get())[0].rules.expirySeconds,60)
 assert.deepEqual((await get())[0].stats,stats)
 assert.equal((await (await page.request.get(url+'/api/trades')).json()).trades.length,0)
 assert.deepEqual(errors,[])
 console.log(JSON.stringify({pass:true,source:'controlled synthetic, not live accuracy',actualReplayTrades:stats.trades,persistedReceipt:true,importedFakeStatsNotTrusted:true,realOrders:0,pageErrors:errors},null,2))
 await page.screenshot({path:'../GM-STRATEGY-replay-browser.png',fullPage:true})
}finally{await browser.close()}
