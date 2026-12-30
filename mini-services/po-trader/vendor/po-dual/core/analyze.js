import { describeCandleStructure } from "../indicators/technical.js";
import { validateOhlcCandles, contextFault, inspectVotes, stageTrace } from "./data-quality.js";
import { runPrimaryEngine1 } from "../engines/primary-engine-1.js";
import { runPrimaryEngine2 } from "../engines/primary-engine-2.js";
import { runAuxiliaryEngines } from "../engines/auxiliary-engines.js";

// A finite OHLC series can still overflow intermediate indicator arithmetic.
// Reject invalid engine details before admitting even otherwise aligned votes.
const noNonFiniteDetails = x => typeof x === "number" ? Number.isFinite(x) :
  x === null || typeof x !== "object" ? true : Object.values(x).every(noNonFiniteDetails);

function offlineC2(decision, inputCount, validCount, results) {
  return {
    horizon: "next_candle",
    method: results.some(r=>r.id==="A2-TREND"&&r.result==="UNAVAILABLE_EMA_SIGN")
      ? "offline_nine_engine_consensus_trend_unavailable_v4"
      : results.some(r=>r.id==="A3-INDICATOR"&&r.result==="UNAVAILABLE_KELTNER_POSITION")
      ? "offline_nine_engine_consensus_independent_a3_v3"
      : results.some(r=>r.id==="A3-INDICATOR"&&r.result==="UNAVAILABLE")
      ? "offline_nine_engine_consensus_availability_v2" : "offline_nine_engine_consensus",
    status: results.length===9 ? "ENGINES_EVALUATED" : "INPUT_NOT_READY",
    inputOhlcCount:inputCount,
    usedOhlcCount:results.length===9 ? validCount : 0,
    engineResults:results,
    decision,
    confidence:null,
    liveSignalAuthorized:false
  };
}

