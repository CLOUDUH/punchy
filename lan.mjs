import {isIPv4} from 'node:net'

// Only a direct TCP peer is authoritative. No DNS or client-supplied IP headers.
function privateIP(ip) {
  return isIPv4(ip) && /^(?:10\.|192\.168\.|172\.(?:1[6-9]|2[0-9]|3[01])\.)/.test(ip)
}
function loopback(ip) {
  return ip==='::1' || (isIPv4(ip) && ip.startsWith('127.'))
}

export function lanPolicy(address='') {
  if(address && address!=='127.0.0.1' && !privateIP(address)) {
    throw new Error('PUNCHY_LAN_IP 必须是主机的内网 IPv4 地址')
  }
  const prefix=privateIP(address) ? address.slice(0,address.lastIndexOf('.')+1) : null
  return function allowed(req) {
    const peer=req.socket.remoteAddress?.replace(/^::ffff:/i,'')
    const h=req.headers
    if(Object.keys(h).some(k=>/^(?:forwarded$|x-forwarded|x-real-ip$|via$|cf-connecting-ip$|true-client-ip$)/.test(k))) return false
    const match=/^(localhost|\[::1\]|[0-9.]+)(?::([1-9]\d{0,4}))?$/.exec(h.host)
    if(!match || Number(match[2])>65535) return false
    const host=match[1]
    if(loopback(peer)){
      if(!['localhost','127.0.0.1','[::1]'].includes(host) && host!==address) return false
    }else if(!prefix || !privateIP(peer) || !peer.startsWith(prefix) || host!==address) return false
    if(h['sec-fetch-site'] && !['same-origin','none'].includes(h['sec-fetch-site'])) return false
    if(req.method!=='GET' || h.origin!==undefined) {
      if(h.origin!=='http://'+h.host) return false
    }
    return true
  }
}
