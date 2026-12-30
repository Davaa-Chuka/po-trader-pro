import {test} from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {postgresUrl} from '../src/lib/storage.ts'
test('shared Prisma models are identical and PostgreSQL initialization is additive',()=>{
 const schema=p=>readFileSync(p,'utf8').split('model BotConfig')[1].split('// Single engine outbox')[0].trim()
 assert.equal(schema('prisma/schema.prisma'),schema('prisma/pg/schema.prisma'))
 const sql=readFileSync('prisma/pg/migrations/2026123001_durable/migration.sql','utf8')
 for(const name of ['BotConfig','Trade','Signal','Strategy','DemoCheckpoint','ReceiptQueue'])
   assert.ok(sql.includes('CREATE TABLE "'+name+'"'))
 assert.doesNotMatch(sql,/\b(DROP|DELETE|TRUNCATE)\b/i)
 assert.match(sql,/CREATE UNIQUE INDEX "Trade_signalId_key"/)
})
test('durable URL overrides Docker file and enforces TLS without leaking invalid input',()=>{
 const sqlite={DATABASE_URL:'file:/tmp/qa.db'}
 const base='postgresql://fixture:fixture-private@host.invalid/qa'
 const remote=PO_TRADER_POSTGRES_URL=>postgresUrl({...sqlite,PO_TRADER_POSTGRES_URL})
 assert.equal(postgresUrl(sqlite),undefined)
 assert.throws(()=>postgresUrl({...sqlite,RENDER:'true'}))
 assert.equal(new URL(remote(base+'?sslmode=require')).searchParams.get('sslaccept'),'strict')
 assert.equal(postgresUrl({DATABASE_URL:base+'?sslmode=require'}),remote(base+'?sslmode=require'))
 for(const bad of ['',base,base+'?sslmode=disable',base+'?sslmode=require&sslaccept=accept_invalid_certs',
    base+'?sslmode=require&sslmode=disable',base+'?sslmode=require&host=evil','file:/tmp/fallback.db'])
    assert.throws(()=>remote(bad),e=>!e.message.includes('fixture-private'))
})
