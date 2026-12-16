import assert from 'node:assert/strict'
import {once} from 'node:events'
import {existsSync,mkdirSync,mkdtempSync,readFileSync,rmSync,statSync,writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import test from 'node:test'
import {createApp} from '../server.mjs'

const password='test-only local password'
const now=Date.parse('2026-12-16T05:20:00Z')
const task={
  name:'Test task',kind:'custom',url:'https://example.test/check',
  enabled:true,times:['08:00','12:00','18:00'],days:[1,2,3,4,5,6,7],
  steps:[{type:'text',value:'Check in'}],success:'Complete {{date}}'
}

// No external network calls. The HTTP API listens only on an ephemeral loopback port.
// Freeze the wall clock, leaving Node's HTTP and interval implementations untouched.
async function fixture(t) {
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
    app=createApp(dir,engine)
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
        headers:{'content-type':'application/json','x-punchy':'1',cookie,...headers},
        body:JSON.stringify(body)})
      const json=res.headers.get('content-type')?.startsWith('application/json')
      const result=json?await res.json():await res.text()
      assert.equal(res.status,status,path+' '+(result.error||''))
      if(path==='login' && res.ok) {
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
  const setup=()=>api('login',{code:app.setupCode,password})
  return {
    dir,db,events,runs,engine,client,api,setup,
    tick:()=>app.tick(),
    get code(){return app.setupCode},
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

test('setup requires a one-time code, trusted headers, and a strong password. Session can be revoked',async t=>{
  const f=await fixture(t)
  const {api}=f
  assert.deepEqual(await api('auth'),{setup:true,logged:false})
  await api('state',{},401)
  await api('login',{code:'incorrect',password},401)
  await api('login',{code:f.code,password:'short'},400)
  await f.setup()
  assert.deepEqual(await api('auth'),{setup:false,logged:true})
  await api('state',{},403,{'x-punchy':'0'})
  await api('state',{},403,{origin:'https://other.test'})
  await api('state',{},403,{'content-type':'text/plain'})
  const second=f.client()
  await second('login',{code:f.code,password:'different password'},401)
  await second('login',{password})
  const updated='changed test password'
  await api('password',{old:password,password:updated})
  await second('state',{},401)
  await second('login',{password},401)
  await second('login',{password:updated})
  await api('logout')
  await api('state',{},401)
  assert.equal((await second('auth')).logged,true)
  const raw=readFileSync(f.db,'utf8')
  assert.ok(!raw.includes(password) && !raw.includes(updated) && !raw.includes(f.code))
  assert.equal(statSync(f.db).mode & 0o077,0)
})

test('settings hide the notification URL, survive restart and can be cleared',async t=>{
  const f=await fixture(t)
  const {api}=f
  await f.setup()
  const settings={zone:'UTC',notify:'error'}
  await api('settings',{...settings,hook:'http://example.test/token'},400)
  await api('settings',{...settings,zone:'Fake/Zone'},400)
  const hook='https://example.test/private-token'
  await api('settings',{...settings,hook})
  await f.restart()
  assert.ok(!f.code)
  await api('state',{},401)
  await api('login',{password})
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
  await f.setup()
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
  await api('login',{password})
  const state=await api('state')
  assert.equal(state.tasks.find(x=>x.id===id).plan.done,true)
  assert.deepEqual(state.history.map(x=>x.trigger),['auto','dry'])
  t.mock.timers.setTime(now+86400000)
  await f.tick()
  assert.equal(f.runs.length,3)
  assert.equal(f.runs[2].options.day,'2026-12-17')
  await api('state',{},401)
})

test('the authenticated interactive session is exclusive and closes on logout or inactivity',async t=>{
  const f=await fixture(t)
  const {api}=f
  await f.setup()
  const {id}=await api('save',task)
  const second=f.client()
  await second('login',{password})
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
  await api('logout')
  assert.deepEqual(f.events,[['open',id],['input',action],['close']])
  await second('open',{id})
  t.mock.timers.setTime(now+6*60000)
  await f.tick()
  assert.equal(f.runs.length,1)
  assert.deepEqual(f.events.at(-1),['close'])
  assert.equal((await second('state')).busy,null)
})

test('overlapping runs, interrupted executions and browser exceptions do not automatically replay',async t=>{
  const f=await fixture(t)
  const {api}=f
  await f.setup()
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
  await api('login',{password})
  const recovered=await api('state')
  assert.equal(recovered.history.length,2)
  assert.equal(recovered.history[0].status,'unknown')
  assert.equal(recovered.tasks.find(x=>x.id===id).plan.due,'')
})

test('deleting a task removes its persisted session and history without touching another task',async t=>{
  const f=await fixture(t)
  const {api}=f
  await f.setup()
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
  await api('login',{password})
  const state=await api('state')
  assert.ok(!state.tasks.some(x=>x.id===id))
  assert.deepEqual(state.history.map(x=>x.id),[other.id])
})

test('a real run outside the configured date range is blocked even when manually requested',async t=>{
  const f=await fixture(t)
  const {api}=f
  await f.setup()
  const future=await api('save',{...task,start:'2026-12-17'})
  const past=await api('save',{...task,end:'2026-12-15'})
  await f.tick()
  await api('run',future,400)
  await api('run',past,400)
  assert.equal(f.runs.length,0)
})

test('an unconfirmed pre-click failure is retried only at the next scheduled time',async t=>{
  const f=await fixture(t)
  await f.setup()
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
