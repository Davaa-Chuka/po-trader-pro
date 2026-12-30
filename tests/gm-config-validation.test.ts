import { test } from 'node:test'
import assert from 'node:assert/strict'
import { validateSettings,confirmedSettings } from '../mini-services/po-trader/src/config-validation.ts'
test('accept supported exact values; reject invalid or unknown settings without clamping',()=>{
 const assets=new Set(['EURUSD_otc'])
 assert.deepEqual(validateSettings({tradeAmount:2.34,minConfidence:80,selectedAssets:['EURUSD_otc'],autoTrade:false},'socket',assets),
  {tradeAmount:2.34,minConfidence:80,selectedAssets:['EURUSD_otc'],autoTrade:false})
 for(const invalid of [{tradeAmount:0.111},{tradeAmount:NaN},{minConfidence:96},{expirySeconds:22},{maxTrades:3.1},{selectedAssets:['unknown']},
  {selectedAssets:['EURUSD_otc','EURUSD_otc']},{adaptiveThresholds:true},{demoMode:false},{ssid:'secret'}, {autoTrade:'true'}])
   assert.equal(validateSettings(invalid,'socket',assets),null)
 assert.deepEqual(validateSettings({selectedAssets:'["EURUSD_otc"]',serverRegion:'api-l'},'storage'),{selectedAssets:'["EURUSD_otc"]',serverRegion:'api-l'})
 assert.equal(validateSettings({derivToken:'secret'},'storage'),null)
})
test('settings save confirmation requires exact server readback, not just HTTP success',()=>{
 const values={minConfidence:80,selectedAssets:'["EURUSD_otc"]'}
 assert.equal(confirmedSettings(values,{ok:true,...values,ssid:null}),true)
 assert.equal(confirmedSettings(values,{ok:true}),false)
 assert.equal(confirmedSettings(values,{ok:true,...values,minConfidence:65}),false)
})