export function analyzeChart(input, journal = []) {
  const checked = validateOhlcCandles(input);
  const inputCount = Array.isArray(input) ? input.length : 0;
  const issue=checked.valid?contextFault(input):"INVALID_OHLC";
  if (issue || checked.validCount < 30) {
    return {
      analysisMode: "offline_ohlc_simulation",
      decision: "NO TRADE",
      reason: issue ? "Resolve invalid or conflicting OHLC before analysis." :
        "At least 30 valid OHLC candles are required.",
      validOhlcCount: checked.validCount,
      errors: checked.valid&&issue?[issue]:checked.errors,
      trace:stageTrace(checked.validCount,[],issue??"BELOW_30"),
      c2: offlineC2("NO TRADE", inputCount, checked.validCount, []),
      confidence: null
    };
  }

  const candles = checked.candles;
  const e1 = runPrimaryEngine1(candles);
  const e2 = runPrimaryEngine2(candles);
  const aux = runAuxiliaryEngines(candles, journal);
  const a6 = aux.engines.find(engine => engine.id === "A6-SIGNAL");
  const a3 = aux.engines.find(engine => engine.id === "A3-INDICATOR");
  const a2 = aux.engines.find(engine => engine.id === "A2-TREND");
  const trendUnavailable=a2?.detail?.emaSignVerified===false;
  const trendConflict=trendUnavailable&&(a2.direction!=="NEUTRAL"||e1.decision!=="NO TRADE"||candles.length>=34&&e1.emaSignVerified!==false);
  const unavailable = candles.length>=34&&a3?.detail?.ready===false;
  const availabilityConflict = unavailable&&a3.direction!=="NEUTRAL";
  const structure = describeCandleStructure(candles);
  const finiteDetails = noNonFiniteDetails([e1,e2,...aux.engines,structure]);
  const markUnavailable = unavailable&&!availabilityConflict&&finiteDetails;
  // V2's shared-failure invariant remains intact. KC's strict center
  // position is an actual A3 vote input, but explicitly display-only in
  // E2 and not an E1 input. Its proved independent failure can therefore
  // coexist with two directional primary calculations. Keep the narrow
  // reason-coded V3 abstention; do not discard or count those outputs
  // as a final direction.
  const independentKeltner = markUnavailable&&
    (e1.decision==="BUY"||e1.decision==="SELL")&&
    (e2.decision==="BUY"||e2.decision==="SELL")&&
    a3.detail.keltnerPositionVerified===false&&
    a3.detail.keltner20_2?.positionSignVerified===false&&
    a3.detail.reason==="Keltner center position is not numerically reliable."&&
    e2.indicatorContext?.contributesToVotes===false;

  const results=[
    ...[e1,e2].map(engine=>({id:engine.id,result:engine.decision})),
    ...aux.engines.map(engine=>({id:engine.id,result:trendUnavailable&&!trendConflict&&finiteDetails&&engine.id==="A2-TREND"?"UNAVAILABLE_EMA_SIGN":markUnavailable&&engine.id==="A3-INDICATOR"?(independentKeltner?"UNAVAILABLE_KELTNER_POSITION":"UNAVAILABLE"):engine.direction}))
  ];
  const fault = finiteDetails
    ? (availabilityConflict?"A3_AVAILABILITY_CONFLICT":trendConflict?"A2_AVAILABILITY_CONFLICT":inspectVotes(results,candles.length)) : "NONFINITE_ANALYZER_DETAIL";
  if(fault)return {analysisMode:"offline_ohlc_simulation",decision:"NO TRADE",reason:fault,
    validOhlcCount:candles.length,errors:[fault],confidence:null,
    trace:stageTrace(candles.length,results,fault),c2:offlineC2("NO TRADE",inputCount,0,[])};
  const agreement = evaluateEngineAgreement(e1.decision, e2.decision, a6?.direction);
  const { decision, primaryEnginesAgree, auxiliaryConsensusAgrees, finalConfirmation } = agreement;

  const reasons = [];
  if (e1.decision === "NO TRADE") reasons.push("E1 did not confirm a direction.");
  if (e2.decision === "NO TRADE") reasons.push("E2 did not confirm a direction.");
  if (["BUY", "SELL"].includes(e1.decision) &&
      ["BUY", "SELL"].includes(e2.decision) &&
      e1.decision !== e2.decision) {
    reasons.push("E1 and E2 disagree.");
  }
  if (!a6) reasons.push("A6 consensus result is unavailable.");
  else if (a6.detail.warmup) reasons.push("A6 cannot confirm while A3 indicator history is in warmup.");
  else if (a6.detail.ready===false) reasons.push(a6.detail.unavailableDirectionalEngines?.includes("A2-TREND")?"A6 cannot confirm because A2 trend evidence is unavailable.":"A6 cannot confirm because A3 indicator evidence is unavailable.");
  else if (a6.direction === "NEUTRAL") {
    reasons.push("A6 has fewer than three aligned directional votes or has conflicting votes.");
  } else if (a6.direction !== e1.decision) {
    reasons.push("A6 does not agree with the primary engines.");
  }

  return {
    analysisMode: "offline_ohlc_simulation",
    decision,
    validOhlcCount: candles.length,
    candleStructure: structure,
    primaryEngines: [e1, e2],
    auxiliaryEngines: aux.engines,
    c2: offlineC2(decision,inputCount,candles.length,results),
    trace:stageTrace(candles.length,results,null,[e1,e2,...aux.engines]),
    agreement: { primaryEnginesAgree, auxiliaryConsensusAgrees, finalConfirmation },
    reason: decision === "NO TRADE"
      ? reasons.join(" ")
      : "E1, E2, and A6 all agree.",
    confidence: null
  };
}


export function evaluateEngineAgreement(engine1, engine2, auxiliaryDirection) {
  const directional = engine1 === "BUY" || engine1 === "SELL";
  const primaryEnginesAgree = directional && engine1 === engine2;
  const auxiliaryConsensusAgrees = directional && engine1 === auxiliaryDirection;
  const finalConfirmation = primaryEnginesAgree && auxiliaryConsensusAgrees;
  return {
    decision: finalConfirmation ? engine1 : "NO TRADE",
    primaryEnginesAgree, auxiliaryConsensusAgrees, finalConfirmation
  };
}
