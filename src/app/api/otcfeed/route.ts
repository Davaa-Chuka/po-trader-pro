import { NextRequest, NextResponse } from 'next/server'
import { canRequestOtcSnapshot } from '@/lib/owner-auth'
import { FeedError, loadOtcSnapshot } from '@/lib/otcfeed'
import { DEFAULT_OTC_SYMBOL, isOtcTrialSymbol, type OtcTrialSymbol } from '../../../../mini-services/po-trader/src/otc-symbols'
import { runOtcResearch } from '@/lib/otc-research'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

// The server's ownerBoundary also guards this route, including same-origin POST.
// No trading/ledger write, no endpoint chosen by the browser, no secret in response.
export async function POST(req:NextRequest) {
  if(!canRequestOtcSnapshot(req.headers))return NextResponse.json({ok:false,error:'Owner authentication required'},{status:403})
  try {
    let symbol:OtcTrialSymbol=DEFAULT_OTC_SYMBOL
    if(req.headers.get('content-type')?.startsWith('application/json')){
      const length=Number(req.headers.get('content-length')??0)
      if(!Number.isFinite(length)||length<0||length>256)throw new FeedError(400,'Invalid pair request')
      let request:unknown
      try{const raw=await req.text();if(raw.length>256)throw Error();request=JSON.parse(raw)}catch{throw new FeedError(400,'Invalid pair request')}
      if(!request||typeof request!=='object'||!('symbol' in request)||!isOtcTrialSymbol(request.symbol)||Object.keys(request).length!==1)throw new FeedError(400,'Unsupported Pocket Option pair')
      symbol=request.symbol
    }
    const data=await loadOtcSnapshot(process.env.OTCFEED_API_KEY,symbol)
    const research=await runOtcResearch(data)
    return NextResponse.json({ok:true,data,research},{headers:{'Cache-Control':'no-store'}})
  } catch(e) {
    const code=e instanceof FeedError?e.code:'OTCFeed unavailable'
    const status=e instanceof FeedError?e.status:503
    return NextResponse.json({ok:false,error:code},{status,headers:{'Cache-Control':'no-store'}})
  }
}
