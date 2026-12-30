// ─── Signal Engine: multi-indicator confluence with regime detection ────────
// Research conclusion: single indicators fail on 1-min binary options.
// This engine combines 8 weighted components, adapts weights to market regime
// (trending vs ranging), applies volatility + news filters, and only emits a
// heuristic score above threshold. No probability or expected return is inferred.

import type { Candle, Signal, SignalComponents } from './types'
import {
  ema, rsi, macd, bollinger, stochastic, atr, adx, fractals, detectPattern, rsiDivergence,
} from './indicators'

export type GeometryCandle = Pick<Candle, 'open' | 'high' | 'low' | 'close'>

export interface EngineOptions {
  minConfidence: number
  expirySeconds: number
  newsBias?: number | null // -1 (bearish news) .. +1 (bullish news) for this asset
  useNewsFilter?: boolean
  useHtf?: boolean // v5: include M15 higher-timeframe confluence (default true)
  // Legacy input ignored until independently calibrated outcomes exist.
  asOfMs?: number
  assetWinRate?: { wr: number; trades: number } | null
}

export interface AnalysisResult {
  signal: Signal | null
  score: number // -100 .. +100
  regime: 'trending' | 'ranging'
  components: SignalComponents
  reasons: string[]
  indicatorSnapshot: {
    ema9: number; ema21: number; ema50: number
    rsi: number; stochK: number; stochD: number
    macdHist: number; macdLine: number; macdSignal: number
    bbUpper: number; bbMid: number; bbLower: number; bbPctB: number; bbBandwidth: number
    atr: number; atrAvg: number; adx: number
    pattern: string
  }
}

let signalCounter = 0

export function analyze(candles: Candle[], asset: string, payout: number, opts: EngineOptions): AnalysisResult {
  return evaluate(candles, asset, payout, opts)
}

// A partial M1 updates only the fast indicators. Higher timeframes and
// history validation always use the closed prefix. Never issue a Signal here.
export function previewScore(closed:Candle[], partial:Candle, opts:EngineOptions) {
  if (closed.length < 120 || closed.at(-1)?.time !== partial.time-60 ||
      opts.asOfMs !== partial.time*1000+40000 ||
      ![partial.open,partial.close,partial.high,partial.low].every(v=>Number.isFinite(v)&&v>0) ||
      partial.low>Math.min(partial.open,partial.close) || partial.high<Math.max(partial.open,partial.close)) return
  return evaluate(closed,'',0,opts,partial).preview
}

/**
 * The same confluence implementation for screenshot geometry. No invented
 * market prices, timestamps, asset or news context; never emits a Signal.
 * Missing absolute-price/timeframe features are exposed, not filled in.
 */
export function analyzeGeometry(closed: GeometryCandle[]) {
  const result = evaluate(closed, '', 0, {minConfidence:65,expirySeconds:60,useNewsFilter:false,useHtf:false}, undefined, true)
  return {
    ...result, signal:null as null, actionable:false as const,
    missing:['verified-price','verified-time','M5','M15','relative-bandwidth-squeeze','news',
      ...(closed.length<50?['EMA50']:[]), ...(closed.length<60?['60-closed-bar-market-gate']:[])],
  }
}

// Separate research entry point; the original 60-bar market admission and
// legacy image research path are unchanged. Short MACD history is missing,
// not a fabricated oscillator value.
export function analyzeGeometryResearch30(closed: GeometryCandle[]) {
  const result=evaluate(closed,'',0,{minConfidence:65,expirySeconds:60,useNewsFilter:false,useHtf:false},undefined,true,true)
  return {...result,signal:null as null,actionable:false as const,
    missing:['verified-price','verified-time','M5','M15','relative-bandwidth-squeeze','news',
      ...(closed.length<34?['MACD histogram/signal warmup']:[]),...(closed.length<50?['EMA50']:[])]}
}

