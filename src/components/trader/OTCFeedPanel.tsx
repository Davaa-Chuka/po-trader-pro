'use client'
import { useState } from 'react'
import { CandleChart } from './CandleChart'
import { OtcResearchSummary } from './OtcResearchSummary'
import type { OtcResearch } from '@/lib/otc-research'
import type { OtcSnapshot } from '@/lib/otcfeed'
import {DEFAULT_OTC_SYMBOL,OTC_TRIAL_PAIRS,isOtcTrialSymbol,type OtcTrialSymbol} from '../../../mini-services/po-trader/src/otc-symbols'

export function OTCFeedPanel(){
  const [symbol,setSymbol]=useState<OtcTrialSymbol>(DEFAULT_OTC_SYMBOL)
  const pair=OTC_TRIAL_PAIRS[symbol]
  const [data,setData]=useState<OtcSnapshot|null>(null)
  const [research,setResearch]=useState<OtcResearch|null>(null)
  const [busy,setBusy]=useState(false)
  const [err,setErr]=useState('')
  async function refresh(){
    setBusy(true);setErr('');setData(null);setResearch(null)
    try{
      const r=await fetch('/api/otcfeed',{method:'POST',cache:'no-store',headers:{'Content-Type':'application/json'},body:JSON.stringify({symbol})})
      const j=await r.json()
      if(!r.ok||!j.ok)throw Error(j.error||'OTCFeed unavailable')
      if(j.data?.symbol!==symbol)throw Error('Mismatched pair response')
      setData(j.data);setResearch(j.research??null)
    }catch(e){setErr(e instanceof Error?e.message:'OTCFeed unavailable')}finally{setBusy(false)}
  }
  return <section aria-label="Pocket Option OTC read-only snapshot" className="rounded-xl border border-sky-900 bg-zinc-950/90 p-3">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <strong className="text-sm text-sky-200">OTCFeed · Pocket Option</strong>
      <label className="flex items-center gap-2 text-xs text-zinc-300">Хослол <select aria-label="OTCFeed pair" value={symbol} disabled={busy} onChange={e=>{if(isOtcTrialSymbol(e.target.value)){setSymbol(e.target.value);setData(null);setResearch(null);setErr('')}}} className="rounded border border-zinc-700 bg-zinc-900 p-2 text-sky-100">{Object.entries(OTC_TRIAL_PAIRS).map(([key,value])=><option key={key} value={key}>{value.label}</option>)}</select></label>
      <button type="button" disabled={busy} onClick={refresh} className="rounded-md bg-sky-800 px-3 py-1.5 text-xs font-semibold text-white disabled:opacity-40">{busy?'Loading…':'Fetch M1 snapshot'}</button>
    </div>
    <p className="mt-1 text-xs text-zinc-400">Бодит ханш · гар аргаар шинэчилнэ · 5 хослол · 50 requests/day (нийт) · автомат оролтгүй</p>
    {err&&<p role="alert" className="mt-2 text-xs text-amber-300">{err}</p>}
    {data&&<>
      <div className="mt-2 space-y-1 text-xs text-zinc-300">
        <div>Fetched {new Date(data.fetchedAt).toLocaleTimeString()} · quota {data.dailyRemaining}/50 remaining at fetch</div>
        <div>{data.closedCount} closed / {data.total} received · {data.contiguous} contiguous · {data.gapCount} gaps</div>
        <div>Last closed {data.lastClosedAt?new Date(data.lastClosedAt).toLocaleTimeString():'—'} · {data.latestClosed?'latest closed at fetch':'stale or missing minute at fetch'}</div>
        <div>Last closed price {data.closed.at(-1)?.close?.toFixed(pair.digits)??'—'} · forming snapshot {data.forming?.close?.toFixed(pair.digits)??'—'}</div>
        <div>Historical confluence {data.score==null?'—':data.score.toFixed(1)} / 100 · not a win probability</div>
        <div className="font-semibold text-amber-300">WAIT · {data.reason}</div>
      </div>
      <OtcResearchSummary research={research}/>
      <p className="text-xs text-zinc-400">Чарт нь {new Date(data.fetchedAt).toLocaleTimeString()}-д татсан тоон мэдээлэл. Тасралтгүй live урсгал биш.</p>
      <CandleChart key={symbol} asset={pair.asset} timeframe={1} snapshot={{candles:data.closed,forming:data.forming,priceDigits:pair.digits}}/>
    </>}
  </section>
}
