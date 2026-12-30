// Only an explicit, validated engine snapshot can enable simulated order controls.
export interface LedgerStatus {
  ready: boolean
  queued: number
  error: string | null
  reserved: number
  unresolved: {id:string;amount:number;reason?:string}[]
}
export function parseLedgerStatus(value: unknown): LedgerStatus|null {
  if(!value || typeof value!=='object') return null
  const x=value as LedgerStatus
  if(typeof x.ready!=='boolean'||!Number.isInteger(x.queued)||x.queued<0||
     (x.error!==null&&typeof x.error!=='string')||!Number.isFinite(x.reserved)||x.reserved<0||
     !Array.isArray(x.unresolved)||x.unresolved.some(r=>!r||typeof r.id!=='string'||
       !/^sim-[a-zA-Z0-9-]{1,90}$/.test(r.id)||!Number.isFinite(r.amount)||r.amount<=0||
       (r.reason!==undefined&&typeof r.reason!=='string'))) return null
  if(new Set(x.unresolved.map(r=>r.id)).size!==x.unresolved.length ||
     Math.round(x.unresolved.reduce((a,r)=>a+r.amount,0)*100)>Math.round(x.reserved*100)) return null
  return x
}
export function ledgerAllowsOrders(ledger: LedgerStatus|null): boolean {
  return ledger?.ready===true && ledger.error===null
}
export function ledgerCanVoid(ledger:LedgerStatus|null,id:string):boolean {
  return ledgerAllowsOrders(ledger)&&ledger!.unresolved.some(r=>r.id===id)
}
