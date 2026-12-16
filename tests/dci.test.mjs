import {test} from 'node:test'
import assert from 'node:assert/strict'
import {createServer} from 'node:http'
import {once} from 'node:events'
import {existsSync,mkdirSync,mkdtempSync,readFileSync,rmSync,statSync,writeFileSync} from 'node:fs'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {readDci,runAliDci,readCredential} from '../dci.mjs'
import {createApp} from '../server.mjs'
import {Engine} from '../engine.mjs'
import {sites,dciSites} from '../sites.mjs'

const seed='fixture-only-renewable-input'
const proxy='http://10.42.43.44:3128'
const doc={
  V2EX:[{cookie:'示例=demo'},{cookie:'session=fake-cookie==; Path=/; secure;',proxy},{cookie:'session=second'}],
  FNNASCLUB:[{cookie:'forum=fake-forum'}], IQIYI:[{cookie:'vip=fake-vip'}],
  ALIYUN:[{refresh_token:'xxxxxxxxxxxxxxxxxxx'},{refresh_token:seed}],
  OTHER:[{cookie:'session=never-available'}]
}
const day='2026-12-16'
const params={id:'fixture',day,today:()=>day}
const signed={success:true,result:{signInLogs:[{day:16,status:'normal'}]}}
function fixture(t){
  const dir=mkdtempSync(join(tmpdir(),'punchy-dci-')),file=join(dir,'fixture.json')
  t.after(()=>rmSync(dir,{force:true,recursive:true}))
  const write=d=>writeFileSync(file,JSON.stringify(d))
  write(doc)
  return {dir,file,write}
}

test('only the first usable DCI row is read, with restricted hosts and optional local proxy', t=>{
  const {file,dir,write}=fixture(t)
  const d=readDci(file)
  assert.deepEqual(Object.keys(d).sort(),Object.keys(dciSites).sort())
  assert.equal(d.aliyun,seed)
  assert.deepEqual(d.v2ex.proxy,{host:'10.42.43.44',port:3128})
  assert.equal(d.iqiyi.cookies[0].domain,'www.iqiyi.com')
  assert.equal(d.fnos.cookies[0].domain,'club.fnnas.com')
  assert.equal(d.v2ex.cookies.length,3)
  assert.ok(d.v2ex.cookies.every(c=>c.name==='session' && c.value==='fake-cookie==' && c.secure && c.httpOnly && !c.domain.startsWith('.')))
  for(const proxy of ['http://127.0.0.1','http://example.org:80','https://10.0.0.2','http://u:p@10.0.0.2','wrong']){
    write({V2EX:[{cookie:'id=mock',proxy}]})
    assert.equal(readDci(file).v2ex.badProxy,true)
  }
  for(const contents of ['{','null',' '.repeat(1024*1024+1),JSON.stringify({FNNASCLUB:[{cookie:'id=xxx'}]})]){
    writeFileSync(file,contents)
    assert.equal(Object.keys(readDci(file)).length,0)
  }
  for(const path of [dir,join(dir,'missing')])assert.equal(Object.keys(readDci(path)).length,0)
})

test('Aliyun DCI dry checks cannot contact the service, actual runs rotate a task-local token',async t=>{
  const {dir,file}=fixture(t)
  const before=readFileSync(file)
  const calls=[]
  const mock=async(action,value)=>{
    calls.push([action,value])
    return action==='refresh'?{access_token:'test-access',refresh_token:'test-rotated'}:signed
  }
  for(let i=0;i<2;i++){
    assert.equal((await runAliDci(dir,seed,{...params,dry:true},mock)).status,'configured')
  }
  assert.deepEqual(calls,[])
  const run=(key,id)=>runAliDci(dir,key,{...params,id},mock)
  assert.equal((await run(seed,'a')).status,'success')
  assert.equal(statSync(join(dir,'profiles','a.aliyun-dci.json')).mode&0o777,0o600)
  await run(seed,'a')
  await run(seed,'b')
  await run('other-test-seed','a')
  assert.deepEqual(calls.filter(([a])=>a==='refresh').map(([,v])=>v),[seed,'test-rotated',seed,'other-test-seed'])
  assert.ok(calls.filter(([a])=>a==='sign').every(([,v])=>v==='test-access'))
  assert.deepEqual(readFileSync(file),before)
})

