// ─── Candle Manager ──────────────────────────────────────────────────────────
// Maintains per-asset M1 candle buffers (up to maxCount, default 2000) built
// from live ticks (updateStream / simulator) and historical backfills
// (load_history_period). Handles candle rollover at minute boundaries.

import type { Candle } from './types'

export class CandleManager {
  private closed = new Map<string, Candle[]>() // closed candles only, oldest→newest
  private forming = new Map<string, Candle>()
  private observed = new WeakMap<Candle,number>()
  private maxCount: number
  /** Optional hook: fired once per candle that transitions forming→closed. */
  onClose: ((asset: string, candle: Candle) => void) | null = null

  constructor(maxCount = 2000) {
    this.maxCount = maxCount
  }

  /** Feed a live price tick; builds the forming candle and rolls it over. */
  private lastTick = new Map<string, number>()
  // Broker ticks carry no sequence or final flag. Only the local generator
  // can attest to a continuous stream. Unlabelled ticks are chart previews.
  private coverage = new Map<string, 'simulation' | 'preview'>()
  private preview = new Map<string, Candle>()
  tick(asset: string, price: number, tsMs = Date.now(), source: 'broker' | 'simulation' | 'preview' = 'preview') {
    if (!Number.isFinite(price) || price <= 0 || !Number.isFinite(tsMs) || tsMs > Date.now() ||
        tsMs < (this.lastTick.get(asset) ?? 0)) return
    const ts = Math.floor(tsMs / 1000)
    const bucket = Math.floor(ts / 60) * 60
    let f = this.forming.get(asset)
    const closed = this.closed.get(asset)?.at(-1)
    if ((closed && bucket <= closed.time) || (f && bucket < f.time)) return
    const previousTick = this.lastTick.get(asset)
    this.lastTick.set(asset,tsMs)
    const continuous = previousTick !== undefined && tsMs - previousTick <= 1500
    if (!f || bucket > f.time) {
      const coverage = this.coverage.get(asset)
      this.coverage.delete(asset)
      this.preview.delete(asset)
      if (f && f.time + 60 === bucket && coverage === source) {
        if (source === 'simulation' && continuous) this.pushClosed(asset, f)
        if (source === 'preview' && previousTick !== undefined &&
            previousTick >= bucket*1000 - 1000) {
          this.preview.set(asset, f)
          this.onClose?.(asset, f)
        }
      }
      if (source !== 'broker' && tsMs - bucket*1000 < 1000) this.coverage.set(asset,source)
      this.forming.set(asset,{time:bucket,open:price,high:price,low:price,close:price})
      return
    }
    if (source !== this.coverage.get(asset) || (source === 'simulation' && !continuous)) {
      this.coverage.delete(asset)
    }
    f.high = Math.max(f.high, price)
    f.low = Math.min(f.low, price)
    f.close = price
  }

  /** Merge historical candles [ts, open, close, high, low] (PO order!). */
  mergeHistory(asset: string, data: [number, number, number, number, number][], snapshot = false) {
    const incoming: Candle[] = data.filter(d=>Array.isArray(d)&&d.length===5&&d.every(v=>typeof v==='number'&&Number.isFinite(v))).map(d => ({
      time: d[0],
      open: d[1],
      high: d[3],
      low: d[4],
      close: d[2],
    }))
    this.mergeCandles(asset, incoming, snapshot)
  }

