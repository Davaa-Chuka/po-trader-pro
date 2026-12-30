// Actual Chromium user entry point with production engine and deterministic synthetic candles.
import assert from 'node:assert/strict'
import { readFileSync,existsSync } from 'node:fs'
import { createRequire } from 'node:module'
const {chromium}=createRequire(import.meta.url)('playwright')
const browser=await chromium.launch({executablePath:process.env.GM_CHROME_PATH,headless:true,args:['--no-sandbox']})
const url='http://127.0.0.1:'+process.env.PORT
try{
 const page=await browser.newPage({viewport:{width:390,height:844},httpCredentials:{username:'owner',password:process.env.PO_TRADER_OWNER_PASSWORD}})
 const errors=[];page.on('pageerror',e=>errors.push(String(e)))
 await page.route('**/*',r=>new URL(r.request().url()).hostname==='127.0.0.1'?r.continue():r.abort())
 assert.equal((await page.goto(url,{waitUntil:'domcontentloaded'})).status(),200)
 await page.getByRole('button',{name:'Connect',exact:true}).click()
 await page.getByRole('tab',{name:/Pocket Option/}).click()
 await page.getByLabel('SSID Cookie',{exact:true}).fill('invalid-local-fixture-not-a-session')
 await page.getByRole('button',{name:'Connect Pocket Option',exact:true}).click()
 await page.getByText('Invalid authentication frame or pending record',{exact:true}).waitFor({timeout:10000})
 await page.getByRole('button',{name:'Connect',exact:true}).click()
 await page.getByRole('tab',{name:'Simulation',exact:true}).click()
 await page.getByRole('button',{name:'Start Simulation',exact:true}).click()
 const quick=page.getByRole('region',{name:'Current signal summary'})
 await quick.getByText('SIMULATION · synthetic data',{exact:true}).waitFor()
 await quick.getByText('Ledger ready',{exact:true}).waitFor({timeout:30000})
 const marker=process.env.PO_TRADER_TEST_MARKER
 for(let i=0;i<250&&!existsSync(marker);i++)await new Promise(r=>setTimeout(r,100))
 const [a,b,c]=JSON.parse(readFileSync(marker,'utf8'))
 async function scan(expected,asset){
   await quick.getByRole('button',{name:'Scan now',exact:true}).click()
   await quick.getByRole('status').getByText(expected==='WAIT'?'WAIT · no qualified signal for selected pair':expected+' · saved signal',{exact:true}).waitFor({timeout:9000})
   if(expected!=='WAIT'){
     await quick.getByText(expected==='CALL'?'CALL ▲':'PUT ▼',{exact:true}).waitFor()
     await page.getByRole('button',{name:'Signal details for '+asset}).waitFor()
     assert.ok((await page.getByRole('button',{name:'Signal details for '+asset}).innerText()).includes(expected))
   } else await quick.getByText('WAIT',{exact:true}).waitFor()
   await page.screenshot({path:'../GM-CORE02-signal-'+expected.toLowerCase()+'.png',fullPage:false})
 }
 await scan('CALL',a.asset)
 await page.getByRole('button',{name:'Select '+b.name+' chart',exact:true}).click()
 await scan('PUT',b.asset)
 await page.getByRole('button',{name:'Select '+c.name+' chart',exact:true}).click()
 await scan('WAIT',c.asset)
 const resp=await page.request.get(url+'/api/signals')
 assert.equal(resp.status(),200);const rows=(await resp.json()).signals
 assert.equal(rows.length,2)
 assert.deepEqual(new Set(rows.map(x=>x.direction)),new Set(['call','put']))
 assert.ok(rows.every(x=>x.market==='simulation'&&x.accountMode==='demo'))
 const tr=await page.request.get(url+'/api/trades');assert.equal((await tr.json()).trades.length,0)
 assert.deepEqual(errors,[])
 await page.screenshot({path:'../GM-CORE02-signal-demo.png',fullPage:false})
 console.log(JSON.stringify({pass:true,actualProductionUI:['CALL','PUT','WAIT'],invalidConnectionRejected:true,persisted:2,source:'controlled synthetic M1 only',realOrders:0,browserErrors:errors},null,2))
}finally{await browser.close()}
