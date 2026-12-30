'use client'
import { useState } from 'react'
import { CandleChart } from './CandleChart'
import { OtcResearchSummary } from './OtcResearchSummary'
import type { OtcResearch } from '@/lib/otc-research'
import type { OtcSnapshot } from '@/lib/otcfeed'

export function OTCFeedPanel(){
  const [data,setData]=useState<OtcSnapshot|null>(null)
  const [research,setResearch]=useState<OtcResearch|null>(null)
  const [busy,setBusy]=useState(false)
  const [err,setErr]=useState('')
  async function refresh(){
    setBusy(true);setErr('');setData(null);setResearch(null)
    try{
      const r=await fetch('/api/otcfeed',{method:'POST',cache:'no-store'})
      const j=await r.json()
      if(!r.ok||!j.ok)throw Error(j.error||'OTCFeed unavailable')
      setData(j.data);setResearch(j.research??null)
    }catch(e){setErr(e instanceof Error?e.message:'OTCFeed unavailable')}finally{setBusy(false)}
  }
  return <section aria-label="Pocket Option OTC read-only snapshot" className="rounded-xl border border-sky-900 bg-zinc-950/90 p-3">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <strong className="text-sm text-sky-200">OTCFeed · Pocket Option EUR/USD OTC</strong>
      <button type="button" disabled={busy} onClick={refresh} className="rounded-md bg-sky-800 px-3 py-1.5 text-xs font-semibold text-white disabled:opacity-40">{busy?'Loading…':'Fetch M1 snapshot'}</button>
    </div>
    <p className="mt-1 text-xs text-zinc-400">Бодит ханш · гар аргаар шинэчилнэ · 50 requests/day · автомат оролтгүй</p>
    {err&&<p role="alert" className="mt-2 text-xs text-amber-300">{err}</p>}
    {data&&<>
      <div className="mt-2 space-y-1 text-xs text-zinc-300">
        <div>Fetched {new Date(data.fetchedAt).toLocaleTimeString()} · quota {data.dailyRemaining}/50 remaining</div>
        <div>{data.closedCount} closed / {data.total} received · {data.contiguous} contiguous · {data.gapCount} gaps</div>
        <div>Last closed {data.lastClosedAt?new Date(data.lastClosedAt).toLocaleTimeString():'—'} · {data.latestClosed?'latest closed at fetch':'stale or missing minute at fetch'}</div>
        <div>Last closed price {data.closed.at(-1)?.close?.toFixed(5)??'—'} · forming snapshot {data.forming?.close?.toFixed(5)??'—'}</div>
        <div>Historical confluence {data.score==null?'—':data.score.toFixed(1)} / 100 · not a win probability</div>
        <div className="font-semibold text-amber-300">WAIT · {data.reason}</div>
      </div>
      <OtcResearchSummary research={research}/>
      <p className="text-xs text-zinc-400">Чарт нь {new Date(data.fetchedAt).toLocaleTimeString()}-д татсан тоон мэдээлэл. Тасралтгүй live урсгал биш.</p>
      <CandleChart asset="EURUSD_otc" timeframe={1} snapshot={{candles:data.closed,forming:data.forming}}/>
    </>}
  </section>
}
