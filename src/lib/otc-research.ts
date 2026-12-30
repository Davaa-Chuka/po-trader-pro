import { spawn } from 'node:child_process'
import { resolve } from 'node:path'
import type { OtcSnapshot } from './otcfeed'
import type { ResearchResult } from '../../mini-services/po-trader/src/monte-carlo'
export type OtcResearch = ResearchResult | {status:'unavailable';reason:'worker';actionable:false}
const unavailable=(reason:'stale'|'history'|'worker'):OtcResearch=>({status:'unavailable',reason,actionable:false})

// Accept only server-validated OtcSnapshot, never request JSON. One bounded job at
// a time; no scanner, trade or provider request side effect. Same snapshot shares work.
export function createOtcResearch(executable=process.execPath, workingDir=process.cwd(), clock=Date.now) {
  let active: {snapshot:OtcSnapshot; task:Promise<OtcResearch>}|null=null
  let cached: {snapshot:OtcSnapshot; result:OtcResearch}|null=null
  const fresh=(s:OtcSnapshot)=>s.latestClosed && s.fetchedAt<=clock() && Math.floor(s.fetchedAt/60000)===Math.floor(clock()/60000)
  return async (snapshot:OtcSnapshot):Promise<OtcResearch>=>{
    if(!fresh(snapshot))return unavailable('stale')
    if(!snapshot.historyReady || snapshot.closed.length<120 || snapshot.closed.length>500)return unavailable('history')
    if(cached?.snapshot===snapshot)return cached.result.status==='research' && clock()>=cached.result.expiresAt?unavailable('stale'):cached.result
    if(active)return active.snapshot===snapshot?await active.task:unavailable('worker')
    const task=new Promise<OtcResearch>((done)=>{
      let child:ReturnType<typeof spawn>
      try{child=spawn(executable,[resolve(workingDir,'mini-services/po-trader/src/monte-carlo-worker.ts')],{cwd:workingDir,env:{PATH:process.env.PATH,NODE_ENV:'production'},stdio:['pipe','pipe','ignore']})}catch{return done(unavailable('worker'))}
      let output='',finished=false
      const end=(result:OtcResearch)=>{if(finished)return;finished=true;clearTimeout(timer);done(result)}
      const cancel=()=>{child.kill('SIGKILL');end(unavailable('worker'))}
      const timer=setTimeout(cancel,5000)
      child.on('error',()=>end(unavailable('worker')))
      child.stdout?.on('data',(chunk:Buffer)=>{output+=chunk.toString();if(output.length>25000)cancel()})
      child.stdin?.on('error',()=>cancel())
      child.on('close',(code)=>{
        if(code!==0)return end(unavailable('worker'))
        try{
          const result=JSON.parse(output) as OtcResearch
          if(!fresh(snapshot))return end(unavailable('stale'))
          if(result?.actionable!==false || !['research','unavailable'].includes(result.status))return end(unavailable('worker'))
          if(result.status==='research' && (result.source!==snapshot.source||result.symbol!==snapshot.symbol||result.asOfMs!==snapshot.fetchedAt||result.expiresAt<=clock()||result.calibratedProbability!==null))return end(unavailable('stale'))
          return end(result)
        }catch{return end(unavailable('worker'))}
      })
      try{child.stdin?.end(JSON.stringify(snapshot))}catch{cancel()}
    })
    active={snapshot,task}
    try{const result=await task;cached={snapshot,result};return result}finally{if(active?.task===task)active=null}
  }
}
export const runOtcResearch=createOtcResearch()
