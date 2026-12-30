// Full production web + local simulator smoke. No broker connection/order, no external AI.
import { createRequire } from 'node:module'
import assert from 'node:assert/strict'
const { chromium }= createRequire(import.meta.url)('playwright')
const url='http://127.0.0.1:3153'
const password=process.env.PO_TRADER_OWNER_PASSWORD
if(!password||password.length<16) throw Error('require disposable local QA password')
const authorization='Basic '+Buffer.from('owner:'+password).toString('base64')
const headers={authorization}
const initial=await fetch(url+'/')
assert.equal(initial.status,401)
assert.equal((await fetch(url+'/api/config')).status,401)
assert.equal((await fetch(url+'/healthz')).status,200)
const unauthorizedSocket=await fetch(url+'/engine/?EIO=4&transport=polling')
assert.ok([401,403].includes(unauthorizedSocket.status),String(unauthorizedSocket.status))
const cross=await fetch(url+'/engine/?EIO=4&transport=polling',{headers:{...headers,origin:'https://example.invalid'}})
assert.equal(cross.status,403)
const external=await fetch(url+'/api/trades',{method:'POST',headers:{...headers,'content-type':'application/json'},body:'{}'})
assert.equal(external.status,403)
const browser=await chromium.launch({executablePath:process.env.GM_CHROME_PATH||'/usr/bin/chromium',headless:true,args:['--no-sandbox']})
try{
 const context=await browser.newContext({viewport:{width:390,height:844},httpCredentials:{username:'owner',password}})
 const page=await context.newPage()
 const errors=[]
 page.on('pageerror',e=>errors.push(String(e)))
 await page.route('**/*',route=>new URL(route.request().url()).hostname==='127.0.0.1'?route.continue():route.abort())
 assert.equal((await page.goto(url,{waitUntil:'domcontentloaded',timeout:60000})).status(),200)
 await page.getByRole('button',{name:'Connect',exact:true}).click()
 await page.getByRole('button',{name:'Start Simulation',exact:true}).click()
 const quick=page.getByRole('region',{name:'Current signal summary'})
 await quick.getByText('SIMULATION · synthetic data',{exact:true}).waitFor({timeout:30000})
 await quick.getByText('Ledger ready',{exact:true}).waitFor({timeout:30000})
 await page.locator('#scan-controls').getByText('SIGNAL ONLY',{exact:true}).waitFor()
 assert.ok(await page.getByRole('button',{name:/Place CALL trade/}).isDisabled())
 await page.getByRole('button',{name:'START SCAN',exact:true}).click()
 await page.getByRole('button',{name:'STOP SCAN',exact:true}).waitFor()
 // Wait a bounded time for scan, no order ever sent. Data is synthetic.
 await page.getByText(/Last scan|Scanning every candle close/).first().waitFor({timeout:30000})
 const body=await quick.innerText()
 const config=await page.request.get(url+'/api/config')
 assert.equal(config.status(),200)
 const data=await config.json()
 assert.equal(data.ssid,null);assert.equal(data.derivToken,null)
 assert.equal(data.autoTrade,false)
 await page.screenshot({path:'../GM-INTEGRATION-mobile.png',fullPage:false})
 await page.getByRole('button',{name:'STOP SCAN',exact:true}).click()
 await page.getByRole('button',{name:'START SCAN',exact:true}).waitFor()
 assert.deepEqual(errors,[])
 console.log(JSON.stringify({pass:true,auth:'HTTP and socket unauthorized denied, valid browser authenticated',ui:'actual production build and engine, local synthetic simulation, scanner start/stop',current:body,externalAI:'disabled',realOrders:0,pageErrors:errors},null,2))
}finally{await browser.close()}
