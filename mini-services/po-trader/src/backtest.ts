// ─── Backtester ──────────────────────────────────────────────────────────────
// Replays historical candles through the signal engine and simulates binary
// trades with the configured payout. Reports win-rate, profit curve, drawdown,
// streaks — used to validate strategy accuracy per asset.

import type { Candle } from './types'
import { analyze, validSeries } from './signal-engine'

export interface BacktestTrade {
  index: number
  asset: string
  direction: 'call' | 'put'
  confidence: number
  openPrice: number
  closePrice: number
  result: 'win' | 'loss' | 'draw'
  profit: number
  time: number
}

export interface BacktestResult {
  asset: string
  candles: number
  trades: number
  wins: number
  losses: number
  draws: number
  winRate: number
  totalProfit: number
  maxDrawdown: number
  maxWinStreak: number
  maxLossStreak: number
  profitCurve: number[]
  bestConfidenceBin: { range: string; trades: number; winRate: number } | null
  confidenceBins: { range: string; trades: number; wins: number; winRate: number }[]
  tradeList: BacktestTrade[]
}

export function backtest(
  candles: Candle[],
  asset: string,
  payout: number,
  opts: { minConfidence: number; expirySeconds: number; warmup?: number; useHtf?: boolean }
): BacktestResult {
  if (![60,120,300].includes(opts.expirySeconds)) throw new Error('M1 replay supports 60, 120 or 300 seconds only')
  if (!validSeries(candles)) throw new Error('Expected contiguous closed M1 candles with valid OHLC')
  if (!Number.isFinite(payout) || payout <= 0 || payout > 100) throw new Error('Invalid replay payout assumption')
  const horizon = opts.expirySeconds / 60
  const warmup = Math.max(60, opts.warmup ?? 120)
  const trades: BacktestTrade[] = []
  let equity = 0
  const curve: number[] = []
  let peak = 0
  let maxDD = 0
  let winStreak = 0, lossStreak = 0, maxWin = 0, maxLoss = 0
  const amount = 1

  // Decision on i, entry at i+1 open, exit at i+horizon close.
  for (let i = warmup - 1; i + horizon < candles.length; i++) {
    const window = candles.slice(0, i + 1)
    const { signal } = analyze(window, asset, payout, {
      asOfMs: candles[i+1].time*1000,
      minConfidence: opts.minConfidence,
      expirySeconds: opts.expirySeconds,
      useHtf: opts.useHtf,
    })
    if (!signal) continue
    const entryCandle = candles[i + 1]
    const openPrice = entryCandle.open
    const closePrice = candles[i+horizon].close
    let result: 'win' | 'loss' | 'draw'
    if (closePrice === openPrice) result = 'draw'
    else if (signal.direction === 'call') result = closePrice > openPrice ? 'win' : 'loss'
    else result = closePrice < openPrice ? 'win' : 'loss'
    const profit = result === 'win' ? amount * payout / 100 : result === 'loss' ? -amount : 0
    equity += profit
    curve.push(equity)
    peak = Math.max(peak, equity)
    maxDD = Math.max(maxDD, peak - equity)
    if (result === 'win') { winStreak++; lossStreak = 0; maxWin = Math.max(maxWin, winStreak) }
    if (result === 'loss') { lossStreak++; winStreak = 0; maxLoss = Math.max(maxLoss, lossStreak) }
    trades.push({
      index: i + 1,
      asset,
      direction: signal.direction,
      confidence: signal.confidence,
      openPrice,
      closePrice,
      result,
      profit,
      time: entryCandle.time,
    })
  }

  const wins = trades.filter(t => t.result === 'win').length
  const losses = trades.filter(t => t.result === 'loss').length
  const draws = trades.filter(t => t.result === 'draw').length
  const decided = wins + losses
  const winRate = decided > 0 ? (wins / decided) * 100 : 0

  // confidence bins for accuracy analysis
  const bins = [
    { range: '0-59', lo: 0, hi: 59 }, { range: '60-64', lo: 60, hi: 64 }, { range: '65-69', lo: 65, hi: 69 },
    { range: '70-74', lo: 70, hi: 74 }, { range: '75-79', lo: 75, hi: 79 },
    { range: '80-84', lo: 80, hi: 84 }, { range: '85-89', lo: 85, hi: 89 },
    { range: '90+', lo: 90, hi: 100 },
  ].map(b => {
    const t = trades.filter(x => x.confidence >= b.lo && x.confidence <= b.hi)
    const w = t.filter(x => x.result === 'win').length
    const decided = t.filter(x=>x.result !== 'draw').length
    return { range: b.range, trades: t.length, wins: w, decided, winRate: decided ? Math.round((w / decided) * 1000) / 10 : 0 }
  })

  const bestBin = bins.filter(b => b.decided >= 5).sort((a, b) => b.winRate - a.winRate)[0] || null

  return {
    asset,
    candles: candles.length,
    trades: trades.length,
    wins, losses, draws,
    winRate: Math.round(winRate * 10) / 10,
    totalProfit: Math.round(equity * 100) / 100,
    maxDrawdown: Math.round(maxDD * 100) / 100,
    maxWinStreak: maxWin,
    maxLossStreak: maxLoss,
    profitCurve: curve,
    confidenceBins: bins,
    bestConfidenceBin: bestBin ? { range: bestBin.range, trades: bestBin.trades, winRate: Math.round(bestBin.winRate * 10) / 10 } : null,
    tradeList: trades.slice(-120),
  }
}
