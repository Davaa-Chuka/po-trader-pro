import { NextRequest, NextResponse } from 'next/server'
import { db } from '@/lib/db'
import { canWriteEngineRecord, publicConfig } from '@/lib/owner-auth'
import { validateSettings } from '../../../../mini-services/po-trader/src/config-validation'

export const dynamic = 'force-dynamic'

export async function GET(req: NextRequest) {
  try {
    let config = await db.botConfig.findUnique({ where: { id: 'main' } })
    if (!config) {
      config = await db.botConfig.create({ data: { id: 'main' } })
    }
    const { id, updatedAt, ...rest } = config
    return NextResponse.json(publicConfig(rest))
  } catch (e) {
    return NextResponse.json({ error: 'db error' }, { status: 500 })
  }
}

export async function PUT(req: NextRequest) {
  if (!canWriteEngineRecord(req.headers)) return NextResponse.json({ error: 'Engine authentication required' }, { status: 403 })
  try {
    const body = await req.json().catch(()=>null)
    const data=validateSettings(body,'storage')
    if(!data || !Object.keys(data).length)
      return NextResponse.json({error:'Invalid settings'},{status:400})
    const config = await db.botConfig.upsert({
      where: { id: 'main' },
      update: data,
      create: { id: 'main', ...data },
    })
    const { id, updatedAt, ...rest } = config
    return NextResponse.json({ ok: true, ...publicConfig(rest) })
  } catch (e) {
    return NextResponse.json({ error: 'db error' }, { status: 500 })
  }
}

// route-reload marker v6
