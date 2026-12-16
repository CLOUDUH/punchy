import {test} from 'node:test'
import assert from 'node:assert/strict'
import {lanPolicy} from '../lan.mjs'

function request(remoteAddress, host, headers={}) {
  return {socket:{remoteAddress},method:'POST',headers:{host,origin:'http://'+host,...headers}}
}
test('only direct peers from the configured private IPv4 /24 can use the LAN host',()=>{
  for(const prefix of ['192.168.1','10.20.30','172.16.0','172.31.255']){
    const ip=prefix+'.100',host=ip+':9185',allowed=lanPolicy(ip)
    assert.equal(allowed(request(prefix+'.4',host)),true)
    assert.equal(allowed(request('::ffff:'+prefix+'.54',host)),true)
    for(const peer of [undefined,'8.8.8.8','::ffff:8.8.8.8','172.15.1.1','192.168.2.4','10.1.2.3','100.64.0.2','fe80::1','fd00::a','2001:db8::2',prefix+'.888']) {
      assert.equal(allowed(request(peer,host)),false)
      assert.equal(allowed(request(peer,host,{'x-forwarded-for':prefix+'.4'})),false)
    }
    for(const wrong of ['localhost','127.0.0.1','example.org',ip+'.example.org',ip+'@evil.test',ip+':99999',prefix+'.2']) {
      assert.equal(allowed(request(prefix+'.7',wrong)),false)
    }
    assert.equal(allowed(request(prefix+'.7',host,{via:'proxy'})),false)
    assert.equal(allowed(request(prefix+'.7',host,{origin:'http://'+ip})),false)
  }
})
test('missing LAN IP fails closed, public and wildcard bindings are invalid',()=>{
  for(const ip of ['0.0.0.0','::','8.8.8.8','172.32.0.1','192.168.1.999','localhost','100.64.0.1']) assert.throws(()=>lanPolicy(ip))
  const local=lanPolicy()
  assert.equal(local(request('192.168.1.5','192.168.1.10')),false)
  assert.equal(local(request('192.168.1.5','localhost')),false)
  assert.equal(local(request('::1','[::1]:8080')),true)
  assert.equal(local(request('127.0.0.1','localhost:9185')),true)
  assert.equal(local(request('::ffff:127.0.0.1','127.0.0.1')),true)
})
