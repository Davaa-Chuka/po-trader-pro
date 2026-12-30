// Deploy checked-in migrations without exposing Prisma CLI database metadata.
import {spawnSync} from 'node:child_process'
import {postgresUrl} from '../src/lib/storage'
async function main(){
  const url=postgresUrl()
  if(!url)throw Error()
  const result=spawnSync(process.execPath,['node_modules/prisma/build/index.js','migrate','deploy','--schema','prisma/pg/schema.prisma'],{
    env:{NODE_ENV:'production',PATH:process.env.PATH,HOME:process.env.HOME,PO_TRADER_POSTGRES_URL:url,CHECKPOINT_DISABLE:'1'},
    stdio:'ignore',timeout:90000
  })
  if(result.status!==0)throw Error()
  const {db}=await import('../src/lib/db')
  try{
    // Exercise all generated projections before accepting any HTTP requests.
    await db.$transaction([db.botConfig.findFirst(),db.trade.findFirst(),db.signal.findFirst(),
      db.strategy.findFirst(),db.demoCheckpoint.findFirst(),
      db.$queryRaw`SELECT "seq","key","version","path","body" FROM "ReceiptQueue" LIMIT 0`])
    console.log('PostgreSQL migrations and storage checks passed.')
  }finally{await db.$disconnect()}
}
main().catch(()=>{
  console.error('PostgreSQL unavailable or migration failed. Startup stopped. No SQLite fallback.')
  process.exit(1)
})
