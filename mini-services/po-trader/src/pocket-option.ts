// ─── Pocket Option live WebSocket client (unofficial reverse-engineered API) ─
// Protocol: Engine.IO v4 over WebSocket + socket.io v4 message framing.
// Auth: raw SSID string (from browser cookie) sent right after WS handshake.

import WebSocket from 'ws'
import { EventEmitter } from 'events'

export interface POEvents {
  auth: (account: 'demo' | 'real') => void
  authFail: (reason: string) => void
  balance: (balance: number, isDemo: boolean) => void
  tick: (asset: string, price: number, epoch: number) => void
  candles: (asset: string, candles: [number, number, number, number, number][]) => void
  assets: (assets: unknown) => void
  orderOpened: (data: Record<string, unknown>) => void
  orderFailed: (data: unknown) => void
  orderClosed: (data: Record<string, unknown>) => void
  closed: (reason: string) => void
  log: (msg: string) => void
}

export const PO_SERVERS: Record<string, string> = {
  'api-l': 'wss://api-l.po.market/socket.io/?EIO=4&transport=websocket',
  'api-eu': 'wss://api-eu.po.market/socket.io/?EIO=4&transport=websocket',
  'api-us': 'wss://api-us.po.market/socket.io/?EIO=4&transport=websocket',
  'api-msl': 'wss://api-msl.po.market/socket.io/?EIO=4&transport=websocket',
}

export interface POConnectionStatus {
  phase:'idle'|'connecting'|'authenticated'|'reconnecting'|'error'
  error:string|null
}
const MAX_RECONNECT_ATTEMPTS=3
const AUTH_TIMEOUT_MS=20000
const validAsset=(asset:unknown):asset is string=>typeof asset==='string' && /^[\w.-]{1,80}$/.test(asset)
export class PocketOptionClient extends EventEmitter {
  private ws: WebSocket | null = null
  private ssid = ''
  private region: keyof typeof PO_SERVERS = 'api-l'
  private authenticated = false
  private closedByUser = false
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null
  private lastPingAt = 0
  private authTimer:ReturnType<typeof setTimeout>|null=null
  private reconnectAttempts=0
  private authenticatedAccount:'demo'|'real'|null=null
  private phase:POConnectionStatus['phase']='idle'
  private error:string|null=null

  status():POConnectionStatus{return {phase:this.phase,error:this.error}}
  private setStatus(phase:POConnectionStatus['phase'],error:string|null=null){
    this.phase=phase;this.error=error;this.emit('status',this.status())
  }
  private clearAuthTimer(){if(this.authTimer)clearTimeout(this.authTimer);this.authTimer=null}
  private failAuth(reason:string){
    this.close('auth rejected')
    this.setStatus('error',reason)
    this.emit('authFail',reason)
  }
  connected = false

  get isAuthenticated() { return this.authenticated }

  /** Normalize a pasted SSID cookie value into the raw `42["auth",...]` message. */
  static normalizeSsid(raw: string): string {
    let s = raw.trim()
    // The cookie is URL-encoded; decode until stable
    for (let i = 0; i < 3; i++) {
      try {
        const d = decodeURIComponent(s)
        if (d === s) break
        s = d
      } catch { break }
    }
    if (s.startsWith('42["auth"')) return s
    // User pasted only the inner session string — wrap it
    if (s.startsWith('a:4:')) {
      return '42' + JSON.stringify(['auth',{session:s,isDemo:1,uid:'0'}])
    }
    return s
  }

  static extractSsidInfo(ssid: string): { isDemo: boolean; uid: string } {
    try {
      const m = ssid.match(/"isDemo"\s*:\s*(\d)/)
      const u = ssid.match(/"uid"\s*:\s*"?(\d+)"?/)
      return { isDemo: m ? m[1] === '1' : true, uid: u ? u[1] : '0' }
    } catch {
      return { isDemo: true, uid: '0' }
    }
  }

  static validAuthFrame(raw:string):string|null {
    const normalized=PocketOptionClient.normalizeSsid(raw)
    try{
      if(!normalized.startsWith('42')||normalized.length>8192)return null
      const frame=JSON.parse(normalized.slice(2))
      if(!Array.isArray(frame)||frame.length!==2||frame[0]!=='auth'||
        !frame[1]||typeof frame[1]!=='object'||Array.isArray(frame[1])||
        typeof frame[1].session!=='string'||!frame[1].session.trim()||
        ('isDemo' in frame[1]&&![1,true,'1'].includes(frame[1].isDemo)))return null
      return normalized
    }catch{return null}
  }

