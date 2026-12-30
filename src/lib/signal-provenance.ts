// The current feed must never present a historic or cross-market signal as active.
export interface SignalIdentity {
  source: string
  mode: string
  version: string
  expirySeconds: number
  payoutVerified: boolean
}
export interface SignalTiming {
  direction: string
  confidence: number
  createdAt: number
  entryAt: number
  expiresAt: number
  expirySeconds: number
  provenance?: SignalIdentity
}
export function signalMatchesFeed(signal: SignalTiming, source: string, account: string): boolean {
  const p = signal.provenance
  return ['simulation','live','deriv'].includes(source) &&
    ['demo','real'].includes(account) &&
    !!p && p.source === source && p.mode === account &&
    typeof p.version === 'string' && p.version.length > 0 &&
    typeof p.payoutVerified === 'boolean' &&
    p.expirySeconds === signal.expirySeconds &&
    [30,60,120,300].includes(signal.expirySeconds) &&
    ['call','put'].includes(signal.direction) &&
    Number.isFinite(signal.confidence) && signal.confidence >= 0 && signal.confidence <= 100 &&
    [signal.createdAt,signal.entryAt,signal.expiresAt].every(Number.isFinite) &&
    signal.createdAt <= signal.expiresAt &&
    signal.expiresAt - signal.entryAt === signal.expirySeconds * 1000
}
export function activeSignalMatchesFeed(signal: SignalTiming, source: string, account: string, now: number): boolean {
  return Number.isFinite(now) && now > 0 && signalMatchesFeed(signal,source,account) &&
    signal.createdAt <= now && now < signal.expiresAt
}
export function signalSourceLabel(p: SignalIdentity | undefined): string {
  if (!p) return 'Legacy · source not verified'
  if (p.source === 'simulation') return 'Synthetic simulation'
  if (p.source === 'live') return 'Pocket Option · feed not validated'
  if (p.source === 'deriv') return 'Deriv · separate market'
  return 'Unverified source'
}

// An active Pocket Option projection additionally needs an up-to-date
// broker-timestamped quote accepted by the engine. Other source policies differ.
export function liveQuoteAllowsSignal(mode:string,phase:string,time:number|undefined,now:number):boolean {
  if(mode!=='live')return true
  return phase==='authenticated' && typeof time==='number' && Number.isFinite(time) &&
    Number.isFinite(now) && now>=time && now-time<=5000
}
