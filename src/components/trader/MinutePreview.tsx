'use client'
import { useTrader } from './store'

const clock=(ms:number)=>new Date(ms).toLocaleTimeString([], {hour12:false})

export function MinutePreview({now}:{now:number}) {
  const {previews,signals,mode,accountType,botRunning,socketConnected,config,chartAsset}=useTrader()
  if(!now)return null
  const rows=previews.filter(p=>p.entryAt+60000>now && p.asOf<=now)
  const latest=rows[0]
  const next=Math.floor(now/60000)*60000+60000
  const remaining=Math.ceil((next-20000-now)/1000)
  if(!botRunning&&!latest)return <p className="mt-2 text-xs text-sky-200">Start scan for M1 previews 20s before entry.</p>
  const ordered=[...rows].sort((a,b)=>b.entryAt-a.entryAt ||
    Number(b.asset===chartAsset)-Number(a.asset===chartAsset) ||
    Number(a.decision==='WAIT')-Number(b.decision==='WAIT'))
  return <section aria-label="Next minute preview" className="mt-2 rounded-lg border border-sky-900 bg-sky-950/25 p-2 text-xs">
    <div className="flex flex-wrap justify-between gap-1 font-semibold text-sky-200">
      <span>M1 preview · T−20s</span>
      {botRunning&&remaining>0&&<span>Next preview in {remaining}s</span>}
    </div>
    {(!latest||latest.entryAt<=now)&&remaining<=0&&<p className="mt-1 text-zinc-300">WAIT · no current preview</p>}
    <div className="max-h-48 overflow-y-auto">
      {ordered.map(p=>{
        const final=signals.find(s=>s.entryAt===p.entryAt&&s.asset===p.asset&&s.expirySeconds===p.expirySeconds&&
          s.provenance?.source===p.source&&s.provenance.mode===p.mode)
        const ended=now>=p.entryAt||p.state==='ended'
        const invalid=p.state==='invalidated'||(!ended&&(!botRunning||!socketConnected||mode!==p.source||
          accountType!==p.mode||config?.expirySeconds!==p.expirySeconds))
        const active=!invalid&&!ended
        return <div key={p.id} className="mt-1 border-t border-sky-900/60 pt-1 tabular-nums">
          <div className="flex flex-wrap items-center justify-between gap-1">
            <strong>{p.asset} <span className={!active?'text-zinc-400 line-through':p.decision==='CALL'?'text-emerald-300':p.decision==='PUT'?'text-red-300':'text-amber-300'}>{p.decision}</span></strong>
            <span>{invalid?'Invalidated':ended?'Preview ended':`Entry in ${Math.ceil((p.entryAt-now)/1000)}s`}</span>
          </div>
          <div className="text-zinc-300">{clock(p.asOf)} · {p.source} · {p.reason}{p.score!=null?` · score ${p.score}/100`:''}</div>
          <div>Entry {clock(p.entryAt)} → expiry {clock(p.expiresAt)} ({p.expirySeconds}s)</div>
          {ended&&<div className="text-sky-200">Final {final?final.direction.toUpperCase():'WAIT · no confirmed signal'}</div>}
        </div>
      })}
    </div>
    <p className="mt-1 text-[11px] text-zinc-400">Partial candle · may change · no order</p>
  </section>
}
