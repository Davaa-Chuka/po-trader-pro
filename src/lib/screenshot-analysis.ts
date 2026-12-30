import { ema, rsi, stochastic, macd, bollinger, atr, adx, detectPattern, fractals, rsiDivergence } from '../../mini-services/po-trader/src/indicators'

// Offline screenshot research. Coordinates are pixel geometry, not exchange quotes.
export type PixelCandle = {x:number; left:number; right:number; top:number; bottom:number; bodyTop:number; bodyBottom:number; direction:'up'|'down'}
export type ScreenshotMonteCarlo = {paths:10000; history:{up:number;down:number;tie:number}; draws:{up:number;down:number;tie:number}; empiricalBias:number; weight:number; evidence:'CALL'|'PUT'|'UNCERTAIN'; interval:[number,number]|null}
export type ScreenshotAnalysis = {monteCarlo:ScreenshotMonteCarlo|null; indicatorScore:number|null; pattern:string|null;candles:PixelCandle[]; closedCount:number; decision:'CALL'|'PUT'|'WAIT'; reason:string; score:number|null; indicators:Record<string,number>; votes:Record<string,number>; source:'screenshot'; actionable:false; probability:null}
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
  // Find a single regularly spaced chain. Reject gaps, don't fill missing bars.
  let best:PixelCandle[]=[]
  for(let i=0;i<eligible.length;i++) for(let j=i+1;j<Math.min(eligible.length,i+5);j++){
    const pitch=eligible[j].x-eligible[i].x
    if(pitch<Math.max(3,modeWidth*1.04)||pitch>w*.06)continue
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
  if(eligible.some(c=>((c.x<lo&&lo-c.x<pitch*3)||(c.x>hi&&c.x-hi<pitch*3))&&Math.abs((c.right-c.left+1)-typicalWidth)<=Math.max(2,typicalWidth*.4)))return []
  return best
}
const clip=(v:number)=>Math.max(-1,Math.min(1,v))
// Same lag-two historical sign resampling principle as the numeric market
// Monte Carlo, but no quote fabrication, timestamp fabrication or trading route.
// Last visible bar is forming, so the desired next/new bar is two positions
// after the final closed bar. Tiny pixel bodies are uncertain/ties.
export function screenshotMonteCarlo(closed:PixelCandle[]):ScreenshotMonteCarlo|null {
  const signs=closed.map(c=>c.bodyBottom-c.bodyTop<=1?0:c.direction==='up'?1:-1)
  const lag=2,current=signs.at(-1)
  if(current===undefined)return null
  const history={up:0,down:0,tie:0}
  for(let i=lag;i<signs.length;i++)if(signs[i-lag]===current){
    if(signs[i]>0)history.up++;else if(signs[i]<0)history.down++;else history.tie++
  }
  const n=history.up+history.down,total=n+history.tie
  if(!total)return null
  const draws={up:0,down:0,tie:0}
  let seed=2166136261
  for(const s of signs)seed=Math.imul(seed^(s+2),16777619)
  let x=seed||1
  for(let i=0;i<10000;i++){
    x^=x<<13;x^=x>>>17;x^=x<<5
    const rank=(x>>>0)/4294967296*total
    if(rank<history.up)draws.up++;else if(rank<n)draws.down++;else draws.tie++
  }
  const p=n?history.up/n:.5,z=1.96,d=n?1+z*z/n:1
  const center=n?(p+z*z/(2*n))/d:.5,half=n?z*Math.sqrt((p*(1-p)+z*z/(4*n))/n)/d:.5
  const interval:[number,number]|null=n?[Math.max(0,center-half),Math.min(1,center+half)]:null
  const evidence=n>=30&&interval&&interval[0]>.5?'CALL':n>=30&&interval&&interval[1]<.5?'PUT':'UNCERTAIN'
  // Descriptive simulations still execute with limited history; don't mistake
  // 10k dependent resamples for 10k independent observations. Only use a
  // directional Monte Carlo vote when the original evidence clears its gate.
  const weight=evidence==='UNCERTAIN'?0:Math.min(.25,n/(n+60)*.25)
  return {paths:10000,history,draws,empiricalBias:n?(history.up-history.down)/total:0,weight,evidence,interval}
}
export function analyzeScreenshot(raster:Raster):ScreenshotAnalysis {
  const candles=detectScreenshotCandles(raster)
  // Rightmost candle may still be forming; don't count it as a closed bar.
  const closed=candles.slice(0,-1)
  const base={candles,closedCount:closed.length,source:'screenshot' as const,actionable:false as const,probability:null}
  const monteCarlo=screenshotMonteCarlo(closed)
  const wait=(reason:string):ScreenshotAnalysis=>({...base,monteCarlo,indicatorScore:null,pattern:null,decision:'WAIT',reason,score:null,indicators:{},votes:{}})
  if(closed.length<35)return wait('35-аас цөөн дараалсан хаагдсан лаа танигдсан. Графикаа холдуулж, тодруулж дахин оруулна уу.')
  // Positive y points down. Negating y gives an affine-invariant price geometry.
  // Only affine-invariant indicators are used: no price/percent returns or actual M1 timestamps.
  const c=closed.map(b=>({open:-(b.direction==='up'?b.bodyBottom:b.bodyTop),close:-(b.direction==='up'?b.bodyTop:b.bodyBottom),high:-b.top,low:-b.bottom}))
  const closes=c.map(b=>b.close), highs=c.map(b=>b.high), lows=c.map(b=>b.low)
  const e9=ema(closes,9),e21=ema(closes,21),r=rsi(closes,14),s=stochastic(highs,lows,closes),m=macd(closes),bb=bollinger(closes),a=atr(highs,lows,closes),d=adx(highs,lows,closes)
  const i=closes.length-1,range=a[i],band=bb.upper[i]-bb.lower[i]
  const indicators={RSI:r[i],StochK:s.k[i],StochD:s.d[i],ADX:d.adx[i],MACD_px:m.histogram[i],ATR_px:range,BB_position:(closes[i]-bb.lower[i])/band}
  if(!Object.values(indicators).every(Number.isFinite)||range<1||band<=0)return wait('Дүрсний нарийвчлал эсвэл лааны хөдөлгөөн хангалтгүй.')
  const trend=d.adx[i]>=23
  const last=c[i],prev=c[i-1]
  const pattern=detectPattern(last.open,last.high,last.low,last.close,prev.open,prev.high,prev.low,prev.close)
  const {support,resistance}=fractals(highs,lows)
  const nearSupport=support.filter(p=>Math.abs(p.price-last.close)<range*.5).length
  const nearResistance=resistance.filter(p=>Math.abs(p.price-last.close)<range*.5).length
  const votes={
    EMA:clip((e9[i]-e21[i])/range),
    RSI:trend?clip((r[i]-50)/25):clip((50-r[i])/25),
    Stochastic:clip((s.k[i]-s.d[i])/20),
    MACD:clip(m.histogram[i]/range),
    Bollinger:trend?clip((indicators.BB_position-.5)*2):clip((.5-indicators.BB_position)*2),
    DI:clip((d.plusDI[i]-d.minusDI[i])/35),
    Pattern:pattern.score,
    SupportResistance:nearSupport>nearResistance?.6:nearResistance>nearSupport?-.6:0,
    Momentum:c.slice(-3).reduce((sum,b)=>sum+Math.sign(b.close-b.open),0)/3,
    RSIDivergence:rsiDivergence(closes,r),
  }
  if(!Object.values(votes).every(Number.isFinite))return wait('Тооцооллын мэдээлэл хангалтгүй.')
  const weights=trend?[.22,.10,.07,.15,.07,.10,.08,.06,.10,.05]:[.06,.19,.14,.10,.16,.05,.10,.10,.05,.05]
  const initial=Object.values(votes).reduce((sum,v,j)=>sum+v*weights[j],0)
  const mcWeight=monteCarlo?.weight??0
  const score=initial*(1-mcWeight)+(monteCarlo?.empiricalBias??0)*mcWeight
  const decision=score>=.33?'CALL':score<=-.33?'PUT':'WAIT'
  return {...base,monteCarlo,indicatorScore:Math.round(initial*100),pattern:pattern.name,score:Math.round(score*100),indicators,votes,decision,reason:decision==='WAIT'?'Индикаторын чиглэл нэгдээгүй.':'Зургийн хаагдсан лааны тооцоолсон судалгааны чиглэл. Бодит ханш, цаг, амжилтын магадлал баталгаажаагүй.'}
}
