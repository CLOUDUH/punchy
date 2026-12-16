import assert from 'node:assert/strict'
import {once} from 'node:events'
import {mkdirSync,mkdtempSync,readFileSync,readdirSync,rmSync,writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import test from 'node:test'
import {createApp} from '../server.mjs'

const hosts={
  jd:['interact.jd.com'],taobao:['huodong.taobao.com'],aliyunDev:['developer.aliyun.com'],
  microsoft:['rewards.bing.com','rewards.microsoft.com'],epic:['store.epicgames.com']
}
const kinds=Object.keys(hosts)
const catalog={
  checkedAt:'2026-12-16T05:00:00.000Z',
  offers:[{title:'Fixture',url:'https://store.epicgames.com/zh-CN/p/fixture',endsAt:'2026-12-18T05:00:00.000Z'}]
}

// Loopback only. All integrations and storage are local test doubles.
async function fixture(t){
  t.mock.timers.enable({apis:['Date'],now:Date.parse(catalog.checkedAt)})
  const dir=mkdtempSync(join(tmpdir(),'punchy-online-')),db=join(dir,'db.json')
  const epicOffers=t.mock.fn(async()=>catalog),notify=t.mock.fn(async()=>true)
  const engine={open:t.mock.fn(),run:t.mock.fn(),async shutdown(){}}
  let app,origin
  async function start(){
    app=createApp(dir,engine,notify,{dciPath:join(dir,'not-mounted'),deliverHook:notify,epicOffers})
    app.server.listen(0,'127.0.0.1')
    await once(app.server,'listening')
    origin='http://127.0.0.1:'+app.server.address().port
  }
  t.after(async()=>{
    if(app?.server.listening)await app.stop()
    rmSync(dir,{recursive:true,force:true})
  })
  await start()
  const read=()=>JSON.parse(readFileSync(db,'utf8'))
  async function restart(edit){
    await app.stop()
    if(edit){
      const value=read()
      edit(value)
      writeFileSync(db,JSON.stringify(value))
    }
    await start()
  }
  async function post(path,body={},status=200,headers={}){
    const res=await fetch(origin+'/api/'+path,{method:'POST',body:JSON.stringify(body),
      headers:{origin,'x-punchy':'1','content-type':'application/json',...headers}})
    const text=await res.text()
    assert.equal(res.status,status,path+' returned '+res.status)
    return status===200?JSON.parse(text):text
  }
  const get=(path,headers={})=>fetch(origin+path,{headers,redirect:'manual'})
  return {dir,get,post,read,restart,engine,notify,epicOffers}
}

test('five official online entries expose distinct on-device QR codes and no demo endpoints',async t=>{
  const {get,post,epicOffers}=await fixture(t)
  const {onlineSites,pinned,sites}=await post('state')
  assert.deepEqual(Object.keys(onlineSites).sort(),[...kinds].sort())
  assert.deepEqual(pinned,[])
  const codes=new Map()
  for(const kind of kinds){
    const entry=onlineSites[kind]
    assert.ok(entry.name&&entry.description&&entry.hint&&entry.links.length)
    assert.ok(!Object.hasOwn(sites,kind))
    for(const [i,link] of entry.links.entries()){
      assert.ok(link.title)
      const url=new URL(link.url)
      assert.equal(url.protocol,'https:')
      assert.ok(hosts[kind].includes(url.host))
      assert.equal(url.username+url.password,'')
      const res=await get('/qr/'+kind+'/'+i+'.svg')
      assert.equal(res.status,200)
      assert.match(res.headers.get('content-type'),/^image\/svg\+xml/)
      const svg=await res.text()
      assert.match(svg,/<svg\b/)
      assert.doesNotMatch(svg,/<(?:script|image|foreignObject)\b|\bhref\s*=/i)
      codes.set(link.url,svg)
    }
  }
  assert.equal(new Set(codes.values()).size,codes.size)
  for(const path of ['/demo','/demo.js','/demo.css','/qr/jd/99.svg','/qr/constructor/0.svg',
    '/qr/unknown/0.svg','/qr/jd/0.svg?url=https://example.test/']){
    assert.ok(!(await get(path)).ok,path)
  }
  await post('demo',{kind:'jd',caseId:'normal'},404)
  await post('demo-templates',{},404)
  assert.equal(epicOffers.mock.callCount(),0)
})

test('online routes reject forwarded or cross-origin traffic, unknown keys and arbitrary addresses',async t=>{
  const {get,post,epicOffers}=await fixture(t)
  const pin={kind:'jd',pinned:true},url='https://example.test/'
  for(const headers of [{'x-forwarded-for':'127.0.0.1'},{origin:url},{'sec-fetch-site':'cross-site'}]){
    assert.equal((await get('/qr/jd/0.svg',headers)).status,403)
  }
  for(const [path,body] of [['pin',pin],['epic-offers',{}]]){
    for(const headers of [{'x-punchy':'0'},{origin:url},{'content-type':'text/plain'},{via:'test'}])
      await post(path,body,403,headers)
    for(const bad of [null,[],{...body,url},{...body,cookies:[]}])await post(path,bad,400)
  }
  for(const body of [{},{kind:'jd'},...['__proto__','constructor','custom','115',['jd']].map(kind=>({...pin,kind})),
    ...[0,'false',null].map(pinned=>({...pin,pinned}))])await post('pin',body,400)
  assert.deepEqual((await post('state')).pinned,[])
  assert.equal(epicOffers.mock.callCount(),0)
})

test('idempotent pins survive restart without scheduling or reviving retired tasks',async t=>{
  const {dir,post,read,restart,engine,notify,epicOffers}=await fixture(t)
  const item={kind:'custom',name:'Example',url:'https://example.test/',enabled:false,times:['08:00'],
    days:[1,2,3,4,5,6,7],steps:[{type:'text',value:'Check in'}],success:'Complete'}
  const {id}=await post('save',item)
  for(const kind of kinds)await post('save',{...item,kind},400)
  await restart(data=>{
    data.tasks.push({...item,id:'old',kind:'jd',enabled:true})
    data.history.push({id:'old',message:'previous check'})
  })
  const profiles=join(dir,'profiles')
  mkdirSync(profiles,{recursive:true})
  writeFileSync(join(profiles,id+'.json'),'{"cookies":[]}')
  const before=read()
  assert.equal(before.retiredRewards.tasks[0].enabled,false)
  for(const pinned of [true,false]){
    for(const kind of kinds){
      await post('pin',{kind,pinned})
      await post('pin',{kind,pinned})
    }
    await restart()
    const state=await post('state')
    assert.deepEqual([...state.pinned].sort(),pinned?[...kinds].sort():[])
    assert.deepEqual(read(),{...before,pinned:state.pinned})
    assert.deepEqual(readdirSync(profiles),[id+'.json'])
    assert.equal(readFileSync(join(profiles,id+'.json'),'utf8'),'{"cookies":[]}')
  }
  for(const spy of [notify,engine.open,engine.run,epicOffers])assert.equal(spy.mock.callCount(),0)
})

test('Epic is fetched on demand without account data, hides upstream errors and never records a claim',async t=>{
  const {post,read,epicOffers,engine,notify}=await fixture(t)
  const before=read()
  assert.deepEqual(await post('epic-offers',{},200,{cookie:'fixture=private-marker'}),catalog)
  assert.deepEqual(epicOffers.mock.calls[0].arguments,[])
  epicOffers.mock.mockImplementation(async()=>{throw Error('internal-fixture-marker')})
  assert.doesNotMatch(await post('epic-offers',{},503),/internal-fixture-marker/)
  assert.deepEqual(read(),before)
  for(const spy of [notify,engine.run,engine.open])assert.equal(spy.mock.callCount(),0)
})
