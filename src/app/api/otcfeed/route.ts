import { NextRequest, NextResponse } from 'next/server'
import { canRequestOtcSnapshot } from '@/lib/owner-auth'
import { FeedError, loadOtcSnapshot } from '@/lib/otcfeed'
import { runOtcResearch } from '@/lib/otc-research'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

// The server's ownerBoundary also guards this route, including same-origin POST.
// No trading/ledger write, no endpoint chosen by the browser, no secret in response.
export async function POST(req:NextRequest) {
  if(!canRequestOtcSnapshot(req.headers))return NextResponse.json({ok:false,error:'Owner authentication required'},{status:403})
  try {
    const data=await loadOtcSnapshot(process.env.OTCFEED_API_KEY)
    const research=await runOtcResearch(data)
    return NextResponse.json({ok:true,data,research},{headers:{'Cache-Control':'no-store'}})
  } catch(e) {
    const code=e instanceof FeedError?e.code:'OTCFeed unavailable'
    const status=e instanceof FeedError?e.status:503
    return NextResponse.json({ok:false,error:code},{status,headers:{'Cache-Control':'no-store'}})
  }
}
