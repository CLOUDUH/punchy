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
async function fixture(t,deliverBark,deliverHook,fetchFeed) {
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
    app=createApp(dir,engine,deliverBark,{deliverHook,fetchFeed})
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

const dayMs=86400000
const barkUrl='https://bark.example.test/TestDeviceKey1234567'
const hookUrl='https://hook.example.test/private-token'

test('reward bundle creates only five tasks, has no credential sources and respects cancelled login',async t=>{
  const f=await fixture(t)
  const {api}=f
  assert.equal((await api('add-rewards')).added,5)
  assert.equal((await api('add-rewards')).added,0)
  const state=await api('state')
  const tasks=state.tasks.filter(task=>task.kind!=='115')
  assert.deepEqual(tasks.map(x=>x.kind),['jd','taobao','aliyunDev','microsoft','epic'])
  assert.deepEqual(tasks.filter(x=>x.enabled).map(x=>x.kind),['taobao','aliyunDev','epic'])
  for(const row of tasks){
    assert.equal(row.hasCredential,false)
    assert.equal(row.url,state.sites[row.kind].url)
    assert.deepEqual(row.steps,[])
    assert.equal(row.jitter,30)
    assert.equal(row.end,'')
    if(row.enabled)await api('open',{id:row.id},400)
  }
  const [jd]=tasks
  await api('save',{...jd,url:'https://wrong.example',source:'dci',steps:[{type:'text',value:'领取'}]})
  await api('open',{id:jd.id})
  await api('close',{id:jd.id})
  assert.equal(f.runs.length,0)
  const find=async id=>(await api('state')).tasks.find(o=>o.id===id)
  assert.equal((await find(jd.id)).enabled,false)
  assert.equal((await find(jd.id)).url,'https://interact.jd.com/')
  let outcome='login'
  f.engine.run=async row=>{
    assert.equal(row.source,'browser')
    return {status:outcome,message:'Test status'}
  }
  async function verify(){
    await api('open',{id:jd.id})
    return api('close',{id:jd.id,replace:true})
  }
  assert.equal((await verify()).enabled,false)
  outcome='action'
  assert.equal((await verify()).enabled,true)
  const pending=await find(jd.id)
  assert.equal(pending.plan.status,'action')
  assert.equal(pending.plan.done,false)
  assert.equal(pending.plan.due,'')
  await api('handled',{id:jd.id,at:pending.last.at},409)
  await api('run',{id:jd.id,afterVisit:pending.last.at+1},409)
  await api('run',{id:tasks[2].id,afterVisit:pending.last.at},409)
  outcome='already'
  assert.equal((await api('run',{id:jd.id,afterVisit:pending.last.at})).status,'already')
  await api('run',{id:jd.id,afterVisit:pending.last.at},409)
  assert.equal((await find(jd.id)).plan.done,true)
  assert.equal((await api('add-sites')).added,4)
  assert.equal((await api('add-rewards')).added,0)
})

test('a verified login before the first slot enables future checks without an early report',async t=>{
  const f=await withNotifications(t,{events:['action']})
  const {id}=await f.api('save',{...task,kind:'microsoft',enabled:false,times:['14:00']})
  f.engine.run=async()=>({status:'action',message:'每日集还需完成 1 项'})
  await f.api('open',{id})
  const close=await f.api('close',{id,replace:true})
  assert.equal(close.enabled,true)
  assert.equal(close.result.status,'action')
  assert.equal((await f.api('state')).digest.finished,0)
  assert.equal(f.bark.length,0)
  t.mock.timers.setTime(now+3600000)
  await f.tick()
  assert.equal(f.bark.length,1)
  assert.match(f.bark[0].body,/每日集还需完成/)
  assert.equal(f.bark[0].url,'https://rewards.bing.com/earn')
  await f.tick()
  assert.equal(f.bark.length,1)
})

test('Epic discovery and local reminders join one report, persist seen offers, and never claim success',async t=>{
  const sent=[]
  const promo={startDate:'2026-12-10T16:00:00Z',endDate:'2026-12-19T16:00:00Z',
    discountSetting:{discountType:'PERCENTAGE',discountPercentage:0}}
  const game={id:'sample',title:'Example Game',status:'ACTIVE',offerType:'BASE_GAME',productSlug:'example-game',
    price:{totalPrice:{originalPrice:9900,discountPrice:0}},promotions:{promotionalOffers:[{promotionalOffers:[promo]}]}}
  const f=await fixture(t,async(_,payload)=>{sent.push(payload);return true},undefined,
    async()=>({data:{Catalog:{searchStore:{elements:[game]}}}}))
  const {api}=f
  await api('bark',{url:barkUrl,events:['action','success']})
  await api('add-rewards')
  const find=async kind=>(await api('state')).tasks.find(x=>x.kind===kind)
  const epic=await find('epic')
  assert.equal((await api('run',{id:epic.id,dry:true})).status,'ready')
  assert.equal((await find('epic')).offers,undefined)
  await f.tick()
  const coins=await find('taobao')
  assert.equal(coins.plan.status,'action')
  assert.equal(coins.url,'https://huodong.taobao.com/wow/z/tbhome/pc-growth/tao-coin')
  await f.tick()
  const ali=await find('aliyunDev')
  assert.equal(ali.plan.status,'action')
  assert.equal(sent.length,0)
  await f.tick()
  assert.equal(sent.length,1)
  assert.equal(sent[0].title,'Punchy 打卡汇总 · 待处理 3')
  assert.ok(sent[0].body.includes(coins.url))
  assert.match(sent[0].body,/developer\.aliyun\.com\/mission/)
  assert.match(sent[0].body,/developer\.aliyun\.com\/score/)
  assert.match(sent[0].body,/Example Game.*12-20 00:00/)
  assert.match(sent[0].body,/store\.epicgames\.com\/zh-CN\/p\/example-game/)
  assert.equal(sent[0].url,undefined)
  assert.equal((await find('epic')).offers.length,1)
  assert.equal((await find('epic')).plan.done,false)
  await api('handled',{id:ali.id,at:ali.last.at+1},409)
  await api('handled',{id:ali.id,at:ali.last.at})
  await api('handled',{id:ali.id,at:ali.last.at},409)
  assert.equal((await find('aliyunDev')).plan.status,'handled')
  assert.equal((await find('aliyunDev')).plan.done,false)
  await api('run',{id:epic.id},409)
  await api('toggle',{id:ali.id,enabled:false})
  await api('toggle',{id:coins.id,enabled:false})
  await f.restart()
  await f.tick()
  t.mock.timers.setTime(now+dayMs)
  await f.tick()
  assert.equal((await find('epic')).plan.status,'idle')
  assert.equal((await api('state')).digest.finished,1)
  assert.equal(sent.length,1)
  assert.equal(f.runs.length,0)
  t.mock.timers.setTime(now+dayMs*4)
  assert.deepEqual((await find('epic')).offers,[])
})

async function withNotifications(t,{events=['success','failed','login'],notify='all',zone='Asia/Shanghai'}={}) {
  const bark=[],hooks=[]
  const deliver=queue=>async (url,payload)=>{queue.push({url,...payload});return true}
  const f=await fixture(t,deliver(bark),deliver(hooks))
  await f.api('bark',{events,url:barkUrl})
  await f.api('settings',{zone,notify,hook:hookUrl})
  return {...f,bark,hooks}
}

test('Bark subscriptions filter each daily summary independently, stay private and can be cleared',async t=>{
  const messages=[]
  const f=await fixture(t,async (url,payload)=>{messages.push({url,...payload});return true})
  const {api}=f
  assert.deepEqual((await api('state')).bark,{hasUrl:false,events:[],notice:null})
  await api('bark',{events:['failed']},400)
  await api('bark',{events:['invalid'],url:barkUrl},400)
  await api('bark',{events:['login'],url:barkUrl})
  await f.restart()
  assert.equal(JSON.stringify(await api('state')).includes('TestDeviceKey'),false)
  const {id}=await api('save',{...task,times:['08:00']})
  let outcome='login'
  f.engine.run=async()=>({status:outcome,message:'test result'})
  await api('run',{id,dry:true})
  assert.equal(messages.length,0)
  await f.tick()
  assert.equal(messages.length,1)
  assert.match(messages[0].title,/汇总/)
  assert.ok(messages[0].body.includes(task.name))
  await api('bark',{events:['failed'],url:''})
  t.mock.timers.setTime(now+dayMs)
  await f.tick()
  assert.equal(messages.length,1)
  outcome='unknown'
  t.mock.timers.setTime(now+2*dayMs)
  await f.tick()
  assert.equal(messages.length,2)
  await api('bark',{events:['success']})
  outcome='already'
  t.mock.timers.setTime(now+3*dayMs)
  await f.tick()
  assert.equal(messages.length,3)
  await api('bark',{events:[]})
  t.mock.timers.setTime(now+4*dayMs)
  await f.tick()
  assert.equal(messages.length,3)
  await api('bark/test')
  assert.equal(messages.length,4)
  assert.ok(messages.every(m=>m.url===barkUrl))
  assert.equal((await api('state')).bark.notice.ok,true)
  await api('bark',{clear:true,events:['success']})
  assert.equal((await api('state')).bark.hasUrl,false)
  await api('bark/test',{},400)
  assert.equal(readFileSync(f.db,'utf8').includes('TestDeviceKey'),false)
})

test('one daily digest waits through separate jittered schedules but not unused retries',async t=>{
  const f=await withNotifications(t)
  const {api,bark,hooks}=f
  await api('save',{...task,name:'早班',times:['10:00','17:00'],jitter:15})
  const late=await api('save',{...task,name:'午班',times:['14:00','20:00'],jitter:30})
  for(const extra of [{enabled:false},{days:[6,7]},{end:'2026-12-15'},{start:'2026-12-18'}]){
    await api('save',{...task,...extra,name:'未排班'})
  }
  await f.tick()
  const state=await api('state')
  assert.partialDeepStrictEqual(state.digest,{day:'2026-12-16',total:2,finished:1,sent:false})
  assert.equal(bark.length+hooks.length,0)
  const time=state.tasks.find(x=>x.id===late.id).plan.actualTimes[0]
  const due=Date.parse('2026-12-16T'+time+':00+08:00')
  await f.restart()
  t.mock.timers.setTime(due-60000)
  await f.tick()
  assert.equal(bark.length+hooks.length,0)
  t.mock.timers.setTime(due)
  await f.tick()
  assert.equal(bark.length,1)
  assert.equal(hooks.length,1)
  assert.equal(hooks[0].status,'summary')
  assert.equal(hooks[0].url,hookUrl)
  for(const message of [bark[0],hooks[0]]){
    assert.match(message.title,/汇总/)
    assert.match(message.body,/早班/)
    assert.match(message.body,/午班/)
    assert.doesNotMatch(message.body,/未排班|TestDeviceKey|private-token/)
  }
  await f.restart()
  t.mock.timers.setTime(Date.parse('2026-12-16T21:00:00+08:00'))
  await f.tick()
  assert.partialDeepStrictEqual((await api('state')).digest,{total:2,finished:2,sent:true})
  assert.equal(f.runs.length,2)
  assert.equal(bark.length,1)
  assert.equal(hooks.length,1)
})

test('retries contribute only final outcomes, with independent Bark and webhook filters',async t=>{
  const f=await withNotifications(t,{events:['success','login'],notify:'error'})
  const {api,bark,hooks}=f
  const outcomes={
    '重试恢复':['failed','already'],
    '登录过期':['login','login'],
    '网络故障':['failed','failed'],
    '结果不明':['unknown']
  }
  for(const name of Object.keys(outcomes))await api('save',{...task,name})
  f.engine.run=async item=>{
    const queue=outcomes[item.name],status=queue.shift()
    return {status,message:queue.length?'临时失败':'最终原因-'+status}
  }
  for(let i=0;i<4;i++)await f.tick()
  assert.deepEqual(outcomes['结果不明'],[])
  assert.partialDeepStrictEqual((await api('state')).digest,{total:4,finished:1,sent:false})
  assert.equal(bark.length+hooks.length,0)
  await f.restart()
  t.mock.timers.setTime(Date.parse('2026-12-16T18:00:00+08:00'))
  await f.tick()
  await f.tick()
  assert.equal(bark.length+hooks.length,0)
  await f.tick()
  assert.equal(bark.length,1)
  assert.equal(hooks.length,1)
  assert.match(bark[0].body,/重试恢复/)
  assert.match(bark[0].body,/登录过期/)
  assert.match(bark[0].body,/最终原因-login/)
  assert.doesNotMatch(bark[0].body,/网络故障|结果不明|临时失败/)
  for(const name of ['登录过期','网络故障','结果不明'])assert.equal(hooks[0].body.split(name).length,2)
  assert.match(hooks[0].body,/最终原因-failed/)
  assert.doesNotMatch(hooks[0].body,/重试恢复|临时失败/)
  assert.equal((await api('state')).history.length,7)
})

test('only scheduled manual results join the digest; checks and test pushes do not close the day',async t=>{
  const f=await withNotifications(t,{notify:'error'})
  const {api,bark,hooks}=f
  const paused=await api('save',{...task,name:'暂停试跑',enabled:false})
  await api('run',paused)
  await f.tick()
  assert.equal(bark.length+hooks.length,0)
  const manual=await api('save',{...task,name:'提前完成',times:['15:00']})
  const automatic=await api('save',{...task,name:'定时完成'})
  await api('run',manual)
  await api('run',{...automatic,dry:true})
  assert.equal(bark.length+hooks.length,0)
  await api('test')
  await api('bark/test')
  assert.equal(hooks.length,1)
  assert.equal(hooks[0].status,'test')
  assert.equal(bark.length,1)
  await f.tick()
  assert.equal(hooks.length,1)
  assert.equal(bark.length,2)
  assert.match(bark[1].body,/提前完成/)
  assert.match(bark[1].body,/定时完成/)
  assert.doesNotMatch(bark[1].body,/暂停试跑/)
  assert.partialDeepStrictEqual((await api('state')).digest,{total:2,finished:2,sent:true})
})

test('pausing and deleting remaining tasks release an unfinished daily digest',async t=>{
  const f=await withNotifications(t)
  const {api,bark,hooks}=f
  await api('save',{...task,name:'已执行'})
  const pause=await api('save',{...task,name:'将暂停',times:['16:00']})
  const remove=await api('save',{...task,name:'将删除',times:['17:00']})
  await f.tick()
  await api('toggle',{id:pause.id,enabled:false})
  await f.tick()
  assert.equal(bark.length+hooks.length,0)
  await api('delete',remove)
  await f.tick()
  assert.equal(bark.length,1)
  assert.equal(hooks.length,1)
  assert.match(bark[0].body,/已执行/)
  assert.doesNotMatch(bark[0].body,/将暂停|将删除/)
  await api('toggle',{id:pause.id,enabled:true})
  t.mock.timers.setTime(Date.parse('2026-12-16T16:00:00+08:00'))
  await f.tick()
  assert.equal(f.runs.length,2)
  assert.equal(bark.length,1)
  assert.equal(hooks.length,1)
})

test('a failed summary delivery never changes scheduled success or retries the batch after restart',async t=>{
  let calls=0,hookCalls=0
  const f=await fixture(t,async()=>{calls++;throw new Error('secret')},async()=>{hookCalls++;return false})
  await f.api('bark',{url:barkUrl,events:['success']})
  await f.api('settings',{zone:'Asia/Shanghai',notify:'all',hook:hookUrl})
  await f.api('save',task)
  await f.tick()
  await f.restart()
  await f.tick()
  assert.equal(calls,1)
  assert.equal(hookCalls,1)
  assert.equal(f.runs.length,1)
  const state=await f.api('state')
  assert.equal(state.bark.notice.ok,false)
  assert.equal(state.history[0].status,'success')
  assert.equal(state.notice.ok,false)
  assert.equal(JSON.stringify(state).includes('secret'),false)
})

test('upgrade without a digest ledger combines legacy results and an interrupted execution once',async t=>{
  const f=await withNotifications(t)
  const complete=await f.api('save',{...task,name:'升级前完成'})
  const interrupted=await f.api('save',{...task,name:'升级时中断'})
  await f.restart(data=>{
    delete data.reports
    const last={trigger:'auto',at:now,day:'2026-12-16',time:'13:20',zone:'Asia/Shanghai'}
    data.tasks.find(x=>x.id===complete.id).last={...last,status:'success',message:'OK'}
    data.tasks.find(x=>x.id===interrupted.id).last={...last,status:'running'}
  })
  await f.tick()
  await f.restart()
  await f.tick()
  assert.equal(f.runs.length,0)
  assert.equal(f.bark.length,1)
  assert.equal(f.hooks.length,1)
  assert.match(f.bark[0].body,/升级前完成/)
  assert.match(f.bark[0].body,/升级时中断/)
  assert.equal((await f.api('state')).history[0].status,'unknown')
})

test('a UTC retry after Beijing midnight still closes its original Beijing digest',async t=>{
  const f=await withNotifications(t,{zone:'UTC'})
  await f.api('save',{...task,name:'跨日重试',times:['05:00','18:00']})
  await f.api('save',{...task,name:'正常执行',times:['07:00']})
  let first=true
  f.engine.run=async()=>{
    const status=first?'failed':'success'
    first=false
    return {status,message:'test'}
  }
  await f.tick()
  t.mock.timers.setTime(Date.parse('2026-12-16T07:00:00Z'))
  await f.tick()
  await f.restart()
  t.mock.timers.setTime(Date.parse('2026-12-16T16:30:00Z'))
  await f.tick()
  assert.equal(f.bark.length+f.hooks.length,0)
  assert.partialDeepStrictEqual((await f.api('state')).digest,{day:'2026-12-17',finished:0,sent:false})
  t.mock.timers.setTime(Date.parse('2026-12-16T18:00:00Z'))
  await f.tick()
  assert.equal(f.bark.length,1)
  assert.match(f.bark[0].body,/2026-12-16/)
  assert.match(f.bark[0].body,/跨日重试/)
  assert.match(f.bark[0].body,/正常执行/)
  t.mock.timers.setTime(Date.parse('2026-12-17T07:00:00Z'))
  await f.tick()
  await f.tick()
  assert.equal(f.bark.length,2)
  assert.match(f.bark[1].body,/2026-12-17/)
})

test('summary reservation survives concurrent ticks while the provider has not yet responded',async t=>{
  const started=Promise.withResolvers(),finish=Promise.withResolvers()
  let calls=0
  const f=await fixture(t,async()=>{calls++;started.resolve();await finish.promise;return true})
  await f.api('bark',{url:barkUrl,events:['success']})
  await f.api('save',task)
  const delivering=f.tick()
  try{
    await Promise.race([started.promise,delivering])
    assert.equal(calls,1)
    assert.ok(JSON.parse(readFileSync(f.db,'utf8')).reports.processed.includes('2026-12-16'))
    await f.tick()
  }finally{
    finish.resolve()
    await delivering
  }
  await f.restart()
  await f.tick()
  assert.equal(calls,1)
  assert.equal(f.runs.length,1)
})