  connect(ssidRaw: string, region: string):boolean {
    const normalized=PocketOptionClient.validAuthFrame(ssidRaw)
    if(!normalized){
      if(!this.authenticated&&!this.connected)this.setStatus('error','Invalid authentication frame; connection not started')
      this.emit('authFail','Invalid authentication frame')
      return false
    }
    this.close('reconnect')
    this.ssid = normalized
    this.region = (region in PO_SERVERS ? region : 'api-l') as keyof typeof PO_SERVERS
    this.closedByUser = false
    this.reconnectAttempts=0
    this.open()
    return true
  }

  private open() {
    const url = PO_SERVERS[this.region]
    this.emit('log', `Connecting to Pocket Option (${this.region})…`)
    this.setStatus('connecting')
    let ws:WebSocket
    try{ ws = new WebSocket(url, {
      headers: {
        'Origin': 'https://pocketoption.com',
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36',
      },
      handshakeTimeout: 15000,
    }) }catch{
      this.scheduleReconnect();return
    }
    this.ws = ws
    this.clearAuthTimer()
    this.authTimer=setTimeout(()=>{
      if(this.ws===ws&&!this.authenticated)this.failAuth('Authentication timed out; reconnect manually')
    },AUTH_TIMEOUT_MS).unref()

    ws.on('open', () => {
      if (this.ws !== ws) return
      this.connected = true
      this.emit('log', 'WebSocket open — sending SSID auth…')
    })
    ws.on('message', (data: WebSocket.RawData) => { if (this.ws === ws) this.handleMessage(data.toString()) })
    ws.on('error', (err: Error) => {
      if (this.ws === ws) this.emit('log', 'PO WS error')
    })
    ws.on('close', (code: number, reason: Buffer) => {
      if (this.ws !== ws) return
      this.ws = null
      this.connected = false
      this.clearAuthTimer()
      this.authenticated = false
      this.authenticatedAccount=null
      // Never forward remote close reasons: they may contain sensitive values.
      this.emit('closed','socket closed')

      if (!this.closedByUser) {
        this.scheduleReconnect()
      }
    })
  }

