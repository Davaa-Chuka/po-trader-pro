import { parseChartRegionJson } from "../vision/saved-chart-regions.js";
/**
 * Keep visual candidate detections separate from verified numeric OHLC.
 * Accept finite numbers and non-empty numeric strings only.
 */
// Compare decimal significand/exponent without expanding large exponents.
// Number's shortest decimal serialization is the analyser's price resolution;
// accepting a different decimal would collapse distinct quotes or hide an
// alias/geometry conflict before the engines ever see it.
function decimalIdentity(text) {
  const m = /^([+-]?)(\d*)(?:\.(\d*))?(?:[eE]([+-]?\d+))?$/.exec(text);
  if (!m) return null;
  const digits = (m[2] + (m[3] ?? "")).replace(/^0+/, "");
  if (!digits) return "0";
  const significant = digits.replace(/0+$/, "");
  const exponent = Number(m[4] ?? 0) - (m[3]?.length ?? 0) + digits.length - significant.length;
  if (!Number.isSafeInteger(exponent)) return null;
  return (m[1] === "-" ? "-" : "") + significant + "e" + exponent;
}

const LOSSY_DECIMAL = Symbol("OHLC_PRICE_PRECISION");
function readNumber(value) {
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  if (typeof value === "string") {
    const decimal = value.trim();
    // Price imports are decimal, not JavaScript integer literals.
    if (!/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/.test(decimal)) return null;
    const parsed = Number(decimal);
    // A nonzero decimal that rounds all the way to zero is not a zero
    // quote; accepting it invents an open, close, or extreme.
    if (parsed === 0 && /[1-9]/.test(decimal.split(/[eE]/)[0])) return null;
    if (!Number.isFinite(parsed)) return null;
    if (decimalIdentity(decimal) !== decimalIdentity(String(parsed))) return LOSSY_DECIMAL;
    return parsed;
  }
  return null;
}
const priceFields = [["o", "open"], ["h", "high"], ["l", "low"], ["c", "close"]];
export function validateOhlcCandles(input) {
  if (!Array.isArray(input)) return { valid:false, candles:[], validCount:0, errors:["OHLC input must be an array."] };
  const candles=[], errors=[];
  for(let i=0;i<input.length;i++)if(!Object.hasOwn(input,i))return {valid:false,candles:[],validCount:0,errors:["Missing OHLC slot."]};
  let highest = -Infinity, lowest = Infinity;
  input.forEach((item,index)=>{
    const values = [];
    for (const [short, long] of priceFields) {
      const hasShort = item != null && Object.hasOwn(item, short);
      const hasLong = item != null && Object.hasOwn(item, long);
      const shortValue = hasShort ? readNumber(item[short]) : null;
      const longValue = hasLong ? readNumber(item[long]) : null;
      if (shortValue === LOSSY_DECIMAL || longValue === LOSSY_DECIMAL) {
        errors.push(`Candle ${index+1}: OHLC price ${short}/${long} exceeds supported decimal precision.`);
        return;
      }
      if (hasShort && hasLong && (shortValue === null || shortValue !== longValue)) {
        errors.push(`Candle ${index+1}: OHLC aliases ${short}/${long} disagree or contain an invalid value.`);
        return;
      }
      values.push(hasShort ? shortValue : longValue);
    }
    const [o,h,l,c] = values;
    if ([o,h,l,c].some(v=>v===null)) { errors.push(`Candle ${index+1}: OHLC values are missing or non-numeric.`); return; }
    if (h < Math.max(o,c) || l > Math.min(o,c) || h < l) { errors.push(`Candle ${index+1}: OHLC range is inconsistent.`); return; }
    if (!Number.isFinite(h - l)) {
      errors.push(`Candle ${index+1}: OHLC span cannot be represented as a finite number.`);
      return;
    }
    candles.push({o,h,l,c});
    highest = Math.max(highest, h);
    lowest = Math.min(lowest, l);
  });
  // Price differences between valid rows also feed range and momentum indicators.
  if (candles.length > 1 && !Number.isFinite(highest - lowest)) {
    errors.push("OHLC series span cannot be represented as a finite number.");
  }
  return {valid:errors.length===0&&candles.length===input.length,candles,validCount:candles.length,errors};
}
export function evaluateAnalysisReadiness({detectedCandleCount=0,ohlcInput=[]}={}) {
  const detected=Number.isInteger(detectedCandleCount)&&detectedCandleCount>=0?detectedCandleCount:0;
  const ohlc=validateOhlcCandles(ohlcInput);
  // Valid geometry alone cannot substantiate readiness when original
  // clock, pair or closed-state metadata contradicts the engine gate.
  // Keep the geometry count and ohlcValid separate from contextual readiness.
  const issue=ohlc.valid?contextFault(ohlcInput):null;
  const ready=ohlc.valid&&!issue&&ohlc.validCount>=30;
  return {detectedCandleCount:detected,validOhlcCount:ohlc.validCount,ohlcValid:ohlc.valid,signalReady:ready,decision:ready?"READY_FOR_ENGINE_CHECKS":"NO_TRADE",
    reasons:[...ohlc.errors,...(issue?[issue]:[]),...(ohlc.validCount<30?[`At least 30 valid OHLC candles are required; received ${ohlc.validCount}.`]:[])]};
}
// Runtime IDs describe numeric modules only. No archive rule is an execution receipt.
const roles=[
 ["E1","PRIMARY","Trend & Structure"],["E2","PRIMARY","Candle Action"],
 ["A1-CANDLE","A6_INPUT"],["A2-TREND","A6_INPUT"],["A3-INDICATOR","A6_INPUT"],
 ["A4-PRICE-ACTION","A6_INPUT"],["A5-LIQUIDITY","OBSERVATION"],
 ["A6-SIGNAL","AGGREGATE"],["A7-LEARNING","JOURNAL"]
];
const directional=v=>v==="BUY"||v==="SELL";
const intervals=new Map([["1M",60000],["2M",120000],["5M",300000]]);

