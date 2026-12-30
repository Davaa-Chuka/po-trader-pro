// Server-only mathematical receipt for a supplied replay. Market origin is NOT authenticated.
import { createHash } from 'node:crypto'
import { backtestStrategy, type Candle } from './strategy-backtest'
import { parseStats, type Strategy, type StrategyStats } from './strategy-schema'
const sha=(value:unknown)=>createHash('sha256').update(JSON.stringify(value)).digest('hex')
export function calculateReplayStats(strategy:Strategy,raw:unknown,now=Date.now()):StrategyStats{
 if(!raw||typeof raw!=='object'||Array.isArray(raw))throw Error('Replay input required')
 const r=raw as {candles?:unknown;asset?:unknown;source?:unknown;payout?:unknown}
 if(typeof r.asset!=='string'||!/^[\w.-]{1,80}$/.test(r.asset)||
    typeof r.source!=='string'||!['simulation','live','deriv','unverified'].includes(r.source)||
    typeof r.payout!=='number'||!Number.isFinite(r.payout)||r.payout<=0||r.payout>100||
    !Array.isArray(r.candles)||r.candles.length<100||r.candles.length>2000)throw Error('Invalid replay source, payout or candle count')
 const candles:Candle[]=r.candles.map(c=>{
   if(!c||typeof c!=='object')throw Error('Invalid candle')
   const row={time:c.time,open:c.open,high:c.high,low:c.low,close:c.close}
   if(Object.values(row).some(n=>typeof n!=='number'||!Number.isFinite(n)))throw Error('Invalid candle')
   return row
 })
 if((candles.at(-1)!.time+60)*1000>now)throw Error('Replay includes unfinished candle')
 const result=backtestStrategy(candles,strategy,r.payout,r.asset)
 return {trades:result.trades,winRate:result.winRate,profit:result.totalProfit,asset:r.asset,testedAt:now,
   calculation:'server-replay-v1',source:r.source,sourceVerified:false,inputSha256:sha({rules:strategy.rules,candles,asset:r.asset,source:r.source,payout:r.payout}),
   candles:result.candles,payoutAssumption:r.payout,expirySeconds:strategy.rules.expirySeconds,wins:result.wins,losses:result.losses,draws:result.draws}
}
export function readStoredStats(raw:unknown):StrategyStats|undefined{
 const base=parseStats(raw)
 if(!base)return undefined
 const r=raw as StrategyStats
 if(r.calculation==='server-replay-v1'&&r.sourceVerified===false&&
    typeof r.inputSha256==='string'&&/^[a-f0-9]{64}$/.test(r.inputSha256)&&
    ['simulation','live','deriv','unverified'].includes(r.source??'')&&
    Number.isInteger(r.candles)&&r.candles!>=100&&r.candles!<=2000&&
    [60,120,300].includes(r.expirySeconds??0)&&typeof r.payoutAssumption==='number'&&r.payoutAssumption>0&&r.payoutAssumption<=100&&
    [r.wins,r.losses,r.draws].every(n=>Number.isInteger(n)&&n!>=0)&&
    r.wins!+r.losses!+r.draws! === base.trades&&base.trades!<=r.candles!&&
    base.winRate===(r.wins!+r.losses! ? Math.round(r.wins!/(r.wins!+r.losses!)*1000)/10 : 0)&&
    base.profit===Math.round((r.wins!*r.payoutAssumption-r.losses!*100))/100){
   return {...base,calculation:'server-replay-v1',source:r.source,sourceVerified:false,inputSha256:r.inputSha256,
     candles:r.candles,payoutAssumption:r.payoutAssumption,expirySeconds:r.expirySeconds,wins:r.wins,losses:r.losses,draws:r.draws}
 }
 return {...base,calculation:r.calculation==='unverified-import'?'unverified-import':'legacy-unverified',sourceVerified:false}
}
export function statsForSave(strategy:Strategy,replay:unknown,previous?:{rules:string;stats:string|null}):StrategyStats|undefined {
 if(replay!==undefined)return calculateReplayStats(strategy,replay)
 if(previous){
   if(previous.rules===JSON.stringify(strategy.rules)){
     try{return readStoredStats(JSON.parse(previous.stats||'{}'))}catch{return undefined}
   }
   if(previous.stats&&previous.stats!=='{}')throw Error('Rules changed; run a new replay or save as a separate strategy')
 }
 return strategy.stats?{...strategy.stats,calculation:'unverified-import',sourceVerified:false}:undefined
}
