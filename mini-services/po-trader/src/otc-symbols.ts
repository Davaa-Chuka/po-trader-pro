// Verified against OTCFeed's public Pocket Option catalog 2026-12-30.
// Limited to five selectable OTC pairs for the account's free tier; not an order list.
export const OTC_TRIAL_PAIRS = {
  'po.EURUSD_otc': { label:'EUR/USD OTC', asset:'EURUSD_otc', digits:5 },
  'po.GBPUSD_otc': { label:'GBP/USD OTC', asset:'GBPUSD_otc', digits:5 },
  'po.USDJPY_otc': { label:'USD/JPY OTC', asset:'USDJPY_otc', digits:3 },
  'po.USDCHF_otc': { label:'USD/CHF OTC', asset:'USDCHF_otc', digits:5 },
  'po.USDCAD_otc': { label:'USD/CAD OTC', asset:'USDCAD_otc', digits:5 },
} as const
export type OtcTrialSymbol=keyof typeof OTC_TRIAL_PAIRS
export const DEFAULT_OTC_SYMBOL:OtcTrialSymbol='po.EURUSD_otc'
export function isOtcTrialSymbol(value:unknown):value is OtcTrialSymbol {
  return typeof value==='string' && Object.prototype.hasOwnProperty.call(OTC_TRIAL_PAIRS,value)
}