  /** Merge Deriv-format candles ({time,open,high,low,close}) — handles both
   *  history snapshots (many candles) and poll updates (2-3 newest candles:
   *  last closed + currently forming). Keeps the forming candle in sync. */
  mergeCandles(asset: string, incoming: Candle[], snapshot = false) {
    if (!incoming.length) return
    const list = this.closed.get(asset) ?? []
    const byTime = new Map<number, Candle>()
    for (const c of list) byTime.set(c.time, c)
    const now = Math.floor(Date.now()/60000)*60
    const f = this.forming.get(asset)
    // A response can cross a minute boundary in transit. Only a newer
    // valid row in that same snapshot proves the preceding bucket ended.
    const valid = incoming.filter(c => c && Number.isSafeInteger(c.time) &&
      c.time >= 0 && c.time % 60 === 0 && c.time <= now &&
      [c.open,c.close,c.high,c.low].every(v=>Number.isFinite(v) && v>0) &&
      c.low <= Math.min(c.open,c.close) && c.high >= Math.max(c.open,c.close))
    const newest = snapshot ? valid.reduce((ts,c)=>Math.max(ts,c.time),-1) : now
    for (const c of valid) {
      if (c.time < now && c.time >= newest) continue
      if (c.time < now) {
        if (this.preview.get(asset)?.time === c.time) this.preview.delete(asset)
        if (!byTime.has(c.time)) {
          const row={...c}
          this.observed.set(row,Date.now())
          byTime.set(c.time,row)
        }
      } else if (!f || f.time < now || !this.lastTick.has(asset)) {
        this.coverage.delete(asset)
        this.forming.set(asset,{...c})
      }
    }
    if (f && f.time < now && this.forming.get(asset) === f && byTime.has(f.time)) this.forming.delete(asset)
    this.closed.set(asset, Array.from(byTime.values()).sort((a,b)=>a.time-b.time).slice(-this.maxCount))
  }

  /** Seed candles directly (simulator history). */
  seed(asset: string, candles: Candle[], generatedAt = Date.now()) {
    this.drop(asset)
    const sorted = [...candles].sort((a, b) => a.time - b.time)
    const nowBucket = Math.floor(generatedAt / 60000) * 60
    const closedOnly = sorted.filter(c => c.time < nowBucket)
    const formingCandle = sorted.find(c => c.time === nowBucket)
    for(const row of closedOnly)this.observed.set(row,generatedAt)
    this.closed.set(asset, closedOnly.slice(-this.maxCount))
    if (formingCandle) {
      this.forming.set(asset, { ...formingCandle })
      this.coverage.set(asset,'simulation')
      this.lastTick.set(asset,generatedAt)
    }
  }

  /** Only the latest continuous closed segment is eligible. */
  analysisWindow(asset: string, asOf?:number): Candle[] {
    const list = this.closed.get(asset) ?? []
    let start = list.length - 1
    while (start > 0 && list[start].time === list[start-1].time + 60) start--
    const window=list.slice(start)
    // T-20 snapshots must exclude history delivered after their cutoff.
    if(asOf!==undefined && window.some(c=>(this.observed.get(c)??Infinity)>asOf))return []
    return window
  }

  closedCandles(asset: string): Candle[] {
    const rows = this.closed.get(asset) ?? []
    const preview = this.preview.get(asset)
    return preview && (!rows.length || preview.time > rows[rows.length-1].time) ? [...rows,preview] : rows
  }

  /** Candle covering a given unix-second timestamp (for trade settlement). */
  candleAt(asset: string, tsSec: number): Candle | undefined {
    const bucket = Math.floor(tsSec / 60) * 60
    const f = this.forming.get(asset)
    if (f && f.time === bucket) return f
    return (this.closed.get(asset) ?? []).find(c => c.time === bucket)
  }

  lastPrice(asset: string): number {
    const f = this.forming.get(asset)
    if (f) return f.close
    const list = this.closed.get(asset)
    if (list && list.length) return list[list.length - 1].close
    return NaN
  }

  private pushClosed(asset: string, candle: Candle) {
    const list = this.closed.get(asset) ?? []
    const last = list.length ? list[list.length - 1] : null
    if (last && candle.time <= last.time) return
    this.observed.set(candle,Date.now())
    list.push(candle)
    if (list.length > this.maxCount) list.splice(0, list.length - this.maxCount)
    this.closed.set(asset, list)
    this.onClose?.(asset, candle)
  }

  /** Oldest closed candle timestamp (for backfill navigation). */
  oldestTs(asset: string): number | null {
    const list = this.closed.get(asset)
    return list && list.length ? list[0].time : null
  }

  count(asset: string): number {
    return (this.closed.get(asset) ?? []).length
  }

  formingCandle(asset: string): Candle | undefined {
    return this.forming.get(asset)
  }

  drop(asset: string) {
    this.preview.delete(asset)
    this.coverage.delete(asset)
    this.lastTick.delete(asset)
    this.closed.delete(asset)
    this.forming.delete(asset)
  }
}