function evaluate(closed:Candle[] | GeometryCandle[], asset:string, payout:number, opts:EngineOptions, partial?:Candle, geometry=false, shortResearch=false):
  AnalysisResult & {preview?:{direction:'call'|'put',confidence:number};geometryReady?:boolean;geometryBlocked?:boolean} {
  const candles = partial ? [...closed,partial] : closed
  const n = candles.length
  const emptySnap = {
    ema9: NaN, ema21: NaN, ema50: NaN, rsi: NaN, stochK: NaN, stochD: NaN,
    macdHist: NaN, macdLine: NaN, macdSignal: NaN, bbUpper: NaN, bbMid: NaN,
    bbLower: NaN, bbPctB: NaN, bbBandwidth: NaN, atr: NaN, atrAvg: NaN, adx: NaN,
    pattern: 'n/a',
  }
  const validGeometry = (bars:GeometryCandle[]) => Array.isArray(bars) &&
    bars.findIndex(c => !c) === -1 && bars.every(c=>!!c &&
      [c.open,c.high,c.low,c.close].every(Number.isFinite) &&
      c.high>=Math.max(c.open,c.close) && c.low<=Math.min(c.open,c.close))
  if (n < (geometry?(shortResearch?30:35):60) || !(geometry?validGeometry(closed):validSeries(closed as Candle[], opts.asOfMs)) || candles.slice(-60).every(c => c.close === candles[n-1].close)) {
    return { signal: null, score: 0, regime: 'ranging', components: zeroComponents(), reasons: [geometry?'Need '+(shortResearch?30:35)+' observed non-flat closed geometry bars for research':'Need 60 contiguous, closed, non-flat M1 bars'], indicatorSnapshot: emptySnap, ...(geometry?{geometryReady:false,geometryBlocked:true}:{}) }
  }

  const closes = candles.map(c => c.close)
  const highs = candles.map(c => c.high)
  const lows = candles.map(c => c.low)

  const e9 = ema(closes, 9)
  const e21 = ema(closes, 21)
  const e50 = ema(closes, 50)
  const r = rsi(closes, 14)
  const st = stochastic(highs, lows, closes, 14, 3, 3)
  const md = macd(closes)
  const bb = bollinger(closes, 20, 2)
  const at = atr(highs, lows, closes, 14)
  const ad = adx(highs, lows, closes, 14)

  const i = n - 1 // last CLOSED candle
  const price = closes[i]

  const snap = {
    ema9: e9[i], ema21: e21[i], ema50: e50[i],
    rsi: r[i], stochK: st.k[i], stochD: st.d[i],
    macdHist: md.histogram[i], macdLine: md.macdLine[i], macdSignal: md.signalLine[i],
    bbUpper: bb.upper[i], bbMid: bb.mid[i], bbLower: bb.lower[i],
    bbPctB: (price - bb.lower[i]) / ((bb.upper[i] - bb.lower[i]) || 1e-9),
    bbBandwidth: geometry ? NaN : bb.bandwidth[i],
    atr: at[i],
    atrAvg: avg(at.slice(Math.max(0, i - 50), i + 1).filter(v => !isNaN(v))),
    adx: ad.adx[i],
    pattern: 'n/a',
  }

  // ── Volatility filter: dead market ──
  const reasons: string[] = []
  let blocked = false // v9: hard blocks (dead market, squeeze) — no signal regardless of score
  if (!Object.entries(snap).every(([key,v])=>typeof v !== "number" || Number.isFinite(v) ||
      (geometry&&(key==='bbBandwidth'||(key==='ema50'&&n<50)||(shortResearch&&n<34&&['macdHist','macdSignal'].includes(key))))) || snap.atr <= 0 || snap.bbUpper <= snap.bbLower || snap.atr < snap.atrAvg * 0.35) {
    reasons.push('Volatility too low (dead market)')
    blocked = true
  }

  // ── v9: Bollinger squeeze block ──
  // Inside a volatility squeeze (bandwidth in the bottom decile of the last
  // 100 candles) breakouts are directionally unreliable — the first expansion
  // candle frequently fakes both ways. Wait for bandwidth to leave the squeeze
  // before committing a 60s position.
  if (!geometry) {
    const bwWin = bb.bandwidth.slice(-100).filter(v => !isNaN(v))
    if (bwWin.length >= 50) {
      const sorted = [...bwWin].sort((a, b) => a - b)
      const p12 = sorted[Math.floor(sorted.length * 0.12)]
      if (snap.bbBandwidth < p12) {
        reasons.push('Bollinger squeeze — waiting for expansion')
        blocked = true
      }
    }
  }

  // ── Regime detection ──
  const adxVal = !isNaN(snap.adx) ? snap.adx : 15
  const emaSpread = Math.abs(snap.ema9 - snap.ema21) / (snap.atr || 1e-9)
  const trending = adxVal > 23 || emaSpread > 2.2
  const regime: 'trending' | 'ranging' = trending ? 'trending' : 'ranging'

  // ═══ Component scores in [-1, +1] ═══

  // 9. Multi-timeframe (M5) trend alignment — aggregated from the M1 window.
  // A 1-min signal that agrees with the 5-min trend has materially higher
  // expectancy; an M1 signal fighting a strong M5 trend is faded.
  let mtfScore = 0
  const m5 = geometry ? [] : aggregateCandles(closed as Candle[], 5)
  const m5n = m5.length
  if (m5n >= 50) {
    const m5closes = m5.map(c => c.close)
    const me9 = ema(m5closes, 9)
    const me21 = ema(m5closes, 21)
    const me50 = ema(m5closes, 50)
    const m5r = rsi(m5closes, 14)
    const j5 = m5n - 1
    let trend = 0
    if (me9[j5] > me21[j5] && me21[j5] > me50[j5]) trend = 1
    else if (me9[j5] < me21[j5] && me21[j5] < me50[j5]) trend = -1
    else trend = Math.sign(me9[j5] - me21[j5]) * 0.4
    // slope of the M5 EMA9 over the last 3 M5 candles (normalised by ATR)
    const slope = (me9[j5] - me9[Math.max(0, j5 - 3)]) / (snap.atr * 3 || 1e-9)
    const slopeC = clamp(slope, -1, 1) * 0.5
    // RSI zone confirmation on M5
    const m5rsi = m5r[j5]
    let rsiC = 0
    if (!isNaN(m5rsi)) {
      if (m5rsi > 55) rsiC = 0.25
      else if (m5rsi < 45) rsiC = -0.25
    }
    mtfScore = clamp(trend * 0.6 + slopeC + rsiC, -1, 1)
    if (Math.abs(mtfScore) >= 0.7) {
      reasons.push(mtfScore > 0 ? 'M5 trend aligned (bullish)' : 'M5 trend aligned (bearish)')
    } else if (mtfScore >= 0.5) {
      reasons.push('M5 bias bullish')
    } else if (mtfScore <= -0.5) {
      reasons.push('M5 bias bearish')
    }
  }

  // 10. Higher-timeframe (M15) macro trend — the v5 upgrade. M1 entries in
  // the direction of the 15-minute macro flow avoid counter-trend traps:
  // EMA9/21 alignment + slope + RSI zone on the M15 chart. Deliberately
  // slightly softer-weighted than M5 (a 15-min trend turns slower and lags
  // fast reversals), but it vetoes strong counter-macro M1 setups.
  let htfScore = 0
  const useHtf = opts.useHtf !== false
  const m15 = geometry ? [] : aggregateCandles(closed as Candle[], 15)
  const m15n = m15.length
  if (useHtf && m15n >= 26) {
    const m15closes = m15.map(c => c.close)
    const h9 = ema(m15closes, 9)
    const h21 = ema(m15closes, 21)
    const h5r = rsi(m15closes, 14)
    const j15 = m15n - 1
    let macro = 0
    if (h9[j15] > h21[j15]) macro = 1
    else if (h9[j15] < h21[j15]) macro = -1
    // slope of M15 EMA9 across the last 2 M15 candles (≈30 min), ATR-normalised
    const hSlope = (h9[j15] - h9[Math.max(0, j15 - 2)]) / (snap.atr * 4 || 1e-9)
    const slopeC15 = clamp(hSlope, -1, 1) * 0.4
    // RSI macro zone: strong trends live above/below 50
    const hRsi = h5r[j15]
    let rsiC15 = 0
    if (!isNaN(hRsi)) {
      if (hRsi > 56) rsiC15 = 0.3
      else if (hRsi < 44) rsiC15 = -0.3
    }
    htfScore = clamp(macro * 0.55 + slopeC15 + rsiC15, -1, 1)
    if (Math.abs(htfScore) >= 0.65) {
      reasons.push(htfScore > 0 ? 'M15 macro trend bullish' : 'M15 macro trend bearish')
    }
  }

  // 1. EMA trend alignment
  let emaScore = 0
  if (snap.ema9 > snap.ema21 && snap.ema21 > snap.ema50) emaScore = 1
  else if (snap.ema9 < snap.ema21 && snap.ema21 < snap.ema50) emaScore = -1
  else {
    // partial alignment: use 9 vs 21
    emaScore = Math.sign(snap.ema9 - snap.ema21) * 0.4
  }

  // 2. RSI — regime-dependent interpretation
  let rsiScore = 0
  const rsiVal = snap.rsi
  if (regime === 'ranging') {
    if (rsiVal <= 28) rsiScore = 1
    else if (rsiVal <= 35) rsiScore = 0.6
    else if (rsiVal >= 72) rsiScore = -1
    else if (rsiVal >= 65) rsiScore = -0.6
    else rsiScore = (50 - rsiVal) / 50 * 0.2
  } else {
    // trending: momentum confirmation (RSI 50-70 bullish zone, 30-50 bearish)
    if (rsiVal > 52 && rsiVal < 72) rsiScore = 0.55
    else if (rsiVal < 48 && rsiVal > 28) rsiScore = -0.55
    else if (rsiVal >= 72) rsiScore = -0.35 // overextended → fade risk
    else if (rsiVal <= 28) rsiScore = 0.35
  }
  // RSI divergence (strong reversal signal)
  const div = rsiDivergence(closes.slice(0, i + 1), r.slice(0, i + 1))
  if (div === 1) { rsiScore += 0.5; reasons.push('Bullish RSI divergence') }
  if (div === -1) { rsiScore -= 0.5; reasons.push('Bearish RSI divergence') }
  rsiScore = clamp(rsiScore, -1, 1)

  // 3. Stochastic cross in zones
  let stochScore = 0
  const kPrev = st.k[i - 1], dPrev = st.d[i - 1]
  if (!isNaN(kPrev) && !isNaN(dPrev)) {
    const kUp = snap.stochK > snap.stochD && kPrev <= dPrev
    const kDown = snap.stochK < snap.stochD && kPrev >= dPrev
    if (kUp && snap.stochK < 35) stochScore = 1
    else if (kUp && snap.stochK < 50) stochScore = 0.5
    else if (kDown && snap.stochK > 65) stochScore = -1
    else if (kDown && snap.stochK > 50) stochScore = -0.5
    else stochScore = (snap.stochK - 50) / 50 * 0.15
  }

  // 4. MACD
  let macdScore = 0
  const histPrev = md.histogram[i - 1]
  if (!isNaN(histPrev)) {
    const flipped = snap.macdHist > 0 && histPrev <= 0
    const flippedDown = snap.macdHist < 0 && histPrev >= 0
    if (flipped) macdScore = 0.9
    else if (flippedDown) macdScore = -0.9
    else macdScore = clamp(snap.macdHist / (snap.atr * 0.25 || 1e-9), -0.6, 0.6)
    // zero-line boost
    if (snap.macdLine > 0 && snap.macdSignal > 0) macdScore += 0.2
    if (snap.macdLine < 0 && snap.macdSignal < 0) macdScore -= 0.2
    macdScore = clamp(macdScore, -1, 1)
  }

  // 5. Bollinger position
  let bbScore = 0
  if (regime === 'ranging') {
    if (price <= snap.bbLower) bbScore = 1
    else if (price <= snap.bbLower + (snap.bbUpper - snap.bbLower) * 0.15) bbScore = 0.7
    else if (price >= snap.bbUpper) bbScore = -1
    else if (price >= snap.bbUpper - (snap.bbUpper - snap.bbLower) * 0.15) bbScore = -0.7
    else bbScore = (snap.bbMid - price) / ((snap.bbUpper - snap.bbLower) / 2 || 1e-9) * 0.4
  } else {
    // band walk in trend = continuation
    if (snap.bbPctB >= 0.95) bbScore = emaScore > 0 ? 0.5 : -0.3
    else if (snap.bbPctB <= 0.05) bbScore = emaScore < 0 ? -0.5 : 0.3
    else bbScore = clamp((price - snap.bbMid) / (snap.atr || 1e-9) * 0.25, -0.5, 0.5)
  }

  // 6. Candlestick pattern
  const pat = detectPattern(
    candles[i].open, candles[i].high, candles[i].low, candles[i].close,
    candles[i - 1].open, candles[i - 1].high, candles[i - 1].low, candles[i - 1].close,
  )
  snap.pattern = pat.name
  let patternScore = pat.score
  // In ranging markets, a momentum candle INTO a Bollinger extreme is
  // capitulation — the mean-reversion components already capture it, so the
  // pattern's continuation bias must be neutralized to avoid contradiction.
  if (regime === 'ranging') {
    const bandRange = snap.bbUpper - snap.bbLower
    const atLower = price <= snap.bbLower + bandRange * 0.12
    const atUpper = price >= snap.bbUpper - bandRange * 0.12
    if (atLower && patternScore < 0) patternScore = patternScore * 0.25
    if (atUpper && patternScore > 0) patternScore = patternScore * 0.25
  }

  // 7. Support/Resistance proximity (fractal-based)
  let srScore = 0
  {
    const lookback = candles.slice(Math.max(0, n - 80))
    const { resistance, support } = fractals(
      lookback.map(c => c.high), lookback.map(c => c.low)
    )
    const nearSup = support.filter(s => Math.abs(s.price - price) < snap.atr * 0.5).length
    const nearRes = resistance.filter(s => Math.abs(s.price - price) < snap.atr * 0.5).length
    if (nearSup > 0 && nearRes === 0) srScore = 0.8
    else if (nearRes > 0 && nearSup === 0) srScore = -0.8
    else if (nearSup > nearRes) srScore = 0.4
    else if (nearRes > nearSup) srScore = -0.4
    // v9: wick-rejection quality — a support bounce backed by a visible lower
    // wick (buyers defending the level) is a materially better CALL than a bare
    // proximity read; mirror-image for resistance rejections.
    const lastC = candles[i]
    const lBody = Math.abs(lastC.close - lastC.open)
    const lLowerWick = Math.min(lastC.open, lastC.close) - lastC.low
    const lUpperWick = lastC.high - Math.max(lastC.open, lastC.close)
    if (srScore > 0 && lLowerWick > lBody * 0.8) {
      srScore = Math.min(1, srScore + 0.15)
      reasons.push('Support wick rejection')
    }
    if (srScore < 0 && lUpperWick > lBody * 0.8) {
      srScore = Math.max(-1, srScore - 0.15)
      reasons.push('Resistance wick rejection')
    }
    if (srScore > 0) reasons.push('Near fractal support')
    if (srScore < 0) reasons.push('Near fractal resistance')
  }

  // 8. Momentum: last-3-candle body direction + volume proxy (range expansion)
  let momentumScore = 0
  {
    let bull = 0, bear = 0
    for (let j = Math.max(1, i - 2); j <= i; j++) {
      if (candles[j].close > candles[j].open) bull++
      else if (candles[j].close < candles[j].open) bear++
    }
    const avgRange = avg(candles.slice(Math.max(0, i - 20), i).map(c => c.high - c.low))
    const lastRange = candles[i].high - candles[i].low
    const expansion = clamp(lastRange / (avgRange || 1e-9), 0, 2)
    // Range is unsigned. Contraction can exhaust the body vote, never invert it.
    const vote = ((bull - bear) / 3) * 0.7
    momentumScore = adjustMagnitude(vote, (expansion - 1) * 0.3) || 0
    if (regime === 'ranging') {
      // same capitulation neutralization for momentum at band extremes
      const bandRange = snap.bbUpper - snap.bbLower
      const atLower = price <= snap.bbLower + bandRange * 0.12
      const atUpper = price >= snap.bbUpper - bandRange * 0.12
      if (atLower && momentumScore < 0) momentumScore = momentumScore * 0.3
      if (atUpper && momentumScore > 0) momentumScore = momentumScore * 0.3
    }
  }

  // ═══ Weighted confluence ═══
  // Weights shift with regime (research: trend-following in trends, mean-reversion in ranges)
  // MTF (M5 trend) matters in both regimes — higher-timeframe alignment is the
  // single strongest confirmation for 1-min binary entries. The M15 macro trend
  // is used as a one-sided penalty. It
  // is applied below as a one-sided veto/bonus instead (see "M15 macro veto").
  const W = regime === 'trending'
    ? { ema: 0.24, rsi: 0.09, stoch: 0.07, macd: 0.17, bb: 0.09, pattern: 0.09, sr: 0.05, momentum: 0.09, mtf: 0.11, htf: 0 }
    : { ema: 0.05, rsi: 0.21, stoch: 0.14, macd: 0.09, bb: 0.19, pattern: 0.09, sr: 0.06, momentum: 0.05, mtf: 0.12, htf: 0 }

  const components: SignalComponents = {
    ema: emaScore, rsi: rsiScore, stoch: stochScore, macd: macdScore,
    bollinger: bbScore, pattern: patternScore, sr: srScore, momentum: momentumScore, mtf: mtfScore, htf: htfScore,
  }

  let score = W.ema * emaScore + W.rsi * rsiScore + W.stoch * stochScore + W.macd * macdScore +
    W.bb * bbScore + W.pattern * patternScore + W.sr * srScore + W.momentum * momentumScore +
    W.mtf * mtfScore + W.htf * htfScore

  // Opposing macro direction reduces magnitude without reversing the signal.
  if (useHtf && htfScore !== 0 && score !== 0) {
    const aligned = Math.sign(htfScore) === Math.sign(score)
    if (!aligned) {
      score = adjustMagnitude(score, -Math.abs(htfScore) * 0.06)
    }
  }

  // ── v9: DI directional confirmation ──
  // ADX is already computed for regime detection — but +DI/−DI carry the
  // DIRECTION of the trend. In a confirmed trend (ADX > 23), a signal aligned
  // with the dominant DI gets a small boost; one fighting a wide DI spread is
  // faded (binary options entries against a strong directional flow lose
  // disproportionately often within 60s).
  {
    const diPlus = ad.plusDI[i], diMinus = ad.minusDI[i]
    if (!isNaN(diPlus) && !isNaN(diMinus) && adxVal > 23 && score !== 0) {
      const diNet = clamp((diPlus - diMinus) / 100, -1, 1) // -1..+1
      const aligned = Math.sign(diNet) === Math.sign(score)
      if (aligned && Math.abs(diNet) > 0.1) {
        score = adjustMagnitude(score, Math.min(0.06, Math.abs(diNet) * 0.08))
        reasons.push('DI flow aligned')
      } else if (!aligned && Math.abs(diNet) > 0.15) {
        score = adjustMagnitude(score, -Math.min(0.08, Math.abs(diNet) * 0.1))
        reasons.push('DI flow opposed — faded')
      }
    }
  }

  // ── v9: overextension guard (trending regime) ──
  // Chasing a trend that has already stretched > 2.5 ATR from EMA21 is the
  // classic 60s-loss trap: mean-reversion snap-backs hit exactly there. The
  // penalty scales with the stretch and points AGAINST the stretch direction
  // (i.e. it trims chase signals, not reversal signals).
  {
    const stretch = (price - snap.ema21) / (snap.atr || 1e-9)
    if (regime === 'trending' && Math.abs(stretch) > 2.5) {
      if (Math.sign(score) === Math.sign(stretch)) score = adjustMagnitude(score, -Math.min(0.1, (Math.abs(stretch) - 2.5) * 0.05))
      reasons.push(`Overextended ${Math.abs(stretch).toFixed(1)} ATR from EMA21 — chase risk`) 
    }
  }

  // ── News bias adjustment ──
  if (opts.useNewsFilter && opts.newsBias != null && opts.newsBias !== 0) {
    score += opts.newsBias * 0.08
    if (opts.newsBias > 0.5) reasons.push('Positive news bias')
    if (opts.newsBias < -0.5) reasons.push('Negative news bias')
  }

  const scorePct = clamp(score, -1, 1) * 100

  // ── Signal generation ──
  const confidence = Math.min(95, Math.round(Math.abs(scorePct) * 1.18))
  const direction: 'call' | 'put' = scorePct > 0 ? 'call' : 'put'

  // Confluence only. No inferred payout edge.

  if (geometry) {
    const geometryReady = Object.values(components).every(Number.isFinite) && Number.isFinite(scorePct) && !blocked
    return {signal:null,score:scorePct,regime,components,reasons:buildReasons(reasons,components,pat.name,regime),indicatorSnapshot:snap,
      geometryReady,geometryBlocked:blocked||!geometryReady}
  }
  let signal: Signal | null = null
  const nextBoundary = ((candles[i] as Candle).time + 60) * 1000
  const now = opts.asOfMs ?? Date.now()
  if (now < nextBoundary + Math.min(60, opts.expirySeconds)*1000 &&
      Number.isFinite(score) && score !== 0 && confidence >= opts.minConfidence && !blocked && [30,60,120,300].includes(opts.expirySeconds)) {
    if (partial) return {signal:null,preview:{direction,confidence},score:scorePct,regime,components,reasons,indicatorSnapshot:snap}
    const period = opts.expirySeconds
    signal = {
      id: `sig-${now}-${++signalCounter}`,
      asset,
      direction,
      confidence,
      expirySeconds: period,
      createdAt: now,
      entryAt: nextBoundary,
      expiresAt: nextBoundary + period * 1000,
      price,
      payout,
      components,
      regime,
      reasons: buildReasons(reasons, components, pat.name, regime),
      acted: false,
    }
  }

  return { signal, score: scorePct, regime, components, reasons, indicatorSnapshot: snap }
}

