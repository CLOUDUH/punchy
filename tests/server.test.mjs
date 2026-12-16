import assert from 'node:assert/strict'
import {once} from 'node:events'
import {existsSync,mkdirSync,mkdtempSync,readFileSync,rmSync,statSync,writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {request} from 'node:http'
import {join} from 'node:path'
import test from 'node:test'
import {createApp} from '../server.mjs'

const now=Date.parse('2026-12-16T05:20:00Z')
const task={
  name:'Test task',kind:'custom',url:'https://example.test/check',
  enabled:true,jitter:0,times:['08:00','12:00','18:00'],days:[1,2,3,4,5,6,7],
  steps:[{type:'text',value:'Check in'}],success:'Complete {{date}}'
}

// No external network calls. The HTTP API listens only on an ephemeral loopback port.
// Freeze the wall clock, leaving Node's HTTP and interval implementations untouched.
async function fixture(t,deliverBark) {
  t.mock.timers.enable({apis:['Date'],now})
  const dir=mkdtempSync(join(tmpdir(),'punchy-api-'))
  const db=join(dir,'db.json')
  const runs=[],events=[]
  const engine={
    async run(item,options) {
      runs.push({item,options})
      return {status:options.dry?'ready':'success',message:'Checked'}
    },
    async open(item) { events.push(['open',item.id]) },
    async shot() { return Buffer.from('fake image') },
    async input(action) { events.push(['input',action]) },
    async close() { events.push(['close']) },
    async shutdown() {}
  }
  let url,app
  async function start(){
    app=createApp(dir,engine,deliverBark)
    app.server.listen(0,'127.0.0.1')
    await once(app.server,'listening')
    url='http://127.0.0.1:'+app.server.address().port
  }
  t.after(async()=>{
    if(app?.server.listening) await app.stop()
    rmSync(dir,{recursive:true,force:true})
  })
  await start()
  function client(){
    let cookie=''
    async function post(path,body={},status=200,headers={}) {
      const res=await fetch(url+'/api/'+path,{method:'POST',
        headers:{'content-type':'application/json','x-punchy':'1',origin:url,cookie,...headers},
        body:JSON.stringify(body)})
      const json=res.headers.get('content-type')?.startsWith('application/json')
      const result=json?await res.json():await res.text()
      assert.equal(res.status,status,path+' '+(result.error||''))
      if(path==='open' && res.ok) {
        const value=res.headers.get('set-cookie')
        assert.match(value,/HttpOnly/i)
        assert.match(value,/SameSite=Strict/i)
        cookie=value.split(';')[0]
      }
      return result
    }
    return post
  }
  const api=client()
  // node:http preserves the explicit Host and fetch metadata for policy tests.
  async function probe(path,headers={},method='GET'){
    return new Promise((resolve,reject)=>{
      const req=request(url+path,{method,headers},res=>{
        res.resume()
        res.on('end',()=>resolve(res.statusCode))
        res.on('error',reject)
      })
      req.on('error',reject)
      req.end(method==='POST'?'{}':undefined)
    })
  }
  return {
    dir,db,events,runs,engine,client,api,probe,
    tick:()=>app.tick(),
    get origin(){return url},
    async restart(change) {
      await app.stop()
      if(change) {
        const data=JSON.parse(readFileSync(db,'utf8'))
        change(data)
        writeFileSync(db,JSON.stringify(data))
      }
      await start()
    }
  }
}

test('LAN users open the dashboard without setup and legacy admin endpoints no longer exist',async t=>{
  const f=await fixture(t)
  assert.equal(await f.probe('/'),200)
  assert.equal(await f.probe('/health'),200)
  const state=await f.api('state')
  assert.ok(Array.isArray(state.tasks))
  assert.equal(state.own,false)
  for(const path of ['auth','login','password','logout']) await f.api(path,{},404)
  assert.equal(Object.hasOwn(JSON.parse(readFileSync(f.db,'utf8')),'auth'),false)
  assert.equal(statSync(f.db).mode & 0o077,0)
})

test('upgrade drops the previous password record while retaining tasks, history and website profiles',async t=>{
  const f=await fixture(t)
  const {id}=await f.api('save',task)
  await f.api('run',{id})
  const profile=join(f.dir,'profiles',id+'.json')
  mkdirSync(join(f.dir,'profiles'),{recursive:true})
  writeFileSync(profile,'{"cookies":[]}')
  await f.restart(data=>{data.auth={salt:'old-salt',digest:'old-digest'}})
  assert.equal(Object.hasOwn(JSON.parse(readFileSync(f.db,'utf8')),'auth'),false)
  const state=await f.api('state')
  assert.ok(state.tasks.some(item=>item.id===id))
  assert.equal(state.history[0].id,id)
  assert.equal(readFileSync(profile,'utf8'),'{"cookies":[]}')
})

test('LAN API requires same-origin JSON requests with the client header',async t=>{
  const f=await fixture(t)
  const headers={'content-type':'application/json','x-punchy':'1'}
  assert.equal(await f.probe('/api/state',headers,'POST'),403)
  for(const origin of ['null','https://other.test','http://127.0.0.1',f.origin.replace('http:','https:')]) {
    await f.api('state',{},403,{origin})
  }
  await f.api('state',{},403,{'x-punchy':'0'})
  await f.api('state',{},403,{'content-type':'text/plain'})
  const same={...headers,origin:f.origin,'sec-fetch-site':'same-origin'}
  assert.equal(await f.probe('/api/state',same,'POST'),200)
  assert.equal(await f.probe('/api/save',{...same,'sec-fetch-site':'cross-site'},'POST'),403)
})

test('public hosts and proxy headers cannot expose pages, assets, health or API',async t=>{
  const f=await fixture(t)
  for(const headers of [
    {host:'public.example.org'},{host:'8.8.8.8:9123'},{host:'192.168.0.1.example.org'},
    {forwarded:'for=192.168.0.1'},{'x-forwarded-for':'127.0.0.1'},{'x-forwarded-host':'localhost'},
    {'x-forwarded-proto':'https'},{'x-real-ip':'10.0.0.1'}
  ]) {
    for(const path of ['/','/app.js','/health']) assert.equal(await f.probe(path,headers),403,path+' '+JSON.stringify(headers))
    const origin=headers.host ? 'http://'+headers.host : f.origin
    const apiHeaders={'content-type':'application/json','x-punchy':'1',origin,...headers}
    assert.equal(await f.probe('/api/state',apiHeaders,'POST'),403)
  }
})

test('settings hide the notification URL, survive restart and can be cleared',async t=>{
  const f=await fixture(t)
  const {api}=f
  const settings={zone:'UTC',notify:'error'}
  await api('settings',{...settings,hook:'http://example.test/token'},400)
  await api('settings',{...settings,zone:'Fake/Zone'},400)
  const hook='https://example.test/private-token'
  await api('settings',{...settings,hook})
  await f.restart()
  const state=await api('state')
  assert.deepEqual(state.settings,{...settings,hasHook:true})
  assert.ok(!JSON.stringify(state).includes('private-token'))
  await api('settings',{...settings,notify:'off',clear:true})
  assert.equal((await api('state')).settings.hasHook,false)
  assert.ok(!readFileSync(f.db,'utf8').includes(hook))
})

test('dry checks do not consume a slot. Catch-up succeeds once across ticks, edits and reloads',async t=>{
  const f=await fixture(t)
  const {api}=f
  const {id}=await api('save',task)
  assert.equal((await api('run',{id,dry:true})).status,'ready')
  assert.equal((await api('state')).tasks.find(x=>x.id===id).last,undefined)
  await f.tick()
  await f.tick()
  await api('run',{id},409)
  await api('save',{...task,id,name:'Changed',last:{status:'failed'}})
  await api('toggle',{id,enabled:false})
  await api('toggle',{id,enabled:true})
  await f.restart()
  await f.tick()
  assert.deepEqual(f.runs.map(x=>x.options.dry),[true,false])
  assert.equal(f.runs[1].options.day,'2026-12-16')
  assert.equal(f.runs[1].item.zone,'Asia/Shanghai')
  const state=await api('state')
  assert.equal(state.tasks.find(x=>x.id===id).plan.done,true)
  assert.deepEqual(state.history.map(x=>x.trigger),['auto','dry'])
  t.mock.timers.setTime(now+86400000)
  await f.tick()
  assert.equal(f.runs.length,3)
  assert.equal(f.runs[2].options.day,'2026-12-17')
  assert.equal((await api('state')).history[0].day,'2026-12-17')
})

test('only the browser that opened the website can interact with it until closure or inactivity',async t=>{
  const f=await fixture(t)
  const {api}=f
  const {id}=await api('save',task)
  const second=f.client()
  await api('open',{id})
  const action={type:'key',key:'Tab'}
  await api('input',{id,action})
  assert.equal(await api('shot',{id}),'fake image')
  for(const method of ['shot','input','close']) await second(method,{id,action},409)
  assert.equal((await second('state')).own,false)
  await api('run',{id},409)
  await api('delete',{id},400)
  await api('save',{...task,id},400)
  await f.tick()
  assert.equal(f.runs.length,0)
  await api('close',{id})
  assert.deepEqual(f.events,[['open',id],['input',action],['close']])
  await second('open',{id})
  await api('shot',{id},409)
  assert.equal((await second('state')).own,true)
  t.mock.timers.setTime(now+6*60000)
  await f.tick()
  assert.equal(f.runs.length,1)
  assert.deepEqual(f.events.at(-1),['close'])
  assert.equal((await second('state')).busy,null)
})

test('overlapping runs, interrupted executions and browser exceptions do not automatically replay',async t=>{
  const f=await fixture(t)
  const {api}=f
  const {id}=await api('save',task)
  const started=Promise.withResolvers(),finish=Promise.withResolvers()
  f.engine.run=async()=>{started.resolve();await finish.promise;throw new Error('private details')}
  const running=f.tick()
  await started.promise
  try {
    await api('run',{id},409)
    assert.equal((await api('state')).busy.id,id)
  } finally {
    finish.resolve()
    await running
  }
  const state=await api('state')
  assert.equal(state.history[0].status,'unknown')
  assert.ok(!JSON.stringify(state).includes('private details'))
  await f.restart(data=>{data.tasks.find(x=>x.id===id).last.status='running'})
  t.mock.timers.setTime(now+6*3600000)
  await f.tick()
  const recovered=await api('state')
  assert.equal(recovered.history.length,2)
  assert.equal(recovered.history[0].status,'unknown')
  assert.equal(recovered.tasks.find(x=>x.id===id).plan.due,'')
})

test('deleting a task removes its persisted session and history without touching another task',async t=>{
  const f=await fixture(t)
  const {api}=f
  const {id}=await api('save',task)
  const other=await api('save',{...task,name:'Second'})
  await api('run',{id})
  await api('run',other)
  const profile=key=>join(f.dir,'profiles',key+'.json')
  mkdirSync(join(f.dir,'profiles'),{recursive:true})
  for(const key of [id,other.id]) writeFileSync(profile(key),'{}')
  await api('delete',{id})
  assert.ok(!existsSync(profile(id)))
  assert.ok(existsSync(profile(other.id)))
  await f.restart()
  const state=await api('state')
  assert.ok(!state.tasks.some(x=>x.id===id))
  assert.deepEqual(state.history.map(x=>x.id),[other.id])
})

test('a real run outside the configured date range is blocked even when manually requested',async t=>{
  const f=await fixture(t)
  const {api}=f
  const future=await api('save',{...task,start:'2026-12-17'})
  const past=await api('save',{...task,end:'2026-12-15'})
  await f.tick()
  await api('run',future,400)
  await api('run',past,400)
  assert.equal(f.runs.length,0)
})

test('an unconfirmed pre-click failure is retried only at the next scheduled time',async t=>{
  const f=await fixture(t)
  const {id}=await f.api('save',task)
  let attempts=0
  f.engine.run=async()=>++attempts===1
    ? {status:'failed',message:'Could not load page'}
    : {status:'already',message:'Already checked in'}
  await f.tick()
  await f.tick()
  assert.equal(attempts,1)
  t.mock.timers.setTime(Date.parse('2026-12-16T10:00Z'))
  await f.tick()
  await f.tick()
  assert.equal(attempts,2)
  await f.api('run',{id},409)
  const state=await f.api('state')
  assert.deepEqual(state.history.map(x=>x.status),['already','failed'])
})

test('LAN access settings persist separately, reject invalid input atomically and reset locally',async t=>{
  const f=await fixture(t)
  const {api}=f
  assert.equal((await api('state')).access.automatic,true)
  await api('access',{ranges:'10.9.0.0/16,192.168.1.32-192.168.1.80'})
  await api('access',{ranges:'10.0.0.0/8,172.32.0.0/16'},400)
  await api('access',{},400)
  await f.restart()
  assert.deepEqual((await api('state')).access,{automatic:false,client:'127.0.0.1',ranges:['10.9.0.0/16','192.168.1.32-192.168.1.80']})
  await api('access',{ranges:''})
  assert.equal((await api('state')).access.automatic,true)
})

test('Bark event subscriptions are independent; link stays secret, persists, and can be removed',async t=>{
  const messages=[]
  const f=await fixture(t,async (url,body)=>{messages.push({url,body});return true})
  const {api}=f
  const url='https://api.day.app/TestDeviceKey1234567'
  assert.deepEqual((await api('state')).bark,{hasUrl:false,events:[],notice:null})
  await api('bark',{events:['failed']},400)
  await api('bark',{events:['invalid'],url},400)
  await api('bark',{events:['login'],url})
  await api('settings',{zone:'UTC',notify:'off'})
  await f.restart()
  assert.equal(JSON.stringify(await api('state')).includes('TestDeviceKey'),false)
  const {id}=await api('save',task)
  let outcome='login'
  f.engine.run=async()=>({status:outcome,message:'test result'})
  await api('run',{id,dry:true})
  outcome='failed'
  await api('run',{id})
  assert.equal(messages.length,0)
  outcome='login'
  await api('run',{id})
  assert.equal(messages.length,1)
  assert.match(messages[0].body.title,/登录/)
  assert.ok(messages[0].body.body.includes(task.name))
  await api('bark',{events:['failed'],url:''})
  await api('run',{id})
  assert.equal(messages.length,1)
  outcome='unknown'
  await api('run',{id})
  assert.equal(messages.length,2)
  await api('bark',{events:['success']})
  outcome='already'
  await api('run',{id})
  assert.equal(messages.length,3)
  await api('bark',{events:[]})
  await api('bark/test')
  assert.equal(messages.length,4)
  assert.ok(messages.every(m=>m.url===url))
  assert.equal((await api('state')).bark.notice.ok,true)
  await api('bark',{clear:true,events:['success']})
  assert.equal((await api('state')).bark.hasUrl,false)
  await api('bark/test',{},400)
  assert.equal(readFileSync(f.db,'utf8').includes('TestDeviceKey'),false)
})

test('a failed Bark delivery never changes scheduled success or repeats the check-in',async t=>{
  let calls=0
  const f=await fixture(t,async()=>{calls++;throw new Error('secret')})
  await f.api('bark',{url:'https://api.day.app/FixtureKey123456789',events:['success']})
  await f.api('save',task)
  await f.tick()
  await f.tick()
  assert.equal(calls,1)
  const state=await f.api('state')
  assert.equal(state.bark.notice.ok,false)
  assert.equal(state.history[0].status,'success')
  assert.equal(state.notice,null)
  assert.equal(JSON.stringify(state).includes('secret'),false)
})
