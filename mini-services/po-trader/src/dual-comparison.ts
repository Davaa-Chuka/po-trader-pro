// Isolated observational comparison, never consumed by the signal/order path.
import { analyze, validSeries } from './signal-engine'
import { sampleBodySigns } from './monte-carlo'
import {coordinateResearch,type ResearchDecisionWorker} from './research-decision'
import { analyzeChart } from '../vendor/po-dual/core/analyze.js'
import type { Candle } from './types'

export type ResearchSource = 'simulation'|'deriv'|'live'|'otcfeed-history'
export type ResearchDecision = 'CALL'|'PUT'|'WAIT'
export type ResearchComparison = {
  asset:string; source:ResearchSource; count:number; asOf:number; entryAt:number; expiresAt:number;
  trader:ResearchDecision; traderScore:number; dual:ResearchDecision;
  engines:{id:string;state:string;result:string|null}[];
  called:number; ready:number; reason:string; mc:{matches:number;up:number;down:number;tie:number;evidence:string}|null;
  agreement:'agree'|'disagree'|'inconclusive'; actionable:false;
  probability:null; archivedRulesEvaluated:number; learningEnabled:false; worker:ResearchDecisionWorker;
}
const directions=(a:unknown):ResearchDecision=>a==='BUY'||a==='call'?'CALL':a==='SELL'||a==='put'?'PUT':'WAIT'
export function compareDualResearch(bars:Candle[], asset:string, source:ResearchSource, asOf:number, minConfidence=65):ResearchComparison|null {
  if(!['simulation','deriv','live','otcfeed-history'].includes(source)||typeof asset!=='string'||!asset ||
     !Number.isSafeInteger(asOf)||!Number.isFinite(minConfidence)||minConfidence<0||minConfidence>100||
     !Array.isArray(bars)||bars.length<120||bars.length>500||!validSeries(bars,asOf)) return null
  const entryAt=(bars.at(-1)!.time+60)*1000
  if(asOf<entryAt||asOf>=entryAt+60000)return null
  const core=analyze(bars,asset,0,{asOfMs:asOf,minConfidence,expirySeconds:60,useNewsFilter:false})
  // Timestamp and pair come from the actual feed. Never infer them from image pixels.
  const input=bars.map(c=>({o:c.open,h:c.high,l:c.low,c:c.close,pair:asset,timeframe:'1M',closed:true,opensAt:c.time*1000,closedAt:(c.time+60)*1000}))
  const dualResult=analyzeChart(input,[])
  const trace=dualResult.trace
  const engines=trace.engines.map((e:{id:string;state:string;result:string|null})=>({id:e.id,state:e.state,result:e.result}))
  const trader=directions(core.signal?.direction),dual=directions(dualResult.decision)
  const mcResult=sampleBodySigns(bars.map(c=>Math.sign(c.close-c.open)),((entryAt/1000^0x09c0ffee)>>>0)||1,1,true)
  const mc=mcResult?{matches:mcResult.history.up+mcResult.history.down+mcResult.history.tie,...mcResult.draws,evidence:directions(mcResult.evidence)}:null
  const worker=coordinateResearch({coreScore:core.score,engines,dualDecision:dual,mcEvidence:mcResult?.evidence==='call'?'CALL':mcResult?.evidence==='put'?'PUT':'UNCERTAIN',coreQualified:!!core.signal,horizon:'next-observed'})
  return {worker,asset,source,count:bars.length,asOf,entryAt,expiresAt:entryAt+60000,trader,traderScore:core.score,dual,
    engines,called:trace.called,ready:engines.filter(e=>e.state==='EVALUATED').length,
    reason:dualResult.reason??'',
    mc,agreement:trader==='WAIT'||dual==='WAIT'?'inconclusive':trader===dual?'agree':'disagree',
    actionable:false,probability:null,archivedRulesEvaluated:trace.archiveRulesEvaluated,learningEnabled:false}
}
