// Shared, explicit server-side field validation. Never silently clamp or accept unknown fields.
const ranges: Record<string,[number,number,'int'|'money'|'number']> = {
  tradeAmount:[0.1,1000,'money'],minConfidence:[50,95,'int'],maxTrades:[1,500,'int'],
  maxConcurrent:[1,10,'int'],mgFactor:[1,4,'number'],mgMaxSteps:[1,8,'int'],
  stopLoss:[0,1000000,'money'],takeProfit:[0,1000000,'money'],
  dailyStopLoss:[0,1000000,'money'],dailyProfitTarget:[0,1000000,'money'],
}
const booleans=new Set(['autoTrade','martingale','newsFilter','dynamicStake','demoMode','adaptiveThresholds'])
const regions=new Set(['api-l','api-eu','api-us','api-msl'])
export function validateSettings(value:unknown, transport:'socket'|'storage', assets?:ReadonlySet<string>): Record<string,unknown>|null {
  if(!value||typeof value!=='object'||Array.isArray(value))return null
  const out:Record<string,unknown>={}
  for(const [key,v] of Object.entries(value)){
    if(Object.hasOwn(ranges,key)){
      const [min,max,kind]=ranges[key]
      if(typeof v!=='number'||!Number.isFinite(v)||v<min||v>max||
        (kind==='int'&&!Number.isInteger(v))||(kind==='money'&&Math.round(v*100)/100!==v))return null
    } else if(booleans.has(key)){
      if(typeof v!=='boolean'||(key==='demoMode'&&v!==true)||(key==='adaptiveThresholds'&&v!==false))return null
    } else if(key==='expirySeconds'){
      if(typeof v!=='number'||![30,60,120,300].includes(v))return null
    } else if(key==='selectedAssets'){
      let selected:unknown=v
      if(transport==='storage'){
        if(typeof v!=='string')return null
        try{selected=JSON.parse(v)}catch{return null}
      }
      if(!Array.isArray(selected)||selected.length>25||new Set(selected).size!==selected.length||
        selected.some(a=>typeof a!=='string'||!/^[\w.-]{1,80}$/.test(a)||(assets&&!assets.has(a))))return null
      out[key]=transport==='storage'?JSON.stringify(selected):selected
      continue
    } else if(transport==='storage'&&key==='serverRegion'){
      if(typeof v!=='string'||!regions.has(v)) return null
    } else if(transport==='storage'&&key==='lastPlatform'){
      if(v!==null&&v!=='po'&&v!=='deriv')return null
    } else {
      return null
    }
    out[key]=v
  }
  return out
}
export function confirmedSettings(payload:Record<string,unknown>,reply:unknown):boolean{
  if(!reply||typeof reply!=='object'||(reply as Record<string,unknown>).ok!==true)return false
  const result=reply as Record<string,unknown>
  return Object.entries(payload).every(([key,v])=>result[key]===v)
}
