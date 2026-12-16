import {test} from 'node:test'
import assert from 'node:assert/strict'
import {existsSync,mkdtempSync,readFileSync,rmSync,statSync,symlinkSync,writeFileSync} from 'node:fs'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {parseDci,readDci,writeCredential,readCredential,clearCredential} from '../dci.mjs'

const fakeToken='test-only-renewable-token'
const sample={
  V2EX:[{cookie:'session=xxx'},{cookie:'session=fake==; pref=a; secure; Path=/; Domain=example.test',proxy:'http://10.42.0.1:8080'}],
  FNNASCLUB:[{cookie:'a=示例'},{cookie:'forum=fake-forum'}, {cookie:'ignored=second'}],
  ALIYUN:[{refresh_token:'YOUR_REFRESH_TOKEN'},{refresh_token:fakeToken}],
  OTHER:[{cookie:'unrelated=discard'}]
}
function tmp(t){
  const dir=mkdtempSync(join(tmpdir(),'punchy-credentials-'))
  t.after(()=>rmSync(dir,{recursive:true,force:true}))
  return dir
}

test('DCI import and legacy mounts share the same bounded parser', t=>{
  const path=join(tmp(t),'fixture.json')
  const value=parseDci(sample)
  writeFileSync(path,'\uFEFF'+JSON.stringify(sample))
  assert.deepEqual(value,readDci(path))
  assert.deepEqual(Object.keys(value).sort(),['aliyun','fnos','v2ex'])
  assert.equal(value.aliyun,fakeToken)
  assert.equal(value.fnos.cookies.length,1)
  assert.equal(value.fnos.cookies[0].name,'forum')
  assert.equal(value.v2ex.cookies.length,6)
  assert.ok(value.v2ex.cookies.every(c=>['session','pref'].includes(c.name) && c.secure && c.httpOnly))
  assert.equal(value.v2ex.cookies[0].value,'fake==')
  assert.deepEqual(value.v2ex.proxy,{host:'10.42.0.1',port:8080})
  for(const bad of [undefined,null,0,{},sample.V2EX,{V2EX:[null,'s=invalid']}]){
    assert.equal(Object.keys(parseDci(bad)).length,0)
  }
  for(const cookie of ['s=bad\r\n', 'cookie=x', 'not_a_cookie','bad key=secret', 'Path=/;secure',
    'a'.repeat(257)+'=value','id='+'a'.repeat(4096), 's=1;'.repeat(9000),
    Array.from({length:129},(_,i)=>'id'+i+'=ok').join(';')]){
    assert.equal(parseDci({V2EX:[{cookie}]}).v2ex,undefined)
  }
  for(const refresh_token of ['short','x'.repeat(40),'a'.repeat(4097),fakeToken+'\n']){
    assert.equal(parseDci({ALIYUN:[{refresh_token}]}).aliyun,undefined)
  }
})

test('only private HTTP proxies for V2EX survive import, unsafe ones remain blocked', t=>{
  const dir=tmp(t)
  for(const proxy of ['https://10.0.0.1','http://127.0.0.1','http://169.254.169.254',
    'http://10.0.0.1:0','http://u:p@10.0.0.1','http://10.0.0.1?key=foo','http://10.0.0.1/path',
    'http://10.0.0.1:65536','http://172.32.0.1','http://10.42.0.1#','http://0xa000001',{},42]){
    const state=parseDci({V2EX:[{cookie:'session=fake',proxy}]}).v2ex
    assert.ok(state.badProxy)
    assert.equal(state.proxy,undefined)
    writeCredential(dir,'site','v2ex',state)
    assert.deepEqual(readCredential(dir,'site','v2ex'),state)
  }
  const data=parseDci({V2EX:[{cookie:'session=fake',proxy:'http://172.31.0.1/'}],
    FNNASCLUB:[{cookie:'forum=fake',proxy:'http://10.0.0.1:8080'}]})
  assert.deepEqual(data.v2ex.proxy,{host:'172.31.0.1',port:80})
  assert.equal(data.fnos.proxy,undefined)
})

