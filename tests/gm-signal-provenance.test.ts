import { test } from 'node:test'
import assert from 'node:assert/strict'
import { activeSignalMatchesFeed, signalSourceLabel } from '../src/lib/signal-provenance.ts'
const fixture={direction:'call',confidence:77,expirySeconds:60,createdAt:10000,entryAt:11000,expiresAt:71000,provenance:{source:'simulation',mode:'demo',version:'fixture',expirySeconds:60,payoutVerified:false}}
test('qualified synthetic signal retains its own source and exact countdown',()=>{
 assert.equal(activeSignalMatchesFeed(fixture,'simulation','demo',10000),true)
 assert.equal(activeSignalMatchesFeed(fixture,'simulation','demo',70999),true)
 assert.equal(activeSignalMatchesFeed(fixture,'simulation','demo',71000),false)
 assert.equal(activeSignalMatchesFeed(fixture,'simulation','demo',9999),false)
})
test('wrong source/account, missing provenance, invalid duration or direction never show active',()=>{
 assert.equal(activeSignalMatchesFeed(fixture,'live','demo',12000),false)
 assert.equal(activeSignalMatchesFeed(fixture,'simulation','real',12000),false)
 assert.equal(activeSignalMatchesFeed(fixture,'disconnected','demo',12000),false)
 for(const wrong of [{...fixture,provenance:undefined},{...fixture,expiresAt:71001},{...fixture,confidence:101},{...fixture,direction:'wait'},{...fixture,provenance:{...fixture.provenance,version:''}},{...fixture,provenance:{...fixture.provenance,expirySeconds:120}}]){
  assert.equal(activeSignalMatchesFeed(wrong,'simulation','demo',12000),false)
 }
 assert.match(signalSourceLabel(undefined),/not verified/)
 assert.match(signalSourceLabel(fixture.provenance),/Synthetic/)
})
