// Server-only. The dedicated private URL wins over Docker's SQLite default.
export function postgresUrl(env:NodeJS.ProcessEnv=process.env):string|undefined {
  const raw=env.PO_TRADER_POSTGRES_URL ?? env.DATABASE_URL
  if(env.PO_TRADER_POSTGRES_URL===undefined && (raw===undefined || raw.startsWith('file:'))) {
    if(env.RENDER==='true' && env.PO_TRADER_SQLITE_ONLY!=='1')throw Error('Render requires durable database configuration')
    return
  }
  try {
    const url=new URL(raw!)
    if(!['postgres:','postgresql:'].includes(url.protocol)||!url.username||!url.hostname||
       !/^\/[A-Za-z0-9_.-]+$/.test(url.pathname)||url.hash)throw Error()
    const local=url.hostname==='127.0.0.1' && env.RENDER!=='true'
    for(const key of url.searchParams.keys()){
      if(!['sslmode','sslaccept','connection_limit','connect_timeout','pool_timeout','channel_binding'].includes(key)||
         url.searchParams.getAll(key).length!==1)throw Error()
    }
    const mode=url.searchParams.get('sslmode')
    if(!local && (!url.password||mode!=='require'))throw Error()
    if(mode==='require'){
      if(url.searchParams.has('sslaccept')&&url.searchParams.get('sslaccept')!=='strict')throw Error()
      url.searchParams.set('sslaccept','strict')
    }else if(!local||mode!=='disable')throw Error()
    for(const [key,value] of [['connection_limit','2'],['connect_timeout','12'],['pool_timeout','12']]){
      const v=url.searchParams.get(key)??value
      if(!/^[1-9][0-9]?$/.test(v))throw Error()
      url.searchParams.set(key,v)
    }
    return url.href
  }catch{throw Error('Invalid private PostgreSQL configuration. Remote TLS is required.')}
}
