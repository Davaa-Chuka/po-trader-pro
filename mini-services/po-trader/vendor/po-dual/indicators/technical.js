// Repeated closes are a fixed point, including decimal values whose
// accumulated sum drifts. Keep nonfinite arithmetic visible to the gate.
function seedMean(window){
 const mean=window.reduce((a,b)=>a+b,0)/window.length;
 return Number.isFinite(mean)&&Number.isFinite(window[0])&&window.every(x=>x===window[0])
   ?window[0]:mean;
}
function emaStep(value,last,k){
 return value===last?last:value*k+last*(1-k);
}

export function ema(values, period) {
  if (!Array.isArray(values) || !Number.isInteger(period) || period < 1 || values.length < period) return null;
  const k=2/(period+1); let value=seedMean(values.slice(0,period));
  for(let i=period;i<values.length;i++) value=emaStep(values[i],value,k);
  return value;
}
// E1 and A2 share the 9/21 EMA comparison. Treat mathematically
// equal decimal input histories as ties rather than floating-point trends.
export function trendEmaPair(values) {
 const e9=ema(values,9),e21=ema(values,21);
 if(!Number.isFinite(e9)||!Number.isFinite(e21)||!values.every(Number.isFinite))
  return {e9,e21};
 if(e9===e21&&values.every(v=>v===values[0]))return {e9,e21};
 const t=scaledDecimalPrices(values);
 // Directed integer intervals enclose each exact decimal EMA without
 // growing a denominator on every ordinary row. If neither side is
 // proved, use the existing exact common-denominator recurrence.
 let sign=emaPairSignInterval(t);
 if(sign===null){
  const difference=emaPairDifference(t,null);
  sign=difference>0n?1:difference<0n?-1:0;
 }
 if(sign===0)return {e9,e21:e9};
 // Do not flip an old vote or promote an old abstention. Retain the
 // computed values for diagnosis, but reject a proven opposite ordering.
 return {e9,e21,...(Math.sign(e9-e21)!==sign?{signVerified:false}:{})};
}
function emaPairSignInterval(t){
 const scale=1n<<64n;
 const floor=(n,d)=>n/d-(n%d<0n?1n:0n);
 const ceil=(n,d)=>-floor(-n,d);
 const input=t.map(x=>x*scale);
 function interval(p){
  const denom=BigInt(p),sum=input.slice(0,p).reduce((a,b)=>a+b,0n);
  let lo=floor(sum,denom),hi=ceil(sum,denom);
  const weight=denom-1n,d=denom+1n;
  for(let i=p;i<t.length;i++){
   const next=2n*input[i];
   lo=floor(weight*lo+next,d);hi=ceil(weight*hi+next,d);
  }
  return [lo,hi];
 }
 const fast=interval(9),slow=interval(21),lo=fast[0]-slow[1],hi=fast[1]-slow[0];
 return lo>0n?1:hi<0n?-1:lo===0n&&hi===0n?0:null;
}
function emaPairDifference(t,mod) {
 const r=x=>mod===null?x:x%mod;
 let f=t.slice(0,9).reduce((a,b)=>a+b,0n),fd=9n;
 for(let i=9;i<21;i++){f=r(4n*f+t[i]*fd);fd=r(5n*fd);}
 let s=r(t.slice(0,21).reduce((a,b)=>a+b,0n)*fd);
 f=r(f*21n);let den=r(fd*21n);
 for(let i=21;i<t.length;i++){
  f=r(11n*(4n*f+t[i]*den));
  s=r(5n*(10n*s+t[i]*den));
  den=r(55n*den);
 }
 return r(f-s);
}
export function rsi(values, period=14) {
 return rsiEvidence(values,period).value;
}
export function rsiEvidence(values, period=14, diagnoseBlockedGuard=false, verifyCategory=false) {
  if(!Array.isArray(values)||!Number.isInteger(period)||period<1||values.length<=period)
   return {value:null,below:()=>false,above:()=>false,...(diagnoseBlockedGuard?{withheldBelow:()=>false,withheldAbove:()=>false}:{})};
  let gain=0,loss=0;
  for(let i=1;i<=period;i++){const d=values[i]-values[i-1];if(d>0)gain+=d;else loss-=d;}
  let avgGain=gain/period,avgLoss=loss/period;
  for(let i=period+1;i<values.length;i++){const d=values[i]-values[i-1];avgGain=(avgGain*(period-1)+Math.max(0,d))/period;avgLoss=(avgLoss*(period-1)+Math.max(0,-d))/period;}
  let value=avgLoss===0?(avgGain===0?50:100):100-100/(1+avgGain/avgLoss);
  let numerator=null,denominator=null;
  // Reuse exact decimal Wilder weights for strict runtime guards. A
  // nonzero decimal move may cross a threshold while the rounded RSI
  // remains on the old side. Only reject a falsely permissive comparison;
  // do not promote a previously blocked direction.
  if(period===14&&Number.isFinite(value)&&values.every(Number.isFinite)){
    const ticks=scaledDecimalPrices(values);
    let g=0n,l=0n,power=1n;
    let end=ticks.length-1;
    // A flat tail multiplies gain and loss by the same factor.
    while(end>period&&ticks[end]===ticks[end-1])end--;
    for(let i=1;i<=end;i++){
      const d=ticks[i]-ticks[i-1];
      if(i>period){power*=14n;g*=13n;l*=13n;}
      if(d>0n)g+=power*d;else l-=power*d;
    }
    if(g+l>0n){
      numerator=100n*g;denominator=g+l;
      // Keep the existing public RSI exact-equality behavior unchanged.
      if(avgLoss!==0)
       for(const threshold of [25,30,70,75])
        if(numerator===BigInt(threshold)*denominator)value=threshold;
    }
  }
  // A tiny Wilder average can round to zero or get stuck at one binary
  // tick although the exact weighted gain/loss ratio remains defined.
  // This also occurs after a long flat tail. Restore the numerical RSI
  // display from the existing exact decimal weights, without promoting
  // any directional guard previously blocked by rounded evidence.
  const guardValue=value;
  if(numerator!==null&&avgGain>=0&&avgLoss>=0&&
     avgGain<2.2250738585072014e-308&&avgLoss<2.2250738585072014e-308){
    // Convert a bounded rational in [0,100] without converting unbounded
    // Wilder integer weights directly to Number (which can overflow).
    const scale=10n**18n;
    value=Number((numerator*scale+denominator/2n)/denominator)/1e18;
    for(const threshold of [25,30,70,75])
      if(numerator===BigInt(threshold)*denominator)value=threshold;
  }
  const compare=(threshold,less)=>{
   if(!(less?guardValue<threshold:guardValue>threshold))return false;
   if(numerator===null||![25,30,70,75].includes(threshold))return true;
   const rhs=BigInt(threshold)*denominator;
   return less?numerator<rhs:numerator>rhs;
  };
  // An exact decimal inequality can be true while the displayed
  // floating result blocks it. This is diagnostic-only evidence: the
  // conservative runtime guard above stays unchanged, because input
  // precision/provenance is not independently established.
  const withheld=(threshold,less)=>{
   if(numerator===null||![25,30,70,75].includes(threshold)||
      (less?guardValue<threshold:guardValue>threshold))return false;
   const rhs=BigInt(threshold)*denominator;
   return less?numerator<rhs:numerator>rhs;
  };
  // The experimental C2/C3 cohort uses independent strict 40/60
  // categories. Do not infer a cohort from a rounded boundary, including
  // a true exact equality that displays on the wrong side.
  const categoryConflict=verifyCategory&&(
    period!==14||!Number.isFinite(value)||!values.every(Number.isFinite)||
    (numerator!==null&&((guardValue<40?"LOW":guardValue>60?"HIGH":"MID")!==
      (numerator<40n*denominator?"LOW":numerator>60n*denominator?"HIGH":"MID")||
      (value<40?"LOW":value>60?"HIGH":"MID")!==
      (numerator<40n*denominator?"LOW":numerator>60n*denominator?"HIGH":"MID")))
  );
  return {value,...(value!==guardValue?{guardValue}:{}),below:threshold=>compare(threshold,true),above:threshold=>compare(threshold,false),
   ...(categoryConflict?{categoryConflict:true}:{}),
   ...(diagnoseBlockedGuard?{withheldBelow:threshold=>withheld(threshold,true),withheldAbove:threshold=>withheld(threshold,false)}:{})};
}
export function candleAnatomy(c){
 if (!c || ![c.o,c.h,c.l,c.c].every(Number.isFinite) ||
     c.h < Math.max(c.o,c.c) || c.l > Math.min(c.o,c.c) || !Number.isFinite(c.h-c.l)) {
  return {bodyRatio:null,upperRatio:null,lowerRatio:null,direction:"UNRESOLVED"};
 }
 const range = c.h-c.l;
 if(!(range>0))return {bodyRatio:0,upperRatio:0,lowerRatio:0,direction:"DOJI"};
 const body=Math.abs(c.c-c.o),upper=c.h-Math.max(c.o,c.c),lower=Math.min(c.o,c.c)-c.l;
 // The directional classifiers use decimal-integer geometry at inclusive
 // percentage boundaries. Keep the displayed anatomy consistent with
 // that evidence when a ratio is an exact whole percentage, rather than
 // reporting (for example) a 30% body above 30% or a 60% wick below 60%.
 // Do not round genuine nearby fractions to a threshold.
 const [bodyLow,bodyHigh,high,low]=scaledDecimalPrices([Math.min(c.o,c.c),Math.max(c.o,c.c),c.h,c.l]);
 const span=high-low;
 const fraction=(n,legacy)=>n*100n%span===0n?Number(n*100n/span)/100:legacy;
 return {bodyRatio:fraction(bodyHigh-bodyLow,body/range),upperRatio:fraction(high-bodyHigh,upper/range),
  lowerRatio:fraction(bodyLow-low,lower/range),direction:c.c>c.o?"BULLISH":c.c<c.o?"BEARISH":"DOJI"};
}
// Compare decimal prices as integers at a common scale so inclusive
// pattern thresholds are independent of binary floating-point subtraction.
export function scaledDecimalPrices(prices) {
 const parts = prices.map(price => {
  const [mantissa, scientificExponent = "0"] = String(price).split("e");
  const [whole, fraction = ""] = mantissa.split(".");
  return { coefficient: BigInt(whole + fraction), exponent: Number(scientificExponent) - fraction.length };
 });
 const scaleExponent = Math.min(...parts.map(part => part.exponent));
 return parts.map(part => part.coefficient * 10n ** BigInt(part.exponent - scaleExponent));
}

