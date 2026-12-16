import assert from 'node:assert/strict'
import {once} from 'node:events'
import {mkdtempSync,readFileSync,rmSync,writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import test from 'node:test'
import {setTimeout as delay} from 'node:timers/promises'
import {createApp} from '../server.mjs'

const now=Date.parse('2026-12-16T05:20:00Z')
// A single gray JPEG pixel. No screenshots or real credentials are used here.
const image='/9j/2wBDAAEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQH/wAALCAABAAEBAREA/8QAJgABAAAAAAAAAAAAAAAAAAAAABABAAAAAAAAAAAAAAAAAAAAAP/aAAgBAQAAPwA//9k='
const custom={kind:'custom',name:'Check in',url:'https://example.test/',times:['08:30'],days:[1,2,3,4,5,6,7],
  steps:[{type:'text',value:'Check in'}],success:'Done'}

async function fixture(t,run,mount){
  t.mock.timers.enable({apis:['Date'],now})
  const dir=mkdtempSync(join(tmpdir(),'punchy-watch-')),dciPath=join(dir,'mount')
  if(mount)writeFileSync(dciPath,JSON.stringify(mount))
  const engine={run:t.mock.fn(run),async shutdown(){}}
  const app=createApp(dir,engine,undefined,{dciPath})
  app.server.listen(0,'127.0.0.1')
  await once(app.server,'listening')
  t.after(async()=>{
    await app.stop()
    rmSync(dir,{recursive:true,force:true})
  })
  const origin='http://127.0.0.1:'+app.server.address().port
  const post=(path,body={},headers={})=>fetch(origin+'/api/'+path,{method:'POST',
    headers:{origin,'x-punchy':'1','content-type':'application/json',...headers},
    body:JSON.stringify(body),signal:AbortSignal.timeout(5000)})
  async function api(path,body,status=200,headers){
    const res=await post(path,body,headers)
    assert.equal(res.status,status,path)
    assert.match(res.headers.get('content-type'),/^application\/json/)
    const json=await res.json()
    if(status>=400)assert.ok(json.error)
    return json
  }
  async function watch(id,path='watch'){
    const res=await post(path,{id})
    assert.equal(res.status,200)
    assert.match(res.headers.get('content-type'),/^application\/x-ndjson/)
    assert.match(res.headers.get('cache-control'),/no-store/)
    return (await res.text()).trim().split('\n').map(line=>JSON.parse(line))
  }
  return {api,post,watch,app,run:engine.run,db:()=>readFileSync(join(dir,'db.json'),'utf8')}
}

test('watch streams real manual execution stages only to the initiator and shares daily deduplication',async t=>{
  const f=await fixture(t,async(item,{onStage})=>{
    await onStage({stage:'opened',image})
    await onStage({stage:'login',image})
    await onStage({stage:'ready',step:1,image,url:'https://example.test/private-marker'})
    await onStage({stage:'clicked',step:1,image})
    await onStage({stage:'verified',image:'untrusted-text'})
    return {status:'success',message:'Done'}
  })
  const {id}=(await f.api('state')).tasks.find(task=>task.kind==='115')
  const events=await f.watch(id)
  assert.deepEqual(events.map(e=>e.type),['stage','stage','stage','stage','result'])
  assert.deepEqual(events.slice(0,-1).map(e=>e.stage),['opened','ready','clicked','verified'])
  assert.ok(events.slice(0,-1).every(e=>Number.isFinite(e.at)))
  assert.deepEqual(events.filter(e=>e.image).map(e=>[e.stage,e.image]),[['ready',image]])
  assert.equal(events[1].step,1)
  assert.ok(!JSON.stringify(events).includes('private-marker'))
  const entry=events.at(-1).entry
  assert.equal(entry.trigger,'manual')
  assert.equal(entry.status,'success')
  assert.equal(events.at(-1).enabled,false)
  assert.equal(events.at(-1).next,'')
  assert.equal(f.run.mock.calls[0].arguments[1].dry,false)
  await f.api('toggle',{id,enabled:true})
  await f.app.tick()
  await f.api('watch',{id},409)
  await f.api('run',{id},409)
  assert.equal(f.run.mock.callCount(),1)
  const state=await f.api('state')
  assert.equal(state.history.length,1)
  assert.deepEqual(state.tasks.find(task=>task.id===id).last,entry)
  for(const text of [f.db(),JSON.stringify(state)])for(const marker of [image,'private-marker','"stage"']){
    assert.ok(!text.includes(marker))
  }
})

test('start enables and schedules a paused task only after confirmed success or existing completion',async t=>{
  const f=await fixture(t,async(item,{onStage})=>{
    const status=item.kind==='115'?'success':item.name
    await onStage?.({stage:'opened'})
    return {status,message:'Checked'}
  })
  const preset=(await f.api('state')).tasks.find(task=>task.kind==='115')
  const enabledIds=[]
  for(const status of ['success','already','failed','login','unknown']){
    const {id}=status==='success'?preset:await f.api('save',{...custom,name:status})
    const enabled=['success','already'].includes(status)
    const result=(await f.watch(id,'start')).at(-1)
    assert.equal(result.type,'result')
    assert.equal(result.entry.status,status)
    assert.equal(result.entry.trigger,'manual')
    assert.equal(result.enabled,enabled)
    const task=(await f.api('state')).tasks.find(row=>row.id===id)
    assert.equal(task.enabled,enabled)
    assert.equal(JSON.parse(f.db()).tasks.find(row=>row.id===id).enabled,enabled)
    assert.equal(result.next,task.plan.next)
    if(enabled){
      enabledIds.push(id)
      assert.match(result.next,/^2026-12-17 /)
      await f.api('start',{id},409)
    }else assert.equal(result.next,'')
  }
  await f.app.tick()
  assert.equal(f.run.mock.callCount(),5)
  t.mock.timers.tick(86400000)
  for(const id of enabledIds)await f.api('start',{id},409)
  await f.app.tick()
  await f.app.tick()
  await f.app.tick()
  const automatic=f.run.mock.calls.slice(5)
  assert.deepEqual(automatic.map(call=>call.arguments[0].id),enabledIds)
  for(const call of automatic)assert.equal(call.arguments[1].onStage,undefined)
})

test('watch is a single live stream, disconnecting cannot cancel or duplicate the action',async t=>{
  const resume=Promise.withResolvers(),closed=Promise.withResolvers()
  const f=await fixture(t,async(item,{onStage})=>{
    await onStage({stage:'opened'})
    await onStage({stage:'ready',step:1,image})
    await resume.promise
    await onStage({stage:'clicked',step:1})
    await onStage({stage:'verified'})
    return {status:'success',message:'Done'}
  })
  const {id}=await f.api('save',custom)
  f.app.server.once('request',(req,res)=>res.once('close',closed.resolve))
  try {
    const res=await f.post('watch',{id})
    assert.equal(res.status,200)
    const state=await f.api('state')
    assert.equal(state.busy.id,id)
    assert.equal(state.own,false)
    assert.ok(!JSON.stringify(state).includes(image))
    for(const path of ['shot','input','close','watch','open','run'])await f.api(path,{id},409)
    await res.body.cancel()
    assert.ok(await Promise.race([closed.promise.then(()=>true),delay(2000,false,{ref:false})]),'stream not closed')
  } finally {resume.resolve()}
  let state=await f.api('state')
  for(let i=0;i<50 && state.busy;i++){
    await delay(20)
    state=await f.api('state')
  }
  assert.equal(state.busy,null)
  assert.deepEqual(state.history.map(row=>[row.id,row.status]),[[id,'success']])
  await f.api('watch',{id},409)
  assert.equal(f.run.mock.callCount(),1)
})

test('invalid or cross-site watch requests and non-browser tasks fail before running',async t=>{
  const f=await fixture(t,async()=>assert.fail('not a browser task'),{V2EX:[{cookie:'session=test-mount'}]})
  const {id}=await f.api('save',custom)
  for(const headers of [{origin:'https://example.test'},{'x-punchy':'0'},{via:'proxy'}]){
    await f.api('watch',{id},403,headers)
  }
  for(const body of [{id,dry:true},{id,dry:false},{id,url:custom.url},{id,source:'browser'}]){
    await f.api('watch',body,400)
    await f.api('start',body,400)
  }
  await f.api('watch',{id:'missing'},404)
  const expired=await f.api('save',{...custom,end:'2026-12-15'})
  await f.api('watch',{id:expired.id},400)
  await f.api('import',{FNNASCLUB:[{cookie:'session=test-import'}]})
  await f.api('add-sites')
  const {tasks}=await f.api('state')
  for(const task of tasks.filter(t=>['115','custom'].includes(t.kind)))assert.equal(task.watchable,true)
  for(const kind of ['v2ex','fnos','aliyun','iqiyi']){
    const task=tasks.find(row=>row.kind===kind)
    assert.equal(task.watchable,false)
    if(['v2ex','fnos'].includes(kind))assert.ok(task.hasCredential)
    await f.api('watch',{id:task.id},400)
    await f.api('start',{id:task.id},400)
  }
  assert.equal(f.run.mock.callCount(),0)
  assert.deepEqual((await f.api('state')).history,[])
})

test('community browser sessions handle already, login and engine interruption without invented clicks',async t=>{
  const f=await fixture(t,async(item,{onStage})=>{
    await onStage({stage:'opened'})
    if(item.kind==='v2ex'){
      await onStage({stage:'already'})
      return {status:'already',message:'Already checked'}
    }
    if(item.kind==='fnos')return {status:'login',message:'Login required'}
    throw Error('private-error-marker')
  })
  for(const [kind,status] of [['v2ex','already'],['fnos','login'],['custom','unknown']]){
    const {id}=await f.api('save',{...custom,kind})
    const rows=await f.watch(id)
    assert.deepEqual(rows.slice(0,-1).map(row=>row.stage),status==='already'?['opened','already']:['opened'])
    assert.equal(rows.at(-1).entry.status,status)
    assert.ok(!JSON.stringify(rows).includes('private-error-marker'))
    if(status==='already')await f.api('watch',{id},409)
  }
  assert.equal(f.run.mock.callCount(),3)
  assert.ok(!f.db().includes('private-error-marker'))
})

test('ordinary checks, manual and scheduled runs never request page images',async t=>{
  const f=await fixture(t,async(item,{dry})=>({status:dry?'ready':'success',message:'Done'}))
  const {id}=await f.api('save',custom)
  await f.api('run',{id,dry:true})
  await f.api('run',{id})
  await f.api('save',{...custom,enabled:true})
  await f.app.tick()
  assert.equal(f.run.mock.callCount(),3)
  for(const call of f.run.mock.calls)assert.equal(call.arguments[1].onStage,undefined)
})

const upcoming={...custom,times:['13:21'],jitter:0,enabled:true}
async function waitForSchedule(f,id){
  const res=await f.post('watch-next',{id})
  assert.equal(res.status,200)
  assert.match(res.headers.get('content-type'),/^application\/x-ndjson/)
  assert.match(res.headers.get('cache-control'),/no-store/)
  const reader=res.body.getReader(),decoder=new TextDecoder()
  let pending=''
  async function next(){
    while(!pending.includes('\n')){
      const {done,value}=await reader.read()
      if(done){
        assert.equal(pending,'')
        return null
      }
      pending+=decoder.decode(value,{stream:true})
    }
    const end=pending.indexOf('\n')
    const row=JSON.parse(pending.slice(0,end))
    pending=pending.slice(end+1)
    return row
  }
  const waiting=await next()
  assert.equal(waiting.type,'waiting')
  assert.equal(waiting.next,'2026-12-16 13:21')
  return {next,cancel:()=>reader.cancel()}
}

test('watch-next observes only the selected scheduler run at its due time without triggering work',async t=>{
  const f=await fixture(t,async(item,{onStage})=>{
    await onStage?.({stage:'ready',step:1,image})
    await onStage?.({stage:'clicked',step:1})
    await onStage?.({stage:'verified'})
    return {status:'success',message:'Done'}
  })
  const other=await f.api('save',{...upcoming,name:'Another task'})
  const {id}=await f.api('save',upcoming)
  await f.api('watch-next',{id,dry:false},400)
  await f.api('watch-next',{id},403,{origin:'https://example.test'})
  const {next}=await waitForSchedule(f,id)
  await f.api('watch-next',{id},409)
  t.mock.timers.tick(59999)
  await f.app.tick()
  assert.equal(f.run.mock.callCount(),0)
  assert.deepEqual((await f.api('state')).history,[])
  t.mock.timers.tick(1)
  await f.app.tick()
  assert.equal(f.run.mock.calls[0].arguments[0].id,other.id)
  assert.equal(f.run.mock.calls[0].arguments[1].onStage,undefined)
  await f.app.tick()
  const ready=await next()
  assert.equal(ready.type,'stage')
  assert.equal(ready.stage,'ready')
  assert.equal(ready.image,image)
  assert.equal((await next()).stage,'clicked')
  assert.equal((await next()).stage,'verified')
  const result=await next()
  assert.equal(result.type,'result')
  assert.equal(result.entry.trigger,'auto')
  assert.equal(result.entry.status,'success')
  assert.equal(result.enabled,true)
  assert.equal(result.next,'2026-12-17 13:21')
  assert.equal(await next(),null)
  await f.api('watch-next',{id},409)
  await f.app.tick()
  assert.equal(f.run.mock.callCount(),2)
  assert.equal(f.run.mock.calls[1].arguments[0].id,id)
  assert.ok(!f.db().includes(image))
})

test('watch-next refuses paused and future-day tasks, stops on edits, pause or manual completion',async t=>{
  const f=await fixture(t,async()=>({status:'success',message:'Done'}))
  for(const override of [{enabled:false},{start:'2026-12-17'}]){
    const {id}=await f.api('save',{...upcoming,...override})
    await f.api('watch-next',{id},409)
  }
  for(const [action,payload] of [['save',{...upcoming,name:'Edited'}],['toggle',{enabled:false}],['delete',{}],['run',{}]]){
    const {id}=await f.api('save',upcoming)
    const {next}=await waitForSchedule(f,id)
    await f.api(action,{id,...payload})
    await f.app.tick()
    const row=await next()
    assert.equal(row.type,'error')
    assert.ok(row.error)
    assert.equal(await next(),null)
  }
  assert.equal(f.run.mock.callCount(),1)
  assert.equal(f.run.mock.calls[0].arguments[1].onStage,undefined)
})

test('leaving watch-next before the scheduled time preserves execution without capturing frames',async t=>{
  const f=await fixture(t,async()=>({status:'success',message:'Done'}))
  const {id}=await f.api('save',upcoming)
  const closed=Promise.withResolvers()
  f.app.server.once('request',(req,res)=>res.once('close',closed.resolve))
  const waiting=await waitForSchedule(f,id)
  await waiting.cancel()
  assert.ok(await Promise.race([closed.promise.then(()=>true),delay(2000,false,{ref:false})]),'stream not closed')
  t.mock.timers.tick(60000)
  await f.app.tick()
  await f.app.tick()
  assert.equal(f.run.mock.callCount(),1)
  assert.equal(f.run.mock.calls[0].arguments[1].onStage,undefined)
  const {history}=await f.api('state')
  assert.deepEqual(history.map(e=>[e.id,e.trigger,e.status]),[[id,'auto','success']])
})
