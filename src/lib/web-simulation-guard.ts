// A browser-side safety belt; the server must apply its own independent guard.
export interface OrderUiState {
  socketConnected: boolean
  mode: string
  accountType: string
  config: { autoTrade: boolean } | null
}
export function simulationOrdersEnabled(state: OrderUiState): boolean {
  return state.socketConnected && state.mode === 'simulation'
    && state.accountType === 'demo' && state.config?.autoTrade === true
}
export function simulationSignalEntryAllowed(state: OrderUiState, signal: {
  acted: boolean; entryAt: number; expiresAt: number
} | undefined, now: number): boolean {
  return simulationOrdersEnabled(state) && !!signal && signal.acted === false
    && Number.isFinite(now) && Number.isFinite(signal.entryAt) && Number.isFinite(signal.expiresAt)
    && now >= signal.entryAt && now < signal.expiresAt && now - signal.entryAt <= 1500
}
