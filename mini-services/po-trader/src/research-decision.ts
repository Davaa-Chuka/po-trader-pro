// One independent research coordinator. All evidence is attributed. The
// continuous score is a transparent heuristic, not a calibrated probability.
// It does not register, emit or authorize an executable order.
export type VoteDirection='CALL'|'PUT'|'WAIT'
export type EngineReceipt={id:string;state:string;result:string|null}
export type ResearchDecisionWorker={
  decision:VoteDirection; bias:VoteDirection; score:number|null; familyScores:{core:number|null;dual:number|null;monteCarlo:number|null};
  coverage:number; conflicts:boolean; reason:string; evidence:string[]; actionable:false; probability:null;
  qualifiedDirection:VoteDirection; horizon:'next-observed'|'next-after-forming';
}
const independentIds=new Set(['E1','E2','A1-CANDLE','A2-TREND','A3-INDICATOR','A4-PRICE-ACTION'])
const sign=(x:number):VoteDirection=>x>0?'CALL':x<0?'PUT':'WAIT'
const vote=(x:unknown)=>x==='BUY'||x==='CALL'?1:x==='SELL'||x==='PUT'?-1:0
export function coordinateResearch({coreScore,engines,dualDecision,mcEvidence,coreQualified=false,horizon}:{
  coreScore:number|null;engines:EngineReceipt[];dualDecision:VoteDirection;mcEvidence:VoteDirection|'UNCERTAIN';
  coreQualified?:boolean;horizon:ResearchDecisionWorker['horizon']
}):ResearchDecisionWorker {
  const ids=new Set(engines.map(e=>e.id))
  const valid=engines.length===9&&ids.size===9&&[...independentIds].every(id=>ids.has(id))&&
    ['A5-LIQUIDITY','A6-SIGNAL','A7-LEARNING'].every(id=>ids.has(id))&&engines.every(e=>['EVALUATED','WARMUP','UNAVAILABLE','EMPTY_JOURNAL'].includes(e.state))
  // A6 is the aggregation of A1–A4, not a seventh independent measurement.
  // A5/A7 are passive observations/journal, not invented directional votes.
  const evaluated=valid?engines.filter(e=>independentIds.has(e.id)&&e.state==='EVALUATED'&&
    ['BUY','SELL','NEUTRAL','NO TRADE'].includes(e.result??'')):[]
  const dual=evaluated.length>=3?evaluated.reduce((s,e)=>s+vote(e.result),0)/evaluated.length:null
  const core=typeof coreScore==='number'&&Number.isFinite(coreScore)?Math.max(-1,Math.min(1,coreScore/100)):null
  const monteCarlo=mcEvidence==='CALL'?1:mcEvidence==='PUT'?-1:null
  const values=[core,dual,monteCarlo].filter((v):v is number=>v!==null)
  const score=values.length>=2?values.reduce((a,b)=>a+b,0)/values.length:null
  const bias=score===null?'WAIT':sign(score)
  const conflicting=values.some(v=>v>0)&&values.some(v=>v<0)
  // This is a provisional research indication, deliberately separated from
  // the original full market signal. A weak (<10 points) or contradicted
  // estimate stays WAIT. Neither threshold nor equal family weights imply
  // known profitability. For images core/dual are one-step context only;
  // the lag-two Monte Carlo is a separate cross-horizon input.
  const decision=valid&&score!==null&&Math.abs(score)>=.10&&!conflicting?bias:'WAIT'
  const qualifiedDirection=valid&&!conflicting&&horizon==='next-observed'&&coreQualified&&core!==null&&
    dualDecision!=='WAIT'&&dualDecision===sign(core)&&dualDecision===mcEvidence?dualDecision:'WAIT'
  const evidence=[
    core===null?'Үндсэн алгоритмын өгөгдөл хангалтгүй':'Үндсэн алгоритм: '+(core*100).toFixed(1),
    dual===null?'9 Engine-ийн идэвхтэй чиглэлийн тооцоо хангалтгүй':'9 Engine-ийн '+evaluated.length+'/6 чиглэлийн хэсэг: '+(dual*100).toFixed(1),
    monteCarlo===null?'Monte Carlo-ийн түүхэн нотолгоо хангалтгүй, санал өгөхгүй':'Monte Carlo: '+mcEvidence,
    'A6-ийн нэгдсэн дүгнэлт: '+dualDecision,
    'A5 ажиглалт, A7 сургалт нь чиглэлийн нэмэлт санал биш.',
  ]
  return {decision,bias,score:score===null?null:Math.round(score*100),familyScores:{core,dual,monteCarlo},coverage:values.length,
    conflicts:conflicting,evidence,qualifiedDirection,horizon,actionable:false,probability:null,
    reason:!valid?'9 Engine-ийн бүрэн хүчинтэй тооцооны бүртгэл байхгүй.':values.length<2?'Хоёроос цөөн тооцооны бүлэг бэлэн.':conflicting?'Тооцооллын бүлгүүдийн чиглэл зөрөв.':
      decision==='WAIT'?'Нэгдсэн чиглэлийн үнэлгээ сул.':'Ажиглалтын урьдчилсан нэгдсэн чиглэл; бодит амжилтын магадлал биш.'}
}
