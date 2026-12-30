'use client'
import { useEffect,useState } from 'react'
import type { OtcResearch } from '@/lib/otc-research'
const labels={call:'UP / CALL',put:'DOWN / PUT',wait:'WAIT'}
const confluence={'core-wait':'Core WAIT','inconclusive':'Inconclusive','agree':'Same direction','disagree':'Different directions'}
const reason={stale:'Snapshot expired; fetch a fresh M1 snapshot.',history:'Insufficient verified closed history.',source:'Source not supported.',worker:'Research unavailable; snapshot still intact.'}
const factorLabels={ema:'EMA',rsi:'RSI',stoch:'Stochastic',macd:'MACD',bollinger:'Bollinger',pattern:'Candle pattern',sr:'Support/resistance',momentum:'Momentum',mtf:'M5 trend',htf:'M15 trend'}
const pct=(x:number)=>`${(x*100).toFixed(1)}%`
export function OtcResearchSummary({research}:{research:OtcResearch|null}){
  const [now,setNow]=useState(Date.now)
  useEffect(()=>{
    setNow(Date.now())
    if(research?.status!=='research'||!research.nextM1)return
    const delay=Math.max(0,research.nextM1.entryAt-Date.now())
    const timer=setTimeout(()=>setNow(Date.now()),delay+1)
    return ()=>clearTimeout(timer)
  },[research])
  if(!research)return null
  const expired=research.status==='research' && (!research.nextM1 || now<research.asOfMs || now>=research.nextM1.entryAt)
  return <div className="my-3 rounded-lg border border-zinc-700 p-3 text-xs space-y-2" aria-label="Monte Carlo research">
    <h3 className="font-semibold text-sky-200">Next M1 · Дараагийн лааны судалгааны таамаг</h3>
    <p className="text-zinc-400">Бодит ханшийн хаагдсан лаанд тулгуурласан судалгаа. Баталгаатай сигнал эсвэл ялах магадлал биш.</p>
    {research.status==='unavailable'?<p>WAIT · {reason[research.reason]}</p>:expired?<p>WAIT · {reason.stale}</p>:<>
      <section className="rounded-md border border-sky-800 bg-sky-950/30 p-3 space-y-1" aria-label="Next M1 research estimate">
        <strong className="text-base text-sky-100">Next M1 research: {labels[research.nextM1.direction]}</strong>
        <div>Entry {new Date(research.nextM1.entryAt).toLocaleTimeString()} → expiry {new Date(research.nextM1.expiresAt).toLocaleTimeString()}</div>
        <div>As of {new Date(research.nextM1.asOfMs).toLocaleTimeString()} · {research.historySize} closed candles · forming minute excluded</div>
        <p className="text-zinc-400">{research.nextM1.reason==='directional'?'Model direction only; not independently validated.':research.nextM1.reason==='insufficient'?'Insufficient matching history.':'No statistically clear directional evidence.'}</p>
        {research.nextM1.simulation&&<><div>Next-candle Monte Carlo: {research.nextM1.simulation.paths.toLocaleString()} draws · UP {research.nextM1.simulation.draws.up.toLocaleString()} / DOWN {research.nextM1.simulation.draws.down.toLocaleString()} / TIE {research.nextM1.simulation.draws.tie.toLocaleString()}</div><div>UP model fraction (excluding ties): {pct(research.nextM1.simulation.upGivenMove)} · approximate historical range {pct(research.nextM1.simulation.historicalWilson[0])}–{pct(research.nextM1.simulation.historicalWilson[1])}</div></>}
        <div>Core context: {confluence[research.nextM1.coreContext]} · actionable: No</div>
      </section>
      <h4 className="font-semibold text-zinc-300">Current M1 reference · separate target</h4>
      <p>Closed M1 reference · {research.historySize} candles · target {new Date(research.entryAt).toLocaleTimeString()} – {new Date(research.expiresAt).toLocaleTimeString()}</p>
      <div>Core calculator: {labels[research.core.direction]} · score {research.core.score.toFixed(3)}</div>
      <details><summary className="cursor-pointer text-zinc-300">Underlying calculator contributions</summary><div className="mt-1 grid grid-cols-2 gap-1">{Object.entries(research.core.components).map(([key,value])=><span key={key}>{factorLabels[key as keyof typeof factorLabels]??key}: {value.toFixed(3)}</span>)}</div></details>
      {research.simulation?<>
        <div>Completed draws: {research.simulation.paths.toLocaleString()} · UP {research.simulation.draws.up.toLocaleString()} / DOWN {research.simulation.draws.down.toLocaleString()} / TIE {research.simulation.draws.tie.toLocaleString()}</div>
        <div>Model UP fraction (excluding ties): {pct(research.simulation.upGivenMove)} · observed matches {research.simulation.history.up+research.simulation.history.down+research.simulation.history.tie}</div>
        <div>Historical range (approx.): {pct(research.simulation.historicalWilson[0])}–{pct(research.simulation.historicalWilson[1])}</div>
      </>:<p>Not enough matching historical outcomes for 10,000 draws.</p>}
      <div className="font-semibold text-amber-200">Combined research: {confluence[research.consensus]} · actionable: No</div>
    </>}
  </div>
}
