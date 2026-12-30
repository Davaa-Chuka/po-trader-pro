// Local mock transport only; does NOT run the signal engine or contact a broker.
import { createServer } from 'node:http'
import { Server } from 'socket.io'
import { createRequire } from 'node:module'
const { chromium } = createRequire(import.meta.url)('playwright')
import assert from 'node:assert/strict'

const http = createServer()
const io = new Server(http, { cors: { origin: 'http://127.0.0.1:3151' } })
const cfg = { ssid: null, derivToken: null, serverRegion: 'api-l', demoMode: true, autoTrade: false, tradeAmount: 1, minConfidence: 65, expirySeconds: 60, maxTrades: 30, maxConcurrent: 2, martingale: false, mgFactor: 2, mgMaxSteps: 3, stopLoss: 50, takeProfit: 100, selectedAssets: ['EURUSD_otc'], newsFilter: false, dailyStopLoss: 0, dailyProfitTarget: 0, dynamicStake: false, adaptiveThresholds: false }
const asset = 'EURUSD_otc'
const assets = [{asset, name:'EUR/USD OTC (mock)',category:'otc',payout:92,open:true,price:1.15}]
let requests = [], mode = 'disconnected', running = false
const end = Math.floor(Date.now()/60000)*60000
const candles=Array.from({length:80},(_,i)=>({time:(end-(80-i)*60000)/1000,open:1+i/1000,high:1.002+i/1000,low:0.999+i/1000,close:1.001+i/1000}))
function state(socket) {socket.emit('state',{mode,authenticated:mode==='simulation',accountType:'demo',botRunning:running,config:{...cfg},ledger:{ready:true,queued:0,error:null,reserved:0,unresolved:[]},balance:10000,chartAsset:asset})}
io.on('connection', socket=>{
  state(socket);socket.emit('assets',assets)
  socket.emit('signals:list',[]);socket.emit('trades:list',[])
  socket.on('sim:start',()=>{requests.push('sim:start');mode='simulation';state(socket);socket.emit('candles',{asset,candles,forming:null,total:candles.length});socket.emit('balance',{balance:10000,accountType:'demo',demoBalance:10000,realBalance:null})})
  socket.on('config:update',(p,ack)=>{requests.push('config:update');Object.assign(cfg,p);socket.emit('config',{...cfg});ack?.({ok:true,config:{...cfg}})})
  socket.on('bot:start',(_p,ack)=>{requests.push('bot:start');running=true;socket.emit('bot:status',{running:true});ack?.({ok:true});socket.emit('scan',{ts:Date.now(),scanned:1,signals:1,threshold:65,best:{asset,confidence:77,direction:'call'}});const n=Date.now();socket.emit('signal',{id:'fixture-1',asset,direction:'call',confidence:77,provenance:{source:'simulation',mode:'demo',version:'fixture-only',expirySeconds:60,payoutVerified:false},expirySeconds:60,createdAt:n,entryAt:n+4000,expiresAt:n+64000,price:1.08,payout:92,components:{ema:0.5,rsi:0.2,stoch:0.2,macd:0.5,bollinger:0.2,pattern:0,sr:0,momentum:0.4,mtf:0.5,htf:0},regime:'trending',reasons:['MOCK RECEIPT — not an engine prediction'],acted:false})})
  socket.on('bot:stop',()=>{requests.push('bot:stop');running=false;socket.emit('bot:status',{running:false})})
  socket.on('trade:manual',()=>requests.push('unexpected trade'))
  socket.on('signal:take',()=>requests.push('unexpected signal order'))
  socket.on('set:account',()=>requests.push('unexpected account change'))
  socket.on('subscribe',()=>{})
})
await new Promise(resolve=>http.listen(3152,'127.0.0.1',resolve))
const browser=await chromium.launch({executablePath:process.env.GM_CHROME_PATH || '/usr/bin/chromium',headless:true,args:['--no-sandbox']})
try{
  const page=await browser.newPage({viewport:{width:390,height:844}})
  const errors=[]
  page.on('pageerror',e=>errors.push(String(e)))
  // Do not let UI test access external services.
  await page.route('**/*', route => new URL(route.request().url()).hostname==='127.0.0.1'?route.continue():route.abort())
  const res=await page.goto('http://127.0.0.1:3151',{waitUntil:'domcontentloaded',timeout:90000})
  assert.equal(res.status(),200)
  await page.getByRole('button',{name:'Connect',exact:true}).click()
  await page.getByRole('button',{name:'Start Simulation',exact:true}).click()
  await page.locator('#scan-controls').getByText('SIGNAL ONLY',{exact:true}).waitFor()
  assert.equal(await page.getByRole('button',{name:/Place CALL trade/}).isDisabled(),true)
  await page.getByRole('button',{name:'START SCAN',exact:true}).click()
  await page.getByRole('button',{name:'Signal details for EURUSD_otc'}).waitFor()
  assert.equal(await page.getByText('Confluence score',{exact:true}).count(),1)
  assert.ok(await page.getByText('CALL ▲',{exact:true}).count()>=1)
  assert.ok(await page.getByText('77%',{exact:true}).count()>=1)
  const quick = page.getByRole('region',{name:'Current signal summary'})
  await quick.getByText('CALL ▲',{exact:true}).waitFor()
  assert.ok((await quick.innerText()).includes('not a win probability'))
  assert.ok((await quick.innerText()).includes('SIMULATION · synthetic data'))
  assert.equal(await page.getByRole('button',{name:/TAKE/}).count(),0)
  assert.equal(cfg.autoTrade,false)
  await page.screenshot({path:'../GM-WEB-03-mobile-mock.png',fullPage:true})
  await page.getByRole('button',{name:'STOP SCAN',exact:true}).click()
  await page.getByRole('switch',{name:'Enable local DEMO automatic simulation'}).click()
  await page.getByText('AUTO · LOCAL DEMO',{exact:true}).waitFor()
  assert.equal(cfg.autoTrade,true)
  await page.getByRole('switch',{name:'Enable local DEMO automatic simulation'}).click()
  await page.locator('#scan-controls').getByText('SIGNAL ONLY',{exact:true}).waitFor()
  assert.equal(cfg.autoTrade,false)
  assert.equal(requests.filter(e=>e.startsWith('unexpected')).length,0)
  assert.deepEqual(errors,[])
  const news = await page.request.get('http://127.0.0.1:3151/api/news')
  assert.equal((await news.json()).aiAvailable,false)
  const ai = await page.request.post('http://127.0.0.1:3151/api/analyze',{data:{asset}})
  assert.equal(ai.status(),503)
  console.log(JSON.stringify({pass:true,viewport:'390x844',requests,externalAI:'off',browserErrors:errors,qualification:'MOCK ONLY — no real feed/engine/order test'},null,2))
}finally{await browser.close();await new Promise(resolve=>io.close(resolve));http.close()}