test('Aliyun DCI requires positive evidence for today and handles ambiguous submission',async t=>{
  const {dir}=fixture(t)
  const check=(reply,auth={access_token:'test'})=>runAliDci(dir,seed,params,async a=>{
    if(a==='refresh')return auth
    if(reply instanceof Error)throw reply
    return reply
  })
  for(const log of [[],[{day:15,status:'normal'}],[{day:16,status:'miss'}],[{day:16,date:'2026-11-16',status:'normal'}]]){
    assert.equal((await check({success:true,result:{signInLogs:log}})).status,'unknown')
  }
  assert.equal((await check(new Error('fake-err'))).status,'unknown')
  assert.equal((await check({denied:true})).status,'login')
  assert.equal((await check(null,{denied:true})).status,'login')
  assert.equal((await check(null,{})).status,'failed')
  let calls=0
  const reply=await runAliDci(dir,seed,{...params,today:()=>calls?'2026-12-17':day},async()=>{calls++;return {access_token:'test'}})
  assert.equal(reply.status,'failed')
  assert.equal(calls,1)
})

test('batch API is idempotent, protects session sources and never returns linked credentials',async t=>{
  const {dir,file,write}=fixture(t)
  const before=readFileSync(file),requests=[],runs=[]
  let app,origin
  const engine={run:async(task,opt)=>{runs.push({task,opt});return {status:'ready',message:'ok'}},shutdown:async()=>{}}
  const aliRequest=async action=>{
    requests.push(action)
    return action==='refresh'?{access_token:'fake-access',refresh_token:'fake-rotated'}:signed
  }
  async function start(){
    app=createApp(dir,engine,undefined,{dciPath:file,aliRequest})
    app.server.listen(0,'127.0.0.1');await once(app.server,'listening')
    origin='http://127.0.0.1:'+app.server.address().port
  }
  async function post(path,body={},status=200){
    const res=await fetch(origin+'/api/'+path,{method:'POST',headers:{'x-punchy':'1',origin,'content-type':'application/json'},body:JSON.stringify(body)})
    const data=await res.json()
    assert.equal(res.status,status,path+' '+(data.error||''))
    assert.doesNotMatch(JSON.stringify(data),/fake-|fixture-only|10\.42\.43\.44|dciBindings|never-available/)
    return data
  }
  await start()
  try{
    assert.equal((await post('add-sites')).added,4)
    assert.equal((await post('add-sites')).added,0)
    const state=await post('state')
    const tasks=state.tasks.filter(t=>t.kind!=='115')
    assert.equal(tasks.length,4)
    assert.ok(tasks.every(t=>!('source' in t)&&!t.enabled&&t.jitter===30&&!t.end&&t.plan.zone==='Asia/Shanghai'))
    assert.ok(tasks.every(t=>t.hasCredential===(t.kind!=='iqiyi')))
    const retired=tasks.find(t=>t.kind==='iqiyi')
    for(const route of ['open','run','toggle'])await post(route,{id:retired.id,enabled:true},400)
    const v=tasks.find(t=>t.kind==='v2ex')
    const linked={...v,source:'browser',url:'https://example.invalid',steps:[{type:'text',value:'test'}]}
    await post('save',{...linked,enabled:true},400)
    await post('save',linked)
    // A second task must not implicitly share another task's authorization.
    const second=await post('save',{...linked,id:undefined,source:'dci'})
    assert.equal(second.hasCredential,false)
    await post('delete',{id:second.id})
    await post('run',{id:v.id,dry:true})
    assert.equal(runs[0].task.url,sites.v2ex.url)
    assert.deepEqual(runs[0].task.steps,[])
    assert.equal(runs[0].opt.dciState.cookies[0].value,'fake-cookie==')
    assert.equal(runs[0].opt.dciState.proxy.port,3128)
    await post('toggle',{id:v.id,enabled:true})
    await post('open',{id:v.id},400)
    const a={...tasks.find(t=>t.kind==='aliyun'),source:'dci'}
    const {id}=a
    await post('open',{id},400)
    await post('save',{...a,dciConsent:true})
    await post('toggle',{id,enabled:true},400)
    await post('run',{id},400)
    assert.equal((await post('run',{id,dry:true})).status,'configured')
    assert.deepEqual(requests,[])
    await post('run',{id,dciConsent:true})
    assert.deepEqual(requests,['refresh','sign'])
    const rotated=join(dir,'profiles',id+'.aliyun-dci.json')
    assert.ok(existsSync(rotated))
    assert.equal((await post('save',{...a,source:'browser'})).hasCredential,true)
    await post('delete',{id})
    assert.ok(!existsSync(rotated))
    assert.deepEqual(before,readFileSync(file))
    assert.doesNotMatch(readFileSync(join(dir,'db.json'),'utf8'),/fake-|fixture-only|10\.42\.43\.44|never-available/)
    await app.stop()
    write({...doc,V2EX:[{cookie:'id=another'}]})
    await start()
    const changed=(await post('state')).tasks.find(x=>x.id===v.id)
    assert.equal(changed.enabled,false)
    assert.equal(changed.dciChanged,true)
    await app.stop()
    write({})
    await start()
    await post('toggle',{id:v.id,enabled:true},400)
    assert.equal((await post('run',{id:v.id,dry:true})).status,'login')
    assert.equal(runs.length,1)
  }finally{await app.stop()}
})

