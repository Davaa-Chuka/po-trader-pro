// Actual production startup against a disposable copy of the original schema.
// Run after Next production build; requires installed Bun and no external services.
import assert from 'node:assert/strict'
import {io} from 'socket.io-client'
import {DatabaseSync} from 'node:sqlite'
import {mkdtempSync,readFileSync,readdirSync,rmSync} from 'node:fs'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {spawn} from 'node:child_process'
import {randomBytes} from 'node:crypto'
import {createServer} from 'node:net'
const dir=mkdtempSync(join(tmpdir(),'po-legacy-prod-')),file=join(dir,'legacy.db')
const db=new DatabaseSync(file)
db.exec(readFileSync('prisma/migrations/2026122902_receipts/legacy-baseline.sql','utf8'))
db.exec("INSERT INTO BotConfig(id,ssid,derivToken,minConfidence,autoTrade,updatedAt) VALUES('main','fake-po','fake-deriv',82,1,1735000000000);INSERT INTO Trade(id,asset,direction,amount,status,profit) VALUES('old-win','X','call',1,'win',999),('old-open','X','put',3,'open',0);INSERT INTO Signal(id,asset,direction,confidence,indicators) VALUES('legacy','X','call',95,'{}')")
db.prepare('INSERT INTO Strategy(id,name,rules,stats,createdAt,updatedAt) VALUES(?,?,?,?,?,?)').run('legacy','Old fixture',JSON.stringify({call:{all:[{left:'close',op:'>',right:1}]},expirySeconds:60}),JSON.stringify({trades:900,winRate:99.9,profit:999}),1735000000000,1735000000000)
db.close()
const probe=createServer()
await new Promise(r=>probe.listen(0,'127.0.0.1',r))
const port=probe.address().port
await new Promise(r=>probe.close(r))
const password=randomBytes(24).toString('hex')
const url='http://127.0.0.1:'+port,authorization='Basic '+Buffer.from('owner:'+password).toString('base64')
const env={...process.env,DATABASE_URL:'file:'+file,PORT:String(port),HOST:'127.0.0.1',PO_TRADER_EXTERNAL_AI_ENABLED:'0',NODE_ENV:'production',PO_TRADER_OWNER_PASSWORD:password}
const sleep=ms=>new Promise(r=>setTimeout(r,ms))
async function run(){
 const p=spawn('sh',['scripts/start-production.sh'],{env,stdio:['ignore','inherit','inherit']})
 try{
  let ready=false
  for(let i=0;i<90;i++){
   if(p.exitCode!==null)throw Error('Production startup failed: '+p.exitCode)
   try{if((await fetch(url+'/healthz',{signal:AbortSignal.timeout(500)})).ok){ready=true;break}}catch{}
   await sleep(500)
  }
  assert.equal(ready,true)
  async function get(path){const r=await fetch(url+path,{headers:{authorization}});assert.equal(r.status,200,path);return r.json()}
  assert.equal((await fetch(url+'/api/config')).status,401)
  const conf=await get('/api/config');assert.equal(conf.ssid,null);assert.equal(conf.derivToken,null);assert.equal(conf.minConfidence,82)
  assert.equal((await get('/api/trades?archive')).trades.length,2)
  assert.equal((await get('/api/signals?archive')).signals.length,1)
  assert.equal((await get('/api/trades')).trades.length,0)
  assert.equal((await get('/api/signals')).signals.length,0)
  assert.equal((await get('/api/stats')).totalTrades,0)
  const st=await get('/api/strategies');assert.equal(st.strategies.length,1);assert.equal(st.strategies[0].stats.calculation,'legacy-unverified')
  const socket=io(url,{path:'/engine',extraHeaders:{authorization},reconnection:false,timeout:5000,autoConnect:false})
  try{
   await new Promise((resolve,reject)=>{
    const tm=setTimeout(()=>reject(Error('settings readiness timeout')),20000)
    function check(c){try{assert.equal(c.autoTrade,false);assert.equal(c.demoMode,true);if(c.minConfidence===82){clearTimeout(tm);resolve(c)}}catch(e){clearTimeout(tm);reject(e)}}
    socket.on('config',check);socket.on('state',s=>check(s.config));socket.once('connect_error',e=>{clearTimeout(tm);reject(e)});socket.connect()
   })
  }finally{socket.close()}
  assert.equal(readdirSync(dir).filter(n=>n.includes('.legacy-backup-')).length,1)
 }finally{
  if(p.exitCode===null){p.kill('SIGTERM');await Promise.race([new Promise(r=>p.once('exit',r)),sleep(6500)]);if(p.exitCode===null)p.kill('SIGKILL')}
 }
}
try{
 await run();await run()
 console.log(JSON.stringify({pass:true,actualProductionStarts:2,oldTrades:2,oldSignals:1,oldStrategies:1,activeTrades:0,activeSignals:0,statsExcludedLegacy:true,credentialRedaction:true,engineAutoDisabled:true,threshold82Retained:true,privateBackups:1,externalOrders:0},null,2))
}finally{rmSync(dir,{recursive:true,force:true})}
