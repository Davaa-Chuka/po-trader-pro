import {detectScreenshotCandles,screenshotMonteCarlo,type ScreenshotAnalysis} from './screenshot-analysis'
type Raster={width:number;height:number;data:Uint8ClampedArray}

// Separate 30-closed-bar experiment. Existing analyzeScreenshot remains
// available unchanged for regression and comparison.
import { analyzeGeometryResearch30 } from '../../mini-services/po-trader/src/signal-engine'
import { analyzeChart } from '../../mini-services/po-trader/vendor/po-dual/core/analyze.js'
import { coordinateResearch, type ResearchDecisionWorker, type EngineReceipt } from '../../mini-services/po-trader/src/research-decision'
export type UnifiedScreenshotAnalysis=ScreenshotAnalysis & {worker:ResearchDecisionWorker;engines:EngineReceipt[];dualDecision:'CALL'|'PUT'|'WAIT';called:number;ready:number}
export function analyzeUnifiedScreenshot(raster:Raster):UnifiedScreenshotAnalysis {
  const candles=detectScreenshotCandles(raster),closed=candles.slice(0,-1)
  const geometry=closed.map(b=>({open:-(b.direction==='up'?b.bodyBottom:b.bodyTop),close:-(b.direction==='up'?b.bodyTop:b.bodyBottom),high:-b.top,low:-b.bottom}))
  const core=analyzeGeometryResearch30(geometry)
  const mc=screenshotMonteCarlo(closed)
  const dataReady=closed.length>=30&&core.geometryReady===true&&core.indicatorSnapshot.atr>=1
  // Always expose the nine modules' true receipt; do not attach verified
  // time, asset, monetary price or a journal to pixel coordinates.
  const dual=analyzeChart(closed.length>=30?geometry:[],[])
  const engines:EngineReceipt[]=dual.trace.engines.map((e:EngineReceipt)=>({id:e.id,state:e.state,result:e.result}))
  const dualDecision=dual.decision==='BUY'?'CALL':dual.decision==='SELL'?'PUT':'WAIT'
  const worker=coordinateResearch({coreScore:dataReady?core.score:null,engines:dataReady?engines:[],dualDecision:dataReady?dualDecision:'WAIT',
    mcEvidence:dataReady?mc?.evidence??'UNCERTAIN':'UNCERTAIN',horizon:'next-after-forming'})
  const snap=core.indicatorSnapshot
  const indicators:Record<string,number>={}
  if(dataReady)for(const [k,v] of Object.entries({RSI:snap.rsi,StochK:snap.stochK,StochD:snap.stochD,ADX:snap.adx,MACD_px:snap.macdHist,ATR_px:snap.atr,BB_position:snap.bbPctB}))if(Number.isFinite(v))indicators[k]=v
  return {candles,closedCount:closed.length,source:'screenshot',actionable:false,probability:null,worker,engines,
    dualDecision,called:dual.trace.called,ready:engines.filter(e=>e.state==='EVALUATED').length,monteCarlo:mc,
    indicatorScore:dataReady?Math.round(core.score):null,pattern:dataReady?snap.pattern:null,
    score:dataReady?Math.round(core.score):null,coreDirection:dataReady?core.score>0?'CALL':core.score<0?'PUT':'WAIT':'WAIT',
    decision:worker.decision,reason:closed.length<30?'30-аас цөөн хаагдсан лаа танигдсан.':!dataReady?'Дүрсний өгөгдөл эсвэл хэвийн хөдөлгөөн баталгаажаагүй.':worker.reason,
    indicators,votes:dataReady?{...core.components}:{},missing:core.missing,consensus:worker.conflicts?'disagree':worker.decision==='WAIT'?'inconclusive':'agree'}
}