  private scheduleReconnect() {
    if (this.reconnectTimer||this.closedByUser) return
    if(this.reconnectAttempts>=MAX_RECONNECT_ATTEMPTS){
      this.closedByUser=true;this.ssid=''
      this.setStatus('error','Connection interrupted; reconnect manually')
      return
    }
    this.reconnectAttempts++
    this.setStatus('reconnecting')
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null
      if (!this.closedByUser) {
        this.emit('log', 'Reconnecting to Pocket Option…')
        this.open()
      }
    }, 5000).unref()
  }

  private handleMessage(msg: string) {
    // Engine.IO heartbeat: server pings with '2', we pong with '3'
    if (msg === '2') {
      this.send('3')
      this.lastPingAt = Date.now()
      return
    }
    if (msg === '3') return
    // Engine.IO open handshake: 0{"sid":...,"pingInterval":25000,...}
    if (msg.startsWith('0{')) {
      // socket.io v4: connect to namespace, then send SSID auth event
      this.send('40')
      this.send(this.ssid)
      return
    }
    // namespace connect ack from server ('40' or '40{"sid":...}') — nothing to do
    if (msg === '40' || msg.startsWith('40{')) return
    if(msg.startsWith('44')){this.failAuth('Connection or authentication rejected');return}
    // socket.io event: 42["event",payload]
    if (msg.startsWith('42')) {
      this.handleSocketIOMessage(msg)
    }
  }

  private handleSocketIOMessage(msg: string) {
    // format: 42["event",payload]
    let parsed: [string, unknown]
    try {
      parsed = JSON.parse(msg.slice(2))
    } catch { return }
    if (!Array.isArray(parsed) || typeof parsed[0] !== 'string') return
    const [event, payload] = parsed

    if(event==='failauth'||event==='authFail'||event==='errorauth'){
      this.failAuth('Authentication rejected');return
    }
    if(event!=='successauth'&&!this.authenticated)return
    switch (event) {
      case 'successauth': {
        if (payload !== 'real' && payload !== 'demo') { this.failAuth('Unconfirmed account type'); return }
        if(payload==='real'){this.failAuth('Only read-only DEMO account data is supported');return}
        const account = 'demo'
        if(this.authenticated){if(this.authenticatedAccount!==account)this.failAuth('Account changed unexpectedly');return}
        this.authenticated = true
        this.authenticatedAccount=account
        this.reconnectAttempts=0
        this.clearAuthTimer()
        this.setStatus('authenticated')
        this.emit('log', `Authenticated (${account} account)`)
        this.emit('auth', account)
        // request all ticker streams
        this.send('42["subfor"]')
        break
      }
      case 'successupdateBalance':
      case 'updateBalance': {
        const p = payload as { balance?: number; isDemo?: number }
        if (p && typeof p.balance === 'number' && Number.isFinite(p.balance) && p.balance>=0 && (p.isDemo===0||p.isDemo===1)) {
          this.emit('balance', p.balance, !!p.isDemo)
        }
        break
      }
      case 'updateStream': {
        // Reject ambiguous [symbol,price] frames without broker time.
        const p = payload as [string, number, number]
        if (Array.isArray(p) && validAsset(p[0]) && Number.isFinite(p[1]) &&
            Number.isFinite(p[2]) && p[2] > 0 && Math.abs(Date.now()-p[1]*1000) <= 5000) {
          this.emit('tick', p[0], p[2], p[1])
        }
        break
      }
      case 'load_history_period': {
        const p = payload as { asset?: string; data?: [number, number, number, number, number][] }
        if (p && validAsset(p.asset) && Array.isArray(p.data) && p.data.length<=5000) {
          this.emit('candles', p.asset, p.data)
        }
        break
      }
      case 'updateAssets':
      case 'symbol': {
        this.emit('assets', payload)
        break
      }
      case 'successopenOrder': {
        this.emit('orderOpened', (payload ?? {}) as Record<string, unknown>)
        break
      }
      case 'failopenOrder': {
        this.emit('orderFailed', payload)
        break
      }
      case 'successcloseOrder': {
        this.emit('orderClosed', (payload ?? {}) as Record<string, unknown>)
        break
      }
      default:
        // unknown events ignored
        break
    }
  }

  // ─── Outgoing commands ─────────────────────────────────────────────────────

  send(raw: string) {
    if (raw !== '3' && raw !== '40') {
      if (!raw.startsWith('42')) return
      try {
        const frame = JSON.parse(raw.slice(2))
        if (!Array.isArray(frame) || !['auth','subfor','change_symbol','load_history_period'].includes(frame[0])) return
      } catch { return }
    }
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.ws.send(raw)
    }
  }

  changeSymbol(asset: string, period = 60) {
    if(!this.authenticated||!validAsset(asset)||period!==60)return
    this.send('42'+JSON.stringify(['change_symbol',{asset,period}]))
  }

  loadHistory(asset: string, indexTs: number, offsetSec: number, period = 60) {
    if(!this.authenticated||!validAsset(asset)||period!==60||!Number.isSafeInteger(indexTs)||
       indexTs<=0||!Number.isSafeInteger(offsetSec)||offsetSec<60||offsetSec>7200)return
    this.send('42'+JSON.stringify(['load_history_period',{asset,time:period,index:indexTs,offset:offsetSec}]))
  }

  changeBalance(account: 'demo' | 'real') {
    this.send(`42["change_balance",{"account":"${account}"}]`)
  }

  openOrder(opts: { asset: string; amount: number; action: 'call' | 'put'; isDemo: boolean; requestId: number; time: number; optionType?: number }) {
    const payload = {
      asset: opts.asset,
      amount: opts.amount,
      action: opts.action,
      isDemo: opts.isDemo ? 1 : 0,
      requestId: opts.requestId,
      optionType: opts.optionType ?? 100,
      time: opts.time,
    }
    // No order transport without a verified settlement ledger.
    this.emit('orderFailed', {requestId:payload.requestId, reason:'Broker orders locked'})
  }

  close(reason = 'user') {
    this.closedByUser = true
    this.clearAuthTimer()
    this.ssid=''
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer)
      this.reconnectTimer = null
    }
    if (this.ws) {
      const ws=this.ws;this.ws=null
      try { ws.close(1000) } catch { /* ignore */ }
    }
    this.connected = false
    this.authenticated = false
    this.authenticatedAccount=null
    this.setStatus('idle')
    this.emit('closed', reason)
  }
}
