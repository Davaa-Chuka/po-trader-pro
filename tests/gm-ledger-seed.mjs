// Create a single synthetic interrupted OPEN in a disposable QA SQLite database.
import assert from 'node:assert/strict'
import {PrismaClient} from '@prisma/client'
assert.ok(process.env.DATABASE_URL?.startsWith('file:/tmp/po-trader-ledger-ui-'))
const db=new PrismaClient()
try{
 assert.equal(await db.trade.count(),0)
 const openTime=Date.now()-120000
 await db.trade.create({data:{
  id:'sim-ui-restart-fixture',requestId:'ui-restart-fixture',market:'simulation',accountMode:'demo',engineVersion:'core02-m1',
  asset:'EURUSD_otc',direction:'call',amount:3,payout:92,expirySeconds:60,openPrice:100,
  openTime:new Date(openTime),quoteAt:new Date(openTime),expiresAt:new Date(openTime+60000),
  status:'open',lifecycle:'OPEN',profit:0,confidence:0,isDemo:true,source:'manual',
 }})
 console.log('Created exactly one synthetic OPEN fixture; no broker order.')
}finally{await db.$disconnect()}