// Untimed OHLC remains an offline simulation. Never silently discard a
// partial context while normalizing price fields.
export function contextFault(rows){
 if(!Array.isArray(rows)||!rows.length)return null;
 const first=rows[0],has=k=>rows.some(r=>r!=null&&Object.hasOwn(r,k));
 const timed=has("closedAt"),opened=has("opensAt"),declared=has("timeframe");
 const hasClockMetadata=opened||has("openTimeMs")||has("closeTimeMs")||has("observedAtMs");
 const step=declared?intervals.get(first?.timeframe):timed&&Number.isSafeInteger(rows[1]?.closedAt)&&Number.isSafeInteger(first?.closedAt)?rows[1].closedAt-first.closedAt:null;
 if(has("pair")&&(typeof first?.pair!=="string"||!first.pair.trim()||rows.some(r=>r?.pair!==first.pair)))return "PAIR_MISMATCH";
 if(declared&&(!intervals.has(first?.timeframe)||rows.some(r=>r?.timeframe!==first.timeframe)))return "TIMEFRAME_MISMATCH";
 if(has("closed")&&rows.some(r=>r?.closed!==true))return "UNCLOSED";
 if(hasClockMetadata&&!timed)return "MISSING_CLOSE";
 if(timed&&(![...intervals.values()].includes(step)||rows.some((r,i)=>
  !Number.isSafeInteger(r?.closedAt)||r.closedAt<=0||r.closedAt%step!==0||
  (i>0&&r.closedAt-rows[i-1].closedAt!==step)||(opened&&r.opensAt!==r.closedAt-step)||
  (Object.hasOwn(r,"openTimeMs")&&r.openTimeMs!==r.closedAt-step)||
  (Object.hasOwn(r,"closeTimeMs")&&r.closeTimeMs!==r.closedAt)||
  (Object.hasOwn(r,"observedAtMs")&&(!Number.isSafeInteger(r.observedAtMs)||r.observedAtMs<r.closedAt)))))return "TIME_SEQUENCE";
 return null;
}