test('Chromium keeps DCI cookies off other hosts, UI sessions and disk across repeated checks',async t=>{
  const {dir,file}=fixture(t)
  const task={id:'browser',kind:'v2ex',source:'browser',url:sites.v2ex.url}
  const dciState=readDci(file).v2ex
  delete dciState.proxy
  const visible=[],outside=[]
  const engine=new Engine(dir,{resolve:async()=>undefined,setup:async context=>{
    // Playwright's URL filter includes parent cookies. Check Chromium's actual
    // outgoing headers instead, fulfilling every request locally before transport.
    await context.route('**/*',async route=>{
      const req=route.request()
      const cookie=await req.headerValue('cookie')
      if(req.url()===task.url)visible.push(cookie)
      else if(cookie)outside.push(req.url())
      await route.fulfill({contentType:'text/html; charset=utf-8',
        body:'<div id="Main">每日登录奖励已领取</div>'})
    })
    const probe=await context.newPage()
    for(const url of ['https://other.v2ex.com','https://cdn.www.v2ex.com','https://unrelated.invalid'])await probe.goto(url)
    await probe.close()
  }})
  try{
    await engine.open(task)
    await engine.context.addCookies([{url:task.url,name:'session',value:'browser-only',secure:true}])
    await engine.close()
    const saved=join(dir,'profiles','browser.json'),before=readFileSync(saved)
    const linked={...task,source:'dci'}
    await assert.rejects(engine.open(linked))
    for(let i=0;i<2;i++){
      assert.equal((await engine.run(linked,{dry:true,dciState})).status,'already')
      assert.deepEqual(readFileSync(saved),before)
    }
    assert.equal((await engine.run(task,{dry:true})).status,'already')
    assert.deepEqual(visible,[null,'session=fake-cookie==','session=fake-cookie==','session=browser-only'])
    assert.deepEqual(outside,[])
  }finally{await engine.shutdown()}
})

test('V2EX proxy failure cannot fall back to a direct connection or reveal a cookie',async t=>{
  const {dir,file}=fixture(t)
  const requests=[],hosts=[]
  const listener=createServer()
  listener.on('connect',(req,socket)=>{
    requests.push({url:req.url,cookie:req.headers.cookie})
    socket.end('HTTP/1.1 403 Forbidden\r\nContent-Length: 0\r\n\r\n')
  })
  listener.listen(0,'127.0.0.1');await once(listener,'listening')
  const engine=new Engine(dir,{resolve:async host=>{hosts.push(host)}})
  const dciState=readDci(file).v2ex
  dciState.proxy={host:'127.0.0.1',port:listener.address().port}
  try{
    const result=await engine.run({kind:'v2ex',source:'dci',id:'proxy',url:sites.v2ex.url},{dry:true,dciState})
    assert.equal(result.status,'failed')
    assert.ok(requests.length)
    assert.ok(requests.every(r=>r.url==='www.v2ex.com:443'&&!r.cookie))
    assert.ok(!hosts.includes('www.v2ex.com'))
  }finally{await engine.shutdown();listener.close()}
})

