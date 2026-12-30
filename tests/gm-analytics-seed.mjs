import assert from 'node:assert/strict'
import {PrismaClient} from '@prisma/client'
// Synthetic test data only; never modify a production or user database.
assert.ok(process.env.DATABASE_URL?.startsWith('file:/tmp/po-trader-fixture-'))
const db=new PrismaClient()
try{
 assert.equal(await db.trade.count(),0)
 const now=Date.now()-120000
 const openTime=new Date(now),expiresAt=new Date(now+60000)
 const row=(n,status,closePrice,profit)=>({id:'sim-ui-analytics-'+n,requestId:'ui-analytics-'+n,signalId:'synthetic-ui-'+n,
  market:'simulation',accountMode:'demo',engineVersion:'core02-m1',lifecycle:'SETTLED',status,asset:'EURUSD_otc',direction:'call',amount:1,payout:92,
  expirySeconds:60,openPrice:100,closePrice,openTime,quoteAt:openTime,expiresAt,closeTime:expiresAt,exitQuoteAt:expiresAt,profit,confidence:70,isDemo:true,source:'manual'})
 await db.trade.createMany({data:[row(1,'win',101,.92),row(2,'draw',100,0),row(3,'loss',99,-1)]})
 console.log('Created 3 synthetic settled fixture rows')
}finally{await db.$disconnect()}
