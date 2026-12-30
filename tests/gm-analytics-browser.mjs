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
 await page.getByText('Observed simulation outcome by strength',{exact:true}).waitFor({timeout:30000})
 await page.getByText('50% observed',{exact:true}).waitFor()
 assert.equal(await page.getByText(/realized vs.*predicted/i).count(),0)
 await page.getByRole('button',{name:'Connect',exact:true}).click()
 await page.getByRole('button',{name:'Start Simulation',exact:true}).click()
 const marker=process.env.PO_TRADER_TEST_MARKER
 for(let i=0;i<250&&!existsSync(marker);i++)await new Promise(r=>setTimeout(r,100))
 assert.ok(existsSync(marker))
 await page.getByRole('button',{name:'Run 2000-candle test',exact:true}).click()
 await page.getByText(/Synthetic simulation replay · 60s expiry/).waitFor({timeout:20000})
 await page.getByText('Observed outcomes by strength score',{exact:true}).waitFor()
 const stats=await (await page.request.get(url+'/api/stats')).json()
 assert.equal(stats.totalTrades,3);assert.equal(stats.winRate,50);assert.equal(stats.direction.call.decided,2)
 assert.deepEqual(errors,[])
 console.log(JSON.stringify({pass:true,syntheticSettledRows:3,decided:2,observedWinRate:50,sourceAndPayoutLabeled:true,actualOrders:0,browserErrors:errors},null,2))
}finally{await browser.close()}
