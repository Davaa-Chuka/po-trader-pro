import { NextRequest, NextResponse } from 'next/server'
import { z } from 'zod'
import { db } from '@/lib/db'
import { canWriteEngineRecord } from '@/lib/owner-auth'
import { sameReceiptValue, RECEIPT_VERSION, signalReceiptId } from '../../../../mini-services/po-trader/src/types'

export const dynamic = 'force-dynamic'
const json = NextResponse.json
const receipt = z.object({
  id:z.string(), market:z.enum(['simulation','live','deriv']), accountMode:z.enum(['demo','real']),
  engineVersion:z.literal(RECEIPT_VERSION), asset:z.string().regex(/^[\w.-]{1,80}$/),
  direction:z.enum(['call','put']), confidence:z.int().min(0).max(95),
  expirySeconds:z.union([z.literal(30),z.literal(60),z.literal(120),z.literal(300)]),
  createdAt:z.int().positive(), entryAt:z.int().positive(), expiresAt:z.int().positive(),
  candleAt:z.int().positive(), price:z.number().positive(), indicators:z.string().max(16384)
})

export async function GET(req:NextRequest) {
  try {
    const sp = req.nextUrl.searchParams
    const limit = Math.max(1,Math.min(Number.parseInt(sp.get('limit') ?? '50') || 50,200))
    const signals = await db.signal.findMany({
      where:{engineVersion:sp.has('archive') ? null : RECEIPT_VERSION,
        market:sp.has('archive') ? undefined : sp.get('market') ?? 'simulation',
        accountMode:sp.has('archive') ? undefined : sp.get('mode') ?? 'demo'},
      orderBy:[{createdAt:'desc'},{id:'desc'}],take:limit,
    })
    return json({signals,archived:sp.has('archive')})
  } catch { return json({error:'Signal history unavailable'},{status:503}) }
}

export async function POST(req: NextRequest) {
  if (!canWriteEngineRecord(req.headers)) return json({error:'Engine authentication required'},{status:403})
  const parsed = receipt.safeParse(await req.json().catch(()=>null))
  if (!parsed.success) return json({error:'Invalid signal'},{status:400})
  const b = parsed.data
  if (b.id !== signalReceiptId(b.market,b.accountMode,b.asset,b.entryAt,b.expirySeconds) ||
      b.entryAt%60000 || b.candleAt !== b.entryAt-60000 || b.createdAt < b.entryAt ||
      b.createdAt >= b.entryAt+60000 || b.createdAt >= b.expiresAt || b.createdAt > Date.now() || b.expiresAt !== b.entryAt+b.expirySeconds*1000 ||
      (b.market==='simulation' && b.accountMode!=='demo')) return json({error:'Invalid signal timing or identity'},{status:400})
  try {
    const indicators = JSON.parse(b.indicators)
    if (indicators._price!==b.price) throw Error()
    const provenance = indicators._provenance
    if (provenance.source!==b.market || provenance.mode!==b.accountMode || provenance.version!==b.engineVersion ||
        provenance.expirySeconds!==b.expirySeconds || provenance.payoutVerified!==false) throw Error()
  } catch { return json({error:'Missing provenance'},{status:400}) }
  const data = {...b,createdAt:new Date(b.createdAt),entryAt:new Date(b.entryAt),
    expiresAt:new Date(b.expiresAt),candleAt:new Date(b.candleAt)}
  try {
    const {row,result}=await db.$transaction(async tx=>{
      const prior=await tx.signal.findUnique({where:{id:b.id}})
      if (prior) return {row:prior,result:false}
      return {row:await tx.signal.create({data}),result:true}
    })
    if (Object.entries(data).some(([k,v])=>!sameReceiptValue(row[k as keyof typeof row],v)))
      return json({error:'Signal identity conflict'},{status:409})
    return json({ok:true,id:row.id,created:result,signal:row})
  } catch { return json({error:'Signal write failed'},{status:503}) }
}
