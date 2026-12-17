import assert from 'node:assert/strict'
import {once} from 'node:events'
import {mkdtempSync,rmSync,writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import test from 'node:test'
import {preset} from '../model.mjs'
import {createApp} from '../server.mjs'

const day='2026-12-17',now=Date.parse(day+'T10:42:00+08:00')
const check={day,dry:true,verifyOnly:true}

// Keep the real scheduler, database and loopback API. Never open a website or send a push.
async function fixture(t,outcomes,{enabled=true,legacy,processed=false}={}){
  t.mock.timers.enable({apis:['Date'],now})
  const dir=mkdtempSync(join(tmpdir(),'punchy-verify-'))
  const task={...preset(),enabled,jitter:0},id=task.id
  if(legacy)task.last={trigger:'manual',day,time:'10:41',at:now-60000,zone:'Asia/Shanghai',status:legacy}
  writeFileSync(join(dir,'db.json'),JSON.stringify({
    settings:{zone:'Asia/Shanghai',notify:'off',hook:''},tasks:[task],history:[],
    bark:{url:'https://example.test/device',events:['success','failed','login']},
    reports:{pending:[],processed:processed?[day]:[]}
  }))
  const calls=[],messages=[]
  const engine={
    async run(item,options){
      if(item.kind!=='115')return {status:'success',message:'OK'}
      calls.push(options)
      const status=await outcomes.shift()
      if(status instanceof Error)throw status
      return {status,message:'Result '+status}
    },
    async shutdown(){}
  }
  let app,origin
  async function restart(){
    if(app)await app.stop()
    app=createApp(dir,engine,async (_,message)=>{messages.push(message);return true},{dciPath:join(dir,'empty')})
    app.server.listen(0,'127.0.0.1')
    await once(app.server,'listening')
    origin='http://127.0.0.1:'+app.server.address().port
  }
  t.after(async()=>{
    if(app?.server.listening)await app.stop()
    rmSync(dir,{recursive:true,force:true})
  })
  await restart()
  async function api(path,body={id},expected=200){
    const res=await fetch(origin+'/api/'+path,{method:'POST',
      headers:{origin,'x-punchy':'1','content-type':'application/json'},body:JSON.stringify(body)})
    assert.equal(res.status,expected,path)
    // The mock emits no stage images, so watch and start each return one result line.
    return res.json()
  }
  const tick=(ms=0)=>{t.mock.timers.tick(ms);return app.tick()}
  return {api,tick,restart,id,calls,messages,task:async()=>(await api('state')).tasks[0]}
}

test('115 delays confirmation, serializes checks and sends one combined digest on proof',async t=>{
  const result=Promise.withResolvers()
  const f=await fixture(t,['unknown',result.promise])
  await f.api('save',{kind:'custom',name:'另一站点',enabled:true,url:'https://example.test/',
    times:['08:00'],days:[1,2,3,4,5,6,7],steps:[{type:'text',value:'Check in'}],success:'Done'})
  await f.tick()
  await f.tick(29999)
  const state=await f.api('state')
  assert.equal(state.tasks[0].plan.status,'verifying')
  assert.equal(state.tasks[0].last.status,'verifying')
  assert.partialDeepStrictEqual(state.digest,{total:2,finished:1,sent:false})
  assert.equal(f.calls.length,1)
  assert.equal(f.calls[0].dry,false)
  for(const route of ['watch','run'])await f.api(route,{id:f.id},409)
  const checking=f.tick(1)
  try{
    assert.partialDeepStrictEqual(f.calls[1],check)
    await f.tick(30000)
    assert.equal(f.calls.length,2)
    assert.equal(f.messages.length,0)
  }finally{
    result.resolve('already')
    await checking
  }
  assert.partialDeepStrictEqual(await f.task(),{plan:{done:true},last:{trigger:'verify',status:'already'}})
  await f.restart()
  await f.tick(12*3600000)
  assert.equal(f.calls.length,2)
  assert.equal(f.messages.length,1)
  assert.match(f.messages[0].title,/成功 2/)
  assert.match(f.messages[0].body,/好运天天见/)
  assert.match(f.messages[0].body,/另一站点/)
})

for(const final of ['unknown','login']){
  test('115 caps read-only checks across restarts and holds later slots after '+final,async t=>{
    const f=await fixture(t,['unknown','ready',new Error('private marker'),final])
    await f.tick()
    for(const [i,delay] of [30000,120000,300000].entries()){
      await f.tick(delay-1)
      assert.equal(f.calls.length,i+1)
      assert.equal(f.messages.length,0)
      await f.tick(1)
      assert.partialDeepStrictEqual(f.calls[i+1],check)
      await f.restart()
    }
    assert.equal((await f.task()).last.status,final)
    assert.doesNotMatch(JSON.stringify(await f.api('state')),/private marker/)
    assert.equal(f.messages.length,1)
    await f.tick(12*3600000)
    assert.equal(f.calls.length,4)
    assert.equal(f.messages.length,1)
  })
}

test('115 reports three persistent signup controls without retrying the later submission slots',async t=>{
  const f=await fixture(t,['unknown','ready','ready','ready','already'])
  for(const delay of [0,30000,120000,300000,12*3600000])await f.tick(delay)
  assert.equal(f.calls.length,4)
  assert.equal(f.messages.length,1)
  assert.match(f.messages[0].body,/报名入口/)
  assert.equal((await f.task()).last.status,'failed')
  // A later positive status check can correct the record but cannot duplicate a sent digest.
  await f.api('run',{id:f.id,dry:true})
  assert.equal((await f.task()).plan.done,true)
  assert.equal(f.messages.length,1)
})

for(const legacy of ['unknown','running']){
  test('115 upgrades today’s '+legacy+' record without replaying a submission or a sent digest',async t=>{
    const f=await fixture(t,['already'],{legacy,processed:true})
    await f.tick(30000)
    assert.equal(f.calls.length,1)
    assert.partialDeepStrictEqual(f.calls[0],check)
    assert.equal((await f.task()).plan.done,true)
    assert.equal(f.messages.length,0)
  })
}

for(const route of ['start','watch']){
  test('115 remembers the enable choice during deferred confirmation of '+route,async t=>{
    const f=await fixture(t,['unknown','already'],{enabled:false})
    assert.partialDeepStrictEqual(await f.api(route),{enabled:false,entry:{status:'verifying'}})
    await f.api('start',{id:f.id},409)
    await f.restart()
    await f.tick(30000)
    assert.partialDeepStrictEqual(f.calls[1],check)
    assert.partialDeepStrictEqual(await f.task(),{enabled:route==='start',plan:{done:true}})
  })
}

test('pausing 115 cancels pending verification even across a restart',async t=>{
  const f=await fixture(t,['unknown','already'])
  await f.tick()
  await f.api('toggle',{id:f.id,enabled:false})
  await f.restart()
  await f.tick(60000)
  assert.equal(f.calls.length,1)
  assert.equal((await f.task()).plan.status,'paused')
})

test('115 never verifies yesterday against today’s page, and the next day still runs',async t=>{
  const f=await fixture(t,['unknown','success'])
  await f.tick()
  t.mock.timers.setTime(Date.parse('2026-12-18T00:01:00+08:00'))
  await f.tick()
  assert.equal(f.calls.length,1)
  assert.equal(f.messages.length,1)
  assert.match(f.messages[0].body,/2026-12-17/)
  await f.tick(9*3600000)
  assert.equal(f.calls.length,2)
  assert.partialDeepStrictEqual(f.calls[1],{day:'2026-12-18',dry:false})
  assert.equal((await f.task()).plan.done,true)
})

test('115 rejects a read that finishes after Beijing midnight even if it reports already',async t=>{
  const result=Promise.withResolvers()
  const f=await fixture(t,['unknown',result.promise])
  t.mock.timers.setTime(Date.parse(day+'T23:59:25+08:00'))
  await f.tick()
  const checking=f.tick(30000)
  t.mock.timers.tick(6000)
  result.resolve('already')
  await checking
  assert.partialDeepStrictEqual(f.calls[1],check)
  assert.equal((await f.task()).plan.done,false)
  assert.ok(!(await f.api('state')).history.some(r=>r.status==='already'))
})