export function candleBodyAtLeastPercent(candle, percent) {
 if (!Number.isInteger(percent) || percent < 0 || percent > 100 ||
     candleAnatomy(candle).direction === "UNRESOLVED" || candle.h === candle.l) return false;
 const [bodyLow,bodyHigh,high,low] = scaledDecimalPrices([
  Math.min(candle.o,candle.c),Math.max(candle.o,candle.c),candle.h,candle.l
 ]);
 return (bodyHigh-bodyLow)*100n >= BigInt(percent)*(high-low);
}

export function candlePattern(cs){
 if(!Array.isArray(cs)||cs.length<2)return "Insufficient history";
 const a=cs.at(-2),b=cs.at(-1),A=candleAnatomy(a),B=candleAnatomy(b);
 if(A.direction==="UNRESOLVED"||B.direction==="UNRESOLVED")return "Invalid candle geometry";
 const alo=Math.min(a.o,a.c),ahi=Math.max(a.o,a.c),blo=Math.min(b.o,b.c),bhi=Math.max(b.o,b.c);
 if(A.direction==="BEARISH"&&B.direction==="BULLISH"&&blo<=alo&&bhi>=ahi)return "Bullish Engulfing";
 if(A.direction==="BULLISH"&&B.direction==="BEARISH"&&blo<=alo&&bhi>=ahi)return "Bearish Engulfing";
 const [bodyLow,bodyHigh,high,low] = scaledDecimalPrices([blo,bhi,b.h,b.l]);
 const range=high-low,body=(bodyHigh-bodyLow)*100n,upper=(high-bodyHigh)*100n,lower=(bodyLow-low)*100n;
 // Preserve V5.3 precedence: a very small body is Doji before wick-based labels.
 if(body<=10n*range)return "Doji";
 if(lower>=60n*range&&body<=30n*range&&upper<=15n*range)return "Hammer";
 if(upper>=60n*range&&body<=30n*range&&lower<=15n*range)return "Shooting Star";
 // Two-candle range patterns retained from the V5.3 classifier.
 if(b.h<a.h&&b.l>a.l)return "Inside Bar";
 if(b.h>a.h&&b.l<a.l)return "Outside Bar";
 return "No strong pattern";
}
export function describeCandleStructure(candles) {
 if (!Array.isArray(candles) || !candles.length) return null;
 const last = candles.at(-1), anatomy = candleAnatomy(last);
 if (anatomy.direction === "UNRESOLVED") return null;
 const previous = candles.at(-2);
 const recent = candles.slice(-5).filter(candle => candleAnatomy(candle).direction !== "UNRESOLVED");
 const range = last.h - last.l, previousKnown = candleAnatomy(previous).direction !== "UNRESOLVED";
 const chartWindow = candles.slice(-20);
 const chartGeometryKnown = chartWindow.every(candle => candleAnatomy(candle).direction !== "UNRESOLVED");
 const high = chartGeometryKnown ? Math.max(...chartWindow.map(candle => candle.h)) : NaN;
 const low = chartGeometryKnown ? Math.min(...chartWindow.map(candle => candle.l)) : NaN;
 return {
  ohlc: { o:last.o, h:last.h, l:last.l, c:last.c },
  anatomy,
  size: { range, body:Math.abs(last.c-last.o), upperWick:last.h-Math.max(last.o,last.c), lowerWick:Math.min(last.o,last.c)-last.l },
  pattern: candlePattern(candles),
  previous: previousKnown ? { closeChange:last.c-previous.c, rangeChange:range-(previous.h-previous.l) } : null,
  recent: { count:recent.length, up:recent.filter(c=>c.c>c.o).length, down:recent.filter(c=>c.c<c.o).length },
  chartPosition: Number.isFinite(high-low) && high>low
   ? { lookback:chartWindow.length, low, high, closePosition:(last.c-low)/(high-low) } : null
 };
}
function swingPoints(candles, strict) {
 const highs=[], lows=[];
 for(let i=2;i<candles.length-2;i++){
  const neighborhood=candles.slice(i-2,i+3);
  const {h,l}=candles[i];
  if(neighborhood.every((c,j)=>j===2||(strict?h>c.h:h>=c.h)))highs.push(h);
  if(neighborhood.every((c,j)=>j===2||(strict?l<c.l:l<=c.l)))lows.push(l);
 }
 return {highs,lows};
}

