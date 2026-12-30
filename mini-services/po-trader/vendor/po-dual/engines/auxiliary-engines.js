import { journalChronologyArchiveReason } from "../core/journal-storage.js";
import { validateOhlcCandles, contextFault } from "../core/data-quality.js";
import { trendEmaPair, rsiEvidence, candleAnatomy, candlePattern, findSwingStructure, runtimeBollingerBands, runtimeKeltnerChannels, runtimeStochastic, stochasticEvidenceReady, atr, runtimeMacd, scaledDecimalPrices } from "../indicators/technical.js";
const dir=n=>n>0?"BUY":n<0?"SELL":"NEUTRAL";
export function auxiliaryCandle(cs){const a=candleAnatomy(cs.at(-1));return {id:"A1-CANDLE",direction:dir(a.direction==="BULLISH"?1:a.direction==="BEARISH"?-1:0),detail:a};}
export function auxiliaryTrend(cs){const c=cs.map(x=>x.c),{e9:e,e21:m,signVerified}=trendEmaPair(c);return {id:"A2-TREND",direction:e==null||m==null||signVerified===false?"NEUTRAL":dir(e-m),detail:{ema9:e,ema21:m,swing:findSwingStructure(cs),...(signVerified===false?{emaSignVerified:false}:{})}};}
export function auxiliaryIndicator(cs){
 const closes=cs.map(x=>x.c),bb=runtimeBollingerBands(closes),kc=runtimeKeltnerChannels(cs),stoch=runtimeStochastic(cs),volatility=atr(cs,14),m=runtimeMacd(closes),strengthEvidence=rsiEvidence(closes,14,true),strength=strengthEvidence.value;
 if(!bb||!kc||!stoch||volatility===null||!m||strength===null)return {id:"A3-INDICATOR",direction:"NEUTRAL",detail:{ready:false,reason:"Insufficient history for complete indicator set."}};
 const close=cs.at(-1).c;
 const bbPosition=Math.sign(close-bb.middle), kcPosition=Math.sign(close-kc.middle);
 // BB and KC center lines are both moving-average position checks.
 const channelPosition=bbPosition===kcPosition ? bbPosition : 0;
 // Match E2 readiness; display fallback 50 is not raw evidence.
 if(!stochasticEvidenceReady(cs)){
  // Preserve the existing fully stationary-series finite neutral contract.
  // It is a resolved no-movement diagnostic, not oscillator evidence.
  const stationary=cs.every(r=>r.o===close&&r.c===close&&r.h===close&&r.l===close);
  return {id:"A3-INDICATOR",direction:"NEUTRAL",detail:{ready:stationary,
   reason:"Stochastic evidence unavailable: a required raw window has no valid price range.",
   rsi14:strength,bollinger20_2:bb,keltner20_2:kc,stochastic14_3_3:stoch,atr14:volatility,macd12_26_9:m,
   bbPosition,kcPosition,channelPosition,stochasticEvidenceReady:false,...(stationary?{votes:0}:{})}};
 }
 // Keep an already proved MACD/BB/KC failure's diagnosis when a
 // newly recognized lost (rounded neutral) oscillator vote overlaps.
 // Falsely present displayed oscillator votes retain old precedence.
 const displayedStochVote=stoch.k>stoch.d&&stoch.k<80||stoch.k<stoch.d&&stoch.k>20;
 if(stoch.voteConflict===true&&(displayedStochVote||
  (m.signVerified!==false||m.histogram===0)&&bb.positionSignVerified!==false&&kc.positionSignVerified!==false))return {id:"A3-INDICATOR",direction:"NEUTRAL",detail:{ready:false,
  reason:"Stochastic direction is not numerically reliable.",
  rsi14:strength,bollinger20_2:bb,keltner20_2:kc,stochastic14_3_3:stoch,atr14:volatility,macd12_26_9:m,
  bbPosition,kcPosition,channelPosition,stochasticEvidenceReady:false}};
 // A newly detected rounded-zero MACD omission must not obscure an
 // older BB/KC failure. Existing opposite nonzero sign precedence is
 // unchanged; the raw MACD flag stays visible in either diagnostic.
 if(m.signVerified===false&&(m.histogram!==0||bb.positionSignVerified!==false&&kc.positionSignVerified!==false))return {id:"A3-INDICATOR",direction:"NEUTRAL",detail:{ready:false,
  reason:"MACD momentum sign is not numerically reliable.",rsi14:strength,bollinger20_2:bb,keltner20_2:kc,
  stochastic14_3_3:stoch,atr14:volatility,macd12_26_9:m,bbPosition,kcPosition,channelPosition}};
 if(bb.positionSignVerified===false)return {id:"A3-INDICATOR",direction:"NEUTRAL",detail:{ready:false,
  reason:"Bollinger center position is not numerically reliable.",
  rsi14:strength,bollinger20_2:bb,keltner20_2:kc,stochastic14_3_3:stoch,atr14:volatility,macd12_26_9:m,
  bbPosition,kcPosition,channelPosition,bollingerPositionVerified:false}};
 if(kc.positionSignVerified===false)return {id:"A3-INDICATOR",direction:"NEUTRAL",detail:{ready:false,
  reason:"Keltner center position is not numerically reliable.",rsi14:strength,bollinger20_2:bb,keltner20_2:kc,
  stochastic14_3_3:stoch,atr14:volatility,macd12_26_9:m,bbPosition,kcPosition,channelPosition,keltnerPositionVerified:false}};
 const votes=Math.sign(m.histogram)+channelPosition+
   (stoch.k>stoch.d&&stoch.k<80?1:stoch.k<stoch.d&&stoch.k>20?-1:0);
 const direction=votes>=2&&strengthEvidence.below(70)?"BUY":votes<=-2&&strengthEvidence.above(30)?"SELL":"NEUTRAL";
 const rsiGuardConflict=votes>=2&&(strengthEvidence.guardValue??strength)<70&&!strengthEvidence.below(70)||votes<=-2&&(strengthEvidence.guardValue??strength)>30&&!strengthEvidence.above(30);
 const withheld=votes>=2&&strengthEvidence.withheldBelow(70)?{blockedDirection:"BUY",threshold:70,exactRelation:"BELOW"}:
  votes<=-2&&strengthEvidence.withheldAbove(30)?{blockedDirection:"SELL",threshold:30,exactRelation:"ABOVE"}:null;
 return {id:"A3-INDICATOR",direction,detail:{ready:true,rsi14:strength,bollinger20_2:bb,keltner20_2:kc,stochastic14_3_3:stoch,atr14:volatility,macd12_26_9:m,bbPosition,kcPosition,channelPosition,votes,...(rsiGuardConflict?{rsiGuardConflict:true}:{}),
  ...(withheld?{rsiGuardWithheld:{...withheld,displayedValue:strengthEvidence.guardValue??strength,reason:"Exact decimal RSI permits the guard, but rounded evidence disagrees; keep abstention.",contributesToVotes:false}}:{})}};
}
export function auxiliaryPriceAction(cs){const p=candlePattern(cs);return {id:"A4-PRICE-ACTION",direction:p.startsWith("Bullish")||p==="Hammer"?"BUY":p.startsWith("Bearish")||p==="Shooting Star"?"SELL":"NEUTRAL",detail:{pattern:p}};}
export function auxiliaryLiquidity(cs){
 const recent=cs.slice(-10),hi=recent.map(x=>x.h),lo=recent.map(x=>x.l);
 let eqHigh=false,eqLow=false;
 if(recent.length&&[...hi,...lo].every(Number.isFinite)){
  // The documented tolerance is inclusive, exactly 1.5% of the
  // recent range. A binary subtraction such as 2.12 - 2.09 exceeds
  // 0.03 by a rounding residual. Compare decimal prices at common scale,
  // without introducing an epsilon or changing the lookback/spacing.
  const ticks=scaledDecimalPrices([...hi,...lo]),highs=ticks.slice(0,hi.length),lows=ticks.slice(hi.length);
  const max=highs.reduce((a,b)=>a>b?a:b),min=lows.reduce((a,b)=>a<b?a:b),limit=3n*(max-min);
  const close=values=>values.some((v,i)=>values.some((w,j)=>j>i+1&&200n*(v>w?v-w:w-v)<=limit));
  eqHigh=close(highs);eqLow=close(lows);
 }else{
  // Preserve the legacy results for malformed standalone diagnostics;
  // the public engine pipeline rejects invalid OHLC before this call.
  const tol=(Math.max(...hi)-Math.min(...lo))*.015;
  const close=values=>values.some((v,i)=>values.some((w,j)=>j>i+1&&Math.abs(v-w)<=tol));
  eqHigh=close(hi);eqLow=close(lo);
 }
 return {id:"A5-LIQUIDITY",direction:"NEUTRAL",detail:{equalHigh:eqHigh,equalLow:eqLow,interpretation:"Liquidity clues only; no confirmed sweep."}};
}
const directionalIds = new Set(["A1-CANDLE", "A2-TREND", "A3-INDICATOR", "A4-PRICE-ACTION"]);
// A conservative RSI guard may suppress a mathematically present A3 vote
// because the displayed value lies on the other side of its strict guard.
// That diagnostic is not permission to cast the withheld direction, but
// neither is it a resolved neutral when all the other voters oppose it.
// Preserve same-side and non-quorum abstentions; block only the false
// opposing three-vote confirmation that arose from hiding that evidence.
function withheldRsiOpposesQuorum(results){
 if(!Array.isArray(results))return false;
 const a3=results.find(r=>r?.id==="A3-INDICATOR"),held=a3?.detail?.rsiGuardWithheld;
 if(a3?.direction!=="NEUTRAL"||a3.detail?.ready!==true||held?.contributesToVotes!==false)return false;
 const opposite=held.blockedDirection==="BUY"&&held.threshold===70&&held.exactRelation==="BELOW"&&a3.detail.votes>=2?"SELL":
  held.blockedDirection==="SELL"&&held.threshold===30&&held.exactRelation==="ABOVE"&&a3.detail.votes<=-2?"BUY":null;
 return opposite!==null&&["A1-CANDLE","A2-TREND","A4-PRICE-ACTION"].every(id=>
  results.find(r=>r?.id===id)?.direction===opposite);
}
export function auxiliarySignal(results,{warmup=false}={}){
 const unique = new Map();
 // A computed but unavailable indicator is different from a completed
 // indicator which abstained after evaluating its evidence.
 let unavailable=!warmup&&withheldRsiOpposesQuorum(results), trendUnavailable=false, duplicateConflict = false, invalid = false;
 for (const result of results) {
  if (!directionalIds.has(result?.id)) {
   if(!["A5-LIQUIDITY","A7-LEARNING"].includes(result?.id))invalid=true;
   continue;
  }
  if(!warmup&&result.id==="A3-INDICATOR"&&result.detail?.ready===false)unavailable=true;
  if(result.id==="A2-TREND"&&result.detail?.emaSignVerified===false)trendUnavailable=true;
  if(unique.has(result.id)||!["BUY","SELL","NEUTRAL"].includes(result.direction)||
     unavailable&&result.id==="A3-INDICATOR"&&result.direction!=="NEUTRAL"||
     trendUnavailable&&result.id==="A2-TREND"&&result.direction!=="NEUTRAL")invalid=true;
  const direction = ["BUY", "SELL", "NEUTRAL"].includes(result.direction) ? result.direction : "NEUTRAL";
  if (unique.has(result.id) && unique.get(result.id) !== direction) duplicateConflict = true;
  unique.set(result.id, direction);
 }
 // A3 requires 34 rows for MACD. Under the known-count warmup,
 // its placeholder NEUTRAL is unavailable evidence, not a resolved vote.
 const missing=[...(trendUnavailable?["A2-TREND"]:[]),...(warmup||unavailable?["A3-INDICATOR"]:[])];
 const directions = [...unique].filter(([id])=>!missing.includes(id)).map(([,direction])=>direction);
 const buy=directions.filter(x=>x==="BUY").length;
 const sell=directions.filter(x=>x==="SELL").length;
 const neutral=directions.filter(x=>x==="NEUTRAL").length;
 const conflict=invalid||unique.size!==directionalIds.size||duplicateConflict || (buy>0&&sell>0);
 const direction=!warmup&&!unavailable&&!trendUnavailable&&!conflict&&buy>=3?"BUY":!warmup&&!unavailable&&!trendUnavailable&&!conflict&&sell>=3?"SELL":"NEUTRAL";
 return {id:"A6-SIGNAL",direction,detail:{buyVotes:buy,sellVotes:sell,neutralVotes:neutral,eligibleDirectionalEngines:directions.length,requiredAlignedVotes:3,liquidityExcluded:true,conflict,duplicateConflict,...(warmup?{warmup:true,unavailableDirectionalEngines:missing}:unavailable||trendUnavailable?{ready:false,unavailableDirectionalEngines:missing}:{})}};
}

