import assert from 'node:assert/strict'
import {once} from 'node:events'
import {mkdirSync,mkdtempSync,readFileSync,readdirSync,rmSync,writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import test from 'node:test'
import {createApp} from '../server.mjs'

const result={version:1,simulated:true,offline:true,requests:0,passed:1,total:1,
  results:[{caseId:'local',outcome:'success',pass:true,clicks:['模拟签到']}]}

// Real loopback HTTP, isolated database, no browser or outbound integrations.
async function fixture(t,run=async()=>result) {
  t.mock.timers.enable({apis:['Date'],now:Date.parse('2026-12-16T05:20:00Z')})
  const dir=mkdtempSync(join(tmpdir(),'punchy-lab-api-'))
  const simulate=t.mock.fn(run),notify=t.mock.fn(async()=>true)
  const engine={run:t.mock.fn(async()=>({status:'success'})),open:t.mock.fn(),async close(){},async shutdown(){}}
  const app=createApp(dir,engine,notify,{dciPath:join(dir,'not-mounted'),simulate,deliverHook:notify})
  t.after(async()=>{
    await app.stop()
    rmSync(dir,{recursive:true,force:true})
  })
  app.server.listen(0,'127.0.0.1')
  await once(app.server,'listening')
  const origin='http://127.0.0.1:'+app.server.address().port
  async function post(path,body={},status=200,overrides={}) {
    const headers=new Headers({origin,'content-type':'application/json','x-punchy':'1'})
    for(const [key,value] of Object.entries(overrides)){
      if(value===null)headers.delete(key)
      else headers.set(key,value)
    }
    const response=await fetch(origin+'/api/'+path,{method:'POST',headers,body:JSON.stringify(body)})
    const data=await response.json()
    assert.ok([status].flat().includes(response.status),path+' '+response.status+' '+JSON.stringify(data))
    return data
  }
  const {id}=await post('save',{
    kind:'custom',name:'Existing task',url:'https://example.test/',enabled:true,
    times:['08:00'],jitter:0,days:[1,2,3,4,5,6,7],steps:[{type:'text',value:'签到'}],success:'已签到'
  })
  return {app,dir,id,post,simulate,notify,engine}
}

test('simulation accepts only same-origin, header-protected, empty JSON objects',async t=>{
  const {post,simulate,id}=await fixture(t)
  for(const headers of [
    {'x-punchy':null},{origin:null},{origin:'https://foreign.test'},
    {'content-type':'text/plain'},{'x-forwarded-for':'127.0.0.1'}
  ])await post('simulate',{},403,headers)
  for(const body of [[],null,{id},{url:'https://example.test/'},{steps:[]},{cookies:[]},{offline:false}]){
    await post('simulate',body,400)
  }
  assert.equal(simulate.mock.callCount(),0)
  assert.deepEqual(await post('simulate'),result)
  assert.deepEqual(simulate.mock.calls[0].arguments,[])
})

test('simulation holds the task lock without consuming slots, touching profiles or notifying',async t=>{
  const entered=Promise.withResolvers(),gate=Promise.withResolvers()
  const {post,id,app,dir,simulate,engine,notify}=await fixture(t,async()=>{
    entered.resolve()
    return gate.promise
  })
  await post('bark',{events:['success','failed','login'],url:'https://bark.test/fixture-key'})
  await post('settings',{zone:'Asia/Shanghai',notify:'all',hook:'https://example.test/hook'})
  const profiles=join(dir,'profiles')
  mkdirSync(profiles,{recursive:true})
  const profile=join(profiles,id+'.json')
  writeFileSync(profile,'{"cookies":[]}')
  const before=await post('state'),db=readFileSync(join(dir,'db.json'))
  assert.ok(before.tasks.find(task=>task.id===id).plan.due)
  const pending=post('simulate')
  try{
    await Promise.race([entered.promise,pending.then(()=>assert.fail('Simulation returned before running'))])
    const busy=await post('state')
    assert.ok(busy.busy)
    assert.equal(busy.own,false)
    await post('simulate',{},409)
    await post('run',{id},409)
    await post('open',{id},409)
    await app.tick()
  }finally{gate.resolve(result)}
  assert.deepEqual(await pending,result)
  const after=await post('state')
  for(const key of ['busy','tasks','history','digest','bark','notice'])assert.deepEqual(after[key],before[key])
  assert.deepEqual(readFileSync(join(dir,'db.json')),db)
  assert.deepEqual(readdirSync(profiles),[id+'.json'])
  assert.equal(readFileSync(profile,'utf8'),'{"cookies":[]}')
  assert.equal(simulate.mock.callCount(),1)
  for(const fn of [engine.run,engine.open,notify])assert.equal(fn.mock.callCount(),0)
})

test('an existing interactive task prevents starting the simulation',async t=>{
  const {id,post,simulate}=await fixture(t)
  await post('open',{id})
  await post('simulate',{},409)
  assert.equal(simulate.mock.callCount(),0)
  assert.equal((await post('state')).busy.id,id)
})

test('a simulation failure releases its lock and does not expose exception details',async t=>{
  let first=true
  const {post}=await fixture(t,async()=>{
    if(first){first=false;throw new Error('private-fixture-marker')}
    return result
  })
  const failure=await post('simulate',{},[500,503])
  assert.ok(failure.error)
  assert.doesNotMatch(JSON.stringify(failure),/private-fixture-marker/)
  assert.equal((await post('state')).busy,null)
  assert.deepEqual(await post('simulate'),result)
  assert.deepEqual((await post('state')).history,[])
})
