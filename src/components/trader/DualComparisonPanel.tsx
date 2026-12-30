'use client'
import {useEffect,useRef,useState} from 'react'
import {useTrader} from './store'
import type {ResearchComparison} from '../../../mini-services/po-trader/src/dual-comparison'
export function DualComparisonPanel(){
  const socket=useTrader(s=>s.socket),connected=useTrader(s=>s.socketConnected),asset=useTrader(s=>s.chartAsset),mode=useTrader(s=>s.mode),account=useTrader(s=>s.accountType)
  const [enabled,setEnabled]=useState(false),[result,setResult]=useState<ResearchComparison|null>(null),[message,setMessage]=useState('')
  const seq=useRef(0)
  useEffect(()=>{
    const id=++seq.current;setResult(null);setMessage('')
    if(!enabled||!socket||!connected||mode==='disconnected'||account!=='demo')return
    const request=()=>{
      socket.timeout(8000).emit('research:dual-compare',{asset},(error:unknown,response:{ok:boolean;result?:ResearchComparison;error?:string})=>{
        if(id!==seq.current)return
        if(error||!response?.ok||response.result?.asset!==asset||response.result?.source!==mode){setResult(null);setMessage(response?.error??'Холболт эсвэл өгөгдөл бэлэн биш');return}
        setResult(response.result);setMessage('')
      })
    }
    request()
    const timer=setInterval(request,15000)
    return()=>{seq.current++;clearInterval(timer)}
  },[enabled,socket,connected,asset,mode,account])
  const active=enabled&&result&&result.asset===asset&&result.source===mode&&connected&&account==='demo'
  return <section className="rounded-xl border border-zinc-700 bg-zinc-950 p-3 text-sm space-y-2" aria-label="Nine engine comparison">
    <div className="flex items-center justify-between gap-2"><b>PO DUAL · 9 Engine харьцуулалт</b><button type="button" className="rounded border border-zinc-600 px-3 py-1 text-xs" aria-pressed={enabled} onClick={()=>setEnabled(v=>!v)}>{enabled?'Зогсоох':'DEMO шалгах'}</button></div>
    <p className="text-xs text-zinc-400">Тусгаарласан судалгаа. Арилжаа нээхгүй, үндсэн сигнал өөрчлөхгүй. Зөвхөн баталгаатай хаагдсан M1 өгөгдлөөр.</p>
    {enabled&&(!connected||mode==='disconnected'||account!=='demo')&&<p>DEMO өгөгдлийн холболтыг сонгоно уу.</p>}
    {message&&<p role="status" className="text-amber-300 text-xs">{message}</p>}
    {active&&<div className="space-y-2 text-xs">
      <p>{result.asset} · {result.source==='simulation'?'SIMULATION (зохиомол)':result.source==='deriv'?'Deriv (Pocket Option биш)':'Pocket Option DEMO (бие даан баталгаажаагүй)'} · {result.count} M1 лаа</p>
      <p>Анализын бүртгэл: {new Date(result.asOf).toLocaleTimeString()} · Судалсан лаа {new Date(result.entryAt).toLocaleTimeString()}–{new Date(result.expiresAt).toLocaleTimeString()}</p>
      <p>TRADER PRO: <b>{result.trader}</b> ({Math.round(result.traderScore)} оноо) · PO DUAL: <b>{result.dual}</b> · {result.agreement==='agree'?'Нийцсэн':result.agreement==='disagree'?'Зөрсөн':'Чиглэл тодорхойгүй'}</p>
      <p>{result.called}/9 дуудагдсан · {result.ready}/9 тооцооны өгөгдөл бэлэн</p>
      <div className="grid grid-cols-2 gap-1 sm:grid-cols-3">{result.engines.map(e=><div key={e.id} className="rounded bg-zinc-900 p-2"><b>{e.id}</b><br/>{e.result??'WAIT'} · {e.state}</div>)}</div>
      <p>{result.reason}</p>
      <div className="rounded border border-emerald-800 p-2"><b>Нэгдсэн ажилтан: {result.worker.decision}</b> · Оноо {result.worker.score??'—'}<p>{result.worker.reason}</p>{result.worker.evidence.map((e,i)=><p key={i}>{e}</p>)}<p>Баталгаажуулалтын чиглэл: {result.worker.qualifiedDirection} · автомат оролтгүй</p></div>
      {result.mc&&<p>Monte Carlo (ижил хугацаа): 10,000 түүвэр · {result.mc.matches} түүхэн жишээ · {result.mc.up} өсөх / {result.mc.down} буурах · {result.mc.evidence}</p>}
      <p className="text-amber-300">200 архивын дүрэм идэвхжээгүй ({result.archivedRulesEvaluated}); сургалт идэвхгүй. Магадлал, ашгийн баталгаа биш.</p>
    </div>}
  </section>
}
