// Manual research entry point. Keep out of HTTP, scanner, preview and trade paths.
import { analyze, validSeries } from './signal-engine'
import type { Candle, SignalComponents } from './types'
import { isOtcTrialSymbol, type OtcTrialSymbol } from './otc-symbols'

const paths = 10000
const minute = 60000
type Counts = { up:number; down:number; tie:number }
type Side = 'call'|'put'
export type ClosedInput = {
  source:'OTCFeed'|'OTCFeed-sandbox'
  symbol:OtcTrialSymbol
  phase:'closed-M1'
  asOfMs:number
  bars:readonly (Candle & {complete:true; forming?:false})[]
}
type Simulation=null|{
      paths:10000; seed:number; history:Counts; draws:Counts
      upGivenMove:number; empiricalUpGivenMove:number
      monteCarloSE:number; historicalWilson:[number,number]; evidence:Side|'uncertain'
    }
export type NextM1Research = {
  model:'body-transition-lag2-v1'; horizon:2; asOfMs:number; entryAt:number; expiresAt:number
  direction:Side|'wait'; reason:'insufficient'|'uncertain'|'directional'
  simulation:Simulation; actionable:false; calibratedProbability:null
  coreContext:'core-wait'|'inconclusive'|'agree'|'disagree'
}

export type ResearchResult =
  | { status:'unavailable'; reason:'source'|'history'|'stale'; actionable:false }
  | {
    status:'research'; actionable:false; model:'body-transition-v1'
    source:ClosedInput['source']; symbol:ClosedInput['symbol']; phase:'closed-M1'
    asOfMs:number; entryAt:number; expiresAt:number; historySize:number
    core:{direction:Side|'wait'; score:number; regime:string; components:SignalComponents}
    consensus:'core-wait'|'inconclusive'|'agree'|'disagree'
    calibratedProbability:null
    simulation:Simulation
    nextM1:NextM1Research
  }

function wilson(k:number,n:number):[number,number] {
  const z=1.96,p=k/n,d=1+z*z/n
  const center=(p+z*z/(2*n))/d
  const half=z*Math.sqrt((p*(1-p)+z*z/(4*n))/n)/d
  return [Math.max(0,center-half),Math.min(1,center+half)]
}

function sample(bars:readonly Candle[],seed:number,lag:1|2=1) {
  return sampleBodySigns(bars.map(c=>Math.sign(c.close-c.open)),seed,lag)
}
/** One common resampler. Screenshot evidence can be displayed on short
 * histories, but never qualifies a directional vote below the same N=30. */
export function sampleBodySigns(signs:readonly number[],seed:number,lag:1|2=1,allowSmall=false) {
  const current=signs.at(-1)
  if(current===undefined||signs.some(s=>s!==-1&&s!==0&&s!==1))return null
  const history:Counts={up:0,down:0,tie:0}
  for(let i=lag;i<signs.length;i++){
    if(signs[i-lag]!==current)continue
    const outcome=signs[i]
    if(outcome>0)history.up++
    else if(outcome<0)history.down++
    else history.tie++
  }
  const n=history.up+history.down
  if((!allowSmall&&n<30)||n+history.tie===0)return null
  const draws:Counts={up:0,down:0,tie:0}
  let x=seed
  // Inverse empirical CDF of the three outcomes. No synthetic price path.
  for(let i=0;i<paths;i++){
    x^=x<<13
    x^=x>>>17
    x^=x<<5
    const rank=(x>>>0)/4294967296*(n+history.tie)
    if(rank<history.up)draws.up++
    else if(rank<n)draws.down++
    else draws.tie++
  }
  const moved=draws.up+draws.down
  if(!moved&&!allowSmall)return null
  const empirical=n?history.up/n:.5
  const interval:[number,number]=n?wilson(history.up,n):[0,1]
  const evidence:Side|'uncertain'=n>=30&&interval[0]>.5?'call':n>=30&&interval[1]<.5?'put':'uncertain'
  return {paths,seed,history,draws,upGivenMove:moved?draws.up/moved:.5,empiricalUpGivenMove:empirical,
    monteCarloSE:Math.sqrt(empirical*(1-empirical)/Math.max(1,moved)),historicalWilson:interval,evidence} as const
}

