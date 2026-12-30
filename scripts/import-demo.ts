// Operator only. Both applications must be offline. Never accept browser uploads.
import {PrismaClient, type Prisma} from '@prisma/client'
import {existsSync,lstatSync,readFileSync} from 'node:fs'
import {isDeepStrictEqual} from 'node:util'
import {postgresUrl} from '../src/lib/storage'

async function snapshot(tx:Prisma.TransactionClient){
  const orderBy={id:'asc'} as const
  const config=await tx.botConfig.findMany({orderBy,omit:{ssid:true,derivToken:true}})
  return {config,trades:await tx.trade.findMany({orderBy}),signals:await tx.signal.findMany({orderBy}),
    strategies:await tx.strategy.findMany({orderBy}),checkpoints:await tx.demoCheckpoint.findMany({orderBy})}
}
async function main(){
  const url=process.env.DATABASE_URL??''
  if(process.argv[2]!=='--trusted-offline-demo'||!/^file:\/[a-zA-Z0-9_./-]+$/.test(url)||
     !process.env.PO_TRADER_POSTGRES_URL||!postgresUrl())throw Error()
  const file=url.slice(5)
  if(!lstatSync(file).isFile()||['-wal','-journal','-shm'].some(s=>existsSync(file+s)))throw Error()
  const journal=file+'.receipts.json'
  if(existsSync(journal)){
    const {writes,version}=JSON.parse(readFileSync(journal,'utf8'))
    if(version!=='core02-m1'||!Array.isArray(writes)||writes.length)throw Error()
  }
  const source=new PrismaClient({datasourceUrl:url})
  const {db}=await import('../src/lib/db')
  try{
    const rows=await source.$transaction(tx=>snapshot(tx))
    if(rows.config.length!==1||rows.config[0].id!=='main'||!rows.config[0].demoMode)throw Error()
    rows.config[0].autoTrade=false
    rows.config[0].lastPlatform=null
    const demo=(r:{market:string|null;accountMode:string|null;engineVersion:string|null})=>
      r.market==='simulation'&&r.accountMode==='demo'&&r.engineVersion==='core02-m1'
    rows.trades=rows.trades.filter(r=>r.isDemo&&demo(r))
    rows.signals=rows.signals.filter(demo)
    rows.checkpoints=rows.checkpoints.filter(r=>r.id==='core02-m1')
    const ids=new Set(rows.signals.map(s=>s.id))
    if(rows.trades.some(t=>t.signalId!==null&&!ids.has(t.signalId)))throw Error()
    await db.$transaction(async tx=>{
      if((await tx.$queryRaw<unknown[]>`SELECT 1 FROM "ReceiptQueue" LIMIT 1`).length)throw Error()
      const existing=await snapshot(tx)
      if(Object.values(existing).every(list=>list.length===0)){
        await tx.botConfig.createMany({data:rows.config})
        await tx.signal.createMany({data:rows.signals})
        await tx.trade.createMany({data:rows.trades})
        await tx.strategy.createMany({data:rows.strategies})
        await tx.demoCheckpoint.createMany({data:rows.checkpoints})
      }
      const result=await snapshot(tx)
      // Database collations can differ.
      for(const group of [rows,result])for(const list of Object.values(group))
        list.sort((a,b)=>a.id===b.id?0:a.id<b.id?-1:1)
      if(!isDeepStrictEqual(result,rows))throw Error()
    },{timeout:60000})
    console.log('Verified DEMO snapshot',Object.fromEntries(Object.entries(rows).map(([k,v])=>[k,v.length])))
  }finally{await source.$disconnect();await db.$disconnect()}
}
main().catch(()=>{console.error('Transfer refused. Check offline backup, schema, pending writes and target.');process.exit(1)})