test('HTTP 403 is an access problem, not a prompt to sign in again',async t=>{
  const {dir,file}=fixture(t)
  const task={id:'club',kind:'fnos',url:sites.fnos.url}
  const engine=new Engine(dir,{resolve:async()=>undefined,setup:context=>context.route('**/*',
    route=>route.fulfill({status:403,body:'Access denied'}))})
  const result=await engine.run({...task,source:'dci'},{dry:true,dciState:readDci(file).fnos})
  assert.equal(result.status,'failed')
  assert.match(result.message,/403/)
  assert.ok(!existsSync(join(dir,'profiles','club.json')))
})

async function standalone(t){
  const {dir}=fixture(t)
  const calls=[],messages=[]
  const dciPath=join(dir,'no-mount')
  let app,base,viewer=''
  const engine={
    async run(task,opt){calls.push({task,opt});return {status:opt.dry?'ready':'success',message:'fixture'}},
    async open(task,opt){calls.push({task,opt})},async close(opt){calls.push({opt})},async shutdown(){}
  }
  async function start(){
    app=createApp(dir,engine,async(url,body)=>{messages.push(body);return true},{dciPath,
      aliRequest:async(action,value)=>{
        calls.push({action,value})
        return action==='refresh'?{access_token:'fake-access',refresh_token:'fake-renewal'}:signed
      }})
    app.server.listen(0,'127.0.0.1')
    await once(app.server,'listening')
    base='http://127.0.0.1:'+app.server.address().port
  }
  await start()
  t.after(async()=>{await app.stop()})
  const post=async(path,body={},status=200)=>{
    const res=await fetch(base+'/api/'+path,{method:'POST',headers:{'x-punchy':'1',origin:base,cookie:viewer,'content-type':'application/json'},body:JSON.stringify(body)})
    if(res.headers.has('set-cookie'))viewer=res.headers.get('set-cookie').split(';')[0]
    const obj=await res.json()
    assert.equal(res.status,status,path+' '+(obj.error||''))
    const secrets=/fake-|fixture-only|10\.42\.43\.44|never-available/
    assert.doesNotMatch(JSON.stringify(obj),secrets)
    assert.doesNotMatch(readFileSync(join(dir,'db.json'),'utf8'),secrets)
    return obj
  }
  const find=async kind=>(await post('state')).tasks.find(t=>t.kind===kind)
  return {dir,calls,messages,post,find,restart:async()=>{await app.stop();await start()}}
}

test('single-stack import stores only supported credentials, never signs or overwrites, supports independent re-login',async t=>{
  const {dir,calls,post,find,restart}=await standalone(t)
  await post('import',{},400)
  await post('import',{IQIYI:doc.IQIYI},400)
  await post('import',{...doc,V2EX:[{cookie:'id=fake-session',proxy:'http://invalid.example'}]},400)
  assert.equal(await find('fnos'),undefined)
  const first=await post('import',doc)
  assert.deepEqual(first,{imported:['v2ex','fnos','aliyun'],skipped:[]})
  assert.deepEqual(await post('import',doc),{imported:[],skipped:first.imported})
  assert.equal((await post('add-sites')).added,1)
  assert.equal((await find('iqiyi')).hasCredential,false)
  assert.equal(calls.length,0)
  const v=await find('v2ex')
  assert.equal(v.enabled,false)
  assert.equal(v.hasCredential,true)
  const credfile=join(dir,'profiles',v.id+'.credential.json')
  assert.equal(statSync(credfile).mode&0o777,0o600)
  assert.equal(readCredential(dir,v.id,'v2ex').proxy.port,3128)
  await restart()
  await post('run',{id:v.id,dry:true})
  assert.equal(calls[0].opt.dciState.cookies[0].value,'fake-cookie==')
  for(const replace of [false,true]){
    await post('open',{id:v.id})
    const browser=calls.at(-1)
    assert.equal(browser.task.source,'browser')
    assert.equal(browser.opt.fresh,true)
    assert.equal(browser.opt.dciState,undefined)
    await post('close',{id:v.id,replace})
    assert.equal(calls.at(-1).opt.discard,!replace)
    assert.equal((await find('v2ex')).hasCredential,!replace)
    assert.equal(existsSync(credfile),!replace)
  }
  writeFileSync(join(dir,'profiles',v.id+'.json'),'{"cookies":[]}')
  assert.deepEqual((await post('import',doc)).imported,[])
  const f=await find('fnos')
  await post('delete',{id:f.id})
  assert.equal(readCredential(dir,f.id,'fnos'),undefined)
  await post('run',{id:v.id,dry:true})
  assert.equal(calls.at(-1).opt.dciState,undefined)
})

