import assert from 'node:assert/strict'
import {execFileSync} from 'node:child_process'
import {mkdtempSync,writeFileSync} from 'node:fs'
import {createRequire} from 'node:module'
const require=createRequire(import.meta.url)
assert.ok(process.env.PO_TRADER_POSTGRES_URL==='postgresql://fixture@127.0.0.1:55724/postgres?sslmode=disable')
process.env.DATABASE_URL='file:'+mkdtempSync('/tmp/core10-import-')+'/test.db'
execFileSync('./node_modules/.bin/prisma',['db','push','--skip-generate'])
execFileSync('bun',['scripts/init-postgres.ts'])
const src=new (require('@prisma/client').PrismaClient)()
const dest=new (require('po-pg-client').PrismaClient)()
const run=()=>execFileSync('bun',['scripts/import-demo.ts','--trusted-offline-demo'],{stdio:'pipe'})
try{
 await src.botConfig.create({data:{ssid:'fixture',derivToken:'fixture',autoTrade:true,minConfidence:79}})
 const data={asset:'fixture',market:'simulation',accountMode:'demo',engineVersion:'core02-m1',direction:'call'}
 await src.signal.create({data:{...data,id:'s',confidence:72,acted:true}})
 await src.trade.create({data:{...data,id:'t',amount:2,lifecycle:'UNKNOWN',signalId:'s'}})
 await src.trade.create({data:{...data,id:'legacy',amount:2,engineVersion:null}})
 await src.strategy.create({data:{id:'x',name:'test',rules:'{}'}})
 await src.demoCheckpoint.create({data:{id:'core02-m1',offset:1}})
 const journal=process.env.DATABASE_URL.slice(5)+'.receipts.json'
 const queue=writes=>writeFileSync(journal,JSON.stringify({version:'core02-m1',writes}))
 queue([{}]);assert.throws(run);assert.equal(await dest.botConfig.count(),0)
 queue([]);run();run()
 const cfg=await dest.botConfig.findFirst()
 assert.deepEqual([cfg.ssid,cfg.derivToken,cfg.autoTrade,cfg.minConfidence],[null,null,false,79])
 assert.equal(await dest.trade.count(),1)
 assert.deepEqual(await dest.trade.findFirst(),await src.trade.findUnique({where:{id:'t'}}))
 assert.equal(await src.trade.count(),2)
 await src.botConfig.update({where:{id:'main'},data:{minConfidence:80}})
 assert.throws(run);assert.equal((await dest.botConfig.findFirst()).minConfidence,79)
 console.log('PASS private import, pending refusal, archive isolation, credential removal, exact retry, conflict refusal')
}finally{await src.$disconnect();await dest.$disconnect()}
