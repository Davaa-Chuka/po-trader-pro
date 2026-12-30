// Readonly SSR proof of the exact owner-facing next-minute display. No provider or orders.
import {test} from 'node:test'
import assert from 'node:assert/strict'
import {spawnSync} from 'node:child_process'
const bun=process.env.GM_BUN_PATH
// Bun transpiles the real component; React renderToStaticMarkup uses current time.
test('next M1 target appears only before its entry; old snapshot and expired research say WAIT',()=>{
 const result=spawnSync(bun,['--eval',`import React from 'react'; import {renderToStaticMarkup} from 'react-dom/server'; import {OtcResearchSummary} from './src/components/trader/OtcResearchSummary.tsx'; import {replayM1} from './mini-services/po-trader/src/monte-carlo.ts';
 const minute=Math.floor(Date.now()/60000)*60000;const original=Date.now;Date.now=()=>minute+38000;
 const bars=Array.from({length:180},(_,i)=>({time:minute/1000-(180-i)*60,open:100,high:102,low:98,close:100+[1,1,-1,-1][i%4],complete:true}));
 const r=replayM1({source:'OTCFeed',symbol:'po.EURUSD_otc',phase:'closed-M1',asOfMs:Date.now(),bars});
 const render=(research)=>renderToStaticMarkup(React.createElement(OtcResearchSummary,{research}));
 const before=render(r);Date.now=()=>r.nextM1.entryAt;const expired=render(r);Date.now=()=>minute+38000;const older=render({...r,nextM1:undefined});Date.now=original;
 console.log(JSON.stringify({before,expired,older,entry:r.nextM1.entryAt,expiry:r.nextM1.expiresAt,asOf:r.asOfMs}))`],{encoding:'utf8',timeout:5000})
 assert.equal(result.status,0,result.stderr);const r=JSON.parse(result.stdout);assert.equal(r.entry-r.asOf,22000);assert.equal(r.expiry-r.entry,60000)
 assert.match(r.before,/Next M1 research: UP \/ CALL/);assert.match(r.before,/10,000 draws/);assert.match(r.before,/Current M1 reference/);assert.match(r.before,/actionable: No/)
 assert.match(r.expired,/WAIT · Snapshot expired/);assert.doesNotMatch(r.expired,/Next M1 research: UP/);assert.match(r.older,/WAIT · Snapshot expired/)
})
