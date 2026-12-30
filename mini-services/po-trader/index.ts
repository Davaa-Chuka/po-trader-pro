// ─── PO Trader Mini-Service (port 3030) ─────────────────────────────────────
// Orchestrates: Pocket Option live connection OR market simulation, candle
// management, signal engine, auto-trade bot, trade settlement, backtests,
// persistence to the Next.js API, and the socket.io bridge to the frontend.

import { openSync, closeSync, fsyncSync, readFileSync, renameSync, writeFileSync, unlinkSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { createServer } from 'http'
import { Server, type ServerOptions } from 'socket.io'
import type { AssetInfo, BotConfig, Candle, ServiceStatus, Signal, TradeRecord } from './src/types'
import { randomUUID } from 'node:crypto'
import { DEMO_LEDGER, RECEIPT_VERSION, signalReceiptId, DEFAULT_CONFIG } from './src/types'
import { validateSettings, confirmedSettings } from './src/config-validation'
import { PocketOptionClient } from './src/pocket-option'
import { MarketSimulator } from './src/simulator'
import { CandleManager } from './src/candle-manager'
import { forecast, type Preview } from './src/preview'
import { analyze, nextCandleOpen } from './src/signal-engine'
import { backtest, type BacktestResult } from './src/backtest'
import { calendarSnapshot, redZone, type CalendarSnapshot } from './src/calendar'
import { TelegramBridge } from './src/telegram'
import { DerivClient, DERIV_CATALOG, marketOpenNow, isFxWeekendNow, type DerivSymbolDef } from './src/deriv'
import {
  ASSET_UNIVERSE, assetName, assetCategory, assetDigits, DEFAULT_PAYOUT,
} from './src/assets'

const PORT = 3030
// Next.js API base for persistence — env-overridable so the consolidated
// production server (server.ts) can point the engine at the shared port
const NEXT_API = process.env.ENGINE_NEXT_API ?? 'http://localhost:3000/api'
const MAX_CANDLES = 2000
const SCAN_CANDLES = 500
const CODE_VERSION = RECEIPT_VERSION
function nextFetch(url: string, init: RequestInit = {}) {
  const headers = new Headers(init.headers)
  const token = process.env.PO_TRADER_INTERNAL_TOKEN
  if (token) headers.set('x-po-internal-token', token)
  return fetch(url, {signal:AbortSignal.timeout(3500),...init, headers, redirect:'error'})
}
async function boundedAck(write?:Promise<boolean>) {
  if (!write) return false
  let timer:ReturnType<typeof setTimeout>|undefined
  try {
    return await Promise.race([write,new Promise<boolean>(resolve=>{
      timer=setTimeout(()=>resolve(false),4000)
    })])
  } finally { clearTimeout(timer) }
}
function publicData<T>(value: T): T {
  return JSON.parse(JSON.stringify(value, (key,v) =>
    /ssid|token|secret|password|authorization|loginid/i.test(key) ? null : v))
}
const COOLDOWN_LOSSES = 2 // consecutive losses that trigger a cooldown
const COOLDOWN_MS = 3 * 60 * 1000 // 3-minute per-asset cooldown
const MOVERS_LOOKBACK = 15 // candles (~15 min) for top-movers ranking
const ADAPTIVE_MIN_TRADES = 8 // minimum settled bot trades before tuning an asset
const ADAPTIVE_MIN_BIN = 4 // minimum trades inside a confidence bin to trust it
const ADAPTIVE_RECOMPUTE_MS = 30_000 // throttle between recomputes
const DERIV_MOVERS_BATCH = 5 // symbols per movers-refresh round (round-robin)

// ═══════════════════════════ Trading Engine ═══════════════════════════════

const postgres = process.env.PO_TRADER_POSTGRES_URL!==undefined || /^postgres(ql)?:/.test(process.env.DATABASE_URL??'')
type PendingWrite = {journalKey?:string; durable?:boolean; path:string; body:string; id?:string; resolve:(ok:boolean)=>void}
const ledgerPaths = new Set(['/signals','/trades','/trades/settle'])

// The single engine owns this file alongside the SQLite DB. Config and tokens never enter it.
function journalPath() {
  const url=process.env.DATABASE_URL
  if (!url?.startsWith('file:')) throw Error('Local SQLite required')
  const db=url.slice(5).split('?')[0]
  if (!db || db===':memory:') throw Error('Persistent SQLite required')
  return resolve('prisma',db)+'.receipts.json'
}

async function loadJournal():Promise<PendingWrite[]> {
  if(postgres){
    const {db}=await import('../../src/lib/db')
    const rows=await db.$queryRaw<{key:string;version:string;path:string;body:string}[]>
      `SELECT "key","version","path","body" FROM "ReceiptQueue" ORDER BY "seq"`
    if(rows.some(r=>r.version!==CODE_VERSION))throw Error('Unexpected receipt version')
    return decodeJournal({version:CODE_VERSION,writes:rows}).map((item,i)=>({
      ...item,journalKey:rows[i].key,durable:true
    }))
  }
  let raw:string
  try { raw=readFileSync(journalPath(),'utf8') }
  catch (err) {
    if ((err as NodeJS.ErrnoException).code==='ENOENT') return []
    throw err
  }
  return decodeJournal(JSON.parse(raw))
}

function decodeJournal(parsed:{version:string;writes:{path:string;body:string}[]}):PendingWrite[] {
  if (parsed.version!==CODE_VERSION || !Array.isArray(parsed.writes)) throw Error('Invalid receipt journal')
  return parsed.writes.map((item:{path:string;body:string})=>{
    if (!ledgerPaths.has(item.path) || typeof item.body!=='string') throw Error('Invalid destination')
    const body=JSON.parse(item.body)
    if (!body || typeof body!=='object' || Array.isArray(body)) throw Error('Invalid receipt body')
    const id=body.id
    const reset=item.path==='/trades' && body.action==='resetSimulation' && Object.keys(body).length===1
    if (!reset && (typeof id!=='string' ||
        (item.path==='/signals' ? !id.startsWith(CODE_VERSION+':') : !/^sim-[a-zA-Z0-9-]{1,90}$/.test(id))))
      throw Error('Invalid receipt identity')
    return {path:item.path,body:item.body,id,resolve:()=>{}}
  })
}

function saveJournal(queue:PendingWrite[]) {
  const file=journalPath()
  const writes=queue.filter(item=>ledgerPaths.has(item.path)).map(({path,body})=>({path,body}))
  const temp=file+'.'+randomUUID()+'.tmp'
  try {
    const fd=openSync(temp,'wx',0o600)
    try {
      writeFileSync(fd,JSON.stringify({version:CODE_VERSION,writes}))
      fsyncSync(fd)
    } finally { closeSync(fd) }
    renameSync(temp,file)
    const dir=openSync(dirname(file),'r')
    try { fsyncSync(dir) } finally { closeSync(dir) }
  } catch (error) {
    try { unlinkSync(temp) } catch { /* renamed or never created */ }
    throw error
  }
}

function orderIdentity(trade:TradeRecord) {
  return {...DEMO_LEDGER,id:trade.id,requestId:trade.requestId,source:trade.source,
    asset:trade.asset,direction:trade.direction,signalId:trade.signalId??null,
    expirySeconds:trade.expirySeconds,openTime:trade.openTime,expiresAt:trade.expiresAt}
}

class TradingEngine {
  io: Server | null = null
  mode: 'disconnected' | 'live' | 'simulation' | 'deriv' = 'disconnected'
  config: BotConfig = { ...DEFAULT_CONFIG, adaptiveThresholds:false }
  private quotes = new Map<string, {time:number; price:number;received:number}[]>()
  private recordQuote(asset:string,price:number,time:number) {
    if (!this.assets.has(asset) || !Number.isFinite(time) || !Number.isFinite(price) ||
        price <= 0 || time > Date.now() || Date.now()-time > 5000) return false
    const history = this.quotes.get(asset) ?? []
    if (history.length && time < history[history.length-1].time) return false
    history.push({time,price,received:Date.now()})
    if (history.length > 900) history.shift()
    this.quotes.set(asset,history)
    return true
  }
  private settingsEpoch=0
  settingsBusy=false
  private settingsReady=false
  async waitForSettings():Promise<boolean>{
    for(let i=0;i<80&&!this.settingsReady;i++)await sleep(50)
    return this.settingsReady
  }
  private resetSource() {
    this.settingsEpoch++
    if (this.botRunning) this.stopBot('Source changed')
    this.config.autoTrade = false
    this.config.ssid=null;this.config.derivToken=null;this.derivToken=null
    this.lastScanBoundary = 0
    this.nextEntryAt = 0
    this.config.demoMode = true
    this.accountType = 'demo'
    this.balances = {demo:null, real:null}
    this.pendingSignals = []
    // Do not reuse signals from another feed instance in the same M1 slot.
    for (const key of this.receipts.keys()) this.restored.add(key)
    this.receipts.clear()
    this.receiptWrites.clear()
    this.signals = []
    this.quotes.clear()
    this.adaptive.clear()
    this.cooldownUntil.clear()
    this.consecLosses.clear()
    this.cooldownLogged.clear()
    this.priceEmitAt.clear()
    this.botStats = {wins:0, losses:0, draws:0, profit:0, trades:0, sessionStart:0}
    this.broadcast('trades:list',[])
    this.mgSteps.clear()
    this.logs = []
    this.backfillRequests.clear()
    this.broadcast('signals:list',[])
  }
  candles = new CandleManager(MAX_CANDLES)
  assets = new Map<string, AssetInfo>()
  po = new PocketOptionClient()
  sim = new MarketSimulator()
  deriv = new DerivClient()
  derivAuthorized = false
  derivToken: string | null = null
  derivSymbolsOk = 0
  derivMoversCursor = 0
  derivMoversTimer: ReturnType<typeof setInterval> | null = null
  derivContractTimer: ReturnType<typeof setInterval> | null = null
  derivBalanceTimer: ReturnType<typeof setInterval> | null = null
  accountType: 'demo' | 'real' = 'demo'
  balances: { demo: number | null; real: number | null } = { demo: null, real: null }
  simBalance = { demo: 10000, real: 1000 }
  trades: TradeRecord[] = []
  signals: Signal[] = []
  botRunning = false
  botStats = { wins: 0, losses: 0, draws: 0, profit: 0, trades: 0, sessionStart: 0 }
  mgSteps = new Map<string, number>()
  consecLosses = new Map<string, number>()
  cooldownUntil = new Map<string, number>()
  cooldownLogged = new Set<string>()
  pendingSignals: Signal[] = []
  logs: { ts: number; msg: string }[] = []
  chartAsset = 'EURUSD_otc'
  newsBias: Record<string, number> | null = null
  newsUpdatedAt: number | null = null
  highImpactNews = false
  // v6: per-asset adaptive thresholds — learned from settled bot trades
  adaptive = new Map<string, { threshold: number; wr: number; trades: number; adjustedAt: number }>()
  private adaptiveDirty = true
  private lastAdaptiveAt = 0
  calendar: CalendarSnapshot | null = null
  private redZoneLogged = 0
  newsTimer: ReturnType<typeof setInterval> | null = null
  botTimer: ReturnType<typeof setInterval> | null = null
  moversTimer: ReturnType<typeof setInterval> | null = null
  // daily risk manager state (resets at local midnight)
  dayKey = ''
  dayProfit = 0
  dayLimitHit: 'loss' | 'target' | null = null
  private lastScanBoundary = 0
  private deferredScan?: {
    boundary: number
    epoch: number
    source: 'live' | 'deriv'
    expiry: number
    assets: Set<string>
  }
  private nextEntryAt = 0
  requestId = Math.floor(Math.random() * 100000)
  tradeIdCounter = 0
  // v8: Telegram bridge — remote commands + outbound alerts
  tg = new TelegramBridge()

  constructor() {
    this.initAssets()
    this.wireLive()
    this.wireSim()
    this.wireDeriv()
    // host adapter: engine surface exposed to the Telegram bridge
    this.tg.boot({
      startBot: () => this.startBot(),
      stopBot: (reason?: string) => this.stopBot(reason),
      snapshot: () => this.snapshot(),
      balanceSnapshot: () => this.balanceSnapshot(),
      statsSnapshot: () => this.statsSnapshot(),
      latestSignals: () => this.signals,
      latestTrades: () => this.trades,
      log: (m: string) => this.log(m),
      broadcast: (e: string, p: unknown) => this.broadcast(e, p),
    })
  }

  // ─── Assets ────────────────────────────────────────────────────────────
  initAssets() {
    this.assets.clear()
    for (const a of ASSET_UNIVERSE) {
      this.assets.set(a.asset, {
        asset: a.asset, name: a.name, category: a.category,
        payout: this.mode === 'simulation' ? a.payout : 0, open: true,
      })
    }
  }

  /** Swap the asset universe to the Deriv catalog (mode switch). */
  initDerivAssets() {
    this.assets.clear()
    const weekend = isFxWeekendNow()
    for (const def of DERIV_CATALOG) {
      const open = marketOpenNow(def)
      this.assets.set(def.symbol, {
        asset: def.symbol,
        name: def.name,
        category: def.category,
        payout: 0,
        open,
        digits: def.digits,
        closedReason: open ? undefined : weekend
          ? 'Closed — weekend (synthetics & crypto still open 24/7)'
          : 'Market closed',
      })
    }
    this.broadcast('assets', this.assetList())
  }

  /** Refresh open/closed flags (forex weekend handling, probe results). */
  refreshDerivMarketStatus() {
    if (this.mode !== 'deriv') return
    const weekend = isFxWeekendNow()
    for (const def of DERIV_CATALOG) {
      const info = this.assets.get(def.symbol)
      if (!info) continue
      const open = marketOpenNow(def)
      info.open = open
      info.closedReason = open ? undefined : weekend
        ? 'Closed — weekend (synthetics & crypto still open 24/7)'
        : 'Market closed'
    }
    this.broadcast('assets', this.assetList())
  }

  ingestUpdateAssets(payload: unknown) {
    // Handles multiple observed shapes: array of objects, {assets:[...]},
    // or object keyed by id → {asset, payout, ...}
    let list: any[] = []
    if (Array.isArray(payload)) list = payload
    else if (payload && typeof payload === 'object') {
      const p = payload as Record<string, any>
      if (Array.isArray(p.assets)) list = p.assets
      else if (Array.isArray(p.symbol)) list = p.symbol
      else {
        list = Object.values(p).filter(v => v && typeof v === 'object' && (v.asset || v.symbol))
      }
    }
    for (const item of list) {
      try {
        const sym: string | undefined = item.asset ?? item.symbol ?? item.name
        if (typeof sym !== 'string' || !sym) continue
        const info = this.assets.get(sym)
        const payout = typeof item.payout === 'number' ? item.payout : undefined
        const open = typeof item.isavailable === 'number' ? item.isavailable === 1
          : typeof item.open === 'boolean' ? item.open : undefined
        if (info) {
          if (payout !== undefined) info.payout = Number.isFinite(payout) && payout > 0 && payout <= 100 ? payout : 0
          if (open !== undefined) info.open = open
        } else if (assetCategory(sym) || payout) {
          this.assets.set(sym, {
            asset: sym, name: assetName(sym), category: (assetCategory(sym) as AssetInfo['category']) ?? 'otc',
            payout: payout && payout > 0 && payout <= 100 ? payout : 0, open: open ?? true,
          })
        }
      } catch { /* skip malformed entry */ }
    }
    this.broadcast('assets', this.assetList())
  }

  assetList(): AssetInfo[] {
    return Array.from(this.assets.values()).map(a => ({
      ...a,
      price: this.candles.lastPrice(a.asset) || a.price,
    }))
  }

  payoutOf(asset: string): number {
    return this.assets.get(asset)?.payout ?? 0
  }

  // ─── Live mode wiring ──────────────────────────────────────────────────
  wireLive() {
    this.po.on('log', (msg: string) => this.log(`[LIVE] ${msg}`))
    this.po.on('status', status=>{if(status?.phase==='error')this.config.ssid=null;this.broadcast('po:status',status)})
    this.po.on('auth', (account) => {
      if(account!=='demo'){
        this.po.close('non-demo account rejected')
        this.broadcast('po:status',{phase:'error',error:'Only read-only DEMO data is supported in this test release'})
        return
      }
      this.mode = 'live'
      this.accountType = account
      this.log(`Authenticated — ${account.toUpperCase()} account`)
      this.config.demoMode = account === 'demo'
      this.broadcast('state', this.snapshot())
      this.po.changeSymbol(this.chartAsset,60)
      this.backfill(this.chartAsset,MAX_CANDLES)
    })
    this.po.on('authFail', (reason) => {
      this.log('Authentication failed')
      this.broadcast('state', this.snapshot())
    })
    this.po.on('balance', (balance: number, isDemo: boolean) => {
      if (this.mode!=='live'||!this.po.isAuthenticated||!Number.isFinite(balance)||balance<0)return
      if (isDemo) this.balances.demo = balance
      else this.balances.real = balance
      this.broadcast('balance', this.balanceSnapshot())
    })
    this.po.on('tick', (asset: string, price: number, epoch: number) => {
      if (this.mode !== 'live' || !this.recordQuote(asset,price,epoch*1000)) return
      const info = this.assets.get(asset)
      if (info) info.price = price
      this.candles.tick(asset, price, epoch*1000, 'broker')
      this.throttledPriceEmit(asset, price)
    })
    this.po.on('candles', (asset: string, data: [number, number, number, number, number][]) => {
      if (this.mode !== 'live' || !this.assets.has(asset)) return
      const before = this.candles.count(asset)
      this.candles.mergeHistory(asset, data, true)
      this.resolveBackfill(asset)
      if (this.candles.count(asset) !== before || before === 0) {
        if (this.chartAsset === asset) this.emitCandles(asset, 400)
      }
    })
    this.po.on('assets', (payload) => { if (this.mode === 'live') this.ingestUpdateAssets(payload) })
    this.po.on('orderOpened', (data) => this.onOrderOpened(data))
    this.po.on('orderFailed', (data) => {
      this.log('Broker order rejected')
      this.broadcast('trade:failed', {error:'Rejected'})
    })
    this.po.on('closed', (reason) => {
      if (this.mode === 'live') {
        this.mode = 'disconnected'
        this.resetSource()
        this.candles = new CandleManager(MAX_CANDLES)
        this.wireCandleClose()
        this.initAssets()
        if (this.botRunning) this.stopBot('Connection lost')
        this.broadcast('state', this.snapshot())
      }
    })
  }

  // ─── Simulation mode wiring ─────────────────────────────────────────────
  wireSim() {
    this.sim.onTick = (asset, price) => {
      if (this.mode !== 'simulation' || !this.recordQuote(asset,price,Date.now())) return
      const info = this.assets.get(asset)
      if (info) info.price = price
      this.candles.tick(asset, price, Date.now(), 'simulation')
      this.throttledPriceEmit(asset, price)
    }
    // v7: notify clients when a candle closes so the chart stays gap-free
    // (previously only the forming candle streamed — closed candles went stale
    //  client-side, which broke time→index mapping for trade markers)
    this.candles.onClose = (asset, candle) => {
      if (asset === this.chartAsset) this.broadcast('candle:closed', { asset, candle })
    }
  }

  // ─── Deriv mode wiring (live market data — free, no key needed) ─────────
  wireDeriv() {
    this.deriv.on('log', (msg: string) => this.log(`[DERIV] ${msg}`))
    this.deriv.on('connected', () => {
      this.broadcast('state', this.snapshot())
    })
    this.deriv.on('streamingMode', (enabled: boolean) => {
      this.broadcast('state', this.snapshot())
      if (!enabled) this.log('ℹ Deriv live data via ~5s polling (streams unavailable in this region)')
    })
    this.deriv.on('symbolOk', (symbol: string, digits: number) => {
      this.derivSymbolsOk++
      const info = this.assets.get(symbol)
      if (info) info.digits = digits
      // progressive asset-list updates while probing
      if (this.derivSymbolsOk % 10 === 0) this.broadcast('assets', this.assetList())
    })
    this.deriv.on('symbolBad', (symbol: string) => {
      const info = this.assets.get(symbol)
      if (info) {
        info.open = false
        info.closedReason = 'Unavailable for this account/region'
      }
    })
    this.deriv.on('authOk', (account) => {
      if (this.mode !== 'deriv') return
      this.config.demoMode = account.isVirtual
      this.derivAuthorized = true
      this.accountType = account.isVirtual ? 'demo' : 'real'
      this.balances[this.accountType] = account.balance
      this.log('Deriv account connected for data only')
      this.broadcast('state', this.snapshot())
      this.broadcast('balance', this.balanceSnapshot())
    })
    this.deriv.on('authFail', () => {
      this.derivAuthorized = false
      this.broadcast('state', this.snapshot())
    })
    this.deriv.on('balance', (balance: number) => {
      if(this.mode!=='deriv'||!this.derivAuthorized||!Number.isFinite(balance)||balance<0)return
      this.balances[this.accountType] = balance
      this.broadcast('balance', this.balanceSnapshot())
    })
    this.deriv.on('candles', (symbol: string, candles: Candle[]) => {
      if (this.mode !== 'deriv' || !this.assets.has(symbol) || !candles?.length) return
      const before = this.candles.count(symbol)
      this.candles.mergeCandles(symbol, candles, true)
      const info = this.assets.get(symbol)
      if (info) {
        info.price = this.candles.formingCandle(symbol)?.close
        // staleness detection: market may be closed despite the static calendar
        const ageSec = Date.now() / 1000 - candles[candles.length - 1].time
        if (ageSec > 180 && info.open) {
          info.open = false
          info.closedReason = 'No recent price movement — market likely closed'
        }
      }
      const after = this.candles.count(symbol)
      if (this.chartAsset === symbol) {
        if (after !== before || before === 0) this.emitCandles(symbol, 400)
        else this.broadcast('candle:forming', { asset: symbol, candle: this.candles.formingCandle(symbol) ?? null })
      }
    })
    this.deriv.on('tick', (symbol: string, price: number, epoch: number) => {
      if (this.mode !== 'deriv' || !this.recordQuote(symbol,price,epoch*1000)) return
      const info = this.assets.get(symbol)
      if (info) info.price = price
      this.throttledPriceEmit(symbol, price)
    })
    this.deriv.on('buyOk', (localId: string, contract: { contractId: number; buyPrice: number; payout: number }) => {
      const trade = this.trades.find(t => t.market === "deriv" && t.lifecycle === "REQUESTED" && t.id === localId)
      if (!trade || !Number.isSafeInteger(contract.contractId) || contract.contractId <= 0) return
      trade.lifecycle = 'ACKED'
      trade.requestId = String(contract.contractId)
      const realPayout = contract.payout > 0 && contract.buyPrice > 0
        ? Math.round(((contract.payout - contract.buyPrice) / contract.buyPrice) * 100)
        : trade.payout
      if (realPayout > 0) trade.payout = Math.min(200, realPayout)
      trade.lifecycle = 'OPEN'
      this.log(`✅ Deriv contract confirmed: #${contract.contractId} · ${trade.asset} ${trade.direction.toUpperCase()} · payout ${trade.payout}%`)
      this.broadcast('trade:opened', trade)
    })
    this.deriv.on('buyFail', (localId: string, reason: string) => {
      const idx = this.trades.findIndex(t => t.market === "deriv" && t.id === localId && t.status === 'open')
      if (idx >= 0) {
        const trade = this.trades[idx]
        trade.lifecycle = 'REJECTED'
        this.trades.splice(idx, 1)
        this.log(`❌ Deriv buy failed (${trade.asset}): ${reason.slice(0, 160)}`)
        this.broadcast('trade:failed', { id: localId, reason })
        this.broadcast('trades:list', this.trades.slice(-100))
      }
    })
    this.deriv.on('contract', (state) => this.onDerivContract(state))
    this.deriv.on('closed', (reason: string) => {
      if (this.mode !== 'deriv' || this.deriv.connected) return
      this.derivAuthorized = false
      this.resetSource()
      this.candles = new CandleManager(MAX_CANDLES)
      this.wireCandleClose()
      this.initDerivAssets()
      this.log('Deriv connection lost')
      if (this.botRunning) this.stopBot('Deriv connection lost')
      this.broadcast('state', this.snapshot())
    })
  }

  /** connectDeriv — switch to Deriv live-market mode.
   *  token optional: without one → free live data + paper trading;
   *  with token → real demo/real trading on the user's Deriv account. */
  connectDeriv(token?: string) {
    if (this.trades.some(t=>t.status === 'open')) return
    this.resetSource()
    this.po.close('switching to deriv')
    this.sim.stop()
    this.stopDerivLoops()
    this.candles = new CandleManager(MAX_CANDLES)
    this.wireCandleClose()
    this.mode = 'deriv'
    this.derivAuthorized = false
    this.derivToken = token?.trim() || null
    this.derivSymbolsOk = 0
    // No foreign trade records are imported.
    this.initDerivAssets()
    // default selection: always-open symbols on weekends, majors on weekdays
    const prefer = isFxWeekendNow()
      ? ['R_100', 'R_75', 'R_50', '1HZ100V', 'cryBTCUSD', 'JD100']
      : ['frxEURUSD', 'frxGBPUSD', 'frxUSDJPY', 'R_100', 'cryBTCUSD', 'frxXAUUSD']
    this.chartAsset = prefer[0]
    this.config.selectedAssets = [...prefer]
    this.log(`🌍 Deriv live market mode — ${DERIV_CATALOG.length} symbols (forex · crypto · synthetics 24/7 · commodities · indices)${token ? ' · API token attached' : ' · paper trading (no token)'}`)
    ;(this.config as any).derivToken = token ?? ''
    ;(this.config as any).lastPlatform = 'deriv'
    this.deriv.connect(token)
    // chart symbol gets priority: its deep-history request queues ahead of the
    // 62 symbol probes, so the chart renders immediately after connect
    this.deriv.watch(this.chartAsset, true)
    this.saveConfig()
    this.broadcast('state', this.snapshot())
    this.broadcast('balance', this.balanceSnapshot())
    this.startDerivLoops()
  }

  private wireCandleClose() {
    this.candles.onClose = (asset, candle) => {
      if (asset === this.chartAsset) this.broadcast('candle:closed', { asset, candle })
    }
  }

  private startDerivLoops() {
    this.stopDerivLoops()
    // top movers over the whole catalog (round-robin snapshot polling)
    this.derivMoversTimer = setInterval(() => {
      if (this.mode !== 'deriv' || !this.deriv.connected) return
      const available = DERIV_CATALOG.filter(d => this.deriv.isSymbolOk(d.symbol) && marketOpenNow(d))
      if (!available.length) return
      for (let i = 0; i < DERIV_MOVERS_BATCH; i++) {
        const def = available[this.derivMoversCursor % available.length]
        this.derivMoversCursor++
        if (def) {
          const manager = this.candles
          this.deriv.snapshotCandles(def.symbol,MOVERS_LOOKBACK+3).then(cs=>{
            if (manager === this.candles) manager.mergeCandles(def.symbol,cs,true)
          }).catch(() => {})
        }
      }
      this.computeMovers()
    }, 15000)
    // open contract settlement polling (authorized trading)
    this.derivContractTimer = setInterval(() => this.pollDerivContracts(), 3000)
    // balance refresh (authorized mode)
    this.derivBalanceTimer = setInterval(() => {
      if (this.mode === 'deriv' && this.deriv.authorized) this.deriv.refreshBalance().catch(() => {})
    }, 20000)
    // market status refresh (weekend transitions)
    this.derivBalanceTimer2 = setInterval(() => this.refreshDerivMarketStatus(), 60000)
  }

  private derivBalanceTimer2: ReturnType<typeof setInterval> | null = null

  private stopDerivLoops() {
    if (this.derivMoversTimer) { clearInterval(this.derivMoversTimer); this.derivMoversTimer = null }
    if (this.derivContractTimer) { clearInterval(this.derivContractTimer); this.derivContractTimer = null }
    if (this.derivBalanceTimer) { clearInterval(this.derivBalanceTimer); this.derivBalanceTimer = null }
    if (this.derivBalanceTimer2) { clearInterval(this.derivBalanceTimer2); this.derivBalanceTimer2 = null }
  }

  private onDerivContract(state: {
    contractId: number; isSold: boolean; status?: string; profit: number
    payout: number; buyPrice: number; entrySpot?: number; exitTick?: number
  }) {
    const trade = this.trades.find(t => t.market === "deriv" && t.lifecycle === "OPEN" && t.requestId === String(state.contractId))
    if (!trade || trade.status !== 'open') return
    if (!state.isSold || !Number.isFinite(state.profit) || !Number.isFinite(state.exitTick) || !(state.exitTick! > 0)) return
    trade.lifecycle = 'SETTLED'
    // settle with REAL Deriv contract outcome
    trade.status = state.profit > 0 ? 'win' : state.profit < 0 ? 'loss' : 'draw'
    trade.profit = Math.round(state.profit * 100) / 100
    trade.closePrice = state.exitTick
    this.settleDerivTrade(trade)
  }

  private async pollDerivContracts() {
    if (this.mode !== 'deriv' || !this.deriv.authorized) return
    const open = this.trades.filter(t => t.status === 'open' && /^\d+$/.test(t.requestId))
    for (const trade of open) {
      const state = await this.deriv.pollContract(parseInt(trade.requestId, 10))
      if (state) this.onDerivContract(state)
    }
  }

  private settleDerivTrade(trade: TradeRecord) {
    trade.closeTime = Date.now()
    if (trade.source === 'bot') {
      this.botStats.trades++
      this.botStats.wins += trade.status === 'win' ? 1 : 0
      this.botStats.losses += trade.status === 'loss' ? 1 : 0
      this.botStats.draws += trade.status === 'draw' ? 1 : 0
      this.botStats.profit = Math.round((this.botStats.profit + trade.profit) * 100) / 100
      this.adaptiveDirty = true
      if (this.config.martingale) {
        const step = this.mgSteps.get(trade.asset) ?? 0
        this.mgSteps.set(trade.asset, trade.status === 'loss' ? step + 1 : 0)
      }
      if (trade.status === 'loss') {
        const c = (this.consecLosses.get(trade.asset) ?? 0) + 1
        this.consecLosses.set(trade.asset, c)
        if (c >= COOLDOWN_LOSSES) {
          this.cooldownUntil.set(trade.asset, Date.now() + COOLDOWN_MS)
          this.consecLosses.set(trade.asset, 0)
          this.log(`⏸ ${trade.asset} lost ${c} in a row — cooling down ${COOLDOWN_MS / 60000}min`)
        }
      } else if (trade.status === 'win') {
        this.consecLosses.set(trade.asset, 0)
      }
    }
    this.broadcast('trade:settled', trade)
    this.tg.notifyTradeSettled(trade)
    const emoji = trade.status === 'win' ? '🟢' : trade.status === 'loss' ? '🔴' : '⚪'
    this.log(`${emoji} Deriv #${trade.requestId} ${trade.asset} ${trade.direction.toUpperCase()} ${trade.status.toUpperCase()} ${trade.profit >= 0 ? '+' : ''}${trade.profit}$`)
    this.postToNext('/trades/settle', {
      id: trade.id, status: trade.status, profit: trade.profit,
      closePrice: trade.closePrice, closeTime: new Date(trade.closeTime).toISOString(),
    }).catch(() => {})
    if (this.botRunning) {
      if (this.botStats.profit <= -Math.abs(this.config.stopLoss) && this.config.stopLoss > 0) {
        this.stopBot(`Stop-loss hit (${this.botStats.profit}$)`)
      } else if (this.botStats.profit >= Math.abs(this.config.takeProfit) && this.config.takeProfit > 0) {
        this.stopBot(`Take-profit reached (+${this.botStats.profit}$)`)
      } else if (this.botStats.trades >= this.config.maxTrades) {
        this.stopBot('Max trades reached')
      }
    }
  }

  disconnectDeriv() {
    this.deriv.disconnect()
    this.stopDerivLoops()
  }

  startSimulation() {
    if (this.mode === 'simulation') return
    this.resetSource()
    this.po.close('switching to simulation')
    this.disconnectDeriv()
    this.mode = 'simulation'
    this.accountType = 'demo'
    this.candles = new CandleManager(MAX_CANDLES)
    this.wireCandleClose()
    this.initAssets()
    this.normalizeSelectionForMode()
    if (this.chartAsset.startsWith('frx') || this.chartAsset.startsWith('cry') || this.chartAsset.startsWith('R_') || this.chartAsset.startsWith('1HZ') || this.chartAsset.startsWith('JD') || this.chartAsset.startsWith('BOOM') || this.chartAsset.startsWith('CRASH') || this.chartAsset.startsWith('stp') || this.chartAsset.startsWith('OTC_')) {
      this.chartAsset = 'EURUSD_otc'
    }
    this.sim.start()
    // seed history for all assets
    for (const a of this.assets.keys()) {
      this.seedSimulation(a)
    }
    this.broadcast('trades:list',this.trades.slice(-100))
    this.log('Simulation started — synthetic market feed active')
    this.broadcast('state', this.snapshot())
    this.emitCandles(this.chartAsset, 400)
    this.broadcast('balance', this.balanceSnapshot())
  }

  private seedSimulation(asset:string) {
    const at = Date.now()
    this.candles.seed(asset, this.sim.history(asset, MAX_CANDLES, true, at), at)
  }

  /** Reset simulated account balances to the $10,000 demo / $1,000 real defaults. */
  resetSimBalance() {
    if (this.mode !== 'simulation' || this.trades.some(t=>t.status==='open')) return
    this.simBalance = { demo: 10000, real: 1000 }
    this.log('Simulation balance reset')
    this.broadcast('balance', this.balanceSnapshot())
    this.broadcast('stats', this.statsSnapshot())
  }

  // ─── Connection control ─────────────────────────────────────────────────
  connectLive(ssid: string, region: string):boolean {
    if (!PocketOptionClient.validAuthFrame(ssid)||this.trades.some(t=>t.status === 'open')) return false
    this.resetSource()
    this.mode = 'disconnected'
    this.sim.stop()
    this.disconnectDeriv()
    this.candles = new CandleManager(MAX_CANDLES)
    this.wireCandleClose()
    this.initAssets()
    this.normalizeSelectionForMode()
    if (!this.assets.has(this.chartAsset)) this.chartAsset = 'EURUSD_otc'
    this.config.ssid = ssid
    this.config.serverRegion = region
    ;(this.config as any).lastPlatform = 'po'
    ;(this.config as any).derivToken = null
    const accepted=this.po.connect(ssid, region)
    this.broadcast('state', this.snapshot())
    void this.saveConfig().then(ok=>{if(!ok)this.log('Connection preferences not saved')})
    return accepted
  }

  /** Reset the scan selection when it references symbols from another platform. */
  private normalizeSelectionForMode() {
    const valid = this.config.selectedAssets.filter(a => this.assets.has(a))
    if (valid.length !== this.config.selectedAssets.length) {
      this.config.selectedAssets = valid.length >= 1 ? valid : DEFAULT_CONFIG.selectedAssets
    }
  }

  disconnect() {
    if (this.trades.some(t=>t.status==='open')) { this.stopBot('Pending simulation settlement'); return }
    this.resetSource()
    this.candles = new CandleManager(MAX_CANDLES)
    this.wireCandleClose()
    this.po.close('user disconnect')
    this.sim.stop()
    this.disconnectDeriv()
    this.mode = 'disconnected'
    this.initAssets()
    this.log('Disconnected')
    this.broadcast('state', this.snapshot())
  }

  setAccount(account: 'demo' | 'real') {
    // A UI toggle cannot confirm a broker account.
    if (account !== this.accountType) this.log('Account switching locked')
  }

  // ─── Chart subscription ────────────────────────────────────────────────
  setChartAsset(asset: string) {
    if (!this.assets.has(asset)) return
    const prev = this.chartAsset
    this.chartAsset = asset
    if (this.mode === 'live') {
      this.po.changeSymbol(asset, 60)
      this.backfill(asset, MAX_CANDLES)
    } else if (this.mode === 'simulation') {
      if (this.candles.count(asset) < SCAN_CANDLES) {
        this.seedSimulation(asset)
      }
    } else if (this.mode === 'deriv') {
      if (prev && prev !== asset) this.deriv.unwatch(prev)
      this.deriv.watch(asset, true) // deep history (1500 candles)
      // when the chart symbol has no history yet, emit what we have now
      this.emitCandles(asset, 400)
    }
    this.emitCandles(asset, 400)
  }

  // ─── Live candle backfill (chunked load_history_period) ────────────────
  private backfillRequests=new Map<string,{target:number;pending:boolean;attempts:number;lastCount:number;oldest:number;deadline:number;retryAfter:number}>()

  private recentHistory(asset:string) {
    const rows=this.candles.analysisWindow(asset)
    return rows.at(-1)?.time === Math.floor(Date.now()/60000)*60-60 ? rows : []
  }

  backfill(asset:string,target:number){
    if(this.mode!=='live'||!this.po.connected||!this.po.isAuthenticated||!this.assets.has(asset))return
    const count=this.recentHistory(asset).length,now=Date.now()
    target=Math.min(MAX_CANDLES,Math.max(120,target))
    if(count>=target){this.backfillRequests.delete(asset);return}
    const prior=this.backfillRequests.get(asset)
    if(prior?.pending){
      prior.target=Math.max(prior.target,target)
      if(now<prior.deadline)return
      prior.pending=false;prior.retryAfter=now+30000
      this.log('History response timed out; retry deferred')
      return
    }
    if(prior&&now<prior.retryAfter)return
    const state={target,pending:true,attempts:0,lastCount:count,oldest:0,deadline:0,retryAfter:0}
    this.backfillRequests.set(asset,state)
    this.sendBackfill(asset,state)
  }

  private sendBackfill(asset:string,state:{target:number;pending:boolean;attempts:number;lastCount:number;oldest:number;deadline:number;retryAfter:number}){
    state.attempts++
    const rows=this.recentHistory(asset)
    state.lastCount=rows.length
    state.oldest=rows[0]?.time??Math.floor(Date.now()/1000)
    state.deadline=Date.now()+15000
    // Overlap one row so the preceding page can prove its trailing close.
    this.po.loadHistory(asset,Math.min(state.oldest+60,Math.floor(Date.now()/1000)),7200,60)
  }

  private resolveBackfill(asset:string){
    const state=this.backfillRequests.get(asset)
    if(!state?.pending||this.mode!=='live'||!this.po.isAuthenticated)return
    const rows=this.recentHistory(asset),count=rows.length,oldest=rows[0]?.time
    if(count>=state.target){this.backfillRequests.delete(asset);return}
    if(state.attempts>=8||count<=state.lastCount||oldest==null||oldest>=state.oldest){
      state.pending=false;state.retryAfter=Date.now()+30000
      this.log('History response did not extend closed candles; retry deferred')
      return
    }
    this.sendBackfill(asset,state)
  }

  // ─── Price emit throttling ──────────────────────────────────────────────
  private priceEmitAt = new Map<string, number>()
  private throttledPriceEmit(asset: string, price: number) {
    const now = Date.now()
    const last = this.priceEmitAt.get(asset) ?? 0
    if (now - last < 400) return
    if (asset === this.chartAsset || this.isScanAsset(asset)) {
      this.priceEmitAt.set(asset, now)
      this.broadcast('price', { asset, price, source:this.mode, time:this.quotes.get(asset)?.at(-1)?.time })
    }
  }

  isScanAsset(asset: string): boolean {
    return this.config.selectedAssets.includes(asset)
  }

  // ─── Balance ────────────────────────────────────────────────────────────
  balanceSnapshot() {
    if (this.mode === 'deriv') {
      // Market data without an authorized account has no account balance.
      const balance = this.derivAuthorized
        ? (this.balances[this.accountType] ?? this.deriv.account?.balance ?? 0)
        : 0
      return {
        balance, accountType: this.accountType, mode: this.mode,
        demoBalance: this.derivAuthorized ? (this.accountType === 'demo' ? balance : null) : null,
        realBalance: this.derivAuthorized ? (this.accountType === 'real' ? balance : null) : null,
      }
    }
    const balance = this.mode === 'simulation'
      ? this.simBalance[this.accountType]
      : this.balances[this.accountType] ?? 0
    return {
      balance, accountType: this.accountType, mode: this.mode,
      demoBalance: this.mode === 'simulation' ? this.simBalance.demo : this.balances.demo,
      realBalance: this.mode === 'simulation' ? null : this.balances.real,
    }
  }

  adjustSimBalance(delta: number) {
    if (this.mode === 'simulation' || (this.mode === 'deriv' && !this.derivAuthorized)) {
      this.simBalance[this.accountType] = Math.max(0,Math.round((this.simBalance[this.accountType] + delta)*100)/100)
      this.broadcast('balance', this.balanceSnapshot())
    }
  }

  currentBalance(): number {
    const snap = this.balanceSnapshot()
    return snap.balance ?? 0
  }

  // ─── Signals ────────────────────────────────────────────────────────────
  // v6 — per-asset adaptive threshold: the base config threshold is the floor;
  // assets whose live results underperform get a raised bar, overachievers get
  // a small discount. Recomputed from settled bot trades (DB-warmed at boot).
  effectiveThreshold(asset: string): number {
    if (!this.config.adaptiveThresholds) return this.config.minConfidence
    const a = this.adaptive.get(asset)
    return a ? a.threshold : this.config.minConfidence
  }

  adaptiveList() {
    return Array.from(this.adaptive.entries()).map(([asset, a]) => ({
      asset, threshold: a.threshold, baseThreshold: this.config.minConfidence,
      winRate: a.wr, sampleSize: a.trades, lastAdjustedAt: a.adjustedAt,
    }))
  }

  recomputeAdaptive(reason = 'update'): void {
    if (!this.config.adaptiveThresholds) {
      if (this.adaptive.size) { this.adaptive.clear(); this.broadcast('adaptive', { reason, list: [] }) }
      return
    }
    const base = this.config.minConfidence
    const breakeven = 100 / (100 + DEFAULT_PAYOUT) * 100 // ~52.1% at 92% payout
    const byAsset = new Map<string, TradeRecord[]>()
    for (const t of this.trades) {
      if (t.source !== 'bot' || t.status === 'open' || t.status === 'draw' || !t.confidence) continue
      const list = byAsset.get(t.asset) ?? []
      list.push(t); byAsset.set(t.asset, list)
    }
    for (const [asset, list] of byAsset) {
      const decided = list.length
      if (decided < ADAPTIVE_MIN_TRADES) { this.adaptive.delete(asset); continue }
      const winsOf = (subset: TradeRecord[]) => {
        const w = subset.filter(t => t.status === 'win').length
        const l = subset.filter(t => t.status === 'loss').length
        return { w, l, wr: w + l > 0 ? (w / (w + l)) * 100 : 0 }
      }
      const overall = winsOf(list)
      let chosen = base
      // walk up in +5 steps until the surviving subset clears breakeven + 2pp
      for (const thr of [base + 5, base + 10, base + 15]) {
        const subset = list.filter(t => t.confidence >= thr)
        const s = winsOf(subset)
        if (s.w + s.l >= ADAPTIVE_MIN_BIN && s.wr >= breakeven + 2) { chosen = thr; break }
      }
      // proven loser with no rescue bin → max caution (base + 15)
      if (chosen === base && overall.wr < breakeven && decided >= ADAPTIVE_MIN_TRADES) chosen = base + 15
      // overachiever discount: strong WR across a decent sample → trust it more
      if (chosen === base && overall.wr >= 62 && decided >= 10 && base > 55) {
        const lower = list.filter(t => t.confidence >= base - 5)
        const s = winsOf(lower)
        if (s.w + s.l >= ADAPTIVE_MIN_BIN && s.wr >= breakeven + 4) chosen = base - 5
      }
      chosen = Math.max(50, Math.min(90, Math.round(chosen)))
      const prev = this.adaptive.get(asset)
      if (!prev || prev.threshold !== chosen) {
        if (prev) {
          this.log(`🎯 ADAPTIVE ${asset}: threshold ${prev.threshold}% → ${chosen}% (WR ${Math.round(overall.wr)}% over ${decided} trades${chosen > base ? ' — underperforming, raising bar' : chosen < base ? ' — overachieving, easing bar' : ''})`)
        }
        this.adaptive.set(asset, { threshold: chosen, wr: Math.round(overall.wr), trades: decided, adjustedAt: Date.now() })
      } else {
        this.adaptive.set(asset, { ...prev, wr: Math.round(overall.wr), trades: decided })
      }
    }
    for (const asset of Array.from(this.adaptive.keys())) {
      if (!byAsset.has(asset)) this.adaptive.delete(asset)
    }
    this.adaptiveDirty = false
    this.lastAdaptiveAt = Date.now()
    this.broadcast('adaptive', { reason, list: this.adaptiveList() })
  }

  refreshCalendar(): void {
    this.calendar = calendarSnapshot()
    this.broadcast('calendar', this.calendar)
  }

  newsBiasForAsset(asset: string): number | null {
    if (!this.newsBias) return null
    const cur = asset.toUpperCase()
    const get = (c: string) => this.newsBias?.[c] ?? 0
    let bias = 0, parts = 0
    if (cur.includes('EUR')) { bias += get('EUR'); parts++ }
    if (cur.includes('USD')) { bias -= get('USD'); parts++ }
    if (cur.includes('GBP')) { bias += get('GBP'); parts++ }
    if (cur.includes('JPY')) { bias += get('JPY'); parts++ }
    if (cur.includes('AUD')) { bias += get('AUD'); parts++ }
    if (cur.includes('CAD')) { bias += get('CAD'); parts++ }
    if (cur.includes('CHF')) { bias += get('CHF'); parts++ }
    if (cur.includes('NZD')) { bias += get('NZD'); parts++ }
    if (cur.includes('BTC')) { bias += get('CRYPTO'); parts++ }
    if (cur.includes('ETH')) { bias += get('CRYPTO'); parts++ }
    if (cur.includes('XAU') || cur.includes('GOLD')) { bias += get('GOLD'); parts++ }
    if (cur.includes('OIL') || cur.includes('BRENT')) { bias += get('OIL'); parts++ }
    return parts ? Math.max(-1, Math.min(1, bias / Math.sqrt(parts))) : null
  }

  private receipts = new Map<string,Signal>()
  private receiptWrites = new Map<string,Promise<boolean>>()
  private restored = new Set<string>()

  // Read-only shadow analysis. Never registers a signal or calls an order API.
  async dualComparison(asset:string) {
    // Lazy import keeps the existing order/scanner startup and tests independent.
    const { compareDualResearch }=await import('./src/dual-comparison')
    const now=Date.now()
    if(this.accountType!=='demo'||this.mode==='disconnected'||asset!==this.chartAsset||
       !this.assets.get(asset)?.open||(this.mode==='live'&&(!this.po.connected||!this.po.isAuthenticated))||
       (this.mode==='deriv'&&!this.deriv.connected)) return null
    const quote=this.quotes.get(asset)?.at(-1)
    if(!quote||quote.time>now||now-quote.time>5000)return null
    return compareDualResearch(this.candles.analysisWindow(asset).slice(-500),asset,this.mode,now,this.effectiveThreshold(asset))
  }

  scanAsset(asset: string): Signal | null {
    if (!this.ledgerReady || this.settingsBusy || this.queueError) return null
    if ((this.cooldownUntil.get(asset) ?? 0)>Date.now() || (this.config.newsFilter && redZone())) return null
    if (this.mode === 'disconnected' || !this.assets.get(asset)?.open || (this.mode === 'deriv' && !this.deriv.connected)) return null
    if(this.mode==='live'&&(!this.po.connected||!this.po.isAuthenticated))return null
    if (this.mode === 'deriv') {
      const info = this.assets.get(asset)
      if (!info?.open) return null
    }
    const window = this.candles.analysisWindow(asset)
    const last = window[window.length-1]
    if (window.length < 120 || !last || last.time !== Math.floor(Date.now()/60000)*60-60) {
      if (this.mode === 'live') this.backfill(asset, SCAN_CANDLES)
      if (this.mode === 'deriv') this.deriv.watch(asset, true)
      return null
    }
    if(this.mode==='live'){
      const quote=this.quotes.get(asset)?.at(-1)
      if(!quote||quote.time>Date.now()||Date.now()-quote.time>5000)return null
    }
    const boundary = (last.time+60)*1000
    if (Date.now() >= boundary+this.config.expirySeconds*1000) return null
    const id = signalReceiptId(this.mode,this.accountType,asset,boundary,this.config.expirySeconds)
    if (this.restored.has(id)) return null
    const prior=this.receipts.get(id)
    if (prior) return prior.confidence >= this.effectiveThreshold(asset) ? prior : null
    const bias = this.newsBiasForAsset(asset)

    const { signal } = analyze(window, asset, this.payoutOf(asset), {
      minConfidence: this.effectiveThreshold(asset),
      expirySeconds: this.config.expirySeconds,
      newsBias: bias,
      useNewsFilter: this.config.newsFilter,
      asOfMs: (last.time + 60)*1000,
    })
    if (signal) {
      if (this.config.newsFilter && this.highImpactNews && signal.confidence < this.config.minConfidence+5) return null
      signal.id = id
      // Replay uses the decision boundary. Delivery must still be current
      // after computation, including when a scan straddles a minute.
      signal.createdAt = Date.now()
      if (signal.createdAt < boundary || signal.createdAt >= Math.min(boundary+60000,signal.expiresAt)) return null
      if (this.mode === 'live') {
        const quote = this.quotes.get(asset)?.at(-1)
        if (!quote || signal.createdAt - quote.time > 5000) return null
      }
      signal.provenance = {source:this.mode,mode:this.accountType,version:CODE_VERSION,expirySeconds:signal.expirySeconds,payoutVerified:false}
      if (this.mode !== 'simulation') signal.payout = 0
    }
    return signal
  }

  registerSignal(signal:Signal) {
    const provenance=signal.provenance
    if (!provenance || this.receipts.has(signal.id)) return
    for (const [id,prior] of this.receipts) {
      if (prior.expiresAt <= Date.now()) {
        this.receipts.delete(id)
        this.receiptWrites.delete(id)
      }
    }
    this.receipts.set(signal.id,signal)
    const write=this.postToNext('/signals',{
      id:signal.id, market:provenance.source,accountMode:provenance.mode,engineVersion:provenance.version,
      asset:signal.asset,direction:signal.direction,confidence:signal.confidence,expirySeconds:signal.expirySeconds,
      price:signal.price,createdAt:signal.createdAt,entryAt:signal.entryAt,expiresAt:signal.expiresAt,
      candleAt:signal.entryAt-60000,
      indicators:JSON.stringify({...signal.components,_provenance:provenance,_reasons:signal.reasons,
        _regime:signal.regime,_price:signal.price,_payout:signal.payout}),
    })
    this.receiptWrites.set(signal.id,write)
    void write.then(ok=>{
      if (ok && this.receipts.get(signal.id)===signal && Date.now()<signal.expiresAt) {
        this.signals.push(signal)
        if(this.signals.length>100) this.signals.shift()
        this.broadcast('signal',signal)
        this.tg.notifySignal(signal)
      }
    })
  }

  receiptSaved(id:string) { return this.receiptWrites.get(id) }

  // ─── Daily risk manager ──────────────────────────────────────────────
  // Tracks local simulation P/L by UTC settlement day across bot and
  // manual). When dailyStopLoss / dailyProfitTarget (config, $) is breached
  // the bot halts itself with a clear reason — protecting real accounts from
  // runaway sessions. 0 disables a limit.
  private ensureDayRolled() {
    const key = new Date(Date.now()).toISOString().slice(0, 10)
    if (key !== this.dayKey) {
      this.dayKey = key
      this.dayProfit = 0
      this.dayLimitHit = null
    }
  }

  dailyPnl(): number {
    this.ensureDayRolled()
    // Simulation only. Realized amounts are accumulated on settlement in UTC.
    return this.mode === 'simulation' ? this.dayProfit : 0
  }

  private checkDailyLimits(): 'loss' | 'target' | null {
    const pnl = this.dailyPnl()
    if (this.config.dailyStopLoss > 0 && pnl <= -Math.abs(this.config.dailyStopLoss)) return 'loss'
    if (this.config.dailyProfitTarget > 0 && pnl >= Math.abs(this.config.dailyProfitTarget)) return 'target'
    return null
  }

  // ─── Bot loop ───────────────────────────────────────────────────────────
  startBot() {
    if (this.botRunning) return true
    if (this.mode === 'disconnected') {
      this.log('Cannot start bot: not connected')
      return false
    }
    this.ensureDayRolled()
    const preHit = this.checkDailyLimits()
    if (preHit) {
      const pnl = this.dailyPnl()
      this.log(`⛔ Cannot start — daily ${preHit === 'loss' ? 'stop-loss' : 'profit target'} already ${preHit === 'loss' ? 'hit' : 'reached'} (${pnl >= 0 ? '+' : ''}${pnl}$ today). Adjust the limit to continue.`)
      return false
    }
    this.botRunning = true
    this.botStats = { wins: 0, losses: 0, draws: 0, profit: 0, trades: 0, sessionStart: Date.now() }
    this.pendingSignals = []
    this.log(this.config.autoTrade ? 'Simulation auto-trade started' : 'Signal-only scan started')
    this.broadcast('bot:status', { running: true })
    this.tg.notifyBotStatus(true)
    if (!this.botTimer) {
      this.botTimer = setInterval(() => this.botTick(), 1000)
    }
    return true
  }

  stopBot(reason?: string) {
    this.invalidatePreviews('Scanner stopped')
    this.botRunning = false
    this.deferredScan = undefined
    this.pendingSignals = []
    this.log(`🛑 Auto-trade bot STOPPED${reason ? ` — ${reason}` : ''}`)
    this.broadcast('bot:status', { running: false, reason })
    this.tg.notifyBotStatus(false, reason)
    if (this.botTimer && this.mode === 'disconnected') {
      clearInterval(this.botTimer)
      this.botTimer = null
    }
  }

  previews: Preview[] = []

  private invalidatePreviews(reason:string) {
    if (!this.previews.some(p=>p.state==='preview')) return
    this.previews=this.previews.map(p=>p.state==='preview'
      ? {...p,state:'invalidated',reason,changedAt:Date.now()} : p)
    this.broadcast('preview:list',this.previews)
  }

  private previewTick(now:number) {
    const minute=Math.floor(now/60000)*60000
    const asOf=minute+40000, entryAt=minute+60000
    const expirySeconds=this.config.expirySeconds
    const blocked=(asset:string)=>!this.ledgerReady || this.settingsBusy || !!this.queueError ||
      !this.assets.get(asset)?.open || this.mode==='disconnected' ||
      (this.mode==='live' && (!this.po.connected || !this.po.isAuthenticated)) ||
      (this.mode==='deriv' && !this.deriv.connected) ||
      (this.cooldownUntil.get(asset)??0)>now || (this.config.newsFilter && !!redZone())
    let changed=false
    this.previews=this.previews.map(p=>{
      if(p.state!=='preview')return p
      const q=this.quotes.get(p.asset)?.at(-1)
      if(now>=p.entryAt){
        changed=true
        return {...p,state:'ended',changedAt:now}
      }
      if(p.decision!=='WAIT' && (blocked(p.asset)||!q||now-q.time>5000)){
        changed=true
        return {...p,state:'invalidated',changedAt:now,reason:'Feed or guard changed'}
      }
      return p
    })
    if(now>=asOf && now<asOf+1500 && this.previews[0]?.entryAt!==entryAt && this.mode!=='disconnected'){
      const source=this.mode, mode=this.accountType
      this.previews=[...new Set(this.config.selectedAssets)].map(asset=>{
        const minConfidence=Math.max(this.effectiveThreshold(asset),this.config.newsFilter && this.highImpactNews?this.config.minConfidence+5:0)
        const decision=blocked(asset)?{decision:'WAIT' as const,reason:'Feed or risk guard'}:
          forecast(this.candles.analysisWindow(asset,asOf),this.quotes.get(asset)??[],{
            minConfidence,expirySeconds,asOfMs:asOf,newsBias:this.newsBiasForAsset(asset),useNewsFilter:this.config.newsFilter})
        return {id:'preview:'+signalReceiptId(source,mode,asset,entryAt,expirySeconds),
          asset,source,mode,asOf,createdAt:Date.now(),entryAt,expirySeconds,
          expiresAt:entryAt+expirySeconds*1000,state:'preview',...decision}
      })
      changed=true
    }
    if(changed)this.broadcast('preview:list',this.previews)
  }

  private botTick() {
    if (!this.botRunning) return
    const nowMs = Date.now()
    const periodMs = 60000
    const phaseMs = nowMs % periodMs

    // daily risk guard (cheap check every tick — catches manual trades too)
    this.ensureDayRolled()
    const hit = this.checkDailyLimits()
    if (hit) {
      const pnl = this.dailyPnl()
      this.dayLimitHit = hit
      this.stopBot(hit === 'loss'
        ? `DAILY STOP-LOSS HIT (${pnl}$ realized today)`
        : `DAILY PROFIT TARGET REACHED (+${pnl}$ today — bank it!)`)
      return
    }

    this.previewTick(nowMs)
    // Allow initial rollover ticks, scan once per closed M1 boundary.
    if (phaseMs >= 500 && phaseMs < 5000) {
      const boundaryMs = Math.floor(nowMs / periodMs) * periodMs
      if (this.ledgerReady && this.lastScanBoundary !== boundaryMs) {
        this.lastScanBoundary = boundaryMs
        this.runScan(boundaryMs)
      }
    }
    this.finishDeferredScan(nowMs)
    // entry phase — execute pending signals once the boundary is reached
    if (this.nextEntryAt > 0 && nowMs >= this.nextEntryAt) {
      this.nextEntryAt = 0
      this.executePending()
    }
    // settle expired trades
    this.settleDueTrades()
    // v6: adaptive thresholds recompute (throttled, on-change after settlements)
    if (this.adaptiveDirty && nowMs - this.lastAdaptiveAt > ADAPTIVE_RECOMPUTE_MS) {
      this.recomputeAdaptive()
    }
  }

  private scanDataReady(asset:string, now:number) {
    if (this.mode === 'live') {
      const quote = this.quotes.get(asset)?.at(-1)
      if (!quote || quote.time > now || now - quote.time > 5000) return false
    }
    return this.recentHistory(asset).length >= 120
  }

  // The existing one-second bot clock rechecks only missing inputs. Consume
  // each pair before analysis, without issuing another history request.
  private finishDeferredScan(now:number) {
    const pending = this.deferredScan
    if (!pending) return
    if (!this.botRunning || this.config.autoTrade || this.settingsBusy ||
        pending.epoch !== this.settingsEpoch || pending.source !== this.mode ||
        pending.expiry !== this.config.expirySeconds || now < pending.boundary ||
        now >= pending.boundary + Math.min(60,pending.expiry)*1000) {
      this.deferredScan = undefined
      return
    }
    for (const asset of pending.assets) {
      if (!this.scanDataReady(asset,now)) continue
      pending.assets.delete(asset)
      if (!this.config.selectedAssets.includes(asset)) continue
      const signal = this.scanAsset(asset)
      if (signal && !signal.acted && signal.entryAt === pending.boundary && !this.receipts.has(signal.id)) {
        this.registerSignal(signal)
      }
    }
    if (!pending.assets.size) this.deferredScan = undefined
  }

  private runScan(boundaryMs: number) {
    this.deferredScan = undefined
    // red-zone guard: pause entries entirely around scheduled market shocks
    const rz = redZone()
    if (rz && this.config.newsFilter) {
      if (Date.now() - this.redZoneLogged > 60_000) {
        this.redZoneLogged = Date.now()
        this.log(`⛔ RED ZONE — ${rz.name} · skipping entries this cycle (whipsaw avoidance)`)
      }
      this.broadcast('scan', {
        ts: Date.now(), scanned: this.config.selectedAssets.length, signals: 0,
        threshold: this.config.minConfidence, redZone: rz.name, best: null,
      })
      this.pendingSignals = []
      return
    }
    // freshen data in live mode (deriv polls continuously — nothing to do)
    if (this.mode === 'live') {
      for (const a of this.config.selectedAssets) {
        const nowTs = Math.floor(Date.now() / 1000)
        // A short refresh covers normal rollover. Request deep history
        // instead when the cache already had a gap before this minute.
        const rows = this.candles.analysisWindow(a)
        if (this.candles.count(a) < SCAN_CANDLES || rows.length < 120 ||
            (rows.at(-1)?.time ?? 0) < boundaryMs/1000 - 120) this.backfill(a, SCAN_CANDLES)
        else this.po.loadHistory(a, nowTs, 300, 60)
      }
    }
    if (this.mode === 'deriv') {
      // make sure every scan asset is watched (chart + selection)
      for (const a of this.config.selectedAssets) {
        if (this.recentHistory(a).length < 120) this.deriv.watch(a,true)
        else if (!this.deriv.watchedSymbols.includes(a)) this.deriv.watch(a, this.candles.count(a) < SCAN_CANDLES)
      }
    }
    const newsBlock = this.config.newsFilter && this.highImpactNews
    if (newsBlock) {
      this.log('⚠ High-impact news window — raising confidence bar by +5% this cycle')
    }
    if ((this.mode === 'live' || this.mode === 'deriv') && !this.config.autoTrade && !this.settingsBusy) {
      this.deferredScan = {boundary:boundaryMs, epoch:this.settingsEpoch, source:this.mode,
        expiry:this.config.expirySeconds, assets:new Set()}
    }
    const found: Signal[] = []
    let bestAsset = '', bestConf = 0, bestDir: 'call' | 'put' = 'call', scanned = 0
    for (const asset of this.config.selectedAssets) {
      scanned++
      // per-asset cooldown after consecutive losses (risk management)
      const cd = this.cooldownUntil.get(asset) ?? 0
      if (Date.now() < cd) {
        if (!this.cooldownLogged.has(asset)) {
          this.cooldownLogged.add(asset)
          this.log(`⏸ ${asset} in cooldown until ${new Date(cd).toLocaleTimeString([], { hour12: false })} — skipping scan`)
        }
        continue
      } else if (this.cooldownLogged.has(asset)) {
        this.cooldownLogged.delete(asset) // cooldown over — allow future logging
      }
      if (this.deferredScan && !this.scanDataReady(asset,Date.now())) {
        this.deferredScan.assets.add(asset)
        continue
      }
      const signal = this.scanAsset(asset)
      if (signal) {
        if (newsBlock && signal.confidence < this.config.minConfidence + 5) continue
        if (signal.entryAt !== boundaryMs || signal.acted) continue
        this.registerSignal(signal)
        found.push(signal)
      }
      if (signal && signal.confidence > bestConf) {
        bestAsset=asset; bestConf=signal.confidence; bestDir=signal.direction
      }
    }
    this.broadcast('scan', {
      ts: Date.now(), scanned, signals: found.length, threshold: this.config.minConfidence,
      best: bestAsset ? { asset: bestAsset, confidence: bestConf, direction: bestDir } : null,
    })
    if (found.length) {
      this.pendingSignals = this.config.autoTrade && this.mode === 'simulation' ? found : []
      this.nextEntryAt = this.pendingSignals.length ? boundaryMs : 0
      this.log('Scan complete, signals: ' + found.length)
    } else {
      this.pendingSignals = []
    }
  }

  private executePending() {
    if (!this.pendingSignals.length) return
    if (!this.botRunning || !this.config.autoTrade || this.mode !== 'simulation') { this.pendingSignals = []; return }
    const openCount = this.trades.filter(t => t.status === 'open').length
    let slots = this.config.maxConcurrent - openCount
    if (slots <= 0) {
      this.log('Max concurrent trades reached — skipping entries')
      this.pendingSignals = []
      return
    }
    if (this.botStats.trades >= this.config.maxTrades) {
      this.stopBot('Max trades reached')
      return
    }
    for (const sig of this.pendingSignals) {
      if (slots <= 0) break
      if (Date.now() - sig.entryAt > 1500) continue // stale
      if (!this.placeTrade(sig.asset, sig.direction, this.botAmount(sig.asset, sig.confidence), sig.expirySeconds, 'bot', sig.confidence, sig)) continue
      sig.acted = true
      slots--
    }
    this.pendingSignals = []
  }

  private botAmount(asset: string, confidence = 0): number {
    let amount = this.config.tradeAmount
    if (this.config.martingale) {
      const step = this.mgSteps.get(asset) ?? 0
      if (step > 0) amount = this.config.tradeAmount * Math.pow(this.config.mgFactor, Math.min(step, this.config.mgMaxSteps))
    } else if (this.config.dynamicStake && confidence > 0) {
      // Kelly-lite confidence boost: scale the base stake with the edge above
      // the entry threshold, modulated by payout. Conservative: at most ×2.5
      // the base stake even for 95% confidence at 92% payout.
      const payout = this.payoutOf(asset)
      const edge = Math.max(0, confidence - this.config.minConfidence) // 0..30
      const boost = 1 + (edge / 100) * (payout / 40) // e.g. conf 85 / thr 65 / payout 92 → ×1.46
      amount = this.config.tradeAmount * Math.min(2.5, Math.max(1, boost))
    }
    return Math.round(amount * 100) / 100
  }

  // ─── Trades ─────────────────────────────────────────────────────────────
  placeTrade(asset: string, direction: 'call' | 'put', amount: number, expirySeconds: number, source: 'bot' | 'manual', confidence = 0, signal?: Signal): TradeRecord | null {
    // Broker submissions remain locked until an authenticated order ledger exists.
    const now = Date.now()
    if (!this.ledgerReady || this.settingsBusy || this.resetting || this.queueError || !this.config.autoTrade ||
        this.mode !== 'simulation' || this.accountType !== 'demo' ||
        !Number.isFinite(this.payoutOf(asset)) || this.payoutOf(asset)<=0 || this.payoutOf(asset)>100 ||
        !this.assets.get(asset)?.open || !['call','put'].includes(direction) ||
        !Number.isFinite(amount) || amount < 0.1 || amount > 1000 || Math.round(amount*100)/100!==amount ||
        ![30,60,120,300].includes(expirySeconds) || this.checkDailyLimits() ||
        (source === 'bot' && (!this.botRunning || !this.config.autoTrade || !signal))) return null
    if (signal && (signal.acted || signal.provenance?.source !== this.mode ||
        this.receipts.get(signal.id)!==signal || signal.direction!==direction || signal.asset!==asset ||
        signal.expirySeconds!==expirySeconds || signal.confidence!==confidence ||
        now < signal.entryAt || now - signal.entryAt > 1500 || now >= signal.expiresAt)) return null
    const history = this.quotes.get(asset)
    const quote = history?.[history.length-1]
    if (!quote || quote.time>now || now-quote.time > 2000 || (signal && quote.time < signal.entryAt)) return null
    const price = quote.price
    const open = this.trades.filter(t=>t.status==='open')
    const reserved = open.reduce((sum,t)=>sum+t.amount,0)
    if (open.length >= this.config.maxConcurrent || reserved+amount > this.currentBalance() ||
        this.trades.some(t=>t.asset===asset && now-t.openTime < 1000) ||
        (this.config.dailyStopLoss > 0 && this.dailyPnl()-reserved-amount < -this.config.dailyStopLoss) ||
        (source === 'bot' && (this.botStats.trades+open.length >= this.config.maxTrades ||
          (this.config.stopLoss > 0 && this.botStats.profit-reserved-amount < -this.config.stopLoss)))) return null
    const requestId = randomUUID()
    const trade: TradeRecord = {
      id:'sim-'+requestId, ...DEMO_LEDGER, signalId:signal?.id ?? null,
      quoteAt:quote.time,expiresAt:now+expirySeconds*1000,
      asset, direction, amount, lifecycle:'REQUESTED',
      payout: this.payoutOf(asset),
      expirySeconds,
      openPrice: price,
      openTime: now,
      status: 'open',
      profit: 0,
      confidence,
      isDemo: this.accountType === 'demo',
      requestId: String(requestId),
      source,
      // v8: signal snapshot so the trade-detail dialog can show the full breakdown
      signal: signal ? { components: signal.components, reasons: signal.reasons, regime: signal.regime } : undefined,
    }
    this.trades.push(trade)
    if (signal) signal.acted = true
    if (this.trades.length > 300) {
      const settled = this.trades.findIndex(t=>t.status!=='open')
      if (settled >= 0) this.trades.splice(settled,1)
    }
    const saved=this.postToNext('/trades',{...trade,lifecycle:'OPEN'}).then(ok=>{
      if (!ok) return false
      trade.lifecycle='OPEN'
      this.broadcast('trade:opened',trade)
      this.tg.notifyTradeOpened(trade)
      this.log('Simulation order recorded: '+trade.id)
      if (signal) this.broadcast('signal:updated',signal)
      return true
    })
    this.orderWrites.set(trade.id,saved)
    void saved.finally(()=>this.orderWrites.delete(trade.id))
    return trade
  }

  private onOrderOpened(data: Record<string, unknown>) {
    // reconcile openPrice from server if provided
    const requestId = data.requestId != null ? String(data.requestId) : null
    const trade = requestId ? this.trades.find(t => t.market==='live' && t.requestId === requestId && t.status === 'open') : null
    if (trade) {
      const serverPrice = data.openPrice ?? data.price
      if (typeof serverPrice === 'number' && serverPrice > 0) trade.openPrice = serverPrice
      const serverId = data.id ?? data.openOrderId
      if (serverId != null) trade.requestId = String(serverId)
      this.broadcast('trade:opened', trade)
      this.log(`✅ Order confirmed by server: ${trade.asset} ${trade.direction.toUpperCase()} @ ${trade.openPrice}`)
    } else {
      this.log('Ignored unknown broker acknowledgement')
    }
  }

  private settling=new Set<string>()
  private orderWrites=new Map<string,Promise<boolean>>()
  orderSaved(id:string) { return this.orderWrites.get(id) }
  settleDueTrades() {
    const now = Date.now()
    for (const trade of this.trades) {
      if (trade.status !== 'open' || trade.market !== 'simulation' || this.mode !== 'simulation' || trade.lifecycle !== 'OPEN') continue
      const expiry = trade.openTime + trade.expirySeconds*1000
      if (now < expiry || this.settling.has(trade.id)) continue
      const quote = this.quotes.get(trade.asset)?.slice().reverse().find(q=>q.time <= expiry)
      if (!quote || expiry-quote.time > 2000) {
        trade.lifecycle = 'UNKNOWN'
        trade.resolution='missing-expiry-quote'
        void this.postToNext('/trades/settle',{...orderIdentity(trade),lifecycle:'UNKNOWN',resolution:trade.resolution})
        this.broadcast('trade:updated',trade)
        continue
      }
      this.settling.add(trade.id)
      void this.settleTrade(trade,quote.price,quote.time).finally(()=>this.settling.delete(trade.id))
    }
  }

  async settleTrade(trade:TradeRecord,closePrice:number,exitQuoteAt:number) {
    if (this.mode !== 'simulation' || trade.market !== 'simulation' || trade.lifecycle !== 'OPEN' ||
        trade.status !== 'open' || !Number.isFinite(closePrice) || closePrice<=0) return
    const delta=(closePrice-trade.openPrice)*(trade.direction==='call'?1:-1)
    const status=delta===0?'draw':delta>0?'win':'loss'
    const profit=delta===0?0:delta>0?Math.round(trade.amount*trade.payout)/100:-trade.amount
    const closeTime=trade.openTime+trade.expirySeconds*1000
    const saved=await this.postToNext('/trades/settle',{...orderIdentity(trade),lifecycle:'SETTLED',status,profit,closePrice,exitQuoteAt,closeTime})
    if (!saved) return
    Object.assign(trade,{lifecycle:'SETTLED',profit,closePrice,exitQuoteAt,closeTime})
    trade.status=status
    this.ensureDayRolled()
    if (new Date(closeTime).toISOString().slice(0,10)===this.dayKey) this.dayProfit = Math.round((this.dayProfit + trade.profit)*100)/100
    if (this.mode === 'simulation') {
      // stake was not deducted upfront; net effect: -amount on loss, +payout on win
      this.adjustSimBalance(trade.status === 'win' ? trade.profit : trade.status === 'loss' ? -trade.amount : 0)
    }

    // update stats & martingale
    if (trade.source === 'bot') {
      this.botStats.trades++
      this.botStats.wins += trade.status === 'win' ? 1 : 0
      this.botStats.losses += trade.status === 'loss' ? 1 : 0
      this.botStats.draws += trade.status === 'draw' ? 1 : 0
      this.botStats.profit = Math.round((this.botStats.profit + trade.profit) * 100) / 100
      this.adaptiveDirty = true // v6: settlement may move learned thresholds
      if (this.config.martingale) {
        const step = this.mgSteps.get(trade.asset) ?? 0
        this.mgSteps.set(trade.asset, trade.status === 'loss' ? step + 1 : 0)
      }
      // per-asset cooldown: after N consecutive losses pause that asset
      if (trade.status === 'loss') {
        const c = (this.consecLosses.get(trade.asset) ?? 0) + 1
        this.consecLosses.set(trade.asset, c)
        if (c >= COOLDOWN_LOSSES) {
          this.cooldownUntil.set(trade.asset, Date.now() + COOLDOWN_MS)
          this.consecLosses.set(trade.asset, 0)
          this.log(`⏸ ${trade.asset} lost ${c} in a row — cooling down ${COOLDOWN_MS / 60000}min`)
        }
      } else if (trade.status === 'win') {
        this.consecLosses.set(trade.asset, 0)
      }
    }
    this.broadcast('trade:settled', trade)
    this.tg.notifyTradeSettled(trade)
    const emoji = trade.status === 'win' ? '🟢' : trade.status === 'loss' ? '🔴' : '⚪'
    this.log(`${emoji} ${trade.asset} ${trade.direction.toUpperCase()} ${trade.status.toUpperCase()} ${trade.profit >= 0 ? '+' : ''}${trade.profit}$`)
    // bot safety checks
    if (this.botRunning) {
      if (this.botStats.profit <= -Math.abs(this.config.stopLoss) && this.config.stopLoss > 0) {
        this.stopBot(`Stop-loss hit (${this.botStats.profit}$)`)
      } else if (this.botStats.profit >= Math.abs(this.config.takeProfit) && this.config.takeProfit > 0) {
        this.stopBot(`Take-profit reached (+${this.botStats.profit}$)`)
      } else if (this.botStats.trades >= this.config.maxTrades) {
        this.stopBot('Max trades reached')
      }
    }
  }

  statsSnapshot() {
    const settled = this.trades.filter(t => t.market === this.mode && t.lifecycle==='SETTLED' && ['win','loss','draw'].includes(t.status))
    const wins = settled.filter(t => t.status === 'win').length
    const losses = settled.filter(t => t.status === 'loss').length
    const profit = Math.round(settled.reduce((a, t) => a + t.profit, 0) * 100) / 100
    const botOnly = this.botStats
    return {
      totalTrades: settled.length, wins, losses,
      winRate: wins + losses > 0 ? Math.round((wins / (wins + losses)) * 1000) / 10 : 0,
      profit, bot: botOnly,
      openTrades: this.trades.filter(t => t.market===this.mode && t.status === 'open').length,
      daily: {
        pnl: this.dailyPnl(),
        stopLoss: this.config.dailyStopLoss,
        profitTarget: this.config.dailyProfitTarget,
        limitHit: this.dayLimitHit,
      },
    }
  }

  // ─── Top movers ────────────────────────────────────────────────────────
  // Ranks assets by absolute % change over the last MOVERS_LOOKBACK candles
  // (needs candle history — available for all assets in simulation, and for
  // subscribed/backfilled assets in live mode). Broadcast every 30s.
  computeMovers() {
    const movers: { asset: string; name: string; changePct: number; price: number; payout: number }[] = []
    for (const [asset, info] of this.assets) {
      const closed = this.candles.closedCandles(asset)
      if (closed.length < MOVERS_LOOKBACK + 2) continue
      const latest = closed[closed.length-1].time
      if (latest !== Math.floor(Date.now()/60000)*60-60 ||
          latest - closed[closed.length-1-MOVERS_LOOKBACK].time !== MOVERS_LOOKBACK*60) continue
      const now = closed[closed.length - 1].close
      const then = closed[closed.length - 1 - MOVERS_LOOKBACK].close
      if (!isFinite(now) || !isFinite(then) || then === 0) continue
      const changePct = Math.round(((now - then) / then) * 10000) / 100
      movers.push({ asset, name: info.name, changePct, price: now, payout: info.payout })
    }
    movers.sort((a, b) => Math.abs(b.changePct) - Math.abs(a.changePct))
    const top = movers.slice(0, 10)
    // also refresh changePct on asset list for market watch
    for (const m of movers) {
      const info = this.assets.get(m.asset)
      if (info) info.changePct = m.changePct
    }
    this.broadcast('movers', top)
  }

  // ─── News ───────────────────────────────────────────────────────────────
  async refreshNews(force = false): Promise<void> {
    if (!force && this.newsUpdatedAt && Date.now() - this.newsUpdatedAt < 15 * 60 * 1000) return
    try {
      const res = await nextFetch(`${NEXT_API}/news`, { method: 'GET' })
      if (!res.ok) return
      const data = await res.json() as { bias?: Record<string, number>; highImpact?: boolean }
      if (data.bias) this.newsBias = data.bias
      this.highImpactNews = !!data.highImpact
      this.newsUpdatedAt = Date.now()
      this.log(`📰 News bias updated (high impact: ${this.highImpactNews ? 'YES' : 'no'})`)
      this.broadcast('news', { bias: this.newsBias, highImpact: this.highImpactNews, updatedAt: this.newsUpdatedAt })
    } catch { /* next retry */ }
  }

  // ─── Persistence ─────────────────────────────────────────────────────────
  async loadState() {
    // config
    let loaded=false
    for (let attempt = 0; attempt < 5; attempt++) {
      try {
        const res = await nextFetch(`${NEXT_API}/config`)
        if (res.ok) {
          const data = await res.json() as Partial<BotConfig>
          if (data && typeof data === 'object' && Object.keys(data).length) {
            if (this.mode !== 'disconnected') break
            // Historical credential fields are never reloaded. Invalid legacy settings
            // are not silently used for analysis or simulated risk controls.
            const safe={...data} as Record<string,unknown>
            delete safe.ssid;delete safe.derivToken;delete safe.ok
            safe.demoMode=true;safe.autoTrade=false;safe.adaptiveThresholds=false
            const validated=validateSettings(safe,'storage')
            if(validated){
              if(typeof validated.selectedAssets==='string')validated.selectedAssets=JSON.parse(validated.selectedAssets)
              loaded=true
              this.config={...DEFAULT_CONFIG,...validated,demoMode:true,autoTrade:false,adaptiveThresholds:false}
            } else this.log('Stored settings invalid; safe defaults retained')

          }
          break
        }
      } catch {
        await sleep(3000)
      }
    }
    if(postgres && !loaded){
      this.queueError='Stored settings unavailable'
      this.log('PostgreSQL settings unavailable. Startup paused.')
      this.broadcast('ledger:status',this.ledgerState())
      setTimeout(()=>void this.loadState(),5000).unref()
      return
    }
    this.settingsReady=true
    this.broadcast('config',this.config)
    await this.restoreLedger()
    // Broker connections require an explicit user action.
    // news
    this.refreshNews(true).catch(() => {})
    if (!this.newsTimer) {
      this.newsTimer = setInterval(() => this.refreshNews().catch(() => {}), 5 * 60 * 1000)
    }
  }

  async saveConfig(candidate=this.config):Promise<boolean> {
    if(postgres && !this.settingsReady)return false
    const payload:Record<string,unknown> = { ...candidate, selectedAssets:JSON.stringify(candidate.selectedAssets) }
    // Manual explicit broker connect still works, but secrets are session-only.
    // Existing legacy DB credentials are not returned or overwritten by this save.
    delete payload.ssid;delete payload.derivToken
    const validated=validateSettings(payload,'storage')
    if(!validated)return false
    try {
      const response=await nextFetch(NEXT_API+'/config',{method:'PUT',
        headers:{'Content-Type':'application/json'},body:JSON.stringify(validated)})
      return response.ok&&confirmedSettings(validated,await response.json())
    }catch{return false}
  }

  async updateSettings(value:unknown):Promise<boolean> {
    const patch=validateSettings(value,'socket',new Set(this.assets.keys()))
    if(!patch||!Object.keys(patch).length||!this.settingsReady||this.settingsBusy||
       (patch.autoTrade===true&&(this.mode!=='simulation'||this.accountType!=='demo'))) return false
    this.invalidatePreviews('Settings changed')
    const epoch=++this.settingsEpoch
    this.deferredScan=undefined
    this.settingsBusy=true
    const candidate={...this.config,...patch,adaptiveThresholds:false,demoMode:true}
    // Stop new simulated entries immediately on disable, even if saving fails.
    if(patch.autoTrade===false){this.config.autoTrade=false;this.pendingSignals=[];this.broadcast('config',this.config)}
    try{
      if(!await this.saveConfig(candidate) || epoch!==this.settingsEpoch)return false
      this.config=candidate
      if('dailyStopLoss' in patch||'dailyProfitTarget' in patch)this.dayLimitHit=null
      if(Array.isArray(patch.selectedAssets)&&this.mode==='deriv'){
        for(const a of candidate.selectedAssets){
          if(!this.deriv.watchedSymbols.includes(a))this.deriv.watch(a,this.candles.count(a)<SCAN_CANDLES)
        }
      }
      this.broadcast('config',this.config)
      return true
    }finally{this.settingsBusy=false}
  }

  private ledgerReady=false
  private recovering=false
  private resetting=false
  private queueError:string|null=null
  private postQueue:PendingWrite[]=[]
  private journalLoaded=false
  private posting=false
  private retryTimer:ReturnType<typeof setTimeout>|null=null
  ledgerState() {
    return {ready:this.ledgerReady,queued:this.postQueue.length,error:this.queueError,
      reserved:this.trades.filter(t=>t.status==='open').reduce((sum,t)=>sum+t.amount,0),
      unresolved:this.trades.filter(t=>t.lifecycle==='UNKNOWN').map(t=>({id:t.id,amount:t.amount,reason:t.resolution}))}
  }

  async restoreLedger() {
    if(this.recovering || this.ledgerReady) return
    this.recovering=true
    try {
      // Complete already-recorded decisions BEFORE converting interrupted OPENs to UNKNOWN.
      if (!this.journalLoaded) {
        const pending=await loadJournal()
        this.postQueue.unshift(...pending)
        this.journalLoaded=true
      }
      if(this.postQueue.length) await this.drainQueue()
      if(this.postQueue.some(item=>ledgerPaths.has(item.path))) throw Error('Replay incomplete')
      const response=await nextFetch(NEXT_API+'/trades?recovery=1')
      if(!response.ok) throw Error()
      const data=await response.json()
      if(!Array.isArray(data.pending)||!Array.isArray(data.recent)||!Array.isArray(data.receipts)||
          !Number.isFinite(data.balance)||!Number.isFinite(data.daily)) throw Error()
      const restored:TradeRecord[]=[]
      const ids=new Set<string>()
      if(data.receipts.some((r:{id?:string})=>typeof r?.id!=='string'||!r.id.startsWith(CODE_VERSION+':'))) throw Error()
      for(const row of [...data.recent.reverse(),...data.pending]) {
        if(row.market!=='simulation'||row.accountMode!=='demo'||row.engineVersion!==CODE_VERSION||
          row.isDemo!==true || !Number.isFinite(row.amount) || row.amount<0.1 || row.amount>1000 ||
          !['manual','bot'].includes(row.source) || !['call','put'].includes(row.direction) ||
          ![30,60,120,300].includes(row.expirySeconds) || !Number.isFinite(row.openPrice) || row.openPrice<=0 ||
          !row.requestId || row.id!=='sim-'+row.requestId || ids.has(row.id) ||
          !Number.isFinite(row.payout) || row.payout<=0 || row.payout>100 ||
          !Number.isFinite(Date.parse(row.quoteAt)) || Date.parse(row.quoteAt)>Date.parse(row.openTime) ||
          Date.parse(row.openTime)-Date.parse(row.quoteAt)>2000 ||
          Date.parse(row.expiresAt)!==Date.parse(row.openTime)+row.expirySeconds*1000) throw Error()
        ids.add(row.id)
        if (data.pending.includes(row)) {
          if(row.status!=='open'||!['UNKNOWN','OPEN'].includes(row.lifecycle)||row.closeTime!=null ||
             row.exitQuoteAt!=null || row.closePrice!=null || row.profit!==0) throw Error()
        } else {
          if (row.lifecycle!=='SETTLED' || !['win','loss','draw'].includes(row.status) ||
              !Number.isFinite(row.closePrice) || !(row.closePrice>0) ||
              Date.parse(row.closeTime)!==Date.parse(row.expiresAt) ||
              !Number.isFinite(Date.parse(row.exitQuoteAt)) || Date.parse(row.exitQuoteAt)>Date.parse(row.expiresAt) ||
              Date.parse(row.expiresAt)-Date.parse(row.exitQuoteAt)>2000) throw Error()
          const delta=(row.closePrice-row.openPrice)*(row.direction==='call'?1:-1)
          const status=delta===0?'draw':delta>0?'win':'loss'
          const profit=delta===0?0:delta>0?Math.round(row.amount*row.payout)/100:-row.amount
          if(row.status!==status || row.profit!==profit) throw Error('Invalid restored result')
        }
        const trade:TradeRecord={...row,openTime:Date.parse(row.openTime),quoteAt:Date.parse(row.quoteAt),
          expiresAt:Date.parse(row.expiresAt),exitQuoteAt:row.exitQuoteAt?Date.parse(row.exitQuoteAt):undefined,
          closeTime:row.closeTime?Date.parse(row.closeTime):undefined}
        restored.push(trade)
      }
      for (const trade of restored) {
        if(trade.lifecycle==='OPEN') {
          const saved=await boundedAck(this.postToNext('/trades/settle',{...orderIdentity(trade),lifecycle:'UNKNOWN',resolution:'restart'}))
          if(!saved) throw Error('Restart quarantine not confirmed')
          trade.lifecycle='UNKNOWN'
          trade.resolution='restart'
        }
      }
      this.trades=restored
      this.restored=new Set<string>(data.receipts.map((r:{id:string})=>r.id))
      this.simBalance.demo=data.balance
      this.ensureDayRolled()
      this.dayProfit=data.daily
      this.ledgerReady=true
      this.queueError=null
      if(this.mode==='simulation') {
        this.broadcast('balance',this.balanceSnapshot())
        this.broadcast('trades:list',this.trades.slice(-100))
      }
    } catch {
      this.queueError=this.queueError ?? 'Ledger recovery unavailable'
      this.log('Simulation ledger unavailable. Orders paused.')
      setTimeout(()=>void this.restoreLedger(),5000).unref()
    } finally {
      this.recovering=false
      this.broadcast('ledger:status',this.ledgerState())
    }
  }

  async voidUnknown(id:string,confirm:string) {
    const trade=this.trades.find(t=>t.id===id && t.lifecycle==='UNKNOWN')
    if(!this.ledgerReady || !trade || this.mode!=='simulation' || confirm!==id || this.queueError) return false
    if(!await this.postToNext('/trades/settle',{...orderIdentity(trade),lifecycle:'VOID',confirm})) return false
    this.trades=this.trades.filter(t=>t.id!==id)
    this.broadcast('trades:list',this.trades.slice(-100))
    this.broadcast('ledger:status',this.ledgerState())
    return true
  }

  async persistReset() {
    if(!this.ledgerReady||this.queueError||this.resetting||this.trades.some(t=>t.status==='open')) return false
    this.resetting=true
    try {
      if(!await this.postToNext('/trades',{action:'resetSimulation'})) return false
      this.resetSimBalance()
      return true
    } finally { this.resetting=false }
  }

  // A single engine appends in order even when a previous API acknowledgement
  // is delayed. Each intent keeps its unique key across uncertain DB replies.
  private staging:Promise<void>=Promise.resolve()
  private stageJournal(){
    const pending=this.postQueue.filter(item=>item.journalKey && !item.durable)
    const write=this.staging.then(async()=>{
      const {db}=await import('../../src/lib/db')
      for(const item of pending){
        if(item.durable)continue
        await db.$executeRaw`INSERT INTO "ReceiptQueue" ("key","version","path","body")
          VALUES (${item.journalKey},${CODE_VERSION},${item.path},${item.body}) ON CONFLICT ("key") DO NOTHING`
        item.durable=true
      }
    })
    this.staging=write.catch(()=>{this.queueError='Journal unavailable'})
    return write
  }

  postToNext(path:string, body:unknown):Promise<boolean> {
    return new Promise(resolve=>{
      if (ledgerPaths.has(path) && !this.journalLoaded) {
        this.queueError='Ledger recovery unavailable'
        this.broadcast('ledger:status',this.ledgerState())
        resolve(false)
        return
      }
      const journalKey=postgres && ledgerPaths.has(path)?randomUUID():undefined
      this.postQueue.push({journalKey,path,body:JSON.stringify(body),id:(body as {id?:string}).id,resolve})
      if (journalKey && this.posting) void this.stageJournal()
      if (!postgres && ledgerPaths.has(path)) {
        try { saveJournal(this.postQueue) }
        catch {
          this.queueError='Journal unavailable'
          this.broadcast('ledger:status',this.ledgerState())
          // Never send a ledger mutation before fsync succeeds. Retry safely
          // when storage becomes available, preserving the same receipt.
          if(!this.retryTimer) this.retryTimer=setTimeout(()=>void this.drainQueue(),2000).unref()
          return
        }
      }
      void this.drainQueue()
    })
  }

  async drainQueue() {
    if(this.posting) return
    if (this.retryTimer) clearTimeout(this.retryTimer)
    this.retryTimer=null
    this.posting=true
    try {
      while(this.postQueue.length) {
        const item=this.postQueue[0]
        let status=0
        try {
          if(item.journalKey){
            if(!item.durable)await this.stageJournal()
          } else if(ledgerPaths.has(item.path)) saveJournal(this.postQueue)
          const res=await nextFetch(NEXT_API+item.path,{method:item.path==='/config'?'PUT':'POST',
            headers:{'Content-Type':'application/json'},body:item.body})
          status=res.status
          const ack=await res.json()
          if (!res.ok || !ack.ok || (item.id && item.path!=='/config' && ack.id!==item.id)) throw Error()
          if(item.path==='/trades' && item.id && (ack.trade?.id!==item.id || ack.trade.lifecycle!=='OPEN')) throw Error()
          if(item.path==='/trades/settle' && (ack.trade?.id!==item.id || ack.trade.lifecycle!==JSON.parse(item.body).lifecycle)) throw Error()
          if(item.path==='/signals' && ack.signal?.id!==item.id) throw Error()
          if(item.journalKey){
            const {db}=await import('../../src/lib/db')
            await db.$executeRaw`DELETE FROM "ReceiptQueue" WHERE "key"=${item.journalKey}`
          }else if(ledgerPaths.has(item.path)) saveJournal(this.postQueue.slice(1))
          this.postQueue.shift()
          this.queueError=null
          item.resolve(true)
        } catch {
          this.queueError=item.path+' HTTP '+status
          this.log('Persistence paused: '+this.queueError)
          if(status<400 || status>=500 || status===429) this.retryTimer=setTimeout(()=>void this.drainQueue(),2000).unref()
          break
        }
      }
    } finally {
      this.posting=false
      this.broadcast('ledger:status',this.ledgerState())
    }
  }

  // ─── Snapshot / broadcast ───────────────────────────────────────────────
  log(msg: string) {
    for (const secret of [this.config.ssid,this.derivToken,this.tg.config().token,process.env.PO_TRADER_INTERNAL_TOKEN]) {
      if (secret) msg = msg.split(secret).join('[redacted]')
    }
    this.logs.push({ ts: Date.now(), msg })
    if (this.logs.length > 120) this.logs.shift()
    this.broadcast('log', { ts: Date.now(), msg })
    console.log(`[engine] ${msg}`)
  }

  emitCandles(asset: string, count = 400) {
    const closed = this.candles.closedCandles(asset)
    const forming = this.candles.formingCandle(asset)
    const slice = closed.slice(-count)
    this.broadcast('candles', { asset, candles: slice, forming: forming ?? null, total: closed.length })
  }

  broadcast(event: string, payload: unknown) {
    if (this.io) this.io.emit(event, event.startsWith('tg:') || event==='config' ? publicData(payload) : payload)
  }

  snapshot(): ServiceStatus & { poConnection:ReturnType<PocketOptionClient['status']>; ledger:unknown; config: BotConfig; stats: unknown; adaptive: unknown[]; calendar: CalendarSnapshot | null; telegram: unknown } {
    return {
      mode: this.mode,
      authenticated: this.mode === 'live'
        ? this.po.isAuthenticated
        : this.mode === 'simulation' || (this.mode === 'deriv' && this.deriv.connected),
      accountType: this.accountType,
      balance: this.balanceSnapshot().balance ?? 0,
      currency: this.mode === 'deriv' ? (this.deriv.account?.currency ?? 'USD') : 'USD',
      botRunning: this.botRunning,
      connectedAt: null,
      serverRegion: this.config.serverRegion,
      newsBias: this.newsBias,
      newsUpdatedAt: this.newsUpdatedAt,
      deriv: this.mode === 'deriv' ? {
        connected: this.deriv.connected,
        authorized: this.derivAuthorized,
        streaming: this.deriv.streaming,
        loginid: null,
        isVirtual: !!this.deriv.account?.isVirtual,
        currency: this.deriv.account?.currency ?? 'USD',
        appId: process.env.DERIV_APP_ID ?? '1089',
        symbolsAvailable: this.derivSymbolsOk,
        symbolsTotal: DERIV_CATALOG.length,
      } : undefined,
      poConnection:this.po.status(),
      ledger:this.ledgerState(),
      config: publicData(this.config),
      stats: this.statsSnapshot(),
      adaptive: this.adaptiveList(),
      calendar: this.calendar ?? calendarSnapshot(),
      telegram: publicData(this.tg.info()),
      chartAsset: this.chartAsset,
    }
  }
}

// ═══════════════════════════ HTTP + Socket.IO setup ═══════════════════════
// Guarded by a global singleton so `bun --hot` reloads don't spawn duplicate
// engines/intervals — the running instance is reused instead. bootEngine() is
// EXPORTED so the consolidated production server (root server.ts) can boot the
// SAME engine and attach its socket.io to the main Next.js HTTP server at
// /engine — one process, one port, no gateway needed.

const g = globalThis as typeof globalThis & {
  __PO_ENGINE__?: TradingEngine
  __PO_IO__?: Server
  __PO_BOOTED__?: boolean
  __PO_MOVERS__?: boolean
  __PO_CAL__?: boolean
}

export interface EngineBoot {
  engine: TradingEngine
  io: Server
  /** Attach the engine's socket.io to an HTTP server (consolidated prod server). */
  attach(server: ReturnType<typeof createServer>): void
}

export function bootEngine(path = '/', allowRequest?: ServerOptions['allowRequest']): EngineBoot {
  if (!allowRequest && !['development','test'].includes(process.env.NODE_ENV ?? '')) throw new Error('Owner authentication required')
  if (g.__PO_ENGINE__ && g.__PO_IO__) {
    // hot reload / re-boot: reuse the live engine (its handlers keep working)
    console.log('[re-boot] PO Trader engine reused — state preserved')
    return {
      engine: g.__PO_ENGINE__,
      io: g.__PO_IO__,
      attach: (s) => { g.__PO_IO__!.attach(s) },
    }
  }
  const engine = new TradingEngine()
  const io = new Server({
    // DO NOT change the default path '/', it is used by Caddy to forward the
    // request. The consolidated production server passes '/engine' instead.
    path,
    allowRequest: allowRequest ?? ((req,done) => {
      const loopback = ['127.0.0.1','::1','::ffff:127.0.0.1'].includes(req.socket.remoteAddress ?? '')
      const local = /^(localhost|127\.0\.0\.1)(:\d+)?$/.test(req.headers.host ?? '')
      done(null,loopback && local && (!req.headers.origin || req.headers.origin === 'http://' + req.headers.host))
    }),
    pingTimeout: 60000,
    pingInterval: 25000,
    maxHttpBufferSize: 65536,
  })
  engine.io = io
  g.__PO_ENGINE__ = engine
  g.__PO_IO__ = io

  io.on('connection', (socket) => {
    // initial state
    socket.emit('state', engine.snapshot())
    socket.emit('assets', engine.assetList())
    socket.emit('balance', engine.balanceSnapshot())
    socket.emit('trades:list', engine.mode === 'simulation' ? engine.trades.slice(-100) : [])
    socket.emit('preview:list',engine.previews)
    socket.emit('signals:list', engine.signals.slice(-50))
    socket.emit('adaptive', { reason: 'connect', list: engine.adaptiveList() })
    socket.emit('calendar', engine.calendar ?? calendarSnapshot())
    for (const l of engine.logs.slice(-40)) socket.emit('log', l)
    engine.emitCandles(engine.chartAsset, 400)

    // ── connection control ──
    socket.on('connect:live', async (data: { ssid: string; region?: string }, ack?: (r: unknown) => void) => {
      if(!await engine.waitForSettings()) return ack?.({ok:false,error:'Settings loading'})
      if (engine.settingsBusy || engine.trades.some(t=>t.status==='open')) return ack?.({ok:false,error:'Settings or simulation order pending'})
      const ssid = typeof data?.ssid==='string'?data.ssid.trim():''
      const region=data?.region??engine.config.serverRegion
      if(!['api-l','api-eu','api-us','api-msl'].includes(region)||ssid.length>8192)return ack?.({ok:false,error:'Invalid connection parameters'})
      if (!ssid) { ack?.({ ok: false, error: 'SSID is empty' }); return }
      const ok=engine.connectLive(ssid,region)
      ack?.({ok,...(!ok?{error:'Invalid authentication frame or pending record'}:{})})
    })

    socket.on('connect:deriv', async (data: { token?: string } | null, ack?: (r: unknown) => void) => {
      if(!await engine.waitForSettings()) return ack?.({ok:false,error:'Settings loading'})
      if (engine.settingsBusy || engine.trades.some(t=>t.status==='open')) return ack?.({ok:false,error:'Settings or simulation order pending'})
      const token = typeof data?.token==='string'?data.token.trim():''
      engine.connectDeriv(token || undefined)
      ack?.({ ok: true })
    })

    socket.on('deriv:reauth', (data: { token?: string }, ack?: (r: unknown) => void) => {
      const token = typeof data?.token==='string'?data.token.trim():''
      if (!token) { ack?.({ ok: false, error: 'token required' }); return }
      if (engine.mode !== 'deriv') return ack?.({ok:false,error:'Deriv not selected'})
      engine.connectDeriv(token)
      ack?.({ ok: true })
    })

    socket.on('sim:start', async (_data: unknown, ack?: (r: unknown) => void) => {
      if(!await engine.waitForSettings())return ack?.({ok:false,error:'Settings loading'})
      if(engine.settingsBusy)return ack?.({ok:false,error:'Settings pending'})
      engine.startSimulation()
      ack?.({ ok: true })
    })

    socket.on('ledger:inspect', (_data:unknown,ack?:(r:unknown)=>void)=>ack?.(engine.ledgerState()))
    socket.on('ledger:retry',async (_data:unknown,ack?:(r:unknown)=>void)=>{
      await engine.drainQueue()
      await engine.restoreLedger()
      ack?.(engine.ledgerState())
    })
    socket.on('sim:voidUnknown',async (data:{id:string;confirm:string},ack?:(r:unknown)=>void)=>{
      ack?.({ok:await engine.voidUnknown(data?.id,data?.confirm)})
    })
    socket.on('sim:reset', async (_data: unknown, ack?: (r: unknown) => void) => {
      if (engine.mode !== 'simulation' || engine.trades.some(t=>t.status==='open')) {
        ack?.({ ok: false, error: 'Simulation with no pending orders required' })
        return
      }
      ack?.({ok:await engine.persistReset()})
    })

    socket.on('disconnect:po', () => engine.disconnect())

    socket.on('set:account', (data: { account: 'demo' | 'real' }) => {
      if (data?.account) engine.setAccount(data.account)
    })

    // ── chart / market ──
    socket.on('subscribe', (data: { asset: string }) => {
      if (data?.asset) engine.setChartAsset(data.asset)
    })

    socket.on('assets:refresh', () => {
      if (engine.mode === 'live') engine.po.send('42["subfor"]')
    })

    // ── config ──
    socket.on('config:update', async (data: unknown, ack?: (r: unknown) => void) => {
      const ok=await engine.updateSettings(data)
      ack?.({ok,config:publicData(engine.config),...(!ok?{error:'Settings not saved or invalid'}:{})})
    })

    // ── bot ──
    socket.on('bot:start', (_d: unknown, ack?: (r: unknown) => void) => {
      const ok = engine.startBot()
      ack?.({ ok })
    })

    socket.on('bot:stop', () => engine.stopBot('Manual stop'))

    // ── manual trade ──
    socket.on('trade:manual', async (data: { asset: string; direction: 'call' | 'put'; amount?: number; expiry?: number }, ack?: (r: unknown) => void) => {
      if (!data?.asset || !data?.direction) { ack?.({ ok: false, error: 'invalid params' }); return }
      const trade = engine.placeTrade(
        data.asset, data.direction,
        data.amount ?? engine.config.tradeAmount,
        data.expiry ?? engine.config.expirySeconds,
        'manual', 0,
      )
      const ok=!!trade && await boundedAck(engine.orderSaved(trade.id))
      ack?.(ok ? {ok,trade} : {ok:false,id:trade?.id,error:trade?'Persistence pending. Inspect the ledger before retrying.':'Simulation order rejected'})
    })

    // ── backtest ──
    socket.on('backtest:run', async (data: { asset?: string; minConfidence?: number; expirySeconds?: number; count?: number }, ack?: (r: unknown) => void) => {
      const asset = data?.asset ?? engine.chartAsset
      const minConfidence = data?.minConfidence ?? engine.config.minConfidence
      const expirySeconds = data?.expirySeconds ?? engine.config.expirySeconds
      const count = Math.min(2000,Math.max(300,Math.floor(data?.count ?? 2000)))
      if (!Number.isFinite(count) || !Number.isInteger(minConfidence) || minConfidence<50 || minConfidence>95 || !engine.assets.has(asset))
        return ack?.({ok:false,error:'Invalid replay input'})
      const candles = engine.candles.closedCandles(asset).slice(-count)
      if (candles.length < 300) {
        ack?.({ ok: false, error: `Not enough candles for ${asset} (${candles.length}/300). Try again in a moment.` })
        return
      }
      try {
        const payout = engine.mode === 'simulation' ? engine.payoutOf(asset) : 92
        const result: BacktestResult = backtest(candles,asset,payout,{minConfidence,expirySeconds})
        ack?.({ok:true,result:{...result,source:engine.mode,payoutAssumption:payout,expirySeconds,model:'M1 confluence replay'}})
      } catch (e) { ack?.({ok:false,error:e instanceof Error ? e.message : 'Replay failed'}) }
    })

    // ── signals scan on demand ──
    socket.on('signal:scan', async (data: { asset?: string }, ack?: (r: unknown) => void) => {
      const asset = data?.asset ?? engine.chartAsset
      const sig = engine.scanAsset(asset)
      if (!sig) return ack?.({ok:true,signal:null,decision:'WAIT'})
      engine.registerSignal(sig)
      const saved=await boundedAck(engine.receiptSaved(sig.id))
      if (!saved || !engine.signals.includes(sig) || sig.expiresAt<=Date.now())
        return ack?.({ok:false,signal:null,decision:'WAIT',saved:false})
      ack?.({ok:true,signal:sig,decision:sig.direction.toUpperCase(),saved})
    })

    // ── v6: take a signal manually (one-click from the feed) ──
    socket.on('signal:take', async (data: { id: string }, ack?: (r: unknown) => void) => {
      const sig = engine.signals.find(s => s.id === data?.id)
      if (!sig) { ack?.({ ok: false, error: 'signal not found' }); return }
      if (sig.acted) { ack?.({ ok: false, error: 'already taken' }); return }
      const trade = engine.placeTrade(sig.asset, sig.direction, engine.config.tradeAmount, sig.expirySeconds, 'manual', sig.confidence, sig)
      if (trade && await boundedAck(engine.orderSaved(trade.id))) {
        ack?.({ ok: true, trade })
      } else {
        ack?.({ ok: false, error: 'trade rejected — see engine log' })
      }
    })

    // ── v6: adaptive thresholds state ──
    socket.on('adaptive:refresh', (_d: unknown, ack?: (r: unknown) => void) => {
      engine.recomputeAdaptive('manual')
      ack?.({ ok: true, list: engine.adaptiveList() })
    })

    socket.on('news:refresh', (_d: unknown, ack?: (r: unknown) => void) => {
      engine.refreshNews(true).then(() => {
        ack?.({ ok: true, bias: engine.newsBias, highImpact: engine.highImpactNews })
      }).catch(() => ack?.({ ok: false }))
    })

    // ── v8: Telegram bridge control ──
    socket.on('tg:config', (data: Record<string, unknown> | null, ack?: (r: unknown) => void) => {
      if (data && typeof data === 'object' && Object.keys(data).length) {
        const r = engine.tg.setConfig(data as never)
        ack?.(publicData(r))
      } else {
        ack?.(publicData({ ok: true, config: engine.tg.config(), status: engine.tg.info() }))
      }
    })

    socket.on('tg:test', (_d: unknown, ack?: (r: unknown) => void) => {
      engine.tg.test().then(r => ack?.(publicData(r))).catch(() => ack?.({ok:false,error:'Telegram unavailable'}))
    })

    let lastDualComparison=0
    socket.on('research:dual-compare',async (data:{asset?:string}|null,ack?:(r:unknown)=>void)=>{
      const now=Date.now()
      if(typeof ack!=='function')return
      if(now-lastDualComparison<3000)return ack({ok:false,error:'Wait before refreshing'})
      lastDualComparison=now
      if(typeof data?.asset!=='string')return ack({ok:false,error:'Invalid asset'})
      try { const result=await engine.dualComparison(data.asset)
        ack(result?{ok:true,result}:{ok:false,error:'DEMO source, fresh quote or complete M1 history not ready'})
      } catch { ack({ok:false,error:'Research analysis unavailable'}) }
    })

    socket.on('candles:get', (data: { asset?: string; count?: number }, ack?: (r: unknown) => void) => {
      const asset = data?.asset ?? engine.chartAsset
      const closed = engine.candles.closedCandles(asset)
      const forming = engine.candles.formingCandle(asset)
      ack?.({ asset, candles: closed.slice(-(data?.count ?? 400)), forming: forming ?? null, total: closed.length })
    })

    // deep candle fetch for backtests — deriv mode can pull up to 2000 real
    // candles straight from the Deriv API on demand
    socket.on('candles:fetch', async (data: { asset?: string; count?: number }, ack?: (r: unknown) => void) => {
      const asset = data?.asset ?? engine.chartAsset
      const count = Math.max(100, Math.min(2000, data?.count ?? 1500))
      let closed = engine.candles.closedCandles(asset)
      if (engine.mode === 'deriv' && closed.length < count) {
        try {
          const manager = engine.candles
          const hist = await engine.deriv.snapshotCandles(asset, count)
          if (manager !== engine.candles) return ack?.({ok:false,error:'Source changed'})
          if (hist.length) {
            engine.candles.mergeCandles(asset, hist, true)
            closed = engine.candles.closedCandles(asset)
          }
        } catch { /* return what we have */ }

      }
      ack?.({ ok: closed.length >= 100, asset, source:engine.mode, candles: closed.slice(-count), total: closed.length, error: closed.length < 100 ? `Only ${closed.length} candles available for ${asset} — select it in Market Watch or try the chart asset` : null })
    })
  })

  // settle loop also runs independent of bot (manual trades need settlement)
  setInterval(() => {
    if (engine.mode !== 'disconnected') engine.settleDueTrades()
  }, 2000)

  // top movers refresh (needs candle history — starts once connected)
  if (!g.__PO_MOVERS__) {
    g.__PO_MOVERS__ = true
    engine.moversTimer = setInterval(() => {
      if (engine.mode !== 'disconnected') engine.computeMovers()
    }, 30000)
  }

  // v6: market calendar broadcast (sessions + events + red zone)
  if (!g.__PO_CAL__) {
    g.__PO_CAL__ = true
    engine.refreshCalendar()
    setInterval(() => engine.refreshCalendar(), 30000)
  }

  // periodic candle emit for the chart (keeps forming candle fresh)
  setInterval(() => {
    if (engine.mode === 'disconnected') return
    const forming = engine.candles.formingCandle(engine.chartAsset)
    if (forming) engine.broadcast('candle:forming', { asset: engine.chartAsset, candle: forming })
    engine.broadcast('stats', engine.statsSnapshot())
  }, 1000)

  engine.log(`Engine booted [${CODE_VERSION}]`)
  engine.loadState().catch((e) => console.error('loadState failed:', e))
  return {
    engine,
    io,
    attach: (s) => { io.attach(s) },
  }
}

// ── Standalone mode (this file executed directly: sandbox / local dev) ──────
// Boots the engine on its own port (3030) with /health + /state endpoints.
// The consolidated production server (root server.ts) imports bootEngine()
// instead and attaches it to the main Next.js HTTP server — no port 3030.
if (import.meta.main) {
  if (g.__PO_BOOTED__ && g.__PO_ENGINE__) {
    // hot reload: reuse the live engine + listener (state preserved)
    console.log('[hot-reload] PO Trader engine reused — state preserved')
  } else {
    g.__PO_BOOTED__ = true
    const boot = bootEngine('/')

    const httpServer = createServer((req, res) => {
      // CORS + JSON for direct health checks
      res.setHeader('Access-Control-Allow-Origin', '*')
      res.setHeader('Content-Type', 'application/json')
      if (req.url === '/health') {
        res.end(JSON.stringify({
          ok: true, mode: boot.engine.mode, authenticated: boot.engine.mode !== 'disconnected',
          botRunning: boot.engine.botRunning, chartAsset: boot.engine.chartAsset,
        }))
        return
      }
      if (req.url === '/state') {
        res.end(JSON.stringify(boot.engine.snapshot()))
        return
      }
      res.statusCode = 404
      res.end(JSON.stringify({ error: 'not found' }))
    })

    boot.attach(httpServer)
    httpServer.listen(PORT, '127.0.0.1', () => {
      console.log(`PO Trader service listening on port ${PORT} [${CODE_VERSION}]`)
    })

    // force-exit after a short grace period — httpServer.close() alone hangs
    // forever while socket.io clients keep open connections (leaves the port
    // unbound but the process alive, deadlocking the supervisor)
    const shutdown = () => {
      httpServer.close(() => process.exit(0))
      setTimeout(() => process.exit(0), 2500).unref()
    }
    process.on('SIGTERM', shutdown)
    process.on('SIGINT', shutdown)
  }
}

function sleep(ms: number) { return new Promise(r => setTimeout(r, ms)) }