function buildReasons(base: string[], c: SignalComponents, pattern: string, regime: string): string[] {
  const out = [...base]
  out.unshift(`${regime === 'trending' ? 'Trending' : 'Ranging'} market`)
  out.push(`Pattern: ${pattern}`)
  const strong = (Object.entries(c) as [string, number][])
    .filter(([, v]) => Math.abs(v) >= 0.7)
    .map(([k]) => k.toUpperCase())
  if (strong.length) out.push(`Strong: ${strong.join(', ')}`)
  return out
}

export function nextCandleOpen(nowMs: number, periodSeconds: number): number {
  const p = periodSeconds * 1000
  return Math.ceil((nowMs + 1500) / p) * p
}

function avg(arr: number[]): number {
  const v = arr.filter(x => !isNaN(x))
  if (!v.length) return NaN
  return v.reduce((a, b) => a + b, 0) / v.length
}

function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v))
}

function zeroComponents(): SignalComponents {
  return { ema: 0, rsi: 0, stoch: 0, macd: 0, bollinger: 0, pattern: 0, sr: 0, momentum: 0, mtf: 0, htf: 0 }
}

/** Aggregate M1 candles into higher-timeframe candles (factor minutes). */
export function aggregateCandles(candles: Candle[], factor: number): Candle[] {
  if (!Number.isSafeInteger(factor) || factor < 1 || !validSeries(candles)) return []
  const out: Candle[] = []
  for (let i = 0; i + factor <= candles.length; i++) {
    const first = candles[i]
    if (first.time % (factor * 60)) continue
    const bucket = candles.slice(i, i + factor)
    out.push({time:first.time, open:first.open, close:bucket[factor-1].close,
      high:Math.max(...bucket.map(c=>c.high)), low:Math.min(...bucket.map(c=>c.low))})
    i += factor - 1
  }
  return out
}

export function adjustMagnitude(score: number, delta: number) {
  return Math.sign(score) * clamp(Math.abs(score) + delta, 0, 1)
}

export function validSeries(bars: Candle[], asOf = Date.now()) {
  // Array.every skips holes. Reject sparse series before indexed reads.
  if (bars.findIndex(c => !c) !== -1) return false
  return bars.every((c,i) => !!c && Number.isSafeInteger(c.time) && c.time >= 0 && c.time % 60 === 0 &&
    (c.time + 60)*1000 <= asOf && (!i || c.time === bars[i-1].time + 60) &&
    [c.open,c.high,c.low,c.close].every(v=>Number.isFinite(v) && v > 0) &&
    c.high >= Math.max(c.open,c.close) && c.low <= Math.min(c.open,c.close))
}
