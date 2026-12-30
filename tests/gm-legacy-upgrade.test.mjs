// Production migration preflight using ONLY disposable SQLite fixtures.
import {test} from 'node:test'
import assert from 'node:assert/strict'
import {DatabaseSync} from 'node:sqlite'
import {spawnSync} from 'node:child_process'
import {mkdtempSync, readFileSync, readdirSync, statSync, existsSync,writeFileSync,rmSync} from 'node:fs'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
const bun=process.env.GM_BUN_PATH||'bun'
const sql=readFileSync('prisma/migrations/2026122902_receipts/legacy-baseline.sql','utf8')
const fixture=()=>{
 const dir=mkdtempSync(join(tmpdir(),'po-legacy-migrate-')),file=join(dir,'qa.db')
 return {dir,file,cleanup:()=>rmSync(dir,{recursive:true,force:true})}
}
function create(file,wal=false){
 const db=new DatabaseSync(file)
 if(wal)db.exec('PRAGMA journal_mode=WAL')
 db.exec(sql)
 db.exec("INSERT INTO BotConfig(id,ssid,derivToken,minConfidence,autoTrade,updatedAt) VALUES('main','fake-legacy-po','fake-legacy-deriv',82,1,1735000000000)")
 db.exec("INSERT INTO Trade(id,asset,direction,amount,status,profit) VALUES('old-win','X','call',1,'win',999),('old-open','X','put',3,'open',0)")
 db.exec("INSERT INTO Signal(id,asset,direction,confidence,indicators) VALUES('legacy','X','call',95,'{\"legacy\":true}')")
 db.exec("INSERT INTO Strategy(id,name,rules,stats,createdAt,updatedAt) VALUES('legacy','Old fixture','{}','{\"trades\":900}',1735000000000,1735000000000)")
 return db
}
function run(file){
 return spawnSync(bun,['scripts/migrate-legacy.mjs'],{encoding:'utf8',env:{...process.env,DATABASE_URL:'file:'+file},timeout:20000})
}
function compareLegacy(backup,file){
 const old=new DatabaseSync(backup,{readOnly:true}),now=new DatabaseSync(file,{readOnly:true})
 try{
  for(const name of ['BotConfig','Trade','Signal','Strategy']){
   const cols=old.prepare('PRAGMA table_info("'+name+'")').all().map(c=>'"'+c.name+'"').join(',')
   const q='SELECT '+cols+' FROM "'+name+'" ORDER BY id'
   assert.deepEqual(now.prepare(q).all(),old.prepare(q).all())
  }
  assert.equal(now.prepare('SELECT count(*) AS n FROM Trade WHERE market IS NULL AND engineVersion IS NULL').get().n,2)
  assert.equal(now.prepare('PRAGMA integrity_check').get().integrity_check,'ok')
  assert.ok(now.prepare('PRAGMA index_list("Trade")').all().some(i=>i.name==='Trade_signalId_key'&&i.unique===1))
 }finally{old.close();now.close()}
}
for(const wal of [false,true])test('exact legacy schema upgrade + private backup, idempotent '+(wal?'WAL':'rollback journal'),()=>{
 const f=fixture()
 try{
  const writer=create(f.file,wal)
  if(!wal)writer.close()
  const result=run(f.file)
  try{assert.equal(result.status,0,result.stderr+result.stdout)}finally{if(wal)writer.close()}
  const files=readdirSync(f.dir).filter(n=>n.includes('.legacy-backup-'))
  assert.equal(files.length,1)
  const backup=join(f.dir,files[0])
  assert.equal(statSync(backup).mode&0o777,0o600)
  compareLegacy(backup,f.file)
  assert.equal(run(f.file).status,0)
  assert.equal(readdirSync(f.dir).filter(n=>n.includes('.legacy-backup-')).length,1)
 }finally{f.cleanup()}
})
for(const kind of ['partial','extra-table','journal'])test('refuse ambiguous '+kind+' baseline without writing',()=>{
 const f=fixture()
 try{
  const db=create(f.file)
  if(kind==='partial')db.exec('ALTER TABLE Trade ADD COLUMN market TEXT')
  if(kind==='extra-table')db.exec('CREATE TABLE unknown(x INT)')
  db.close()
  if(kind==='journal')writeFileSync(f.file+'.receipts.json','unverified')
  const before=readFileSync(f.file)
  assert.notEqual(run(f.file).status,0)
  assert.deepEqual(readFileSync(f.file),before)
  assert.equal(readdirSync(f.dir).filter(n=>n.includes('.legacy-backup-')).length,0)
 }finally{f.cleanup()}
})
test('absent database is not created before standard schema initialization',()=>{
 const f=fixture();try{assert.equal(run(f.file).status,0);assert.equal(existsSync(f.file),false)}finally{f.cleanup()}
})
