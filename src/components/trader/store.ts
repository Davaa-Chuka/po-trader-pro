'use client'
import type { Preview } from '../../../mini-services/po-trader/src/preview'

// ─── Trader store: socket.io bridge to the po-trader mini-service ──────────

import { create } from 'zustand'
import { io, type Socket } from 'socket.io-client'
import { toast } from 'sonner'
import { parseLedgerStatus, ledgerAllowsOrders, ledgerCanVoid, type LedgerStatus } from '@/lib/ledger-ui'
import { activeSignalMatchesFeed, liveQuoteAllowsSignal, type SignalIdentity } from '@/lib/signal-provenance'
import { simulationOrdersEnabled, simulationSignalEntryAllowed } from '@/lib/web-simulation-guard'

export interface Candle { time: number; open: number; high: number; low: number; close: number }
export interface AssetInfo {
  asset: string; name: string; category: string; payout: number; open: boolean; price?: number
  changePct?: number; digits?: number; closedReason?: string
}
export interface SignalComponents {
  ema: number; rsi: number; stoch: number; macd: number; bollinger: number; pattern: number; sr: number; momentum: number; mtf: number; htf: number
}
export interface Signal {
  id: string; asset: string; direction: 'call' | 'put'; confidence: number
  provenance?: SignalIdentity
  expirySeconds: number; createdAt: number; entryAt: number; expiresAt: number
  price: number; payout: number; components: SignalComponents
  regime: 'trending' | 'ranging'; reasons: string[]; acted: boolean
}
export interface TradeRecord {
  id: string; asset: string; direction: 'call' | 'put'; amount: number; payout: number
  expirySeconds: number; openPrice: number; closePrice?: number; openTime: number
  closeTime?: number; status: 'open' | 'win' | 'loss' | 'draw'; profit: number
  market?: 'simulation' | 'live' | 'deriv'; lifecycle?: 'REQUESTED' | 'ACKED' | 'OPEN' | 'SETTLED' | 'REJECTED' | 'UNKNOWN'; resolution?: string
  confidence: number; isDemo: boolean; requestId: string; source: 'bot' | 'manual'
  signal?: { components: SignalComponents; reasons: string[]; regime: 'trending' | 'ranging' }
}
export interface BotConfig {
  ssid: string | null; derivToken?: string | null; serverRegion: string; demoMode: boolean; autoTrade: boolean
  tradeAmount: number; minConfidence: number; expirySeconds: number; maxTrades: number
  maxConcurrent: number; martingale: boolean; mgFactor: number; mgMaxSteps: number
  stopLoss: number; takeProfit: number; selectedAssets: string[]; newsFilter: boolean
  dailyStopLoss: number; dailyProfitTarget: number; dynamicStake: boolean
  adaptiveThresholds: boolean
}
export interface DerivState {
  connected: boolean; authorized: boolean; streaming: boolean
  loginid: string | null; isVirtual: boolean; currency: string; appId: string
  symbolsAvailable: number; symbolsTotal: number
}
export interface MoverInfo {
  asset: string; name: string; changePct: number; price: number; payout: number
}
export interface NewsInfo {
  bias: Record<string, number>; highImpact: boolean
  headlines: { title: string; source: string; sentiment: string }[]
  summary: string; updatedAt: number; aiAvailable?: boolean
}
export interface AdaptiveInfo {
  asset: string; threshold: number; baseThreshold: number
  winRate: number; sampleSize: number; lastAdjustedAt: number
}
export interface CalendarEvent {
  name: string; ts: number; redWindowMin: number
  kind: 'event' | 'session-open'; currencies: string; recurring: string; inMin: number
}
export interface CalendarInfo {
  sessions: { name: string; openUtc: number; closeUtc: number; active: boolean; progress: number; nextInMin: number; color: string }[]
  events: CalendarEvent[]
  redZone: { name: string; endsInMin: number } | null
  utcTime: string
  weekendFx: boolean
}
export interface TelegramConfig {
  enabled: boolean; token: string; chatId: string
  notifySignals: boolean; notifyTrades: boolean; notifyStatus: boolean
  minConfidence: number
}
export interface TelegramStatus {
  configured: boolean; polling: boolean; botUsername: string | null
  lastError: string | null; lastMessageAt: number | null
  sentCount: number; commandCount: number; startedAt: number | null
  config: TelegramConfig
}

