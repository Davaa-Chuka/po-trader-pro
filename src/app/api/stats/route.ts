import { NextResponse } from 'next/server'
import { DEMO_LEDGER } from '../../../../mini-services/po-trader/src/types'
import { db } from '@/lib/db'

export const dynamic = 'force-dynamic'

export async function GET() {
  try {
    const trades = await db.trade.findMany({
      where: { ...DEMO_LEDGER, isDemo:true, lifecycle:'SETTLED', status: { in: ['win', 'loss', 'draw'] } },
      orderBy: [{ closeTime: 'desc' },{id:'desc'}],
      take: 1000,
    })
    const wins = trades.filter(t => t.status === 'win').length
    const losses = trades.filter(t => t.status === 'loss').length
    const draws = trades.filter(t => t.status === 'draw').length
    const profit = Math.round(trades.reduce((a, t) => a + t.profit, 0) * 100) / 100

    // per-asset breakdown
    const byAsset = new Map<string, { asset: string; trades: number; decided:number; wins: number; winRate: number; profit: number }>()
    for (const t of trades) {
      const cur = byAsset.get(t.asset) ?? { asset: t.asset, trades: 0, decided:0, wins: 0, winRate: 0, profit: 0 }
      cur.trades++
      if(t.status!=='draw') cur.decided++
      if (t.status === 'win') cur.wins++
      cur.profit = Math.round((cur.profit + t.profit) * 100) / 100
      byAsset.set(t.asset, cur)
    }
    for (const v of byAsset.values()) {
      v.winRate = v.decided > 0 ? Math.round((v.wins / v.decided) * 1000) / 10 : 0
    }

    // last 100 trade profits as sparkline
    const recent = trades.slice(0, 100).reverse()
    let cum = 0
    const curve = recent.map(t => (cum = Math.round((cum + t.profit) * 100) / 100))

    // ─── analytics: hour-of-day buckets (0-23) ───
    const hourly = Array.from({ length: 24 }, (_, h) => ({ hour: h, trades: 0, wins: 0, losses: 0, profit: 0 }))
    for (const t of trades) {
      const h = t.openTime.getUTCHours()
      hourly[h].trades++
      if (t.status === 'win') hourly[h].wins++
      if (t.status === 'loss') hourly[h].losses++
      hourly[h].profit = Math.round((hourly[h].profit + t.profit) * 100) / 100
    }

    // ─── analytics: CALL vs PUT split ───
    const direction = { call: { trades: 0, decided:0, wins: 0, profit: 0 }, put: { trades: 0, decided:0, wins: 0, profit: 0 } }
    for (const t of trades) {
      const d = t.direction === 'call' ? 'call' : 'put'
      direction[d].trades++
      if(t.status!=='draw')direction[d].decided++
      if (t.status === 'win') direction[d].wins++
      direction[d].profit = Math.round((direction[d].profit + t.profit) * 100) / 100
    }

    // ─── analytics: bot vs manual split ───
    const source = { bot: { trades: 0, decided:0, wins: 0, profit: 0 }, manual: { trades: 0, decided:0, wins: 0, profit: 0 } }
    for (const t of trades) {
      const s = t.source === 'bot' ? 'bot' : 'manual'
      source[s].trades++
      if(t.status!=='draw')source[s].decided++
      if (t.status === 'win') source[s].wins++
      source[s].profit = Math.round((source[s].profit + t.profit) * 100) / 100
    }

    // ─── analytics: streaks (on chronological order) ───
    const chrono = [...trades].reverse()
    let maxWinStreak = 0, maxLossStreak = 0, curWin = 0, curLoss = 0
    for (const t of chrono) {
      if (t.status === 'win') { curWin++; curLoss = 0 }
      else if (t.status === 'loss') { curLoss++; curWin = 0 }
      else { curWin = 0; curLoss = 0 }
      maxWinStreak = Math.max(maxWinStreak, curWin)
      maxLossStreak = Math.max(maxLossStreak, curLoss)
    }

    // ─── analytics: avg confidence of wins vs losses ───
    const winConfs = trades.filter(t => t.status === 'win' && t.confidence > 0).map(t => t.confidence)
    const lossConfs = trades.filter(t => t.status === 'loss' && t.confidence > 0).map(t => t.confidence)
    const avg = (a: number[]) => (a.length ? Math.round((a.reduce((x, y) => x + y, 0) / a.length) * 10) / 10 : null)

    // ─── analytics: today (realized, UTC) ───
    const midnight = new Date(); midnight.setUTCHours(0, 0, 0, 0)
    const todays = trades.filter(t => t.closeTime!.getTime() >= midnight.getTime())
    const tWins = todays.filter(t => t.status === 'win').length
    const tLosses = todays.filter(t => t.status === 'loss').length

    // ─── analytics: avg trade duration + volume ───
    const volume = Math.round(trades.reduce((a, t) => a + t.amount, 0) * 100) / 100

    // ─── analytics: last 14 calendar days P/L (incl. today) ───
    const daily14: { date: string; label: string; trades: number; wins: number; profit: number }[] = []
    for (let i = 13; i >= 0; i--) {
      const d0 = new Date(); d0.setUTCHours(0, 0, 0, 0)
      d0.setUTCDate(d0.getUTCDate() - i)
      const d1 = new Date(d0); d1.setUTCDate(d1.getUTCDate() + 1)
      const dayTrades = trades.filter(t => t.closeTime!.getTime() >= d0.getTime() && t.closeTime!.getTime() < d1.getTime())
      const dWins = dayTrades.filter(t => t.status === 'win').length
      daily14.push({
        date: d0.toISOString().slice(0, 10),
        label: d0.toLocaleDateString(undefined, { weekday: 'short',timeZone:'UTC' }),
        trades: dayTrades.length,
        wins: dWins,
        profit: Math.round(dayTrades.reduce((a, t) => a + t.profit, 0) * 100) / 100,
      })
    }

    // Descriptive outcomes only, grouped by score and receipt provenance.
    const groups=new Map<string,{asset:string;source:string;expirySeconds:number;lo:number;hi:number;wins:number;trades:number}>()
    for(const t of trades) {
      if (!t.signalId || t.status==='draw') continue
      const lo=Math.floor(t.confidence/5)*5
      const key=JSON.stringify([t.asset,t.source,t.expirySeconds,lo])
      const g=groups.get(key) ?? {asset:t.asset,source:t.source,expirySeconds:t.expirySeconds,lo,hi:lo+4,wins:0,trades:0}
      g.trades++
      if(t.status==='win') g.wins++
      groups.set(key,g)
    }
    const calBins=Array.from(groups.values(),g=>({...DEMO_LEDGER,...g,
      label:[g.asset,g.source,g.expirySeconds+'s',g.lo+'–'+g.hi].join(' '),wr:Math.round(1000*g.wins/g.trades)/10}))

    // ─── analytics: max drawdown on the full-history equity curve ───
    const chronoAll = [...trades].reverse()
    let cumAll = 0, peak = 0, maxDd = 0
    for (const t of chronoAll) {
      cumAll = Math.round((cumAll + t.profit) * 100) / 100
      if (cumAll > peak) peak = cumAll
      const dd = peak - cumAll
      if (dd > maxDd) maxDd = dd
    }
    maxDd = Math.round(maxDd * 100) / 100

    // ─── analytics: profit factor (gross win / gross loss) + ROI on volume ───
    const grossWin = trades.filter(t => t.profit > 0).reduce((a, t) => a + t.profit, 0)
    const grossLoss = Math.abs(trades.filter(t => t.profit < 0).reduce((a, t) => a + t.profit, 0))
    const profitFactor = grossLoss > 0 ? Math.round((grossWin / grossLoss) * 100) / 100 : null

    return NextResponse.json({
      scope:{...DEMO_LEDGER,limit:1000,score:"heuristic"},
      totalTrades: trades.length, wins, losses, draws,
      winRate: wins + losses > 0 ? Math.round((wins / (wins + losses)) * 1000) / 10 : 0,
      profit, byAsset: Array.from(byAsset.values()).sort((a, b) => b.trades - a.trades),
      curve,
      hourly, direction, source,
      streaks: { maxWinStreak, maxLossStreak },
      confidence: { wins: avg(winConfs), losses: avg(lossConfs) },
      today: {
        trades: todays.length, wins: tWins, losses: tLosses,
        winRate: tWins + tLosses > 0 ? Math.round((tWins / (tWins + tLosses)) * 1000) / 10 : 0,
        profit: Math.round(todays.reduce((a, t) => a + t.profit, 0) * 100) / 100,
      },
      volume,
      daily14,
      calibration: calBins,
      risk: { maxDrawdown: maxDd, profitFactor, noLosses:grossLoss===0, roi: volume > 0 ? Math.round((profit / volume) * 10000) / 100 : 0 },
    })
  } catch {
    return NextResponse.json({error:'Statistics unavailable'},{status:503})
  }
}
