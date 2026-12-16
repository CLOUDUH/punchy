import assert from 'node:assert/strict'
import {once} from 'node:events'
import {mkdirSync,mkdtempSync,readFileSync,readdirSync,rmSync,writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import test from 'node:test'
import {createApp} from '../server.mjs'

const kinds=['jd','taobao','aliyunDev','microsoft','epic']
const cases=['normal','repeat','login','verify','rollover','guard']
const choice={kind:'aliyunDev',caseId:'guard'}
const report=(kind,caseId)=>({kind,caseId,offline:true,simulated:true,requests:0})

// Exercise routing over loopback. No user files, Chrome or outbound requests.
async function fixture(t,{run=report,lab=()=>({simulated:true})}={}){
  const demo=t.mock.fn(run),simulate=t.mock.fn(lab),notify=t.mock.fn(async()=>true)
  const engine={run:t.mock.fn(async()=>({status:'success'})),open:t.mock.fn(),async close(){},async shutdown(){}}
  const dir=mkdtempSync(join(tmpdir(),'punchy-demo-api-'))
  const app=createApp(dir,engine,notify,{
    demo,simulate,dciPath:join(dir,'not-mounted'),deliverHook:notify
  })
  t.after(async()=>{
    await app.stop()
    rmSync(dir,{recursive:true,force:true})
  })
  app.server.listen(0,'127.0.0.1')
  await once(app.server,'listening')
  const origin='http://127.0.0.1:'+app.server.address().port
  async function post(path,body={},status=200,extra={}){
    const headers={origin,'x-punchy':'1','content-type':'application/json',...extra}
    const res=await fetch(origin+'/api/'+path,{method:'POST',headers,body:JSON.stringify(body)})
    const text=await res.text()
    assert.equal(res.status,status,path+' returned '+res.status)
    return status===200?JSON.parse(text):text
  }
  return {app,origin,post,dir,demo,simulate,notify,engine}
}

test('the same dashboard server exposes a dedicated presentation page without loading the admin script',async t=>{
  const {origin,demo}=await fixture(t)
  for(const path of ['/','/demo','/demo.js','/demo.css']){
    const res=await fetch(origin+path)
    assert.equal(res.status,200,path)
    const text=await res.text()
    if(path==='/')assert.match(text,/\/app\.js/)
    if(path==='/demo'){
      assert.match(text,/\/demo\.js/)
      assert.doesNotMatch(text,/\/app\.js/)
    }
  }
  assert.equal(demo.mock.callCount(),0)
})

test('dashboard accepts only fixed demo choices and passes just their identifiers to the runner',async t=>{
  const {post,demo}=await fixture(t)
  const {templates}=await post('demo-templates')
  assert.deepEqual(templates.map(x=>x.kind).sort(),[...kinds].sort())
  assert.doesNotMatch(JSON.stringify(templates),/https?:\/\//)
  for(const template of templates){
    assert.ok(template.name&&template.start&&template.finish&&template.steps.length)
    assert.deepEqual(template.scenarios.map(x=>x.caseId).sort(),[...cases].sort())
    assert.ok(template.scenarios.every(x=>x.scenario))
  }
  for(const [path,body] of [['demo-templates',{}],['demo',choice]]){
    for(const headers of [
      {'x-punchy':'0'},{origin:'https://foreign.test'},{'x-forwarded-for':'127.0.0.1'},{'content-type':'text/plain'}
    ])await post(path,body,403,headers)
    await post(path,{...body,padding:'x'.repeat(1024)},413)
  }
  for(const body of [[],null,choice])await post('demo-templates',body,400)
  for(const body of [
    [],{},null,{kind:'jd'},{caseId:'normal'},{kind:'all',caseId:'guard'},
    {...choice,kind:'custom'},{...choice,kind:['jd']},{...choice,caseId:['normal']},
    {...choice,caseId:'unknown'},{...choice,url:'https://example.test/'},
    {...choice,steps:[]},{...choice,cookies:[]},{...choice,offline:false}
  ])await post('demo',body,400)
  assert.equal(demo.mock.callCount(),0)
  const allowed=kinds.flatMap(kind=>cases.map(caseId=>({kind,caseId})))
  for(const {kind,caseId} of [...allowed,{kind:'all',caseId:'normal'}]){
    assert.deepEqual(await post('demo',{kind,caseId}),report(kind,caseId))
    assert.deepEqual(demo.mock.calls.at(-1).arguments,[kind,caseId])
  }
})

test('dashboard rejects concurrent demos, hides internal errors and releases the lock',async t=>{
  const entered=Promise.withResolvers(),gate=Promise.withResolvers()
  const {post,demo}=await fixture(t,{run:async(kind,caseId)=>{
    if(kind==='jd')return report(kind,caseId)
    entered.resolve()
    await gate.promise
    throw Error('private-fixture-marker')
  }})
  const pending=post('demo',choice,503)
  try{
    await Promise.race([entered.promise,pending.then(()=>assert.fail('Demo did not start'))])
    await post('demo',choice,409)
    await post('simulate',{},409)
  }finally{gate.resolve()}
  assert.doesNotMatch(await pending,/private-fixture-marker/)
  assert.equal(demo.mock.callCount(),1)
  assert.deepEqual(await post('demo',{kind:'jd',caseId:'normal'}),report('jd','normal'))
})

test('dashboard demos share the lab and scheduler lock without updating tasks, profiles or notifications',async t=>{
  t.mock.timers.enable({apis:['Date'],now:Date.parse('2026-12-16T05:20:00Z')})
  const entered=Promise.withResolvers(),gate=Promise.withResolvers()
  const {app,dir,post,engine,notify,demo,simulate}=await fixture(t,{
    lab:async()=>{entered.resolve();return gate.promise}
  })
  const task={
    kind:'custom',name:'Existing task',url:'https://example.test/',enabled:true,
    times:['08:00'],jitter:0,days:[1,2,3,4,5,6,7],steps:[{type:'text',value:'签到'}],success:'已签到'
  }
  for(const kind of kinds)await post('save',{...task,kind,enabled:false},400)
  const {id}=await post('save',task)
  await post('bark',{events:['success','failed','login'],url:'https://bark.test/fixture-key'})
  await post('settings',{zone:'Asia/Shanghai',notify:'all',hook:'https://example.test/hook'})
  const profiles=join(dir,'profiles'),profile=join(profiles,id+'.json')
  mkdirSync(profiles,{recursive:true})
  writeFileSync(profile,'{"cookies":[]}')
  const before=await post('state'),db=readFileSync(join(dir,'db.json'))
  assert.ok(before.tasks.find(task=>task.id===id).plan.due)
  const pending=post('simulate')
  try{
    await Promise.race([entered.promise,pending.then(()=>assert.fail('Lab did not start'))])
    await post('demo',choice,409)
    assert.equal(demo.mock.callCount(),0)
  }finally{gate.resolve({simulated:true})}
  await pending
  demo.mock.mockImplementation(async(kind,caseId)=>{
    await post('open',{id},409)
    await post('run',{id},409)
    await app.tick()
    return report(kind,caseId)
  })
  assert.deepEqual(await post('demo',choice),report(choice.kind,choice.caseId))
  const after=await post('state')
  for(const key of ['busy','tasks','history','digest','bark','notice'])assert.deepEqual(after[key],before[key])
  assert.deepEqual(readFileSync(join(dir,'db.json')),db)
  assert.deepEqual(readdirSync(profiles),[id+'.json'])
  assert.equal(readFileSync(profile,'utf8'),'{"cookies":[]}')
  assert.equal(simulate.mock.callCount(),1)
  assert.equal(demo.mock.callCount(),1)
  for(const fn of [engine.run,engine.open,notify])assert.equal(fn.mock.callCount(),0)
})