export function inspectVotes(results,count){
 if(!Number.isSafeInteger(count)||count<30||!Array.isArray(results)||results.length!==roles.length)return "INCOMPLETE";
 const byId=new Map(Array.from(results,r=>[r?.id,r?.result]));
 if(byId.size!==roles.length)return "DUPLICATE";
 for(const [id,role] of roles){
  const v=byId.get(id);
  if(!byId.has(id))return "IDENTITY";
  if(role==="OBSERVATION"||role==="JOURNAL"){
   if(v!=="NEUTRAL")return "PASSIVE_VOTE";
  }else if(!(id==="A3-INDICATOR"&&["UNAVAILABLE","UNAVAILABLE_KELTNER_POSITION"].includes(v))&&!(id==="A2-TREND"&&v==="UNAVAILABLE_EMA_SIGN")&&
     !directional(v)&&v!==(role==="PRIMARY"?"NO TRADE":"NEUTRAL"))return "UNKNOWN_RESULT";
 }
 const independent=byId.get("A3-INDICATOR")==="UNAVAILABLE_KELTNER_POSITION";
 const unavailable=byId.get("A3-INDICATOR")==="UNAVAILABLE"||independent;
 const trendUnavailable=byId.get("A2-TREND")==="UNAVAILABLE_EMA_SIGN";
 if((unavailable||trendUnavailable)&&results.some(row=>!row||typeof row!=="object"||Array.isArray(row)||
    Object.keys(row).length!==2||!Object.hasOwn(row,"id")||!Object.hasOwn(row,"result")))return "A3_AVAILABILITY_SHAPE";
 if(count<34&&(directional(byId.get("E1"))||directional(byId.get("A3-INDICATOR"))||unavailable))return "WARMUP";
 // Explicit unavailable A3 evidence is valid only as a checked abstention.
 // The shared Stochastic/MACD evidence gate must also have stopped a primary.
 if(unavailable&&!independent&&byId.get("E1")!=="NO TRADE"&&byId.get("E2")!=="NO TRADE")return "A3_UNAVAILABLE_PRIMARY";
 // A reason-coded independent KC abstention uses the original exact
 // two-field vote shape; the generic V2 receipt remains strict.
 if(independent&&(!directional(byId.get("E1"))||!directional(byId.get("E2"))))return "A3_INDEPENDENT_PRIMARY";
 if(trendUnavailable&&byId.get("E1")!=="NO TRADE")return "A2_UNAVAILABLE_PRIMARY";
 const voters=roles.filter(([,role])=>role==="A6_INPUT").map(([id])=>byId.get(id));
 const aligned=v=>count>=34&&!unavailable&&!trendUnavailable&&voters.filter(x=>x===v).length>=3&&voters.every(x=>x===v||x==="NEUTRAL");
 if(byId.get("A6-SIGNAL")!==(aligned("BUY")?"BUY":aligned("SELL")?"SELL":"NEUTRAL"))return "A6_MISMATCH";
 return null;
}

// A copied decision is not proof of agreement. Audit the receipt without
// invoking the analysis or counting a second consensus evaluation.
export function consistentReceipt(results,count,decision){
 if(inspectVotes(results,count))return false;
 const value=id=>results.find(v=>v.id===id).result;
 const e1=value("E1");
 const unanimous=directional(e1)&&e1===value("E2")&&e1===value("A6-SIGNAL");
 return decision===(unanimous?e1:"NO TRADE");
}

