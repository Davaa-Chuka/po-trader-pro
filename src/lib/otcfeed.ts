// Read-only, user-triggered trial. Never import into order execution or client-side code.
// A REST M1 snapshot is NOT a timestamped tick stream.
import { analyze } from '../../mini-services/po-trader/src/signal-engine'
import type { Candle } from '../../mini-services/po-trader/src/types'

import { DEFAULT_OTC_SYMBOL, OTC_TRIAL_PAIRS, isOtcTrialSymbol, type OtcTrialSymbol } from '../../mini-services/po-trader/src/otc-symbols'
const URL='https://otcfeed.com/v1/candles'
const DAY = 86400000
const MINUTE = 60000
type FeedBar = Candle & { complete: boolean }
export type OtcSnapshot = {
  source: 'OTCFeed'; symbol: OtcTrialSymbol; tier: 'free'; fetchedAt: number
  total: number; closedCount: number; contiguous: number; gapCount: number
  closed: Candle[]; forming: Candle | null; lastClosedAt: number | null
  historyReady: boolean; latestClosed: boolean; dailyRemaining: number
  score: number | null; regime: string | null
  decision: 'WAIT'; reason: string
}
export class FeedError extends Error {
  status:number; code:string
  constructor(status:number,code:string){ super(code); this.status=status; this.code=code }
}
const bad = () => { throw new FeedError(502, 'Invalid or mismatched market data') }
const nextUtc = (now:number) => (Math.floor(now/DAY)+1)*DAY
function integer(value: string | null): number | null {
  return value !== null && /^\d+$/.test(value) && Number.isSafeInteger(Number(value)) ? Number(value) : null
}
export function parseOtcSnapshot(raw: unknown, fetchedAt:number, dailyRemaining:number, symbol:OtcTrialSymbol=DEFAULT_OTC_SYMBOL): OtcSnapshot {
  if (!isOtcTrialSymbol(symbol) || !raw || typeof raw !== 'object') return bad()
  const j = raw as Record<string,unknown>
  if(j.ok!==true || j.sandbox===true || j.tier!=='free' || j.symbol!==symbol || j.broker!=='pocketoption' ||
    j.tf!=='1m' || !Array.isArray(j.candles) || j.candles.length>1000 || j.candles.length===0 ||
    !Number.isSafeInteger(fetchedAt)||!Number.isSafeInteger(dailyRemaining)||dailyRemaining<0||dailyRemaining>50) return bad()
  const rows: FeedBar[] = []
  const bucket = Math.floor(fetchedAt/MINUTE)*60
  for (const item of j.candles) {
    if (!item || typeof item !== 'object') return bad()
    const {time,open,high,low,close,complete,forming}=item as Record<string,unknown>
    if (typeof time!=='number'||!Number.isSafeInteger(time)||time<0||time%60!==0||time>bucket||
       typeof open!=='number'||typeof high!=='number'||typeof low!=='number'||typeof close!=='number'||
       ![open,high,low,close].every(v=>Number.isFinite(v)&&v>0)||
       high<Math.max(open,close)||low>Math.min(open,close)||typeof complete!=='boolean'||
       (complete && (time>=bucket||forming===true))||
       (rows.length>0 && time<=rows[rows.length-1].time))return bad()
    rows.push({time,open,high,low,close,complete})
  }
  const closedRows = rows.filter(c=>c.complete)
  let start = rows.length-1
  if(!rows[start].complete)start--
  const end=start
  while(start>0&&rows[start-1].complete&&rows[start].time-rows[start-1].time===60)start--
  const closed= end>=0&&rows[end].complete?rows.slice(start,end+1).map(({complete,...bar})=>bar):[]
  const current=rows.at(-1)
  const forming=current&&!current.complete&&current.time===bucket&&(closed.at(-1)?.time===bucket-60) ?
    {time:current.time,open:current.open,high:current.high,low:current.low,close:current.close}:null
  const lastClosedAt=closed.at(-1)?.time==null?null:(closed.at(-1)!.time+60)*1000
  const latestClosed=lastClosedAt===bucket*1000
  const gapCount=rows.slice(1).filter((row,i)=>row.time!==rows[i].time+60||!rows[i].complete).length
  const historyReady=closed.length>=120
  // Diagnostic historical closed-bar confluence only; deliberately not a tradable signal.
  // A current REST snapshot has no per-tick receipt sequence or verified quote timestamp.
  const r=historyReady?analyze(closed,OTC_TRIAL_PAIRS[symbol].asset,0,{minConfidence:65,expirySeconds:60,useNewsFilter:false,
    asOfMs:lastClosedAt!+1}):null
  return {source:'OTCFeed',symbol,tier:'free',fetchedAt,total:rows.length,closedCount:closedRows.length,
    contiguous:closed.length,gapCount,closed:closed.slice(-500),forming,lastClosedAt,historyReady,latestClosed,
    dailyRemaining,score:r&&Number.isFinite(r.score)?r.score:null,regime:r?.regime??null,
    decision:'WAIT',reason:!historyReady?'Insufficient contiguous closed history':!latestClosed?'Stale or missing latest closed M1':
     'REST snapshot only; T-20 streaming and signal accuracy are not validated'}
}

