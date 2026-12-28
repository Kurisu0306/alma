'use strict'
const {test} = require('node:test')
const assert = require('node:assert/strict')
const {quotaMode,quotaService} = require('../quota-refresh.cjs')
const minute = 60_000
const data = used => ({accounts:[{provider:'agy',windows:[{name:'Weekly',used}]}]})

test('the proxy only promotes signed-in POST routes with no machine or query',()=>{
  for (const mode of ['open','poll','resume']) {
    const url='/api/alma-web/quotas/'+mode
    assert.equal(quotaMode('POST',url),mode)
    assert.equal(quotaMode('GET',url),undefined)
    assert.equal(quotaMode('POST',url+'?machine=remote'),undefined)
  }
  assert.equal(quotaMode('POST','/api/quotas/refresh'),'manual')
  assert.equal(quotaMode('POST','/api/quotas/refresh?machine=remote'),undefined)
  assert.equal(quotaMode('GET','/api/quotas'),undefined)
})

test('initial refresh, ordinary minute reads, five-minute update and three-minute resume',async()=>{
  let time=1000
  const calls=[]
  const get=quotaService(async force=>{calls.push(force);return data(10)},()=>time)
  assert.equal((await get('open')).refreshed,time)
  await get('open') // Another tab shares the last refresh.
  for (let i=1;i<5;i++) {
    time+=minute
    assert.equal((await get('poll')).refreshed,1000)
  }
  time+=minute
  assert.equal((await get('poll')).refreshed,time)
  time+=3*minute-1
  assert.equal(await get('resume'),null)
  time++
  assert.equal((await get('resume')).refreshed,time)
  assert.deepEqual(calls,[true,false,false,false,false,false,true,true])
})

test('manual refresh resets the cadence and concurrent tabs share one upstream call',async()=>{
  let time=1000, posted=0
  const get=quotaService(async force=>{
    if (force) posted++
    return data(posted)
  },()=>time)
  const replies=await Promise.all(['poll','resume','manual','open'].map(get))
  assert.equal(posted,1)
  assert.ok(replies.every(r=>r===replies[0]))
  time+=4*minute
  const manual=await get('manual')
  assert.equal(manual.refreshed,time)
  assert.equal(posted,2)
  time+=minute
  await get('poll')
  assert.equal(posted,2)
  time+=4*minute
  await get('poll')
  assert.equal(posted,3)
})

test('an ordinary read cannot displace a concurrent manual refresh',async()=>{
  let time=1000, count=0
  const late=Promise.withResolvers()
  const get=quotaService(force=>force ? Promise.resolve(data(++count)) : late.promise,()=>time)
  await get('open')
  const read=get('poll')
  time+=minute
  const manual=await get('manual')
  late.resolve(data(1))
  assert.deepEqual(await read,manual)
})

test('failure keeps the previous data and timestamp and retries on the next minute poll',async()=>{
  let time=1000, fail=false, posted=0
  const get=quotaService(async force=>{
    if(force) posted++
    if(fail) throw Error('offline')
    return data(posted)
  },()=>time)
  const first=await get('open')
  fail=true
  time+=5*minute
  assert.deepEqual(await get('poll'),{...first,stale:true})
  time+=5000
  assert.equal(await get('resume'),null)
  assert.deepEqual(await get('open'),{...first,stale:true})
  assert.equal(posted,2)
  time+=55000
  fail=false
  assert.deepEqual(await get('poll'),{data:data(3),stale:false,refreshed:time})
})

test('pending data does not advance the last refresh, and login errors are never masked',async()=>{
  let time=1000, reply=data(20)
  const get=quotaService(async ()=>{
    if (reply instanceof Error) throw reply
    return reply
  },()=>time)
  const first=await get('open')
  time+=minute
  reply={accounts:[],pending:true}
  assert.deepEqual(await get('manual'),{...first,stale:true,data:{...first.data,pending:true}})
  reply=Object.assign(Error('unauthorized'),{status:401})
  await assert.rejects(get('manual'),{status:401})
})

test('local upstream uses GET and POST only and invalid refresh data falls back to an ordinary read',async t=>{
  const calls=[]
  t.mock.method(globalThis,'fetch',async (url,opts)=>{
    calls.push([url,opts.method])
    return Response.json(opts.method==='GET'?data(27):{})
  })
  const get=quotaService()
  assert.deepEqual(await get('open'),{data:data(27),stale:true,refreshed:0})
  const url='http://127.0.0.1:23001/api/quotas'
  assert.deepEqual(calls,[[url+'/refresh','POST'],[url,'GET']])
})
