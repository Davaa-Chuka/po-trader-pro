'use client'
import { MinutePreview } from './MinutePreview'
import { useEffect, useState } from 'react'
import { useTrader } from './store'
import { LedgerStatusCard } from './LedgerStatusCard'
import { ledgerAllowsOrders } from '@/lib/ledger-ui'
import { activeSignalMatchesFeed, liveQuoteAllowsSignal } from '@/lib/signal-provenance'

/** Mobile-first view of the existing signal stream, not a second engine. */
export function QuickSignal() {
  const { socketConnected, mode, accountType, signals, botRunning, config, authenticated, chartAsset, scanNow, ledger, poConnection, priceTimes, disconnectPo } = useTrader()
  const [now, setNow] = useState(0)
  const [busy,setBusy]=useState(false)
  const [feedback,setFeedback]=useState('')
  useEffect(()=>{setFeedback('')},[mode,accountType,chartAsset])
  const scan=async()=>{
    setBusy(true);setFeedback('')
    try {
      const result=await scanNow()
      setFeedback(result==='WAIT'?'WAIT · no qualified signal for selected pair':result==='ERROR'?'Scan could not be confirmed':result+' · saved signal')
    } finally {setBusy(false)}
  }
  useEffect(() => {
    const update = () => setNow(Date.now())
    update()
    const id = setInterval(update, 250)
    return () => clearInterval(id)
  }, [])
  const quoteReady=liveQuoteAllowsSignal(mode,poConnection.phase,priceTimes[chartAsset],now)
  const current = quoteReady && now && socketConnected && ledgerAllowsOrders(ledger) && mode !== 'disconnected'
    ? signals.filter(s => s.asset===chartAsset && activeSignalMatchesFeed(s,mode,accountType,now))
      .sort((a,b) => b.createdAt-a.createdAt)[0] : undefined
  const signal = current || undefined
  const source = mode === 'simulation' ? 'SIMULATION · synthetic data'
    : mode === 'deriv' ? 'DERIV · separate market feed'
    : mode === 'live' ? 'POCKET OPTION · feed validation pending'
    : 'No data connected'
  return (
    <section aria-label="Current signal summary" className="rounded-xl border border-zinc-800 bg-zinc-950/90 p-3">
      <div className="flex flex-wrap items-center justify-between gap-1 text-[11px] text-zinc-400">
        <span className="font-semibold">{source}</span>
        <span>{config?.autoTrade ? 'LOCAL DEMO ONLY' : 'SIGNAL ONLY'}</span>
      </div>
      {(poConnection.phase==='connecting'||poConnection.phase==='reconnecting'||poConnection.phase==='error')&&<div className="mt-2 flex items-center gap-2 text-xs text-amber-300">
        <span>{poConnection.error??'Pocket Option connection pending authentication'}</span>
        {poConnection.phase!=='error'&&<button className="underline" onClick={disconnectPo}>Cancel</button>}
      </div>}
      {mode==='live'&&!quoteReady&&<p className="mt-1 text-xs text-amber-300">WAIT · no recent authenticated broker quote</p>}
      <MinutePreview now={now} />
      <div className="mt-2 text-[11px] text-zinc-400">Closed M1 · current signal</div>
      {signal ? (
        <div className="mt-2 flex flex-wrap items-center justify-between gap-2">
          <div>
            <span className={signal.direction === 'call' ? 'text-emerald-400 font-extrabold text-xl' : 'text-red-400 font-extrabold text-xl'}>{signal.direction === 'call' ? 'CALL ▲' : 'PUT ▼'}</span>
            <span className="ml-2 text-sm font-semibold">{signal.asset}</span>
            <p className="text-[11px] text-zinc-400">Strength score {signal.confidence}/100 · not a win probability</p>
          </div>
          <div className="text-right text-xs tabular-nums">
            <div>Entry {new Date(signal.entryAt).toLocaleTimeString([], {hour12:false})}</div>
            <div className="text-amber-300">
              {now < signal.entryAt ? 'Entry in ' + Math.ceil((signal.entryAt-now)/1000) : 'Expires in ' + Math.ceil((signal.expiresAt-now)/1000)}s
            </div>
          </div>
        </div>
      ) : (
        <div className="mt-2 flex justify-between gap-2">
          <strong className="text-lg text-amber-300">WAIT</strong>
          <span className="self-center text-xs text-zinc-400">{!socketConnected ? 'Engine offline' : botRunning || feedback ? 'No active qualified signal for this pair' : 'Scan now or start scanner'}</span>
        </div>
      )}
      <div className="mt-3 flex items-center gap-2">
        <button className="rounded-md bg-emerald-700 px-3 py-1.5 text-xs font-semibold text-white disabled:opacity-40" disabled={busy||!socketConnected||!authenticated||!ledgerAllowsOrders(ledger)||!quoteReady||mode==='disconnected'||!chartAsset} onClick={scan}>
          {busy?'Scanning…':'Scan now'}
        </button>
        <span className="text-xs text-zinc-400" role="status">{feedback||chartAsset}</span>
      </div>
      <LedgerStatusCard/>
      <div className="mt-2 flex flex-wrap gap-3 text-[11px]">
        <a className="text-emerald-400 underline" href="#scan-controls">Scanner controls</a>
        <a className="text-emerald-400 underline" href="#signal-history">Signal details</a>
      </div>
    </section>
  )
}