test('private credentials are isolated by task and kind, atomic, owner-only and removable', t=>{
  const dir=tmp(t),folder=join(dir,'profiles')
  const values=parseDci(sample)
  assert.equal(readCredential(dir,'a','v2ex'),undefined)
  clearCredential(dir,'a')
  for(const [kind,value] of Object.entries(values)){
    const id='task-'+kind
    const file=join(folder,id+'.credential.json')
    writeCredential(dir,id,kind,value)
    assert.deepEqual(readCredential(dir,id,kind),value)
    assert.equal(readCredential(dir,id,'custom'),undefined)
    assert.equal(readCredential(dir,id,kind==='v2ex'?'fnos':'v2ex'),undefined)
    assert.equal(statSync(file).mode&0o777,0o600)
    assert.equal(existsSync(file+'.tmp'),false)
    const other=join(folder,'another.credential.json')
    writeFileSync(other,readFileSync(file))
    assert.equal(readCredential(dir,'another',kind),undefined)
  }
  const prefix=join(folder,'task-aliyun')
  writeFileSync(prefix+'.json','separate browser session')
  symlinkSync(prefix+'.json',prefix+'.credential.json.tmp')
  writeCredential(dir,'task-aliyun','aliyun',fakeToken+'-new')
  assert.equal(readCredential(dir,'task-aliyun','aliyun'),fakeToken+'-new')
  assert.equal(readFileSync(prefix+'.json','utf8'),'separate browser session')
  const suffixes=['.credential.json.tmp','.aliyun-dci.json','.aliyun-dci.json.tmp']
  for(const suffix of suffixes)writeFileSync(prefix+suffix,'stale')
  clearCredential(dir,'task-aliyun')
  clearCredential(dir,'task-aliyun')
  for(const suffix of ['.credential.json',...suffixes])assert.equal(existsSync(prefix+suffix),false)
  assert.equal(readFileSync(prefix+'.json','utf8'),'separate browser session')
  assert.deepEqual(readCredential(dir,'task-v2ex','v2ex'),values.v2ex)
})

test('reject tampered hosts, session attributes, unsafe proxies, unsupported sites and invalid IDs', t=>{
  const dir=tmp(t),file=join(dir,'profiles','site.credential.json')
  const value=parseDci(sample).v2ex
  writeCredential(dir,'site','v2ex',value)
  const initial=readFileSync(file,'utf8')
  for(const id of ['../escape','/absolute','..','site.json','a'.repeat(129),'',null,{}]){
    assert.throws(()=>writeCredential(dir,id,'v2ex',value))
    assert.throws(()=>clearCredential(dir,id))
    assert.equal(readCredential(dir,id,'v2ex'),undefined)
  }
  for(const kind of ['iqiyi','115','custom','constructor','__proto__',null]){
    assert.throws(()=>writeCredential(dir,'site',kind,value))
    assert.equal(readCredential(dir,'site',kind),undefined)
  }
  for(const mutate of [
    v=>v.cookies[0].domain='.v2ex.com',
    v=>v.cookies[2].domain='example.invalid',
    v=>v.cookies[1].name='untrusted key',
    v=>v.cookies[0].secure=false,
    v=>v.cookies[0].httpOnly=false,
    v=>v.cookies[1].path='/other',
    v=>v.origins.push({origin:'https://other.invalid'}),
    v=>v.cookies.pop(),
    v=>v.proxy.host='127.0.0.1',
    v=>v.proxy.port=0,
    v=>v.proxy.username='forbidden',
    v=>v.badProxy=true,
    v=>v.extra='extra-field'
  ]){
    const changed=structuredClone(value)
    mutate(changed)
    assert.throws(()=>writeCredential(dir,'site','v2ex',changed),{message:'登录信息无效'})
    assert.equal(readFileSync(file,'utf8'),initial)
    writeFileSync(file,JSON.stringify({id:'site',kind:'v2ex',value:changed}))
    assert.equal(readCredential(dir,'site','v2ex'),undefined)
    writeFileSync(file,initial)
  }
  for(const raw of ['{secret','{}','null','x'.repeat(256*1024+1)]){
    writeFileSync(file,raw)
    assert.equal(readCredential(dir,'site','v2ex'),undefined)
  }
  const outside=join(dir,'unexpected.json')
  writeFileSync(outside,initial)
  rmSync(file)
  symlinkSync(outside,file)
  assert.equal(readCredential(dir,'site','v2ex'),undefined)
  clearCredential(dir,'site')
  assert.equal(readFileSync(outside,'utf8'),initial)
})
