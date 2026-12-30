'use client'
import { useRef, useState } from 'react'
import { analyzeUnifiedScreenshot, type UnifiedScreenshotAnalysis } from '@/lib/unified-screenshot-analysis'
export function ScreenshotPanel(){
  const canvas=useRef<HTMLCanvasElement>(null), generation=useRef(0)
  const [result,setResult]=useState<UnifiedScreenshotAnalysis|null>(null)
  const [error,setError]=useState(''),[busy,setBusy]=useState(false)
  async function load(file:File|undefined){
    const id=++generation.current;setResult(null);setError('');setBusy(false)
    const ctx=canvas.current?.getContext('2d');if(!ctx)return
    ctx.clearRect(0,0,ctx.canvas.width,ctx.canvas.height)
    if(!file)return
    if(!['image/png','image/jpeg','image/webp'].includes(file.type)||file.size>12*1024*1024){setError('PNG, JPEG, WebP зураг (12 MB хүртэл) сонгоно уу.');return}
    setBusy(true)
    try{
      const img=await createImageBitmap(file)
      if(id!==generation.current){img.close();return}
      const scale=Math.min(1,2000/img.width,2000/img.height)
      ctx.canvas.width=Math.max(1,Math.round(img.width*scale));ctx.canvas.height=Math.max(1,Math.round(img.height*scale))
      ctx.drawImage(img,0,0,ctx.canvas.width,ctx.canvas.height);img.close()
      const r=analyzeUnifiedScreenshot(ctx.getImageData(0,0,ctx.canvas.width,ctx.canvas.height))
      for(const c of r.candles){
        ctx.strokeStyle='#facc15';ctx.lineWidth=1;ctx.strokeRect(c.left-.5,c.top-.5,c.right-c.left+2,c.bottom-c.top+2)
      }
      setResult(r)
    }catch{if(id===generation.current)setError('Зургийг уншиж чадсангүй.')}
    finally{if(id===generation.current)setBusy(false)}
  }
  return <section className="rounded-xl border border-zinc-800 bg-zinc-950/80 p-3 text-sm space-y-2" aria-label="Screenshot analysis">
    <h2 className="font-bold text-zinc-100">Зургаар анализ хийх · Screenshot</h2>
    <p className="text-xs text-zinc-400">Индикаторгүй тод улаан/ногоон лаатай график. Зураг дээрх лааг таньж, үндсэн PO TRADER PRO-ийн тооцооны хөдөлгүүрээр боловсруулна. Зураг серверт явуулахгүй, автомат оролт хийхгүй.</p>
    <label className="block text-xs text-zinc-300">Зураг сонгох<input aria-label="Chart screenshot" className="block w-full mt-1 text-xs" type="file" accept="image/png,image/jpeg,image/webp" onChange={e=>void load(e.target.files?.[0])}/></label>
    <canvas ref={canvas} className="block max-w-full h-auto rounded border border-zinc-800" aria-label="Detected candle overlay" width={1} height={1}/>
    {busy&&<p role="status">Анализ хийж байна…</p>}
    {error&&<p role="alert" className="text-amber-300">{error}</p>}
    {result&&<div role="status" className="space-y-1 text-xs">
      <p>Танигдсан: <b>{result.candles.length}</b> · Хаагдсан гэж авч үзсэн: {result.closedCount} (сүүлийн лааг хассан)</p>
      <p className="text-base font-bold">Нэгдсэн ажилтан · судалгааны чиглэл: {result.decision}</p>
      <p>{result.reason}</p>
      <p>Доод шаардлага: 30 хаагдсан лаа. Урьдчилсан хазайлт: <b>{result.worker.bias}</b> · Нэгдсэн оноо: {result.worker.score??'—'}</p>
      <p>9 Engine: {result.called}/9 дуудагдсан · {result.ready}/9 тооцоо бэлэн · PO DUAL: {result.dualDecision}</p>
      <div className="grid grid-cols-2 gap-1">{result.engines.map(e=><div className="rounded bg-zinc-900 p-2" key={e.id}>{e.id}: {e.result??'—'} · {e.state}</div>)}</div>
      <details className="rounded border border-zinc-700 p-2"><summary>Нэгдсэн ажилтны шалгасан үндэслэл</summary>{result.worker.evidence.map((e,i)=><p key={i}>{e}</p>)}<p>Үндсэн болон 9 Engine-ийн чиглэл нь өмнөх хаагдсан лааны контекст; Monte Carlo дараагийн лааг тусад нь шалгана. Судалгааны таамаглал, арилжааны баталгаатай сигнал биш.</p></details>
      {result.score!==null&&<p>Үндсэн алгоритмын нэгдсэн үнэлгээ: {result.score} / ±100 (амжилтын хувь биш)</p>}
      {result.pattern&&<p>Лааны бүтэц: {result.pattern}</p>}
      <p>Үндсэн алгоритмын дүгнэлт: <b>{result.coreDirection}</b></p>
      {result.score!==null&&<details className="rounded border border-zinc-700 p-2"><summary>Үндсэн алгоритмын тооцоо тус бүр</summary>
        <div className="grid grid-cols-2 gap-x-2 pt-1">{Object.entries(result.votes).map(([k,v])=><span key={k}>{k.toUpperCase()}: {k==='mtf'||k==='htf'?'Мэдээлэлгүй':(v*100).toFixed(1)}</span>)}</div>
      </details>}
      <div className="rounded border border-zinc-700 p-2">
        <b>Monte Carlo · 10,000 удаа</b>
        {result.monteCarlo?<><p>Түүхэн тохирох жишээ: {Object.values(result.monteCarlo.history).reduce((a,b)=>a+b,0)}</p>
          <p>Симуляцийн дүн: өсөх {result.monteCarlo.draws.up} · буурах {result.monteCarlo.draws.down} · тодорхойгүй {result.monteCarlo.draws.tie}</p>
          <p>Monte Carlo-ийн нотолгоо: {result.monteCarlo.evidence==='UNCERTAIN'?'Түүхэн нотолгоо сул':result.monteCarlo.evidence}</p><p>Нэгдсэн нотолгооны нийцэл: {result.consensus==='agree'?'Нийцсэн':result.consensus==='disagree'?'Зөрүүтэй':'Хангалтгүй'}</p>
          <p className="text-zinc-400">10,000 давталт нь 10,000 бодит арилжаа биш. Зургийн түүхэн лаанаас дахин түүвэрлэсэн.</p></>:<p>Түүхэн жишээ байхгүй.</p>}
      </div>
      <p className="text-zinc-400">Зурагт байхгүй M5/M15, бодит ханш, мэдээ, үнийн харьцангуй Bollinger squeeze-ийг тооцоонд зохиож оруулахгүй. {result.missing.includes('EMA50')?'EMA50-д 50 хаагдсан лаа шаардлагатай.':''}</p>
      {Object.entries(result.indicators).map(([k,v])=><span key={k} className="inline-block mr-2">{k}: {v.toFixed(2)}</span>)}
      <p className="text-amber-300">Зөвхөн зургийн харьцангуй тооцоо. Бодит OHLC үнэ, лааны яг цаг болон ашигтай ажиллагаа батлагдаагүй. Автомат арилжаанаас тусдаа.</p>
    </div>}
  </section>
}