// Confirm one local extreme per completed equal-level run. Counting an
// interior cell of a plateau as a pivot can use "right-hand confirmation"
// from another cell of the same plateau, before the run has actually ended.
// Two strictly exterior closed bars on each side distinguish a complete
// flat-top/bottom from a shoulder or an unconfirmed right-edge plateau.
function completedSwingPoints(cs){
 const points={highs:[],lows:[]};
 for(const [key,out,compare] of [["h",points.highs,(a,b)=>a>b],["l",points.lows,(a,b)=>a<b]]){
  for(let first=0;first<cs.length;){
   const price=cs[first][key];
   let last=first;
   while(last+1<cs.length&&cs[last+1][key]===price)last++;
   if(first>=2&&last+2<cs.length&&[first-2,first-1,last+1,last+2].every(i=>compare(price,cs[i][key])))
    out.push(price);
   first=last+1;
  }
 }
 return points;
}

export function findSwingStructure(cs){
 if(!Array.isArray(cs)||cs.length<5)return {trend:"SIDEWAYS",sequence:"Insufficient swings"};
 const current=swingDirection(swingPoints(cs,false));
 // Do not promote a previously neutral classification or alter the voting
 // threshold. Preserve valid completed plateaus while excluding a trend
 // that exists only because an unfinished plateau/shoulder was counted.
 if(current.trend!=="SIDEWAYS"&&swingDirection(completedSwingPoints(cs)).trend!==current.trend)
  return {trend:"SIDEWAYS",sequence:"Insufficient completed swing confirmation"};
 return current;
}
function swingDirection({highs,lows}){
 const h=highs.slice(-2),l=lows.slice(-2);
 if(h.length<2||l.length<2)return {trend:"SIDEWAYS",sequence:"Insufficient confirmed swings"};
 if(h[1]>h[0]&&l[1]>l[0])return {trend:"UPTREND",sequence:"HH + HL"};
 if(h[1]<h[0]&&l[1]<l[0])return {trend:"DOWNTREND",sequence:"LH + LL"};
 return {trend:"SIDEWAYS",sequence:"Mixed swings"};
}
// Legacy V5.3 structureFromOHLC uses strict two-left/two-right pivots.
export function legacySwingBreaks(candles) {
 if (!Array.isArray(candles) || candles.length < 5) return null;
 const points = swingPoints(candles, true);
 const { trend } = swingDirection(points);
 const lastClose = candles.at(-1).c;
 // The most recent strict high and low can be chronologically distant
 // and inverted in price. A close between those levels satisfies both
 // break predicates, so the former bullish-first ternary invented a
 // directional receipt even under price reflection. Preserve the strict
 // pivots/trend and explicitly withhold only an ambiguous break label.
 const bullishBreak = lastClose > points.highs.at(-1);
 const bearishBreak = lastClose < points.lows.at(-1);
 const breakConflict = bullishBreak && bearishBreak;
 const breakOfStructure = bullishBreak===bearishBreak ? null :
   bullishBreak ? "BULLISH" : "BEARISH";
 const possibleChangeOfCharacter =
   (breakOfStructure === "BULLISH" && trend === "DOWNTREND") ||
   (breakOfStructure === "BEARISH" && trend === "UPTREND");
 return { trend, breakOfStructure, possibleChangeOfCharacter,
   priorHigh: points.highs.at(-1) ?? null, priorLow: points.lows.at(-1) ?? null,
   ...(breakConflict?{breakConflict:true}:{}) };
}
export function trueRanges(candles){
 if(!Array.isArray(candles)||candles.length===0)return [];
 return candles.map((c,i)=>i===0?c.h-c.l:Math.max(c.h-c.l,Math.abs(c.h-candles[i-1].c),Math.abs(c.l-candles[i-1].c)));
}
export function atr(candles,period=14){
 const tr=trueRanges(candles);if(!Number.isInteger(period)||period<1||tr.length<period)return null;
 // A subnormal value stored at every Wilder step can lock the ATR to
 // one binary tick forever, even when subsequent true ranges are twice
 // as large. For entirely finite subnormal TRs, accumulate the exact
 // rational recurrence in binary ticks and round only the final value.
 // Preserve the existing normal, zero and overflow arithmetic paths.
 if(tr.every(v=>v>=0&&v<2.2250738585072014e-308)&&tr.some(v=>v>0)){
  const ticks=tr.map(v=>BigInt(v/Number.MIN_VALUE)),p=BigInt(period);
  let numerator=ticks.slice(0,period).reduce((a,b)=>a+b,0n),denominator=p;
  for(let i=period;i<ticks.length;i++){
   numerator=(p-1n)*numerator+ticks[i]*denominator;
   denominator*=p;
  }
  const quotient=numerator/denominator,twiceRemainder=2n*(numerator%denominator);
  const roundUp=twiceRemainder>denominator||twiceRemainder===denominator&&quotient%2n===1n;
  return Number(quotient+(roundUp?1n:0n))*Number.MIN_VALUE;
 }
 let value=tr.slice(0,period).reduce((a,b)=>a+b,0)/period;
 for(let i=period;i<tr.length;i++)value=(value*(period-1)+tr[i])/period;
 return value;
}
export function runtimeBollingerBands(values){
 return bollingerBands(values,20,2,true);
}
export function bollingerBands(values,period=20,multiplier=2,verifyPosition=false){
 if(!Array.isArray(values)||!Number.isInteger(period)||period<1||values.length<period||!Number.isFinite(multiplier)||multiplier<0)return null;
 const w=values.slice(-period);
 let middle=seedMean(w),positionConflict=false;
 // A strict close-vs-SMA vote must not be created by summation error.
 // Match the candle threshold decimal convention, without a tolerance.
 if(Number.isFinite(middle)&&(verifyPosition||middle!==w.at(-1))&&w.every(Number.isFinite)){
  const ticks=scaledDecimalPrices(w);
  const difference=ticks.at(-1)*BigInt(period)-ticks.reduce((a,b)=>a+b,0n);
  if(difference===0n)middle=w.at(-1);
  else if(verifyPosition){
   // A genuine but tiny nonzero decimal difference can be rounded to
   // the opposite side of the SMA. Reject only that false comparison;
   // a rounded equality can also omit a genuine opposing vote.
   // Never activate that missing vote or alter the displayed bands.
   const sign=difference>0n?1:-1;
   positionConflict=Math.sign(w.at(-1)-middle)!==sign;
  }
 }
 const variance=w.reduce((a,b)=>a+(b-middle)**2,0)/period;
 // A finite nonzero decimal spread can have an unrepresentable squared
 // magnitude even when its standard deviation and both bands fit. Retain
 // the historical arithmetic for ordinary normal variances, and the
 // existing fail-closed behavior for nonfinite variance. Scale only the
 // subnormal/zero case so squaring a price delta no longer destroys it.
 let sd=Math.sqrt(variance);
 if(Number.isFinite(variance)&&variance<2.2250738585072014e-308){
  const deltas=w.map(x=>x-middle),scale=deltas.reduce((max,delta)=>Math.max(max,Math.abs(delta)),0);
  if(scale>0&&Number.isFinite(scale))
   sd=scale*Math.sqrt(deltas.reduce((sum,delta)=>sum+(delta/scale)**2,0)/period);
 }
 const upper=middle+multiplier*sd,lower=middle-multiplier*sd,last=values.at(-1);
 return {upper,middle,lower,bandwidth:middle===0?null:(upper-lower)/Math.abs(middle),percentB:upper===lower?0.5:(last-lower)/(upper-lower),...(positionConflict?{positionSignVerified:false}:{})};
}
export function runtimeKeltnerChannels(candles){
 return keltnerChannels(candles,20,2,10,true);
}
export function keltnerChannels(candles,period=20,multiplier=2,atrPeriod=10,verifyPosition=false){
 if(!Array.isArray(candles)||candles.length<period||!Number.isFinite(multiplier)||multiplier<0)return null;
 const values=candles.map(x=>x.c);
 let middle=ema(values,period),positionConflict=false;
 const range=atr(candles,atrPeriod);
 if(middle===null||range===null)return null;
 // KC's center line also feeds a strict directional comparison.
 // Resolve a proven decimal equality without rounding a real difference.
 if(period===20&&Number.isFinite(middle)&&(verifyPosition||middle!==values.at(-1))&&values.every(Number.isFinite)){
  const t=scaledDecimalPrices(values);
  if(verifyPosition){
   // Directed bounds on the EMA minus final close prove ordinary signs
   // without unbounded denominator growth. Exact fallback handles overlap.
   let sign=keltnerCenterSignInterval(t);
   if(sign===null){
    const exact=keltnerCenterDifference(t,null);
    sign=exact>0n?1:exact<0n?-1:0;
   }
   if(sign===0)middle=values.at(-1);
   else positionConflict=Math.sign(middle-values.at(-1))!==sign;
  } else if(keltnerCenterDifference(t,1000000007n)===0n&&keltnerCenterDifference(t,null)===0n)
   middle=values.at(-1);
 }
 return {upper:middle+multiplier*range,middle,lower:middle-multiplier*range,atr:range,...(positionConflict?{positionSignVerified:false}:{})};
}
function keltnerCenterSignInterval(t){
 const scale=1n<<64n,last=t.at(-1);
 const floor=(n,d)=>n/d-(n%d<0n?1n:0n);
 const ceil=(n,d)=>-floor(-n,d);
 const sum=t.slice(0,20).reduce((a,b)=>a+b-last,0n)*scale;
 let lo=floor(sum,20n),hi=ceil(sum,20n);
 for(let i=20;i<t.length;i++){
  const next=2n*(t[i]-last)*scale;
  lo=floor(19n*lo+next,21n);hi=ceil(19n*hi+next,21n);
 }
 return lo>0n?1:hi<0n?-1:lo===0n&&hi===0n?0:null;
}
function keltnerCenterDifference(t,mod) {
 const r=x=>mod===null?x:x%mod;
 const last=t.at(-1);
 // Center the recurrence on the final close; a zero numerator is a tie.
 let f=r(t.slice(0,20).reduce((a,b)=>a+b-last,0n)),den=20n;
 for(let i=20;i<t.length;i++){
  f=r(19n*f+2n*(t[i]-last)*den);
  den=r(21n*den);
 }
 return f;
}
// Display Stochastic historically uses 50 for a zero-price range. A
// required raw 0/0 window cannot substantiate an oscillator decision,
// even when smoothing the display values produces an unequal K and D.
// Earlier windows outside the final K/D dependency do not matter.
export function stochasticEvidenceReady(candles,kPeriod=14,dPeriod=3,smooth=3){
 if(!Array.isArray(candles)||![kPeriod,dPeriod,smooth].every(Number.isInteger)||kPeriod<1||dPeriod<1||smooth<1||
    candles.length<kPeriod+smooth+dPeriod-2)return false;
 for(let i=candles.length-(smooth+dPeriod-1);i<candles.length;i++){
  const w=candles.slice(i-kPeriod+1,i+1);
  const hi=Math.max(...w.map(x=>x?.h)),lo=Math.min(...w.map(x=>x?.l)),close=candles[i]?.c;
  if(![hi,lo,close].every(Number.isFinite)||hi<=lo||!Number.isFinite(hi-lo)||close<lo||close>hi)return false;
 }
 return true;
}
export function runtimeStochastic(candles){
 return stochastic(candles,14,3,3,true);
}
export function stochastic(candles,kPeriod=14,dPeriod=3,smooth=3,verifyDirection=false,verifyOrdering=false){
 if(!Array.isArray(candles)||![kPeriod,dPeriod,smooth].every(Number.isInteger)||kPeriod<1||dPeriod<1||smooth<1||candles.length<kPeriod+smooth+dPeriod-2)return null;
 // The final D is the mean of the last dPeriod smoothed K values.
 // Earlier raw windows have no effect on either output.
 const rawCount=smooth+dPeriod-1;
 const raw=[],prices=[];
 const standard=kPeriod===14&&smooth===3&&dPeriod===3;
 for(let i=candles.length-rawCount;i<candles.length;i++){
  const w=candles.slice(i-kPeriod+1,i+1),hi=Math.max(...w.map(x=>x.h)),lo=Math.min(...w.map(x=>x.l));
  if(standard)prices.push(lo,hi,candles[i].c);
  raw.push(hi===lo?50:100*(candles[i].c-lo)/(hi-lo));
 }
 const smoothed=[];
 for(let i=0;i<dPeriod;i++){
  smoothed.push(raw.slice(i,i+smooth).reduce((sum,value)=>sum+value,0)/smooth);
 }
 let k=smoothed.at(-1),d=smoothed.reduce((sum,value)=>sum+value,0)/dPeriod,voteConflict=false,orderingConflict=false;
 // Only restore proven equalities for the runtime 14/3/3 oscillator.
 // Put the five raw percentages on a common denominator, including
 // the neutral 50 for zero ranges. Do not round nearby crossovers.
 if(standard&&prices.every(Number.isFinite)&&raw.every(Number.isFinite)){
  const ticks=scaledDecimalPrices(prices);
  const spans=raw.map((_,i)=>ticks[3*i+1]-ticks[3*i]);
  const den=spans.reduce((p,x)=>p*(x||1n),1n);
  const [a,b,c,e,f]=spans.map((x,i)=>x===0n?50n*den:
   100n*(ticks[3*i+2]-ticks[3*i])*(den/x));
  const total=c+e+f;
  if(total===3n*20n*den)k=20;
  if(total===3n*80n*den)k=80;
  // 3*total - (a+2b+3c+2e+f) = e+2f-a-2b.
  const delta=e+2n*f-a-2n*b;
  if(delta===0n)d=k;
  // The experimental multi-horizon category consumes K-D ordering even
  // outside the directional 20/80 guard. A real crossover hidden in a
  // rounded tie there is not a valid tie-category observation. This
  // additional check is opt-in; leave existing engine votes and public
  // oscillator diagnostics exactly unchanged.
  if(verifyOrdering)orderingConflict=!spans.every(x=>x>0n)||
   Math.sign(k-d)!==(delta>0n?1:delta<0n?-1:0);
  // Runtime votes must be supported by the distinct exact rational
  // K/D ordering and strict 20/80 guard, not just corrected exact ties.
  // Preserve the historical display and do not promote a rounded
  // abstention. Zero-range windows retain their separate evidence gate.
  if(verifyDirection&&spans.every(x=>x>0n)){
   const roundedBuy=k>d&&k<80,roundedSell=k<d&&k>20;
   const exactBuy=delta>0n&&total<240n*den,exactSell=delta<0n&&total>60n*den;
   // A rounded neutral is not necessarily a resolved abstention. If a
   // genuine opposite vote disappeared into a floating tie/guard, E2
   // can falsely admit its other three votes and A3 can falsely align
   // MACD/channel. Treat every distinct vote mismatch as unavailable;
   // never cast the newly revealed direction or flip an old one.
   voteConflict=roundedBuy!==exactBuy||roundedSell!==exactSell;
  }
 }
 return {k,d,...(voteConflict?{voteConflict:true}:{}),...(verifyOrdering&&(orderingConflict||!standard||!prices.every(Number.isFinite)||!raw.every(Number.isFinite))?{orderingConflict:true}:{})};
}
// Exact equality for the standard runtime MACD. Use common integer
// denominators; no rounding of genuine near-zero momentum.
function exactStandardMacdSign(values) {
 const t=scaledDecimalPrices(values);
 const firstDelta=t[1]-t[0];
 if(t.every((v,i)=>i===0||v-t[i-1]===firstDelta))return 0;
 // Directed integer intervals enclose the exact rational EMA at each
 // step. Most signs are proved without growing a denominator for every
 // row; only the unresolved very-near-zero case needs the exact recurrence.
 const interval=macdSignInterval(t);
 if(interval!==null)return interval;
 const difference=macdIntegerDifference(t,null);
 return difference>0n?1:difference<0n?-1:0;
}
function macdSignInterval(t){
 const scale=1n<<64n;
 const floor=(n,d)=>n/d-(n%d<0n?1n:0n);
 const ceil=(n,d)=>-floor(-n,d);
 const mean=(a,b,d)=>[floor(a,d),ceil(b,d)];
 const input=t.map(x=>x*scale);
 const seed=p=>{const sum=input.slice(0,p).reduce((a,b)=>a+b,0n);return mean(sum,sum,BigInt(p));};
 const step=(range,x,n,d)=>mean(n*range[0]+2n*x[0],n*range[1]+2n*x[1],d);
 let fast=seed(12),slow=seed(26),sig,sum=[0n,0n],line;
 for(let i=12;i<t.length;i++){
  fast=step(fast,[input[i],input[i]],11n,13n);
  if(i<25)continue;
  if(i>=26)slow=step(slow,[input[i],input[i]],25n,27n);
  line=[fast[0]-slow[1],fast[1]-slow[0]];
  if(i<34){
   sum=[sum[0]+line[0],sum[1]+line[1]];
   if(i===33)sig=mean(sum[0],sum[1],9n);
  }else{
   // Signal alpha=1/5, not 2/5.
   sig=mean(4n*sig[0]+line[0],4n*sig[1]+line[1],5n);
  }
 }
 const lo=line[0]-sig[1],hi=line[1]-sig[0];
 return lo>0n?1:hi<0n?-1:lo===0n&&hi===0n?0:null;
}
function macdIntegerDifference(t,mod) {
 const r=x=>mod===null?x:x%mod;
 let f=t.slice(0,12).reduce((a,b)=>a+b,0n), fd=12n;
 for(let i=12;i<26;i++){f=r(11n*f+2n*t[i]*fd);fd=r(fd*13n);}
 let slow=t.slice(0,26).reduce((a,b)=>a+b,0n)*fd;
 slow=r(slow);f=r(f*26n); let den=r(fd*26n);
 let line=f-slow, sum=line, sig=0n, scale=9n;
 for(let i=26;i<t.length;i++){
  f=r((11n*f+2n*t[i]*den)*27n);
  slow=r((25n*slow+2n*t[i]*den)*13n);
  den=r(den*351n);line=r(f-slow);
  if(i<34){sum=r(351n*sum+line);if(i===33)sig=sum;}
  else {sig=r(4n*351n*sig+line*scale);scale=r(scale*5n);}
 }
 return r(line*scale-sig);
}
export function runtimeMacd(values){return macd(values,12,26,9,true);}
export function macd(values,fast=12,slow=26,signal=9,verifyRoundedZero=false){
 if(!Array.isArray(values)||fast<1||slow<=fast||signal<1||values.length<slow+signal-1)return null;
 const series=(arr,p)=>{const out=[];let v=seedMean(arr.slice(0,p));out.push(v);const k=2/(p+1);for(let i=p;i<arr.length;i++){v=emaStep(arr[i],v,k);out.push(v);}return out;};
 const fastSeries=series(values,fast),slowSeries=series(values,slow),offset=slow-fast;
 const line=slowSeries.map((v,i)=>fastSeries[i+offset]-v);
 const signalLine=series(line,signal),macdLine=line.at(-1),sig=signalLine.at(-1);
 const histogram=macdLine-sig;
 if(fast===12&&slow===26&&signal===9&&Number.isFinite(macdLine)&&Number.isFinite(sig)&&values.every(Number.isFinite)){
  const sign=exactStandardMacdSign(values);
  if(sign===0)return {macd:macdLine,signal:macdLine,histogram:0};
  // A rounded histogram with the opposite sign is not directional
  // evidence. Preserve its diagnostic value, but never use it as a vote.
  // The public display retains rounded zero. For active evidence,
  // rounded zero can hide a genuine *opposing* histogram sign and
  // leave A3's channel + oscillator votes falsely aligned. Mark the
  // omitted sign unavailable; never promote it to a new direction.
  if((histogram!==0||verifyRoundedZero)&&Math.sign(histogram)!==sign)
   return {macd:macdLine,signal:sig,histogram,signVerified:false};
 }
 return {macd:macdLine,signal:sig,histogram};
}
