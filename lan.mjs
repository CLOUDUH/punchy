import {isIPv4} from 'node:net'
import {ensure} from './model.mjs'

// Private IPv4 only. Never accept an address supplied by a forwarding header.
function privateBlock(ip) {
  if(!isIPv4(ip)) return null
  if(ip.startsWith('10.')) return '10'
  if(ip.startsWith('192.168.')) return '192.168'
  if(/^172\.(?:1[6-9]|2[0-9]|3[01])\./.test(ip)) return '172'
  return null
}
const loopback=ip=>ip==='::1' || (isIPv4(ip) && ip.startsWith('127.'))
const integer=ip=>ip.split('.').reduce((v,n)=>v*256+Number(n),0)
const dotted=n=>[24,16,8,0].map(k=>(n>>>k)&255).join('.')
function rule(text) {
  const m=/^([\d.]+)(?:\s*\/\s*(\d{1,2})|\s*-\s*([\d.]+))?$/.exec(text)
  ensure(m && privateBlock(m[1]),'请输入内网 IPv4、CIDR 或起止地址')
  const [,first,bits,last]=m
  let lo=integer(first),hi=lo,name=first
  if(last) {
    ensure(privateBlock(first)===privateBlock(last) && lo<=integer(last),'起止地址需在同一私有地址段内，并从小到大排列')
    hi=integer(last);name=first+'-'+last
  } else if(bits!==undefined) {
    const size=2**(32-Number(bits))
    ensure(Number(bits)<=32 && size<=2**24,'请检查 CIDR 前缀长度')
    lo=Math.floor(lo/size)*size
    hi=lo+size-1
    ensure(privateBlock(dotted(lo))===privateBlock(first) && privateBlock(dotted(hi))===privateBlock(first),'网段不可包含公网地址')
    name=dotted(lo)+'/'+Number(bits)
  }
  return {lo,hi,name}
}
export function parseRanges(raw) {
  ensure(typeof raw==='string' && raw.length<=4096,'请检查网段内容或长度')
  if(!raw.trim()) return []
  const items=raw.split(/[,，;；\r\n]+/).map(s=>s.trim()).filter(Boolean)
  ensure(items.length>0 && items.length<=32,'请填写 1 至 32 条访问规则')
  return [...new Set(items.map(item=>rule(item).name))]
}

function client(req) { return req.socket.remoteAddress?.replace(/^::ffff:/i,'') }
function target(req) {
  const m=/^(localhost|\[::1\]|[0-9.]+)(?::([1-9]\d{0,4}))?$/.exec(req.headers.host)
  return m && !(Number(m[2])>65535) ? m[1] : ''
}

export function lanPolicy(ranges=[]) {
  const rules=ranges.map(rule)
  function allowed(req) {
    const peer=client(req),host=target(req),h=req.headers
    if(Object.keys(h).some(k=>/^(?:forwarded$|x-forwarded|x-real-ip$|via$|cf-connecting-ip$|true-client-ip$)/.test(k))) return false
    if(loopback(peer)) {
      if(!['localhost','127.0.0.1','[::1]'].includes(host)) return false
    } else {
      if(!privateBlock(peer) || !privateBlock(host)) return false
      const n=integer(peer)
      if(rules.length) {
        if(!rules.some(r=>n>=r.lo && n<=r.hi)) return false
      } else if(Math.floor(n/256)!==Math.floor(integer(host)/256)) return false
    }
    if(h['sec-fetch-site'] && !['same-origin','none'].includes(h['sec-fetch-site'])) return false
    if(req.method!=='GET' || h.origin!==undefined) {
      if(h.origin!=='http://'+h.host) return false
    }
    return true
  }
  allowed.describe=req=>{
    const host=target(req)
    const auto=privateBlock(host)?[host.slice(0,host.lastIndexOf('.'))+'.0/24']:[]
    return {client:client(req),automatic:!rules.length,ranges:rules.length?ranges:auto}
  }
  return allowed
}
