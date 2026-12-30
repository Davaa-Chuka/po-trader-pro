// Actual mobile browser settings ACK and persistent readback across a server restart.
// The runner explicitly points to an isolated local SQLite DB.
import assert from 'node:assert/strict'
import {createRequire} from 'node:module'
const {chromium}=createRequire(import.meta.url)('playwright')
assert.ok(process.env.DATABASE_URL?.startsWith('file:/tmp/po-trader-settings-ui-'))
const browser=await chromium.launch({executablePath:process.env.GM_CHROME_PATH,headless:true,args:['--no-sandbox']})
const url='http://127.0.0.1:'+process.env.PORT
try{
 const page=await browser.newPage({viewport:{width:390,height:844},httpCredentials:{username:'owner',password:process.env.PO_TRADER_OWNER_PASSWORD}})
 const errors=[];page.on('pageerror',e=>errors.push(String(e)))
 await page.route('**/*',r=>new URL(r.request().url()).hostname==='127.0.0.1'?r.continue():r.abort())
 assert.equal((await page.goto(url,{waitUntil:'domcontentloaded'})).status(),200)
 await page.getByText('Ledger ready',{exact:true}).waitFor({timeout:30000})
 const settings=async()=>(await page.request.get(url+'/api/config')).json()
 if(process.env.PO_TRADER_TEST_PHASE==='save'){
   assert.equal((await settings()).minConfidence,65)
   await page.getByRole('button',{name:'SAFE',exact:true}).click()
   await page.getByText('SAFE preset saved',{exact:true}).waitFor({timeout:10000})
 }
 const result=await settings()
 assert.equal(result.minConfidence,75);assert.equal(result.maxConcurrent,1);assert.equal(result.maxTrades,20)
 assert.equal(result.ssid,null);assert.equal(result.derivToken,null);assert.equal(result.autoTrade,false)
 const slider=page.getByRole('slider',{name:'Minimum uncalibrated strength score'})
 await slider.waitFor({timeout:10000})
 assert.equal(await slider.getAttribute('aria-valuenow'),'75')
 const trades=(await (await page.request.get(url+'/api/trades')).json()).trades
 assert.equal(trades.length,0)
 assert.deepEqual(errors,[])
 await page.screenshot({path:'../GM-CONFIG-settings-'+process.env.PO_TRADER_TEST_PHASE+'.png',fullPage:true})
 console.log(JSON.stringify({pass:true,phase:process.env.PO_TRADER_TEST_PHASE,minConfidence:75,maxConcurrent:1,maxTrades:20,autoTrade:false,actualOrders:0,pageErrors:errors},null,2))
}finally{await browser.close()}
