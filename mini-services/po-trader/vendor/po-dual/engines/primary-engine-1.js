import { validateOhlcCandles, contextFault } from "../core/data-quality.js";
import { trendEmaPair, rsiEvidence, findSwingStructure, legacySwingBreaks, runtimeMacd } from "../indicators/technical.js";
export function runPrimaryEngine1(candles) {
  if (!Array.isArray(candles) || candles.length < 34)
    return { id:"E1", name:"Trend & Structure", decision:"NO TRADE", reason:"At least 34 valid OHLC candles are required for EMA/MACD warmup.", score:null };
  const input = validateOhlcCandles(candles);
  if (!input.valid) return { id:"E1", name:"Trend & Structure", decision:"NO TRADE", reason:"Invalid OHLC candle geometry.", score:null };
  // The direct module can be called outside analyzeChart. Check the
  // original rows before numeric normalization discards pair/clock/closure.
  const issue=contextFault(candles);
  if(issue)return {id:"E1",name:"Trend & Structure",decision:"NO TRADE",reason:"Invalid OHLC context.",score:null,contextFault:issue};
  candles = input.candles;
  const closes=candles.map(x=>x.c), {e9,e21,signVerified:emaSignVerified}=trendEmaPair(closes);
  const strengthEvidence=rsiEvidence(closes,14,true), strength=strengthEvidence.value, momentum=runtimeMacd(closes), structure=findSwingStructure(candles);
  const legacyStructure=legacySwingBreaks(candles);
  if(emaSignVerified===false)
    return {id:"E1",name:"Trend & Structure",decision:"NO TRADE",reason:"EMA trend sign is not numerically reliable.",score:0,ema9:e9,ema21:e21,rsi14:strength,macd:momentum,structure,legacyStructure,emaSignVerified:false};
  if([e9,e21,strength,momentum].some(x=>x===null)||structure.sequence.startsWith("Insufficient"))
    return {id:"E1",name:"Trend & Structure",decision:"NO TRADE",reason:"Trend or momentum structure is not sufficiently established.",score:0,ema9:e9,ema21:e21,rsi14:strength,macd:momentum,structure,legacyStructure};
  if(momentum.signVerified===false)
    return {id:"E1",name:"Trend & Structure",decision:"NO TRADE",reason:"MACD momentum sign is not numerically reliable.",score:0,ema9:e9,ema21:e21,rsi14:strength,macd:momentum,structure,legacyStructure};
  const checks = {
    ema9AboveEma21: e9 > e21,
    macdHistogramPositive: momentum.histogram > 0,
    swingTrend: structure.trend,
    rsiWithinGuard: strengthEvidence.above(25) && strengthEvidence.below(75),
    rsiAllowsBuy: strengthEvidence.below(75),
    rsiAllowsSell: strengthEvidence.above(25)
  };
  const bullContext=checks.ema9AboveEma21 && checks.macdHistogramPositive && checks.swingTrend === "UPTREND";
  const bearContext=e9 < e21 && momentum.histogram < 0 && checks.swingTrend === "DOWNTREND";
  const bullish = bullContext && checks.rsiAllowsBuy;
  const bearish = bearContext && checks.rsiAllowsSell;
  const withheld= bullContext&&strengthEvidence.withheldBelow(75)?{blockedDirection:"BUY",threshold:75,exactRelation:"BELOW"}:
    bearContext&&strengthEvidence.withheldAbove(25)?{blockedDirection:"SELL",threshold:25,exactRelation:"ABOVE"}:null;
  const decision = bullish ? "BUY" : bearish ? "SELL" : "NO TRADE";
  return {
    id:"E1",name:"Trend & Structure",decision,
    score:bullish?1:bearish?-1:0,ema9:e9,ema21:e21,rsi14:strength,macd:momentum,structure,legacyStructure,checks,
    ...(((strengthEvidence.guardValue??strength)<75&&!checks.rsiAllowsBuy||(strengthEvidence.guardValue??strength)>25&&!checks.rsiAllowsSell)?{rsiGuardConflict:true}:{}),
    ...(withheld?{rsiGuardWithheld:{...withheld,displayedValue:strengthEvidence.guardValue??strength,reason:"Exact decimal RSI permits the guard, but rounded evidence disagrees; keep abstention.",contributesToVotes:false}}:{})
  };
}
