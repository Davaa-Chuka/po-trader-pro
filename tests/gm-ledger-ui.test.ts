import { test } from 'node:test'
import assert from 'node:assert/strict'
import { parseLedgerStatus,ledgerAllowsOrders,ledgerCanVoid } from '../src/lib/ledger-ui.ts'
const valid={ready:true,error:null,queued:0,reserved:3,unresolved:[{id:'sim-a',amount:3,reason:'restart'}]}
test('simulation UI requires confirmed ledger state; unresolved requires recorded reservation',()=>{
 assert.equal(ledgerAllowsOrders(parseLedgerStatus(valid)),true)
 assert.equal(ledgerCanVoid(parseLedgerStatus(valid),'sim-a'),true)
 assert.equal(ledgerCanVoid(parseLedgerStatus(valid),'sim-b'),false)
 assert.equal(ledgerAllowsOrders(parseLedgerStatus({...valid,ready:false})),false)
 assert.equal(ledgerAllowsOrders(parseLedgerStatus({...valid,error:'journal unavailable'})),false)
 for(const bad of [null,{}, {...valid,reserved:0},{...valid,queued:-1},{...valid,unresolved:[...valid.unresolved,...valid.unresolved]},{...valid,unresolved:[{id:'real',amount:3}]}])
  assert.equal(parseLedgerStatus(bad),null)
})
