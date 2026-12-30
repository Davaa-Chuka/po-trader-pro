'use client'
import { useState } from 'react'
import { useTrader } from './store'
import { ledgerAllowsOrders, ledgerCanVoid } from '@/lib/ledger-ui'

export function LedgerStatusCard() {
  const { ledger, socketConnected, mode, accountType, retryLedger, voidUnknown } = useTrader()
  const [busy,setBusy]=useState(false)
  const [notice,setNotice]=useState('')
  if(!socketConnected) return null
  const ready=ledgerAllowsOrders(ledger)
  const localDemo=mode==='simulation' && accountType==='demo'
  async function retry() {
    setBusy(true)
    try {setNotice(await retryLedger()?'Ledger ready':'Recovery not confirmed. Orders remain restricted.')}
    finally {setBusy(false)}
  }
  async function release(id:string,amount:number) {
    if(!window.confirm('Void this unresolved SIMULATION record for $'+amount.toFixed(2)+'? No win or loss will be recorded. The original record is retained.'))return
    setBusy(true)
    try {setNotice(await voidUnknown(id)?'Simulation reservation released':'Void not confirmed. Inspect before retrying.')}
    finally {setBusy(false)}
  }
  return (
    <div aria-label="Receipt ledger" className="mt-3 rounded-md border border-zinc-800 px-2 py-2 text-[11px] text-zinc-400">
      <div className="flex items-center justify-between gap-2">
        <span className={ready?'text-emerald-400':'text-amber-300'}>{ready?'Ledger ready':ledger?.error?'Ledger paused':'Ledger recovering'}</span>
        <span>{ledger?.queued??0} pending · ${ledger ? ledger.reserved.toFixed(2) : '—'} reserved</span>
      </div>
      {!ready && <div className="mt-1 flex flex-wrap items-center gap-2"><span>Orders and new scans are blocked until recovery.</span>
        <button disabled={busy} onClick={retry} className="rounded border border-zinc-600 px-2 py-1 text-zinc-200 disabled:opacity-40">Retry recovery</button></div>}
      {ledger?.unresolved.map(r=><div key={r.id} className="mt-2 border-t border-zinc-800 pt-1">
        <span>Unresolved simulation ${r.amount.toFixed(2)} · {r.reason||'unverified expiry'}</span>
        <div className="text-[9px] break-all">{r.id}</div>
        {localDemo&&ledgerCanVoid(ledger,r.id)&&<button disabled={busy} onClick={()=>release(r.id,r.amount)} className="mt-1 rounded border border-amber-800 px-2 py-1 text-amber-300 disabled:opacity-40">Void unresolved simulation</button>}
      </div>)}
      {notice&&<p className="mt-1 text-zinc-300" aria-live="polite">{notice}</p>}
    </div>
  )
}