export function stageTrace(count,results,fault,detail=[]){
 const called=results.length===9;
 const engines=roles.map(([id,role,name],i)=>{
  const raw=detail.find(v=>v.id===id);
  const output=results.find(v=>v.id===id);
  const state=!called?"NOT_CALLED":fault?"INVALID":(i===0||i===4||i===7)&&count<34?"WARMUP":
    i===0&&!raw?.checks||i===1&&!raw?.votes||i===3&&raw?.detail?.emaSignVerified===false||i===4&&!raw?.detail?.ready||i===7&&raw?.detail?.ready===false?"UNAVAILABLE":
    i===8&&!raw?.detail?.confirmedEntries?"EMPTY_JOURNAL":"EVALUATED";
  return {id,role,module:name??id,state,result:output?.result??null};
 });
 return {engines,called:called?9:0,fault,consensusEvaluated:called&&!fault,
  numericRules:{trend:detail[0]?.checks??null,candleVotes:detail[1]?.votes??null,
   auxiliary:detail[7]?.detail??null},
  archiveRulesEvaluated:0,archiveParityVerified:false,probability:null,learningEnabled:false,
  provenanceVerified:false,liveSignalAuthorized:false};
}


// UTF-8 byte count, including replacement of unpaired surrogates as required by
// TextEncoder. Use no encoder allocation, including on older Android WebViews.
export function utf8ByteLength(text) {
  if (typeof text !== "string") throw new TypeError("Expected a string");
  let bytes = 0;
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    if (c < 0x80) bytes++;
    else if (c < 0x800) bytes += 2;
    else if (c >= 0xd800 && c <= 0xdbff && i + 1 < text.length &&
        text.charCodeAt(i + 1) >= 0xdc00 && text.charCodeAt(i + 1) <= 0xdfff) {
      bytes += 4;
      i++;
    } else bytes += 3;
  }
  return bytes;
}

// JSON.parse ordinarily rounds numeric literals before price validation.
// Keep the exact decimal spelling only for the recognized OHLC fields in
// manual rows. All other fields retain ordinary JSON semantics. This avoids
// inventing equal price levels, without relying on modern reviver extensions.
const PRICE_KEYS=new Set(["o","h","l","c","open","high","low","close"]);
const CLOCK_KEYS=new Set(["closedAt","opensAt","openTimeMs","closeTimeMs","observedAtMs"]);
export function parseManualOhlcJson(text,{allowLegacyContainers=false}={}){
 const original=JSON.parse(text);
 const array=Array.isArray(original);
 // The browser's manual file picker historically accepts {candles:[...]}
 // and {data:[...]}. Opt in only at that entry point; other parser callers
 // must retain their original tagged-envelope and array contract.
 const container=original?.schema==="po-chart-history-v1"?"candles":
   allowLegacyContainers&&Array.isArray(original?.candles??original?.data)?
   (original.candles!=null?"candles":"data"):null;
 if(!array&&!container)return original;
 const rowPath=p=>array
  ? p.length===2&&Number.isInteger(p[0])
  : p.length===3&&p[0]===container&&Number.isInteger(p[1]);
 return preserveJsonNumericTokens(text,original,(path,literal)=>rowPath(path)&&(
  PRICE_KEYS.has(path.at(-1))||CLOCK_KEYS.has(path.at(-1))&&lossyIntegerToken(literal)));
}

