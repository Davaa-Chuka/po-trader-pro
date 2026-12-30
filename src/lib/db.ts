import { PrismaClient } from '@prisma/client'
import { postgresUrl } from './storage'

// Next and the Bun engine use the same application schema. Resolve the
// separately generated PG client only at runtime, never in a browser bundle.
const pg=postgresUrl()
const globalDB=globalThis as typeof globalThis & {poClients?:Map<string,PrismaClient>}
const clients=globalDB.poClients??=new Map()
const key=pg?'postgres':'sqlite'
function createClient(){
  if(!pg)return new PrismaClient()
  const load=process.getBuiltinModule('module').createRequire(process.cwd()+'/package.json')
  const Client:typeof PrismaClient=load('po-pg-client').PrismaClient
  return new Client({datasourceUrl:pg,transactionOptions:{isolationLevel:'Serializable'}})
}
export const db=clients.get(key)??createClient()
clients.set(key,db)