test('Aliyun template accepts one write-only parameter, locks updates while running and requires consent to refresh',async t=>{
  const {dir,calls,post,find,restart}=await standalone(t)
  await post('add-sites')
  const a=await find('aliyun')
  assert.equal(a.hasCredential,false)
  const id=a.id
  await post('toggle',{id,enabled:true,dciConsent:true},400)
  await post('run',{id,dciConsent:true},400)
  await post('open',{id},400)
  await post('save',{...a,refreshToken:seed},400)
  await post('save',{...a,refreshToken:'bad',dciConsent:true},400)
  const update={...a,refreshToken:seed,dciConsent:true}
  assert.equal((await post('save',update)).hasCredential,true)
  await post('save',{...update,id:undefined},400)
  await restart()
  assert.equal((await find('aliyun')).hasCredential,true)
  assert.equal((await post('run',{id,dry:true})).status,'configured')
  assert.equal(calls.length,0)
  await post('toggle',{id,enabled:true},400)
  await post('toggle',{id,enabled:true,dciConsent:true})
  await post('save',{...update,refreshToken:'fake-alternate-token'},400)
  await post('toggle',{id,enabled:false})
  await post('save',{...a,refreshToken:''})
  await post('run',{id},400)
  await post('run',{id,dciConsent:true})
  assert.deepEqual(calls.map(x=>x.action),['refresh','sign'])
  assert.equal(calls[0].value,seed)
  assert.equal(readCredential(dir,id,'aliyun'),seed)
  await post('delete',{id})
  assert.equal(readCredential(dir,id,'aliyun'),undefined)
  assert.equal(existsSync(join(dir,'profiles',id+'.aliyun-dci.json')),false)
})

test('an active task never runs with credentials replaced between restarts',async t=>{
  const {dir,calls,post,find}=await standalone(t)
  await post('import',doc)
  const {id}=await find('aliyun')
  await post('toggle',{id,enabled:true,dciConsent:true})
  const path=join(dir,'profiles',id+'.credential.json')
  const record=JSON.parse(readFileSync(path,'utf8'))
  record.value='fake-replaced-after-start'
  writeFileSync(path,JSON.stringify(record))
  await post('run',{id,dciConsent:true},400)
  assert.equal(calls.length,0)
  const changed=await find('aliyun')
  assert.equal(changed.enabled,false)
  assert.equal(changed.dciChanged,true)
})

test('legacy Aliyun browser profile is retained and cannot block one-time token migration',async t=>{
  const {dir,post,find,restart,calls}=await standalone(t)
  await post('add-sites')
  const task=await find('aliyun')
  mkdirSync(join(dir,'profiles'),{recursive:true})
  const file=join(dir,'profiles',task.id+'.json')
  writeFileSync(file,'{"cookies":[]}')
  await restart()
  const result=await post('import',{ALIYUN:doc.ALIYUN})
  assert.deepEqual(result.imported,['aliyun'])
  assert.equal(readFileSync(file,'utf8'),'{"cookies":[]}')
  assert.equal((await find('aliyun')).hasCredential,true)
  assert.equal(calls.length,0)
})

test('retired membership checks never resume or overwrite earlier browser login',async t=>{
  const {dir}=fixture(t)
  const task={id:'retired',kind:'iqiyi',url:sites.iqiyi.url,source:'browser'}
  const file=join(dir,'profiles',task.id+'.json')
  mkdirSync(join(dir,'profiles'),{recursive:true})
  const original=JSON.stringify({cookies:[{name:'sid',value:'old-log-in',domain:'www.iqiyi.com',path:'/',secure:true,httpOnly:true,sameSite:'Lax'}],origins:[]})
  writeFileSync(file,original)
  let cookies
  const engine=new Engine(dir,{resolve:async()=>undefined,setup:async context=>{
    cookies=await context.cookies()
    await context.route('**/*',route=>route.fulfill({contentType:'text/html; charset=utf-8',body:'会员签到服务已下线'}))
  }})
  assert.equal((await engine.run(task,{dry:true})).status,'failed')
  assert.deepEqual(cookies,[])
  assert.equal(readFileSync(file,'utf8'),original)
})