export function auxiliaryLearning(journal=[]){
 const outcomes={WIN:0,LOSS:0,DRAW:0};
 let offlineSimulationEntries=0;
 for (const entry of Array.isArray(journal) ? journal : []) {
  if (!["WIN","LOSS","DRAW"].includes(entry?.outcome)) continue;
  // A premature label is an archived row, not a completed outcome.
  // Direct callers must honor the same timing quarantine as chart-bound
  // feedback; keep the older raw totals for other legacy archive classes.
  const archiveReason = journalChronologyArchiveReason(entry);
  if (archiveReason === "AMBIGUOUS_CONFIRMATION_TIME" || archiveReason === "OUTCOME_NOT_YET_CLOSED") continue;
  outcomes[entry.outcome]++;
  if (entry.signal?.source==="offline_simulation") offlineSimulationEntries++;
 }
 return {id:"A7-LEARNING",direction:"NEUTRAL",detail:{
  confirmedEntries:outcomes.WIN+outcomes.LOSS+outcomes.DRAW,
  outcomes,offlineSimulationEntries,mode:"Journal only; no automatic parameter fitting until validated."
 }};
}

export function runAuxiliaryEngines(cs,journal=[]){
 const checked = validateOhlcCandles(cs);
 if(!checked.valid||checked.validCount<30)return {ready:false,engines:[],reason:"30 valid OHLC candles required"};
 // Guard the independent entry too: once normalized, contextual
 // contradictions disappear from the numeric candidates.
 const issue=contextFault(cs);
 if(issue)return {ready:false,engines:[],reason:"Invalid OHLC context.",contextFault:issue};
 const candles=checked.candles;
 const first=[auxiliaryCandle(candles),auxiliaryTrend(candles),auxiliaryIndicator(candles),auxiliaryPriceAction(candles),auxiliaryLiquidity(candles)];
 if(withheldRsiOpposesQuorum(first)){
  const a3=first[2];
  // Make the existing unavailable-receipt contract explicit; do not
  // allow A6 to confirm a quorum opposite the unresolved RSI evidence.
  first[2]={...a3,detail:{...a3.detail,ready:false,reason:"RSI guard withheld a direction opposing the other three voters."}};
 }
 return {ready:true,engines:[...first,auxiliarySignal(first,{warmup:candles.length<34}),auxiliaryLearning(journal)]};
}
