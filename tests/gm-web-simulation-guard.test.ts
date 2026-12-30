import { test } from 'node:test'
import assert from 'node:assert/strict'
import { simulationOrdersEnabled, simulationSignalEntryAllowed } from '../src/lib/web-simulation-guard.ts'
const demo = { socketConnected: true, mode: 'simulation', accountType: 'demo', config: { autoTrade: true } }
test('only explicit local DEMO simulation order opt-in is eligible', () => {
  assert.equal(simulationOrdersEnabled(demo), true)
  for (const x of [
    { ...demo, socketConnected: false }, { ...demo, mode: 'live' }, { ...demo, mode: 'deriv' },
    { ...demo, accountType: 'real' }, { ...demo, config: { autoTrade: false } }, { ...demo, config: null },
  ]) assert.equal(simulationOrdersEnabled(x), false)
})
test('signal entry requires a live entry window, no early/late or duplicate action', () => {
  const signal = { acted: false, entryAt: 10000, expiresAt: 70000 }
  assert.equal(simulationSignalEntryAllowed(demo, signal, 9999), false)
  assert.equal(simulationSignalEntryAllowed(demo, signal, 10000), true)
  assert.equal(simulationSignalEntryAllowed(demo, signal, 11500), true)
  assert.equal(simulationSignalEntryAllowed(demo, signal, 11501), false)
  assert.equal(simulationSignalEntryAllowed(demo, signal, 70000), false)
  assert.equal(simulationSignalEntryAllowed(demo, { ...signal, acted: true }, 10001), false)
  assert.equal(simulationSignalEntryAllowed(demo, undefined, 10001), false)
  assert.equal(simulationSignalEntryAllowed(demo, signal, NaN), false)
  assert.equal(simulationSignalEntryAllowed({ ...demo, mode: 'live' }, signal, 10001), false)
})
