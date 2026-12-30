// Actual production browser with a disposable locally simulated interrupted OPEN receipt.
import assert from 'node:assert/strict'
import {createRequire} from 'node:module'
const require=createRequire(import.meta.url)
const {chromium}=require('playwright')
const url='http://127.0.0.1:'+process.env.PORT
const browser=await chromium.launch({executablePath:process.env.GM_CHROME_PATH,headless:true,args:['--no-sandbox']})
try{
 const page=await browser.newPage({viewport:{width:390,height:844},httpCredentials:{username:'owner',password:process.env.PO_TRADER_OWNER_PASSWORD}})
 const errors=[];page.on('pageerror',e=>errors.push(String(e)))
 await page.route('**/*',r=>new URL(r.request().url()).hostname==='127.0.0.1'?r.continue():r.abort())
 assert.equal((await page.goto(url,{waitUntil:'domcontentloaded'})).status(),200)
 const ledger=page.getByLabel('Receipt ledger')
 await ledger.getByText('Ledger ready',{exact:true}).waitFor({timeout:30000})
 await ledger.getByText(/Unresolved simulation \$3.00/).waitFor()
 assert.equal(await ledger.getByRole('button',{name:'Void unresolved simulation'}).count(),0)
 await page.getByRole('button',{name:'Connect',exact:true}).click()
 await page.getByRole('button',{name:'Start Simulation',exact:true}).click()
 const button=ledger.getByRole('button',{name:'Void unresolved simulation'})
 await button.waitFor()
 assert.ok((await ledger.innerText()).includes('$3.00 reserved'))
 const get=async path=>await (await page.request.get(url+path)).json()
 assert.equal((await get('/api/trades')).trades[0].lifecycle,'UNKNOWN')
 page.once('dialog',d=>d.dismiss())
 await button.click()
 assert.equal((await get('/api/trades')).trades[0].lifecycle,'UNKNOWN')
 await page.screenshot({path:'../GM-JOURNAL-unresolved.png',fullPage:false})
 page.once('dialog',d=>d.accept())
 await button.click()
 await ledger.getByText('Simulation reservation released',{exact:true}).waitFor({timeout:12000})
 assert.ok((await ledger.innerText()).includes('$0.00 reserved'))
 const rows=(await get('/api/trades')).trades
 assert.equal(rows.length,1);assert.equal(rows[0].lifecycle,'VOID');assert.equal(rows[0].profit,0)
 assert.equal(rows[0].closePrice,null)
 assert.equal((await get('/api/stats')).totalTrades,0)
 assert.deepEqual(errors,[])
 console.log(JSON.stringify({pass:true,productionBrowser:'restart OPEN→UNKNOWN→explicit local simulation VOID, cancellation preserved record',reservedBefore:3,reservedAfter:0,settled:0,realOrders:0,pageErrors:errors},null,2))
}finally{await browser.close()}