export function createOtcFeed(fetcher:typeof fetch=fetch,now:()=>number=Date.now) {
  let pending:{symbol:OtcTrialSymbol;task:Promise<OtcSnapshot>}|null=null
  const cached=new Map<OtcTrialSymbol,OtcSnapshot>()
  let day=-1,attempts=0,blockedUntil=0
  return async (key:string|undefined,symbol:OtcTrialSymbol=DEFAULT_OTC_SYMBOL):Promise<OtcSnapshot>=>{
    if(!isOtcTrialSymbol(symbol))throw new FeedError(400,'Unsupported Pocket Option pair')
    if(!key||!/^otcf_[A-Za-z0-9_-]{16,}$/.test(key))throw new FeedError(503,'OTCFeed key not configured')
    const t=now()
    if(Math.floor(t/DAY)!==day){day=Math.floor(t/DAY);attempts=0;blockedUntil=0;cached.clear()}
    if(t<blockedUntil)throw new FeedError(429,'Provider quota or cooldown; wait before retrying')
    const hit=cached.get(symbol)
    if(hit&&t-hit.fetchedAt<MINUTE&&Math.floor(t/MINUTE)===Math.floor(hit.fetchedAt/MINUTE))return hit
    if(pending){if(pending.symbol===symbol)return pending.task;throw new FeedError(429,'Another pair is loading; try again after it finishes')}
    if(attempts>=48)throw new FeedError(429,'Trial daily request budget used')
    attempts++
    const task=(async()=>{
      let response:Response
      try{response=await fetcher(URL+'?symbol='+encodeURIComponent(symbol)+'&tf=1m&limit=1000',{headers:{Authorization:'Bearer '+key},cache:'no-store',redirect:'error',signal:AbortSignal.timeout(10000)})}
      catch{throw new FeedError(502,'OTCFeed connection unavailable')}
      if(response.status===429) {
        const retry=integer(response.headers.get('retry-after'))
        blockedUntil=retry!==null&&retry>0?t+Math.min(retry,86400)*1000:nextUtc(t)
        throw new FeedError(429,'Provider quota or cooldown; wait before retrying')
      }
      if(!response.ok)throw new FeedError(502,'OTCFeed request rejected')
      const remaining=integer(response.headers.get('x-ratelimit-remaining-day'))
      if(remaining===null||remaining>50)throw new FeedError(502,'Free daily quota could not be verified')
      if(remaining===0)blockedUntil=nextUtc(t)
      let body:unknown
      try {body=await response.json()}catch{throw new FeedError(502,'OTCFeed response unreadable')}
      const result=parseOtcSnapshot(body,now(),remaining,symbol)
      cached.set(symbol,result)
      return result
    })()
    pending={symbol,task}
    try{return await task}finally{if(pending?.task===task)pending=null}
  }
}
export const loadOtcSnapshot=createOtcFeed()