interface TraderState {
  socket: Socket | null
  socketConnected: boolean
  mode: 'disconnected' | 'live' | 'simulation' | 'deriv'
  authenticated: boolean
  poConnection: {phase:'idle'|'connecting'|'authenticated'|'reconnecting'|'error';error:string|null}
  deriv: DerivState
  accountType: 'demo' | 'real'
  balance: number
  demoBalance: number | null
  realBalance: number | null
  botRunning: boolean
  config: BotConfig | null
  assets: AssetInfo[]
  chartAsset: string
  candles: Candle[]
  forming: Candle | null
  candleTotal: number
  prices: Record<string, number>
  priceTimes: Record<string, number>
  priceDirs: Record<string, 1 | -1>
  movers: MoverInfo[]
  previews: Preview[]
  signals: Signal[]
  ledger: LedgerStatus | null
  trades: TradeRecord[]
  stats: {
    totalTrades: number; wins: number; losses: number; winRate: number; profit: number
    openTrades: number; bot: { wins: number; losses: number; draws: number; profit: number; trades: number; sessionStart?: number }
    daily?: { pnl: number; stopLoss: number; profitTarget: number; limitHit: 'loss' | 'target' | null }
  } | null
  logs: { ts: number; msg: string }[]
  news: NewsInfo | null
  adaptive: AdaptiveInfo[]
  calendar: CalendarInfo | null
  lastScan: { ts: number; scanned: number; signals: number; threshold: number; redZone?: string; best: { asset: string; confidence: number; direction: string } | null } | null
  backtest: { running: boolean; result: Record<string, unknown> | null; error: string | null }
  analysis: { running: boolean; data: Record<string, unknown> | null; error: string | null }
  connectError: string | null
  telegram: { config: TelegramConfig | null; status: TelegramStatus | null }
  prefs: { sound: boolean; notifications: boolean }
  // actions
  init: () => void
  connectLive: (ssid: string, region: string) => void
  connectDeriv: (token?: string) => void
  startSim: () => void
  resetSim: () => void
  disconnectPo: () => void
  setAccount: (a: 'demo' | 'real') => void
  setChartAsset: (a: string) => void
  updateConfig: (p: Partial<BotConfig>) => Promise<boolean>
  startBot: () => void
  stopBot: () => void
  manualTrade: (direction: 'call' | 'put', amount: number, expiry: number) => void
  runBacktest: (p: { asset?: string; minConfidence?: number; expirySeconds?: number }) => void
  runAnalysis: (payload: Record<string, unknown>) => void
  refreshNews: () => void
  retryLedger: () => Promise<boolean>
  voidUnknown: (id:string) => Promise<boolean>
  scanNow: () => Promise<'CALL' | 'PUT' | 'WAIT' | 'ERROR'>
  takeSignal: (id: string) => void
  saveTelegram: (p: Partial<TelegramConfig>) => Promise<boolean>
  testTelegram: () => void
  setPrefs: (p: Partial<{ sound: boolean; notifications: boolean }>) => void
}

let priceBuffer: Record<string, number> = {}
let priceTimeBuffer: Record<string,number>={}
let priceDirsBuffer: Record<string, 1 | -1> = {}
let lastPrices: Record<string, number> = {}
let priceFlusher: ReturnType<typeof setInterval> | null = null
// the engine's current chart asset (from 'state' broadcasts) — used to follow
// the engine when the platform switches (e.g. Pocket Option → Deriv universe)
let engineChartAsset: string | null = null

