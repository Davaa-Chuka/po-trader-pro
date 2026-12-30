import { NextRequest, NextResponse } from 'next/server'
import { db } from '@/lib/db'
import { canWriteEngineRecord } from '@/lib/owner-auth'
import { sameReceiptValue, DEMO_LEDGER } from '../../../../../mini-services/po-trader/src/types'

export const dynamic = 'force-dynamic'
const json=NextResponse.json
export async function POST(req:NextRequest) {
  if (!canWriteEngineRecord(req.headers)) return json({error:'Engine authentication required'},{status:403})
  const b=await req.json().catch(()=>null)
  if(typeof b?.id!=='string' || !['SETTLED','UNKNOWN','VOID'].includes(b.lifecycle))
    return json({error:'Invalid transition'},{status:400})
  try {
    return await db.$transaction(async tx=>{
      const row=await tx.trade.findFirst({where:{id:b.id,...DEMO_LEDGER,isDemo:true}})
      if(!row?.expiresAt || !row.openPrice || row.expiresAt.getTime()!==row.openTime.getTime()+row.expirySeconds*1000)
        return json({error:'No verified simulation order'},{status:404})
      const conflict=()=>json({error:'Incompatible or final state'},{status:409})
      if (b.market!==row.market || b.accountMode!==row.accountMode || b.engineVersion!==row.engineVersion ||
          b.asset!==row.asset || b.direction!==row.direction || b.source!==row.source ||
          b.signalId!==row.signalId || b.requestId!==row.requestId || b.expirySeconds!==row.expirySeconds ||
          b.openTime!==row.openTime.getTime() || b.expiresAt!==row.expiresAt.getTime()) return conflict()
      if (b.lifecycle!=='SETTLED' && ['profit','status','closeTime','closePrice','exitQuoteAt'].some(k=>k in b)) return conflict()
      const success=async()=>json({ok:true,id:row.id,trade:await tx.trade.findUniqueOrThrow({where:{id:row.id}})})
      if(b.lifecycle==='UNKNOWN') {
        if(!['restart','missing-expiry-quote'].includes(b.resolution) ||
          (b.resolution==='missing-expiry-quote' && Date.now()<row.expiresAt.getTime())) return conflict()
        if(row.lifecycle==='UNKNOWN') return row.resolution===b.resolution ? success() : conflict()
        if(row.lifecycle!=='OPEN'||row.status!=='open') return conflict()
        await tx.trade.update({where:{id:row.id},data:{lifecycle:'UNKNOWN',resolution:b.resolution}})
        return success()
      }
      if(b.lifecycle==='VOID') {
        if(b.confirm!==row.id) return conflict()
        if(row.lifecycle==='VOID') return success()
        if(row.lifecycle!=='UNKNOWN'||row.status!=='open') return conflict()
        await tx.trade.update({where:{id:row.id},data:{lifecycle:'VOID',status:'void',resolution:'owner-void',resolvedAt:new Date(Date.now())}})
        return success()
      }
      const expiry=row.expiresAt.getTime()
      if(!Number.isFinite(b.closePrice) || b.closePrice<=0 || !Number.isSafeInteger(b.exitQuoteAt) ||
        b.exitQuoteAt>expiry || expiry-b.exitQuoteAt>2000 || b.closeTime!==expiry || Date.now()<expiry)
        return json({error:'Invalid expiry evidence'},{status:400})
      const delta=(b.closePrice-row.openPrice)*(row.direction==='call'?1:-1)
      const status=delta===0?'draw':delta>0?'win':'loss'
      const profit=delta===0?0:delta>0?Math.round(row.amount*row.payout)/100:-row.amount
      if(status!==b.status || profit!==b.profit) return conflict()
      if(row.lifecycle==='SETTLED') return row.status===status && row.profit===profit && row.closeTime?.getTime()===expiry && row.exitQuoteAt?.getTime()===b.exitQuoteAt && sameReceiptValue(row.closePrice,b.closePrice) ? success():conflict()
      if(row.lifecycle!=='OPEN'||row.status!=='open') return conflict()
      await tx.trade.update({where:{id:row.id},data:{lifecycle:'SETTLED',status,profit,closePrice:b.closePrice,
        exitQuoteAt:new Date(b.exitQuoteAt),closeTime:row.expiresAt,resolvedAt:new Date(Date.now())}})
      return success()
    })
  } catch { return json({error:'Settlement unavailable'},{status:503}) }
}
