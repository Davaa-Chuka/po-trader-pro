import { NextRequest, NextResponse } from 'next/server'
import { z } from 'zod'
import { ASSET_UNIVERSE } from '../../../../mini-services/po-trader/src/assets'
import { db } from '@/lib/db'
import { canWriteEngineRecord } from '@/lib/owner-auth'
import { sameReceiptValue, DEMO_LEDGER, RECEIPT_VERSION } from '../../../../mini-services/po-trader/src/types'

export const dynamic = 'force-dynamic'
const json = NextResponse.json
const order = z.object({
  id:z.string().regex(/^sim-[a-zA-Z0-9-]{1,90}$/), market:z.literal('simulation'),
  accountMode:z.literal('demo'),engineVersion:z.literal(RECEIPT_VERSION),isDemo:z.literal(true),
  source:z.enum(['manual','bot']),direction:z.enum(['call','put']),asset:z.string().regex(/^[\w.-]{1,80}$/),
  signalId:z.string().min(1).max(200).nullable(),requestId:z.string().min(1).max(100),
  amount:z.number().min(0.1).max(1000),payout:z.number().positive().max(100),
  confidence:z.int().min(0).max(95),expirySeconds:z.union([z.literal(30),z.literal(60),z.literal(120),z.literal(300)]),
  openTime:z.int().positive(),quoteAt:z.int().positive(),expiresAt:z.int().positive(),
  openPrice:z.number().positive(),lifecycle:z.literal('OPEN'),status:z.literal('open')
})
export async function GET(req:NextRequest) {
  try {
    const sp=req.nextUrl.searchParams
    if (sp.has('recovery')) {
      if (!canWriteEngineRecord(req.headers)) return json({error:'Engine only'},{status:403})
      const midnight=new Date(Date.now())
      midnight.setUTCHours(0,0,0,0)
      const settled={...DEMO_LEDGER,lifecycle:'SETTLED',isDemo:true}
      const [pending,recent,total,today,receipts,checkpoint] = await db.$transaction([
        db.trade.findMany({where:{...DEMO_LEDGER,isDemo:true,status:'open',lifecycle:{in:['OPEN','UNKNOWN']}}}),
        db.trade.findMany({where:settled,orderBy:[{closeTime:'desc'},{id:'desc'}],take:300}),
        db.trade.aggregate({where:settled,_sum:{profit:true}}),
        db.trade.aggregate({where:{...settled,closeTime:{gte:midnight}},_sum:{profit:true}}),
        db.signal.findMany({where:{engineVersion:RECEIPT_VERSION,expiresAt:{gt:new Date(Date.now())}},select:{id:true}}),
        db.demoCheckpoint.findUnique({where:{id:RECEIPT_VERSION}}),
      ])
      return json({pending,recent,receipts,balance:Math.round((10000+(total._sum.profit??0)-(checkpoint?.offset??0))*100)/100,
        daily:Math.round((today._sum.profit??0)*100)/100})
    }
    const status=sp.get('status')
    const archived=sp.has('archive')
    const trades=await db.trade.findMany({where:{
      ...(archived?{engineVersion:null}:{...DEMO_LEDGER,isDemo:true}),
      status:status==='settled'?{in:['win','loss','draw']}:status??undefined,
      source:sp.get('source')??undefined,id:sp.get('id')??undefined,
    },orderBy:[{openTime:'desc'},{id:'desc'}],take:Math.max(1,Math.min(Number.parseInt(sp.get('limit')??'100')||100,500))})
    return json({trades,archived})
  } catch { return json({error:'Trade history unavailable'},{status:503}) }
}

export async function POST(req:NextRequest) {
  if (!canWriteEngineRecord(req.headers)) return json({error:'Engine authentication required'},{status:403})
  const body=await req.json().catch(()=>null)
  if (body?.action==='resetSimulation') {
    try {
      return await db.$transaction(async tx=>{
        if(await tx.trade.count({where:{...DEMO_LEDGER,status:'open'}})) return json({error:'Reserved funds'},{status:409})
        const total=await tx.trade.aggregate({where:{...DEMO_LEDGER,lifecycle:'SETTLED'},_sum:{profit:true}})
        const offset=total._sum.profit??0
        await tx.demoCheckpoint.upsert({where:{id:RECEIPT_VERSION},create:{id:RECEIPT_VERSION,offset},update:{offset}})
        return json({ok:true})
      })
    } catch { return json({error:'Reset unavailable'},{status:503}) }
  }
  const parsed=order.safeParse(body)
  if(!parsed.success) return json({error:'Invalid simulated order'},{status:400})
  const b=parsed.data
  if (body.closePrice!=null || body.closeTime!=null || body.exitQuoteAt!=null || (body.profit!=null && body.profit!==0) ||
      Math.round(b.amount*100)/100!==b.amount || b.id!=='sim-'+b.requestId || !b.requestId || ASSET_UNIVERSE.find(a=>a.asset===b.asset)?.payout!==b.payout ||
      b.quoteAt>b.openTime || b.openTime-b.quoteAt>2000 || b.openTime>Date.now() ||
      b.expiresAt!==b.openTime+b.expirySeconds*1000 || (!b.signalId && (b.source==='bot'||b.confidence!==0)))
    return json({error:'Invalid quote or timing'},{status:400})
  const data={...b,openTime:new Date(b.openTime),quoteAt:new Date(b.quoteAt),expiresAt:new Date(b.expiresAt)}
  try {
    return await db.$transaction(async tx=>{
      const prior=await tx.trade.findUnique({where:{id:b.id}})
      if(prior) {
        if(Object.entries(data).some(([k,v])=>!['status','lifecycle'].includes(k) &&
            !sameReceiptValue(prior[k as keyof typeof prior],v))) return json({error:'Order conflict'},{status:409})
        return json({ok:true,id:prior.id,trade:prior,created:false})
      }
      if (b.signalId) {
        const signal=await tx.signal.findFirst({where:{...DEMO_LEDGER,id:b.signalId,acted:false,asset:b.asset,
          direction:b.direction,expirySeconds:b.expirySeconds,confidence:b.confidence}})
        if(!signal?.entryAt || signal.createdAt>data.openTime || data.quoteAt<signal.entryAt ||
            b.openTime-signal.entryAt.getTime()>1500) return json({error:'Invalid signal link'},{status:409})
        await tx.signal.update({where:{id:signal.id},data:{acted:true}})
      }
      const trade=await tx.trade.create({data})
      return json({ok:true,id:trade.id,trade,created:true})
    })
  } catch { return json({error:'Trade write failed'},{status:503}) }
}