/** Historical replay clock only. Input must be the verified closed prefix from one source. */
export function replayM1(input:ClosedInput):ResearchResult {
  if(!input || input.phase!=='closed-M1'||!['OTCFeed','OTCFeed-sandbox'].includes(input.source)||
     !isOtcTrialSymbol(input.symbol)||(input.source==='OTCFeed-sandbox'&&!['po.EURUSD_otc','po.GBPUSD_otc'].includes(input.symbol)))
    return {status:'unavailable',actionable:false,reason:'source'}
  const {bars,asOfMs,symbol,source,phase}=input
  if(!Array.isArray(bars)||bars.length<120||bars.length>1000||
     !Number.isSafeInteger(asOfMs)||asOfMs>Date.now()||
     !bars.every(b=>b?.complete===true && !b.forming)||!validSeries([...bars],asOfMs))
    return {status:'unavailable',actionable:false,reason:'history'}
  const entryAt=(bars[bars.length-1].time+60)*1000
  if(asOfMs<entryAt||asOfMs>=entryAt+minute)
    return {status:'unavailable',actionable:false,reason:'stale'}
  const a=analyze([...bars],symbol.slice(3),0,{asOfMs,minConfidence:65,expirySeconds:60,useNewsFilter:false})
  const direction=a.signal?.direction??'wait'
  const simulation=sample(bars,((entryAt/1000 ^ 0x09c0ffee)>>>0)||1)
  const consensus=direction==='wait'?'core-wait':!simulation||simulation.evidence==='uncertain'
    ?'inconclusive':simulation.evidence===direction?'agree':'disagree'
  // The current minute is unseen. Match the last closed sign to historical
  // predecessors whose second successor has already closed, skipping the bridge.
  const nextEntry=entryAt+minute
  const lag2=sample(bars,((nextEntry/1000 ^ 0x11c0ffee)>>>0)||1,2)
  const estimate=lag2?.evidence
  const nextDirection=estimate==='call'||estimate==='put'?estimate:'wait'
  const nextM1:NextM1Research={
    model:'body-transition-lag2-v1',horizon:2,asOfMs,entryAt:nextEntry,expiresAt:nextEntry+minute,
    direction:nextDirection,simulation:lag2,actionable:false,calibratedProbability:null,
    reason:!lag2?'insufficient':nextDirection==='wait'?'uncertain':'directional',
    // Cross-horizon comparison only. The existing score cannot vote twice.
    coreContext:direction==='wait'?'core-wait':nextDirection==='wait'?'inconclusive':
      direction===nextDirection?'agree':'disagree'
  }
  return {nextM1,status:'research',actionable:false,model:'body-transition-v1',source,symbol,phase,
    asOfMs,entryAt,expiresAt:entryAt+minute,historySize:bars.length,simulation,consensus,
    core:{direction,score:a.score,regime:a.regime,components:a.components},calibratedProbability:null}
}

/** Accept a validated GM snapshot, never a forming candle or a replay clock. */
export function inspectSnapshot(s:{
  source:'OTCFeed';symbol:OtcTrialSymbol;tier:'free';fetchedAt:number
  latestClosed:boolean;historyReady:boolean;closed:Candle[]
}):ResearchResult {
  const now=Date.now()
  if(!s||s.source!=='OTCFeed'||s.tier!=='free'||!isOtcTrialSymbol(s.symbol))
    return {status:'unavailable',actionable:false,reason:'source'}
  if(!s.latestClosed||!s.historyReady||!Number.isSafeInteger(s.fetchedAt)||s.fetchedAt>now||
     Math.floor(s.fetchedAt/minute)!==Math.floor(now/minute))
    return {status:'unavailable',actionable:false,reason:'stale'}
  if(!Array.isArray(s.closed)||s.closed.length>500||s.closed.some(b=>!b||'complete' in b||'forming' in b))
    return {status:'unavailable',actionable:false,reason:'history'}
  const result=replayM1({source:s.source,symbol:s.symbol,phase:'closed-M1',asOfMs:s.fetchedAt,
    bars:s.closed.map(b=>({...b,complete:true}))})
  if(result.status==='research'&&Date.now()>=result.expiresAt)
    return {status:'unavailable',actionable:false,reason:'stale'}
  return result
}
