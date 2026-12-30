import type { Candle } from './types'
import { previewScore, type EngineOptions } from './signal-engine'

export type Preview = {
  id:string; asset:string; source:string; mode:string; asOf:number; createdAt:number
  entryAt:number; expiresAt:number; expirySeconds:number; quoteAt?:number; price?:number
  decision:'CALL'|'PUT'|'WAIT'; score?:number; reason:string
  state:'preview'|'invalidated'|'ended'; changedAt?:number
}

export function forecast(closed:Candle[], quotes:{time:number;received:number;price:number}[],
  opts:EngineOptions & {asOfMs:number}):Pick<Preview,'decision'|'reason'|'quoteAt'|'price'|'score'> {
  const start=opts.asOfMs-40000
  const ticks=quotes.filter(q=>q.time>=start && q.time<=opts.asOfMs && q.received<=opts.asOfMs)
  const last=ticks.at(-1)
  if (!last || opts.asOfMs-last.time>5000 || ticks.some((q,i)=>q.time-(ticks[i-1]?.time??start)>5000))
    return {decision:'WAIT',reason:'Missing or stale ticks'}
  if(closed.length<120 || closed.at(-1)?.time!==start/1000-60)
    return {decision:'WAIT',reason:'Incomplete closed history'}
  const prices=ticks.map(q=>q.price)
  const result=previewScore(closed,{time:start/1000,open:prices[0],close:last.price,
    high:Math.max(...prices),low:Math.min(...prices)},opts)
  return {decision:result?(result.direction==='call'?'CALL':'PUT'):'WAIT',score:result?.confidence,
    price:last.price,quoteAt:last.time,reason:result?'Partial M1':'Below threshold or blocked'}
}
