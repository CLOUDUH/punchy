import assert from 'node:assert/strict'
import {test} from 'node:test'
import {EventEmitter} from 'node:events'
import {Readable} from 'node:stream'
import https from 'node:https'
import dns from 'node:dns/promises'
import {syncBuiltinESMExports} from 'node:module'
import {normalizeBark,sendBark,classifyBark} from '../bark.mjs'
import {postJSON} from '../engine.mjs'
import {Problem} from '../model.mjs'

test('Bark accepts a device URL and pasted app examples, discarding sample text and options',()=>{
  const link='https://api.day.app/Fake_Device-Key'
  for(const suffix of ['','/','/测试','/标题/正文?device_keys=other&sound=bell','/Title/Subtitle/Text/#other']) {
    assert.equal(normalizeBark('  '+link+suffix+'  '),link)
  }
  assert.equal(normalizeBark('https://Bark.example.test:8443/abc/title/body'),'https://bark.example.test:8443/abc')
})

test('Bark validation never echoes secrets and public-only delivery rejects private addresses',async()=>{
  for(const link of [undefined,123,'','http://example.test/DummySecret','https://a:b@example.test/DummySecret',
    'https://example.test','https://example.test/push','https://example.test//DummySecret',
    'https://example.test/DummySecret%2Fremainder','https://example.test/DummySecret/1/2/3/4']) {
    assert.throws(()=>normalizeBark(link),e=>e instanceof Problem && !e.message.includes('DummySecret'))
  }
  for(const host of ['127.0.0.1','[::1]','0x7f000001','10.0.0.1','192.168.1.1','localhost']) {
    assert.equal(await sendBark('https://'+host+'/test',{title:'Test',body:'Test'}),false)
  }
})

test('Bark event filters distinguish already done, unconfirmed actions and expired login',()=>{
  for(const s of ['success','already']) assert.equal(classifyBark(s),'success')
  for(const s of ['failed','unknown']) assert.equal(classifyBark(s),'failed')
  assert.equal(classifyBark('login'),'login')
  for(const s of ['ready','running',undefined,'test']) assert.equal(classifyBark(s),null)
})

test('Bark sends one pinned HTTPS JSON request and requires an HTTP and application success',async t=>{
  // This process only uses test doubles. No network requests or real device keys.
  const endpoint='https://bark.example.test/Fake-Key/example?url=ignored&device_keys=other'
  const message={title:'Punchy · 已完成',body:'签到成功\n测试'}
  const sent=[]
  let code=200, reply='{"code":200,"message":"success"}'
  const lookup=t.mock.method(dns,'lookup',async()=>[{address:'1.1.1.1',family:4}])
  t.mock.method(https,'request',(url,options,onResponse)=>{
    const req=new EventEmitter()
    req.end=body=>{
      sent.push({url,options,body})
      const res=Readable.from([Buffer.from(reply.slice(0,4)),Buffer.from(reply.slice(4))])
      res.statusCode=code
      onResponse(res)
    }
    return req
  })
  syncBuiltinESMExports()
  t.after(()=>{ t.mock.restoreAll();syncBuiltinESMExports() })
  assert.equal(await sendBark(endpoint,message),true)
  assert.equal(lookup.mock.callCount(),1)
  const {url,options,body}=sent[0]
  assert.equal(url.href,'https://bark.example.test/push')
  assert.equal(options.method,'POST')
  assert.equal(options.headers['Content-Type'],'application/json')
  assert.equal(options.headers['Content-Length'],body.length)
  assert.deepEqual(JSON.parse(body),{...message,group:'Punchy',device_key:'Fake-Key'})
  options.lookup('bark.example.test',{all:true},(e,records)=>{
    assert.equal(e,null)
    assert.deepEqual(records,[{address:'1.1.1.1',family:4}])
  })
  for(const bad of ['{"code":400}','{"code":"200"}','<html>','', 'null',' '.repeat(9000)+'{"code":200}']) {
    reply=bad
    assert.equal(await sendBark(endpoint,message),false)
  }
  // Webhook callers still only check HTTP success.
  reply=''
  assert.equal(await postJSON('https://hook.example.test/',{}),true)
  code=302
  reply='{"code":200}'
  const count=sent.length
  assert.equal(await sendBark(endpoint,message),false)
  assert.equal(sent.length,count+1)
  code=500
  assert.equal(await sendBark(endpoint,message),false)
})
