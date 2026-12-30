import { analyzeGeometry } from '../../mini-services/po-trader/src/signal-engine'
import { sampleBodySigns } from '../../mini-services/po-trader/src/monte-carlo'

// Offline screenshot research. Coordinates are pixel geometry, not exchange quotes.
export type PixelCandle = {x:number; left:number; right:number; top:number; bottom:number; bodyTop:number; bodyBottom:number; direction:'up'|'down'}
export type ScreenshotMonteCarlo = {paths:10000; history:{up:number;down:number;tie:number}; draws:{up:number;down:number;tie:number}; empiricalBias:number; weight:number; evidence:'CALL'|'PUT'|'UNCERTAIN'; interval:[number,number]|null}
export type ScreenshotAnalysis = {coreDirection:'CALL'|'PUT'|'WAIT'; missing:string[]; consensus:'agree'|'disagree'|'inconclusive';monteCarlo:ScreenshotMonteCarlo|null; indicatorScore:number|null; pattern:string|null;candles:PixelCandle[]; closedCount:number; decision:'CALL'|'PUT'|'WAIT'; reason:string; score:number|null; indicators:Record<string,number>; votes:Record<string,number>; source:'screenshot'; actionable:false; probability:null}
type Raster = {width:number;height:number;data:Uint8ClampedArray}
function color(r:number,g:number,b:number):number {
  if(g>=110 && g>r*1.42 && g>b*1.40 && g-r>=35) return 1
  if(r>=145 && r>g*1.85 && r>b*1.70 && r-g>=65) return -1
  return 0
}
function median(a:number[]) { const b=[...a].sort((x,y)=>x-y); return b.length?b[Math.floor(b.length/2)]:0 }
export function detectScreenshotCandles({width:w,height:h,data}:Raster):PixelCandle[] {
  if(!Number.isInteger(w)||!Number.isInteger(h)||w<80||h<80||w*h>5_000_000||data.length!==w*h*4)return []
  // Isolate the large dark-blue plot region from account controls and BUY/SELL
  // buttons. A chart-only crop also works; no file name or fixed image offsets.
  const plotRows=new Uint8Array(h)
  for(let y=0;y<h;y++){
    let dark=0
    for(let x=0;x<w;x++){const j=(y*w+x)*4,r=data[j],g=data[j+1],b=data[j+2];if(r<48&&g<54&&b<85&&b-r>=19&&b-g>=15)dark++}
    plotRows[y]=dark>=w*.43?1:0
  }
  let plotTop=0,plotBottom=0,start=0,last=-100
  for(let y=0;y<h;y++)if(plotRows[y]){
    if(y-last>Math.max(5,h*.015))start=y
    last=y
    if(y-start>plotBottom-plotTop){plotTop=start;plotBottom=y}
  }
  if(plotBottom-plotTop<h*.18)return []
  for(let y=plotTop+Math.floor((plotBottom-plotTop)*.35);y<=plotBottom;y++){
    let bright=0
    for(let x=0;x<w;x++){const j=(y*w+x)*4;if(color(data[j],data[j+1],data[j+2]))bright++}
    if(bright>w*.38){plotBottom=y-1;break}
  }
  const mask=new Int8Array(w*h)
  for(let y=plotTop;y<=plotBottom;y++)for(let x=0;x<w;x++){
    const i=y*w+x,j=i*4
    if(data[j+3]>=200)mask[i]=color(data[j],data[j+1],data[j+2])
  }
  const candidates:PixelCandle[]=[]
  const seen=new Uint8Array(w*h), queue=new Int32Array(w*h)
  for(let y=plotTop;y<=plotBottom;y++)for(let x=0;x<w;x++){
    const first=y*w+x,c=mask[first]
    if(!c||seen[first])continue
    let read=0,write=1,left=x,right=x,top=y,bottom=y
    seen[first]=1;queue[0]=first
    while(read<write){
      const pos=queue[read++], px=pos%w,py=Math.floor(pos/w)
      left=Math.min(left,px);right=Math.max(right,px);top=Math.min(top,py);bottom=Math.max(bottom,py)
      for(let dy=-1;dy<=1;dy++)for(let dx=-1;dx<=1;dx++){
        const nx=px+dx,ny=py+dy
        if(nx<0||nx>=w||ny<plotTop||ny>plotBottom)continue
        const ni=ny*w+nx
        if(!seen[ni]&&mask[ni]===c){seen[ni]=1;queue[write++]=ni}
      }
    }
    const width=right-left+1
    if(width<3||width>Math.max(35,w*.045)||write<5||top===plotTop||bottom===plotBottom||left===0||right===w-1)continue
    const rowCounts=new Uint16Array(bottom-top+1)
    for(let k=0;k<write;k++)rowCounts[Math.floor(queue[k]/w)-top]++
    let peak=0;for(const n of rowCounts)peak=Math.max(peak,n)
    if(peak<3||peak<width*.6)continue
    const body=Array.from(rowCounts).flatMap((n,i)=>n>=Math.max(3,peak*.62)?[top+i]:[])
    if(!body.length)continue
    const bodyTop=body[0],bodyBottom=body.at(-1)!
    if(body.length/(bodyBottom-bodyTop+1)<.8)continue
    const center=(left+right)/2
    // Thin JPEG wicks can contain a one-pixel color break. Only extend along
    // the centerline, for the same color, and never through a foreign body.
    function extend(from:number,dir:number){
      let edge=from,miss=0
      for(let yy=from+dir;yy>plotTop&&yy<plotBottom;yy+=dir){
        let match=false
        for(let xx=Math.max(left,Math.floor(center)-1);xx<=Math.min(right,Math.ceil(center)+1);xx++){const j=(yy*w+xx)*4,r=data[j],g=data[j+1],b=data[j+2];if(c===1?g>=45&&g>r*1.15&&g>b*1.2:r>=55&&r>g*1.25&&r>b*1.2)match=true}
        if(match){edge=yy;miss=0}else if(++miss>2)break
      }
      return edge
    }
    candidates.push({x:center,left,right,top:extend(top,-1),bottom:extend(bottom,1),bodyTop,bodyBottom,direction:c===1?'up':'down'})
    if(candidates.length>512)return []
  }
  // A horizontal price line can split an otherwise continuous body by 2–3 pixels.
  const merged:PixelCandle[]=[]
  for(const c of candidates.sort((a,b)=>a.x-b.x||a.bodyTop-b.bodyTop)){
    const match=merged.find(p=>Math.abs(p.x-c.x)<=1&&p.direction===c.direction&&
      Math.max(p.bodyTop,c.bodyTop)-Math.min(p.bodyBottom,c.bodyBottom)<=4)
    if(match){match.left=Math.min(match.left,c.left);match.right=Math.max(match.right,c.right);match.top=Math.min(match.top,c.top);match.bottom=Math.max(match.bottom,c.bottom);match.bodyTop=Math.min(match.bodyTop,c.bodyTop);match.bodyBottom=Math.max(match.bodyBottom,c.bodyBottom)}
    else merged.push({...c})
  }
  const modeWidth=median(merged.map(c=>c.right-c.left+1))
  const eligible=merged.filter(c=>c.right-c.left+1>=modeWidth*.60&&c.right-c.left+1<=modeWidth*1.25)
  eligible.sort((a,b)=>a.x-b.x)
  // Estimate the base pitch from consecutive eligible bodies. Do not
  // treat every second body as one continuous time series after a gap.
  const minPitch=Math.max(3,modeWidth*1.04)
  const gaps=eligible.slice(1).map((c,i)=>c.x-eligible[i].x).filter(g=>g>=minPitch&&g<=w*.06)
  const basePitch=median(gaps)
  // Find a single regularly spaced chain. Reject gaps, don't fill missing bars.
  let best:PixelCandle[]=[]
  for(let i=0;i<eligible.length;i++) for(let j=i+1;j<Math.min(eligible.length,i+5);j++){
    const pitch=eligible[j].x-eligible[i].x
    if(pitch<minPitch||pitch>w*.06||(gaps.length>=5&&Math.abs(pitch-basePitch)>basePitch*.24))continue
    const run=[eligible[i]]
    for(let target=eligible[i].x+pitch;target<=w;target=run.at(-1)!.x+pitch){
      const slot=eligible.filter(c=>Math.abs(c.x-target)<pitch*.24)
      if(!slot.length)break
      slot.sort((a,b)=>(b.bodyBottom-b.bodyTop)-(a.bodyBottom-a.bodyTop))
      run.push(slot[0])
    }
    if(run.length>best.length)best=run
  }
  if(best.length<3)return []
  const pitch=median(best.slice(1).map((c,i)=>c.x-best[i].x))
  const typicalWidth=median(best.map(c=>c.right-c.left+1))
  if(best.some(c=>c.right-c.left+1>pitch*.95 || c.right-c.left+1>typicalWidth*1.8))return []
  // An isolated legitimate candle just beyond the chain signals an omitted bar.
  const lo=best[0].x,hi=best.at(-1)!.x
  const matchingWidth=(c:PixelCandle)=>Math.abs((c.right-c.left+1)-typicalWidth)<=Math.max(2,typicalWidth*.4)
  if(eligible.some(c=>((c.x<lo&&lo-c.x<pitch*3)||(c.x>hi&&c.x-hi<pitch*3))&&matchingWidth(c)))return []
  // An additional run of three same-pitch bodies is credible evidence of
  // omitted history or a missing right edge, even across a wide occlusion.
  const outside=eligible.filter(c=>(c.x<lo||c.x>hi)&&matchingWidth(c))
  if(outside.some(c=>outside.some(d=>Math.abs(d.x-c.x-pitch)<pitch*.24)&&
      outside.some(e=>Math.abs(e.x-c.x-2*pitch)<pitch*.24)))return []
  return best
}
// Same core Monte Carlo resampler; image-only input is a candle-body sign
// sequence without market prices or timestamp fabrication.
export function screenshotMonteCarlo(closed:PixelCandle[]):ScreenshotMonteCarlo|null {
  const signs=closed.map(c=>c.bodyBottom-c.bodyTop<=1?0:c.direction==='up'?1:-1)
  let seed=2166136261
  for(const s of signs)seed=Math.imul(seed^(s+2),16777619)
  const sample=sampleBodySigns(signs,seed||1,2,true)
  if(!sample)return null
  const {history,draws,historicalWilson}=sample
  const n=history.up+history.down,total=n+history.tie
  const evidence=sample.evidence==='call'?'CALL':sample.evidence==='put'?'PUT':'UNCERTAIN'
  return {paths:10000,history,draws,empiricalBias:(history.up-history.down)/total,
    weight:0,evidence,interval:n?historicalWilson:null}
}
export function analyzeScreenshot(raster:Raster):ScreenshotAnalysis {
  const candles=detectScreenshotCandles(raster)
  const closed=candles.slice(0,-1)
  const base={candles,closedCount:closed.length,source:'screenshot' as const,actionable:false as const,probability:null}
  const monteCarlo=screenshotMonteCarlo(closed)
  // Exact shared core computation on pixel coordinates. No separate weights,
  // no fabricated timestamp, quote, M5/M15, news, or broker signal.
  const bars=closed.map(b=>({open:-(b.direction==='up'?b.bodyBottom:b.bodyTop),close:-(b.direction==='up'?b.bodyTop:b.bodyBottom),high:-b.top,low:-b.bottom}))
  const core=analyzeGeometry(bars)
  const wait=(reason:string):ScreenshotAnalysis=>({...base,monteCarlo,indicatorScore:null,pattern:null,decision:'WAIT',reason,score:null,indicators:{},votes:{},coreDirection:'WAIT',missing:core.missing,consensus:'inconclusive'})
  if(closed.length<35)return wait('35-аас цөөн дараалсан хаагдсан лаа танигдсан. Графикаа холдуулж, тодруулж дахин оруулна уу.')
  const snap=core.indicatorSnapshot
  const indicators={RSI:snap.rsi,StochK:snap.stochK,StochD:snap.stochD,ADX:snap.adx,MACD_px:snap.macdHist,ATR_px:snap.atr,BB_position:snap.bbPctB}
  if(!Object.values(indicators).every(Number.isFinite)||snap.atr<1||snap.bbUpper<=snap.bbLower)return wait('Дүрсний нарийвчлал эсвэл лааны хөдөлгөөн хангалтгүй.')
  // The core one-step direction is context for the lag-two simulation.
  // A directional research outcome needs the original core gate, enough
  // history and supporting Monte Carlo evidence. Never create a live Signal.
  const qualified=core.geometryReady && closed.length>=60 && Math.min(95,Math.round(Math.abs(core.score)*1.18))>=65
  const coreDirection=qualified?(core.score>0?'CALL':'PUT'):'WAIT'
  const mc=monteCarlo?.evidence
  const consensus=coreDirection==='WAIT'||!mc||mc==='UNCERTAIN'?'inconclusive':coreDirection===mc?'agree':'disagree'
  const decision=consensus==='agree'?coreDirection:'WAIT'
  const reason=closed.length<60?'Үндсэн алгоритмын тооцоо хийгдсэн. 60-аас цөөн хаагдсан лаатай тул чиглэл баталгаажаагүй.':core.geometryBlocked?'Үндсэн алгоритмын чанарын хамгаалалт ажиллав.':coreDirection==='WAIT'?'Үндсэн алгоритмын нэгдсэн үнэлгээ хангалтгүй.':consensus==='disagree'?'Үндсэн алгоритм ба Monte Carlo-ийн дүгнэлт зөрөв.':consensus==='inconclusive'?'Monte Carlo-ийн бодит түүхэн жишээ хангалтгүй.':'Үндсэн алгоритмын чиглэл ба дараагийн лааны Monte Carlo дүгнэлт нийцэв. Судалгааны үр дүн.'
  return {...base,monteCarlo,indicatorScore:Math.round(core.score),pattern:snap.pattern,score:Math.round(core.score),indicators,votes:{...core.components},decision,reason,coreDirection,missing:core.missing,consensus}
}