export const useTrader = create<TraderState>((set, get) => ({
  socket: null,
  socketConnected: false,
  mode: 'disconnected',
  authenticated: false,
  poConnection:{phase:'idle',error:null},
  deriv: { connected: false, authorized: false, streaming: false, loginid: null, isVirtual: true, currency: 'USD', appId: '1089', symbolsAvailable: 0, symbolsTotal: 62 },
  accountType: 'demo',
  balance: 0,
  demoBalance: null,
  realBalance: null,
  botRunning: false,
  config: null,
  assets: [],
  chartAsset: 'EURUSD_otc',
  candles: [],
  forming: null,
  candleTotal: 0,
  prices: {},
  priceTimes:{},
  priceDirs: {},
  movers: [],
  previews: [],
  signals: [],
  ledger: null,
  trades: [],
  stats: null,
  logs: [],
  news: null,
  adaptive: [],
  calendar: null,
  lastScan: null,
  backtest: { running: false, result: null, error: null },
  analysis: { running: false, data: null, error: null },
  connectError: null,
  telegram: { config: null, status: null },
  prefs: {
    // SSR-safe static defaults. The persisted values are hydrated inside
    // init() (client-only, post-hydration) — reading localStorage here at
    // store-creation time produced server≠client HTML (hydration mismatch).
    sound: true,
    notifications: false,
  },

  init: () => {
    // hydrate persisted alert prefs AFTER mount (SSR-safe — no mismatch)
    try {
      const sound = localStorage.getItem('po-sound') !== 'off' // default: on
      const notifications = localStorage.getItem('po-notif') === 'on' // default: off
      const cur = get().prefs
      if (cur.sound !== sound || cur.notifications !== notifications) {
        set({ prefs: { sound, notifications } })
      }
    } catch { /* private mode */ }
    if (get().socket) return
    // Engine connection — three supported modes:
    // 1. NEXT_PUBLIC_ENGINE_URL  → explicit full URL (e.g. http://localhost:3030
    //    for local two-process dev without a reverse proxy)
    // 2. NEXT_PUBLIC_ENGINE_PATH → same-origin path (production single-server
    //    deploy: custom server attaches the engine at /engine)
    // 3. fallback → sandbox gateway mode (XTransformPort query)
    const baseOpts: Parameters<typeof io>[1] = {
      transports: ['websocket', 'polling'],
      reconnection: true,
      reconnectionAttempts: 20,
      reconnectionDelay: 1500,
      timeout: 12000,
    }
    const engineUrl = process.env.NEXT_PUBLIC_ENGINE_URL
    const enginePath = process.env.NEXT_PUBLIC_ENGINE_PATH
    // Gateway rule: never use a port in the URL — XTransformPort query only
    let socket: Socket
    if (engineUrl) {
      socket = io(engineUrl, baseOpts)
    } else if (enginePath) {
      socket = io({ path: enginePath, ...baseOpts })
    } else if (typeof window !== 'undefined'
      && ['localhost', '127.0.0.1'].includes(window.location.hostname)) {
      // plain local dev (bun run dev + bun run engine) — talk to :3030 directly
      socket = io('http://localhost:3030/', baseOpts)
    } else {
      socket = io('/?XTransformPort=3030', baseOpts)
    }
    set({ socket })

    socket.on('connect', () => set({ socketConnected: true, connectError: null }))
    socket.on('disconnect', () => set(st=>({ socketConnected:false,ledger:null,
      previews:st.previews.map(p=>p.state==='preview'?{...p,state:'invalidated',reason:'Connection lost'}:p)
    })))
    socket.on('connect_error', () => {
      set({ socketConnected: false, ledger:null, connectError: 'Trading engine unreachable — retrying…' })
    })

    socket.on('state', (s: any) => {
      const switched = get().mode !== s.mode || get().accountType !== s.accountType
      if (switched) {
        priceBuffer = {}; priceTimeBuffer={}; priceDirsBuffer = {}; lastPrices = {}
        set({ signals: [], candles: [], forming: null, candleTotal: 0, prices: {}, priceTimes:{}, priceDirs: {}, lastScan: null })
      }
      set({
        mode: s.mode, authenticated: s.authenticated, accountType: s.accountType,
        poConnection:s.poConnection??get().poConnection,
        ledger: parseLedgerStatus(s.ledger),
        botRunning: s.botRunning, config: s.config ?? get().config,
        deriv: s.deriv ? {
          connected: !!s.deriv.connected,
          authorized: !!s.deriv.authorized,
          streaming: !!s.deriv.streaming,
          loginid: s.deriv.loginid ?? null,
          isVirtual: !!s.deriv.isVirtual,
          currency: s.deriv.currency ?? 'USD',
          appId: s.deriv.appId ?? '1089',
          symbolsAvailable: s.deriv.symbolsAvailable ?? 0,
          symbolsTotal: s.deriv.symbolsTotal ?? 62,
        } : {
          connected: false, authorized: false, streaming: false, loginid: null,
          isVirtual: true, currency: 'USD', appId: '1089', symbolsAvailable: 0, symbolsTotal: 62,
        },
        telegram: s.telegram ? { config: s.telegram.config ?? null, status: s.telegram } : get().telegram,
      })
      if (typeof s.chartAsset === 'string' && s.chartAsset) engineChartAsset = s.chartAsset
    })
    socket.on('assets', (list: AssetInfo[]) => {
      set({ assets: list })
      // platform switch detected (current chart asset no longer exists in the
      // engine universe) → follow the engine's chart asset (e.g. R_100 in deriv)
      const cur = get().chartAsset
      if (list.length && !list.some(a => a.asset === cur)) {
        const next = engineChartAsset && list.some(a => a.asset === engineChartAsset)
          ? engineChartAsset
          : (list.find(a => a.open) ?? list[0]).asset
        set({ chartAsset: next, candles: [], forming: null })
        socket.emit('subscribe', { asset: next })
      }
    })
    socket.on('balance', (b: any) => set({
      balance: b.balance ?? 0, accountType: b.accountType ?? 'demo',
      demoBalance: b.demoBalance ?? null, realBalance: b.realBalance ?? null,
    }))
    socket.on('candles', (c: any) => {
      if (c.asset === get().chartAsset) {
        set({ candles: c.candles ?? [], forming: c.forming ?? null, candleTotal: c.total ?? 0 })
      }
    })
    socket.on('candle:forming', (c: any) => {
      if (c.asset === get().chartAsset) set({ forming: c.candle })
    })
    // v7: append freshly closed candles so the chart has no time gaps
    // (the full candle list only arrives on subscribe/asset-change)
    socket.on('candle:closed', (c: { asset: string; candle: Candle }) => {
      if (c?.asset !== get().chartAsset || !c.candle) return
      set(st => {
        const list = st.candles
        const last = list.length ? list[list.length - 1] : null
        if (last && c.candle.time <= last.time) return {} // dedupe / late rollover
        return { candles: [...list.slice(-1900), c.candle] }
      })
    })
    socket.on('po:status',(p:TraderState['poConnection'])=>{
      if(p&&['idle','connecting','authenticated','reconnecting','error'].includes(p.phase))set({poConnection:p})
    })
    socket.on('price', (p: { asset: string; price: number;source?:string;time?:number }) => {
      if(!p||p.source!==get().mode||typeof p.asset!=='string'||!Number.isFinite(p.price)||p.price<=0||
        typeof p.time!=='number'||!Number.isFinite(p.time))return
      const prior=priceTimeBuffer[p.asset]??get().priceTimes[p.asset]
      if(prior!=null&&p.time<prior)return
      priceTimeBuffer[p.asset]=p.time

      const prev = lastPrices[p.asset]
      if (prev != null && prev !== p.price) {
        priceDirsBuffer[p.asset] = p.price > prev ? 1 : -1
      }
      lastPrices[p.asset] = p.price
      priceBuffer[p.asset] = p.price
    })
    if (!priceFlusher) {
      priceFlusher = setInterval(() => {
        if (Object.keys(priceBuffer).length) {
          set({ prices: { ...get().prices, ...priceBuffer }, priceTimes:{...get().priceTimes,...priceTimeBuffer}, priceDirs: { ...get().priceDirs, ...priceDirsBuffer } })
          priceBuffer = {};priceTimeBuffer={}
          priceDirsBuffer = {}
        }
      }, 250)
    }
    socket.on('preview:list', (rows:Preview[])=>set(st=>{
      const ids=new Set(rows.map(p=>p.id))
      return {previews:[...rows,...st.previews.filter(p=>!ids.has(p.id)).slice(0,80)]}
    }))
    socket.on('signal', (s: Signal) => set(st => ({ signals: [...st.signals.filter(x=>x.id!==s.id).slice(-80), s] })))
    socket.on('signals:list', (list: Signal[]) => set({ signals: list }))
    socket.on('trade:opened', (t: TradeRecord) => set(st => {
      const idx = st.trades.findIndex(x => x.id === t.id)
      const trades = [...st.trades]
      if (idx >= 0) trades[idx] = t; else trades.push(t)
      return { trades }
    }))
    socket.on('ledger:status',(value:unknown)=>set({ledger:parseLedgerStatus(value)}))
    socket.on('trade:updated', (t: TradeRecord)=>set(st=>({trades:st.trades.some(x=>x.id===t.id)?st.trades.map(x=>x.id===t.id?t:x):[...st.trades,t]})))
    socket.on('trade:settled', (t: TradeRecord) => set(st => {
      const idx = st.trades.findIndex(x => x.id === t.id)
      const trades = [...st.trades]
      if (idx >= 0) trades[idx] = t; else trades.push(t)
      return { trades }
    }))
    socket.on('trades:list', (list: TradeRecord[]) => set({ trades: list }))
    socket.on('stats', (stats: any) => set({ stats }))
    socket.on('movers', (movers: MoverInfo[]) => set({ movers }))
    socket.on('log', (l: { ts: number; msg: string }) => set(st => ({ logs: [...st.logs.slice(-100), l] })))
    socket.on('bot:status', (b: { running: boolean }) => set({ botRunning: b.running }))
    socket.on('config', (c: BotConfig) => set({ config: c }))
    socket.on('news', (n: any) => set({ news: n }))
    socket.on('scan', (s: any) => set({ lastScan: s }))
    socket.on('adaptive', (a: { list: AdaptiveInfo[] }) => set({ adaptive: a?.list ?? [] }))
    socket.on('calendar', (c: CalendarInfo) => set({ calendar: c }))
    socket.on('signal:updated', (s: Signal) => set(st => ({
      signals: st.signals.map(x => x.id === s.id ? s : x),
    })))
    // v8: telegram bridge status (config + live polling state)
    socket.on('tg:status', (tg: TelegramStatus) => set({ telegram: { config: tg.config ?? null, status: tg } }))
  },

  connectLive: (ssid, region) => {
    const { socket } = get()
    set({connectError:null,poConnection:{phase:'connecting',error:null}})
    if(!socket?.connected){set({poConnection:{phase:'error',error:'Engine offline'}});return}
    socket.timeout(6500).emit('connect:live', { ssid, region }, (err:unknown,r: any) => {
      if(err||!r?.ok) set({poConnection:{phase:'error',error:r?.error??'Connection request not confirmed'}})

    })
  },

  connectDeriv: (token) => {
    const { socket } = get()
    socket?.emit('connect:deriv', { token: token ?? '' }, (r: any) => {
      if (r && !r.ok) set({ connectError: r.error ?? 'Deriv connection failed' })
    })
  },

  startSim: () => { get().socket?.timeout(6500).emit('sim:start', {}, (error:unknown,r:any)=>{if(error||!r?.ok)toast.error(r?.error??'Simulation start not confirmed')}) },
  resetSim: () => {
    get().socket?.emit('sim:reset', {}, (r: any) => {
      if (r?.ok) toast.success('Simulated balance reset', { description: 'Demo $10,000 / real $1,000' })
      else toast.error(r?.error ?? 'Reset failed — start simulation first')
    })
  },
  disconnectPo: () => { get().socket?.emit('disconnect:po', {}) },

  setAccount: (a) => {
    if (!get().socketConnected) return
    if (a === 'real') { toast.error('REAL orders are not validated for this release'); return }
    get().socket?.emit('set:account', { account: a })
  },

  setChartAsset: (a) => {
    set({ chartAsset: a, candles: [], forming: null })
    get().socket?.emit('subscribe', { asset: a })
  },

  updateConfig: (p) => new Promise<boolean>(resolve=>{
    const state=get()
    if(!state.socket?.connected){toast.error('Engine offline — settings not changed');resolve(false);return}
    if(p.autoTrade===true&&(state.mode!=='simulation'||state.accountType!=='demo')){
      toast.error('Auto-trade is available only in local DEMO simulation');resolve(false);return
    }
    const mode=state.mode, account=state.accountType
    state.socket.timeout(6000).emit('config:update',p,(error:unknown,r:any)=>{
      if(get().mode!==mode||get().accountType!==account){resolve(false);return}
      if(r?.config)set({config:r.config})
      if(error||!r?.ok){toast.error('Settings were not confirmed');resolve(false);return}
      resolve(true)
    })
  }),

  startBot: () => {
    const state = get()
    if (!state.socketConnected || state.mode === 'disconnected' || !state.config) {
      toast.error('Connect first — scanner not started'); return
    }
    if (!ledgerAllowsOrders(state.ledger) || (state.config.autoTrade && !simulationOrdersEnabled(state))) {
      toast.error('Scanner unavailable until ledger is ready and mode is valid'); return
    }
    state.socket?.timeout(5000).emit('bot:start', {}, (err: Error | null, r: any) => {
      if (err || !r?.ok) toast.error('Scanner start not confirmed')
      else toast.success(state.config?.autoTrade ? 'DEMO simulator started' : 'Signal scanner started')
    })
  },
  stopBot: () => {
    if (!get().socketConnected) { toast.error('Engine offline — stop not confirmed'); return }
    get().socket?.emit('bot:stop', {})
  },

  manualTrade: (direction, amount, expiry) => {
    const state = get()
    if (!ledgerAllowsOrders(state.ledger) || !simulationOrdersEnabled(state) || !Number.isFinite(amount) || amount <= 0
        || ![30, 60, 120, 300].includes(expiry)) {
      toast.error('Only local DEMO simulation orders are enabled'); return
    }
    state.socket?.timeout(5000).emit('trade:manual', {
      asset: state.chartAsset, direction, amount, expiry,
    }, (err: Error | null, r: any) => {
      if (err || !r?.ok) toast.error(r?.error ?? 'Simulation order was not confirmed')
      else toast.success('Simulation order acknowledged')
    })
  },

  runBacktest: (p) => {
    if (!get().socketConnected) {
      set({ backtest: { running: false, result: null, error: 'Engine offline' } }); return
    }
    set({ backtest: { running: true, result: null, error: null } })
    const mode=get().mode,asset=p.asset??get().chartAsset
    get().socket?.timeout(60000).emit('backtest:run', p, (err: Error | null, r: any) => {
      if (!err && r?.ok && r.result?.source===mode && r.result?.asset===asset && get().mode===mode) set({ backtest: { running: false, result: r.result, error: null } })
      else set({ backtest: { running: false, result: null, error: r?.error ?? 'Backtest failed' } })
    })
  },

  runAnalysis: (payload) => {
    set({ analysis: { running: true, data: null, error: null } })
    fetch('/api/analyze', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    })
      .then(r => r.json())
      .then(d => {
        if (d?.error) set({ analysis: { running: false, data: null, error: 'AI backend unavailable — analysis failed' } })
        else set({ analysis: { running: false, data: d.analysis ?? d, error: null } })
      })
      .catch(() => set({ analysis: { running: false, data: null, error: 'AI backend unreachable' } }))
  },

  refreshNews: () => {
    fetch('/api/news').then(r => r.json()).then((n: any) => set({ news: n })).catch(() => {})
  },

  retryLedger: () => new Promise<boolean>(resolve=>{
    const socket=get().socket
    if(!socket?.connected){resolve(false);return}
    socket.timeout(6000).emit('ledger:retry',{},(error:unknown,value:unknown)=>{
      const ledger=parseLedgerStatus(value)
      if(error||!ledger){resolve(false);return}
      set({ledger})
      resolve(ledgerAllowsOrders(ledger))
    })
  }),
  voidUnknown: (id) => new Promise<boolean>(resolve=>{
    const st=get()
    if(!st.socket?.connected||st.mode!=='simulation'||st.accountType!=='demo'||!ledgerCanVoid(st.ledger,id)){resolve(false);return}
    st.socket.timeout(6000).emit('sim:voidUnknown',{id,confirm:id},(error:unknown,r:any)=>{
      resolve(!error&&r?.ok===true)
    })
  }),

  scanNow: () => new Promise<'CALL' | 'PUT' | 'WAIT' | 'ERROR'>(resolve => {
    const state = get()
    if (!state.socket?.connected || !state.authenticated || !ledgerAllowsOrders(state.ledger) || state.mode === 'disconnected' || !state.chartAsset ||
       !liveQuoteAllowsSignal(state.mode,state.poConnection.phase,state.priceTimes[state.chartAsset],Date.now())) {
      resolve('ERROR'); return
    }
    const { mode, accountType, chartAsset } = state
    state.socket.timeout(5000).emit('signal:scan', { asset: chartAsset }, (error: unknown, r: any) => {
      const latest=get()
      if (error || !r?.ok || latest.mode!==mode || latest.accountType!==accountType || latest.chartAsset!==chartAsset) {
        resolve('ERROR'); return
      }
      if(r.decision==='WAIT' && r.signal===null) { resolve('WAIT'); return }
      if((r.decision==='CALL'||r.decision==='PUT') && r.saved===true && r.signal?.asset===chartAsset &&
         r.signal.direction?.toUpperCase()===r.decision && activeSignalMatchesFeed(r.signal,mode,accountType,Date.now())) {
        resolve(r.decision); return
      }
      resolve('ERROR')
    })
  }),

  takeSignal: (id) => {
    const state = get()
    const signal = state.signals.find(s => s.id === id)
    const now = Date.now()
    if (!ledgerAllowsOrders(state.ledger) || !signal || !activeSignalMatchesFeed(signal,state.mode,state.accountType,now) || !simulationSignalEntryAllowed(state, signal, now)) {
      toast.error('Simulation entry unavailable or entry time missed'); return
    }
    state.socket?.timeout(5000).emit('signal:take', { id }, (err: Error | null, r: any) => {
      if (!err && r?.ok && r.trade) {
        const t = r.trade as TradeRecord
        toast.success(`Signal taken · ${t.asset} ${t.direction.toUpperCase()}`, {
          description: `$${t.amount} · ${t.expirySeconds}s @ ${t.openPrice} · settles at expiry`,
        })
      } else {
        toast.error(r?.error ?? 'Could not take signal')
      }
    })
  },

  saveTelegram: (p) => new Promise<boolean>((resolve) => {
    const socket = get().socket
    if (!socket?.connected) { resolve(false); return }
    socket.timeout(5000).emit('tg:config', p, (error: unknown, r: any) => {
      if (r?.ok && !error) {
        toast.success('Telegram bridge saved', {
          description: p.enabled != null
            ? p.enabled ? 'Remote commands + alerts active' : 'Bridge disabled'
            : 'Configuration updated',
        })
        resolve(true)
      } else {
        toast.error(r?.error ?? 'Could not confirm Telegram config save')
        resolve(false)
      }
    })
  }),

  testTelegram: () => {
    get().socket?.emit('tg:test', {}, (r: any) => {
      if (r?.ok) toast.success('Test message sent', { description: 'Check your Telegram chat' })
      else toast.error(r?.error ?? 'Test failed — check token / chat ID')
    })
  },

  setPrefs: (p) => {
    const prefs = { ...get().prefs, ...p }
    set({ prefs })
    if (typeof window !== 'undefined') {
      localStorage.setItem('po-sound', prefs.sound ? 'on' : 'off')
      localStorage.setItem('po-notif', prefs.notifications ? 'on' : 'off')
    }
    if (p.notifications && typeof Notification !== 'undefined' && Notification.permission === 'default') {
      Notification.requestPermission().catch(() => {})
    }
  },
}))