// C2 screenshot evidence has its own durable clock fields. Preserve a
// lossy token as text so the existing safe-integer gate rejects it. Only
// known clocks in actual records are affected, not archival extensions.
export function parseC2ClockJson(text){
 // Individual C2 import/export must use the same unambiguous member-name
 // contract as combined continuity backup. Never normalize conflicting JSON.
 const original=parseChartRegionJson(text),array=Array.isArray(original);
 if(!array&&!Array.isArray(original?.records))return original;
 const offset=array?0:1, clocks=new Set(["predictedAt","registeredAt","startsAt","endsAt"]);
 return preserveJsonNumericTokens(text,original,(path,literal)=>{
  if((!array&&path[0]!=="records")||!Number.isInteger(path[offset]))return false;
  const clock=path.length===offset+2&&clocks.has(path[offset+1])||
    path.length===offset+3&&path[offset+1]==="outcome"&&path[offset+2]==="confirmedAt";
  return clock&&lossyIntegerToken(literal);
 });
}
function lossyIntegerToken(literal){
 const value=Number(literal);
 return Number.isSafeInteger(value)&&decimalIdentity(literal)!==decimalIdentity(String(value));
}
function preserveJsonNumericTokens(text,original,shouldPreserve){
 let at=0;const positions=[];
 const space=()=>{while(/[ \t\r\n]/.test(text[at]??""))at++;};
 const string=()=>{
  const start=at++;
  while(at<text.length){
   if(text[at]==="\\"){at+=2;continue;}
   if(text[at++]==='"')return text.slice(start,at);
  }
  throw new SyntaxError("Unclosed JSON string");
 };
 // Input was already syntax-checked by JSON.parse. Scan its structure, not
 // a regex over arbitrary text (which could mistake quoted metadata for keys).
 function visit(path){
  if(path.length>256)throw new RangeError("OHLC JSON nesting exceeds limit");
  space();const ch=text[at];
  if(ch==='"'){string();return;}
  if(ch==="{"){
   at++;space();
   while(text[at]!=="}"){
    const key=JSON.parse(string());space();at++;visit([...path,key]);space();
    if(text[at]!==",")break;
    at++;space();
   }
   at++;return;
  }
  if(ch==="["){
   at++;space();let i=0;
   while(text[at]!=="]"){
    visit([...path,i++]);space();
    if(text[at]!==",")break;
    at++;space();
   }
   at++;return;
  }
  const start=at;
  while(at<text.length&&!/[ \t\r\n,}\]]/.test(text[at]))at++;
  if((ch==="-"||/[0-9]/.test(ch??""))&&shouldPreserve(path,text.slice(start,at)))positions.push([start,at]);
 }
 visit([]);
 if(!positions.length)return original;
 const chunks=[];let last=0;
 for(const [start,end]of positions){
  chunks.push(text.slice(last,start),JSON.stringify(text.slice(start,end)));last=end;
 }
 chunks.push(text.slice(last));
 return JSON.parse(chunks.join(""));
}

// A tagged/history or legacy JSON envelope must not silently lose chart
// context when converted into the manual numeric input array. Keep this
// separate from date-history normalization (which may sort/deduplicate):
// the manual gate validates the original chronology without rewriting it.
export function manualOhlcRows(payload){
 if(Array.isArray(payload))return payload;
 if(!payload||typeof payload!=="object")throw new TypeError("OHLC мөрийг массив хэлбэрээр оруулна уу.");
 const rows=payload.candles??payload.data;
 if(!Array.isArray(rows))throw new TypeError("Файлд candles массив олдсонгүй.");
 const tagged=payload.schema==="po-chart-history-v1";
 const pair=Object.hasOwn(payload,"pair"),timeframe=Object.hasOwn(payload,"timeframe");
 if(tagged&&(!pair||!timeframe||!Array.isArray(payload.candles))||
    pair&&(typeof payload.pair!=="string"||!payload.pair.trim())||
    timeframe&&!["1M","2M","5M"].includes(payload.timeframe))
  throw new TypeError("OHLC түүхийн хос эсвэл timeframe тодорхойгүй.");
 if(!pair&&!timeframe)return rows;
 return rows.map(row=>{
  if(!row||typeof row!=="object"||Array.isArray(row)||
     tagged&&!Object.hasOwn(row,"closedAt")||
     pair&&Object.hasOwn(row,"pair")&&row.pair!==payload.pair||
     timeframe&&Object.hasOwn(row,"timeframe")&&row.timeframe!==payload.timeframe)
   throw new TypeError("OHLC түүхийн мөр ба багцын хос, timeframe эсвэл хаалтын цаг зөрчилтэй.");
  return {...row,...(pair?{pair:payload.pair}:{}),...(timeframe?{timeframe:payload.timeframe}:{})};
 });
}
