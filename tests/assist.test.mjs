import assert from 'node:assert/strict'
import {once} from 'node:events'
import {mkdtempSync,readFileSync,rmSync,writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import test from 'node:test'
import {preset} from '../model.mjs'
import {createApp} from '../server.mjs'

const day='2026-12-17',now=Date.parse(day+'T10:42:00+08:00')

// Distinct engine instances let us check which browser supplied the viewer.
// No external pages, credentials or notification services are used.
async function fixture(t,{legacy=false}={}){
  t.mock.timers.enable({apis:['Date'],now})
  const dir=mkdtempSync(join(tmpdir(),'punchy-assist-')),db=join(dir,'db.json')
  const task={...preset(),enabled:true,jitter:0},id=task.id
  if(legacy)task.last={trigger:'verify',day,time:'10:40',at:now-120000,zone:'Asia/Shanghai',
    status:'failed',checks:3,message:'自动核对 3 次均只看到报名入口，未确认报名。今天不会自动重复提交。'}
  writeFileSync(db,JSON.stringify({
    settings:{zone:'Asia/Shanghai',notify:'off',hook:''},tasks:[task],history:[],
    bark:{url:'https://example.test/device',events:['login','failed','success']},
    reports:{pending:[],processed:legacy?[day]:[]}
  }))
  const calls=[],opens=[],inputs=[],closed=[],messages=[]
  let sequence=0,app,origin
  function engine(){
    const number=++sequence
    return {
      fork:engine,
      async run(item,options){
        calls.push({number,kind:item.kind,...options})
        if(item.kind!=='115')return {status:'success',message:'OK'}
        if(options.verifyOnly)return {status:'already',message:'Confirmed'}
        return {status:'challenge',message:'需要安全验证'}
      },
      async open(){opens.push(number)},
      async input(action){inputs.push({number,action})},
      async shot(){return Buffer.from('private-frame-'+number)},
      async confirmed115(){return false},
      async close(){closed.push(number)},
      async shutdown(){await this.close()}
    }
  }
  async function restart(){
    if(app)await app.stop()
    app=createApp(dir,engine(),async (_,message)=>{messages.push(message);return true},{dciPath:join(dir,'empty')})
    app.server.listen(0,'127.0.0.1')
    await once(app.server,'listening')
    origin='http://127.0.0.1:'+app.server.address().port
  }
  t.after(async()=>{
    if(app?.server.listening)await app.stop()
    rmSync(dir,{recursive:true,force:true})
  })
  await restart()
  function client(){
    let cookie=''
    return async (path,body={id},status=200)=>{
      const res=await fetch(origin+'/api/'+path,{method:'POST',
        headers:{origin,'x-punchy':'1','content-type':'application/json',cookie},body:JSON.stringify(body)})
      const value=res.headers.get('content-type')?.startsWith('application/json')?await res.json():await res.text()
      assert.equal(res.status,status,path+' '+(value.error||''))
      if(path==='open' && res.ok){
        const header=res.headers.get('set-cookie')
        assert.match(header,/HttpOnly/i)
        assert.match(header,/SameSite=Strict/i)
        cookie=header.split(';')[0]
      }
      return value
    }
  }
  const api=client()
  const tick=(ms=0)=>{t.mock.timers.tick(ms);return app.tick()}
  return {id,api,client,tick,restart,calls,opens,inputs,closed,messages,
    task:async()=>(await api('state')).tasks[0],db:()=>readFileSync(db,'utf8')}
}

test('115 keeps the original page private until claimed, then only verifies without resubmitting',async t=>{
  const f=await fixture(t),{id,api}=f
  await f.tick()
  assert.partialDeepStrictEqual(f.calls[0],{day,dry:false,holdChallenge:true})
  assert.partialDeepStrictEqual(await f.task(),{
    last:{status:'challenge'},plan:{status:'challenge',due:''},canAssist:true,hasLiveChallenge:true
  })
  await api('shot',{id},409)
  await api('run',{id},409)
  await api('open',{id,challenge:true})
  assert.deepEqual(f.opens,[])
  const other=f.client(),action={type:'key',key:'Tab'}
  for(const route of ['shot','input','close'])await other(route,{id,action},409)
  await other('open',{id,challenge:true},409)
  assert.equal((await other('state')).own,false)
  assert.equal(await api('shot'),'private-frame-'+f.calls[0].number)
  await api('input',{id,action})
  assert.deepEqual(f.inputs,[{number:f.calls[0].number,action}])
  await api('close')
  await api('shot',{id},409)
  await f.tick()
  assert.partialDeepStrictEqual(f.calls[1],{day,dry:true,verifyOnly:true})
  assert.partialDeepStrictEqual(await f.task(),{last:{status:'already'},plan:{done:true}})
  await f.tick(12*3600000)
  assert.equal(f.calls.length,2)
  assert.equal(f.messages.length,1)
  assert.doesNotMatch(f.db()+JSON.stringify(await api('state')),/private-frame-|punchy_view=/)
})

for(const reason of ['old failed check','restart','timeout']){
  test('115 offers a fresh interactive page without replaying the action after '+reason,async t=>{
    const legacy=reason==='old failed check'
    const f=await fixture(t,{legacy})
    await f.tick()
    if(reason==='restart')await f.restart()
    if(reason==='timeout')await f.tick(5*60000+1)
    if(!legacy)assert.ok(f.closed.includes(f.calls[0].number))
    assert.equal((await f.task()).canAssist,true)
    assert.ok(!(await f.task()).hasLiveChallenge)
    await f.api('open',{id:f.id,challenge:true})
    assert.equal(f.opens.length,1)
    assert.equal(f.calls.length,legacy?0:1)
    assert.equal(f.inputs.length,0)
    await f.api('close')
    await f.tick()
    assert.partialDeepStrictEqual(f.calls.at(-1),{day,dry:true,verifyOnly:true})
    assert.equal((await f.task()).plan.done,true)
    assert.equal(f.messages.length,legacy?0:1)
  })
}

test('a pending 115 challenge lets the next site run and does not retry later slots',async t=>{
  const f=await fixture(t)
  await f.api('save',{kind:'custom',name:'另一站点',enabled:true,url:'https://example.test/',
    times:['08:00'],days:[1,2,3,4,5,6,7],steps:[{type:'text',value:'Check in'}],success:'Done'})
  await f.tick()
  await f.tick(10000)
  assert.deepEqual(f.calls.map(c=>c.kind),['115','custom'])
  assert.notEqual(f.calls[0].number,f.calls[1].number)
  assert.equal((await f.task()).hasLiveChallenge,true)
  await f.tick(12*3600000)
  await f.tick()
  assert.equal(f.calls.length,2)
  assert.equal(f.messages.length,1)
  assert.match(f.messages[0].body,/好运天天见/)
  assert.match(f.messages[0].body,/另一站点/)
})

test('115 drops the prior day’s page at Beijing midnight and resumes the next day',async t=>{
  const f=await fixture(t)
  t.mock.timers.setTime(Date.parse(day+'T23:59:55+08:00'))
  await f.tick()
  await f.tick(10000)
  assert.ok(f.closed.includes(f.calls[0].number))
  assert.ok(!(await f.task()).canAssist)
  assert.equal(f.calls.length,1)
  await f.tick(9*3600000)
  assert.partialDeepStrictEqual(f.calls[1],{day:'2026-12-18',dry:false})
})
