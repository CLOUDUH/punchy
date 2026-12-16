import {test} from 'node:test'
import assert from 'node:assert/strict'
import {lanPolicy,parseRanges} from '../lan.mjs'

function request(remoteAddress,host,headers={}) {
  return {socket:{remoteAddress},method:'POST',headers:{host,origin:'http://'+host,...headers}}
}
test('automatic mode follows the current LAN IP and uses a private /24 for first access',()=>{
  const allowed=lanPolicy()
  for(const prefix of ['192.168.1','10.20.30','172.16.0','172.31.255']){
    const host=prefix+'.100:9123', req=request(prefix+'.4',host)
    assert.equal(allowed(req),true)
    assert.deepEqual(allowed.describe(req),{client:prefix+'.4',ranges:[prefix+'.0/24'],automatic:true})
    assert.equal(allowed(request('::ffff:'+prefix+'.54',prefix+'.124:9123')),true)
    for(const peer of [undefined,'8.8.8.8','::ffff:8.8.8.8','172.15.1.1','192.168.2.4','10.1.2.3','100.64.0.2','fe80::1','fd00::a','2001:db8::2',prefix+'.888']) {
      assert.equal(allowed(request(peer,host)),false)
      assert.equal(allowed(request(peer,host,{'x-forwarded-for':prefix+'.4'})),false)
    }
    for(const wrong of ['localhost','127.0.0.1','example.org',prefix+'.100.example.org',prefix+'.100@evil.test',prefix+'.100:99999','8.8.8.8']) {
      assert.equal(allowed(request(prefix+'.7',wrong)),false)
    }
    assert.equal(allowed(request(prefix+'.7',host,{via:'proxy'})),false)
    assert.equal(allowed(request(prefix+'.7',host,{origin:'http://'+prefix+'.100'})),false)
  }
})
test('explicit ranges compare source IP, including boundaries, regardless of NAS IP changes',()=>{
  const ranges=parseRanges('192.168.7.150/25，10.1.2.3\n172.17.45.7 - 172.17.45.12,10.1.2.3')
  assert.deepEqual(ranges,['192.168.7.128/25','10.1.2.3','172.17.45.7-172.17.45.12'])
  const policy=lanPolicy(ranges)
  for(const host of ['192.168.7.100:9123','10.1.10.82:9123']) {
    for(const ok of ['192.168.7.128','192.168.7.254','10.1.2.3','172.17.45.7','172.17.45.12','::ffff:10.1.2.3'])
      assert.ok(policy(request(ok,host)))
    for(const no of ['192.168.7.127','10.1.2.4','172.17.45.6','172.17.45.13','192.168.7.100','10.1.10.82','8.8.8.8'])
      assert.equal(policy(request(no,host)),false)
    assert.equal(policy(request('10.1.2.3',host,{'x-real-ip':'10.1.2.3'})),false)
  }
  assert.equal(policy(request('10.1.2.3','evil.test')),false)
  assert.equal(policy(request('10.1.2.3','127.0.0.1')),false)
  assert.equal(policy(request('127.0.0.1','127.0.0.1:8080')),true)
  assert.equal(policy(request('::1','[::1]:8080')),true)
})
test('invalid or partially public rules cannot expand access',()=>{
  for(const raw of [null,undefined,[],',,,','0.0.0.0/0','127.0.0.1','::1','8.8.8.8','172.32.0.1','192.168.1.999','localhost','100.64.0.1','10.0.0.0/7','172.16.0.1/11','192.168.1.0/15','10.0.0.1/33','10.0.0.2-10.0.0.1','10.1.2.3-192.168.1.2','10.2.3.4,1.1.1.1','10.0.0.1,'.repeat(33)]) {
    assert.throws(()=>parseRanges(raw),{code:400})
  }
  assert.deepEqual(parseRanges('  '),[])
  assert.deepEqual(parseRanges('10.0.0.0/8,172.16.0.0/12,192.168.0.0/16,10.1.2.3/32'),['10.0.0.0/8','172.16.0.0/12','192.168.0.0/16','10.1.2.3/32'])
})
