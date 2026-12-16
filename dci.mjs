// Optional compatibility with a locally mounted, read-only DailyCheckIn configuration.
// Only the supported fields are used. Never hand the original document to the UI.
import {readFileSync,statSync,mkdirSync,writeFileSync,renameSync,existsSync} from 'node:fs'
import {isIPv4} from 'node:net'
import {join} from 'node:path'
import {createHash} from 'node:crypto'

const keys={v2ex:'V2EX',fnos:'FNNASCLUB',aliyun:'ALIYUN',iqiyi:'IQIYI'}
// A Cookie header has no original domain metadata. Never hand it to wildcard subdomains.
const domains={v2ex:['www.v2ex.com','edge.v2ex.com','v2ex.com'],fnos:['club.fnnas.com'],iqiyi:['www.iqiyi.com']}
export function readDci(file='/run/dci/config.json') {
  const out=Object.create(null)
  try {
    const st=statSync(file)
    if(!st.isFile()||st.size>1024*1024)return out
    const d=JSON.parse(readFileSync(file,'utf8').replace(/^\uFEFF/,''))
    for(const [kind,key] of Object.entries(keys)){
      if(!Array.isArray(d?.[key]))continue
      for(const row of d[key]) {
        const raw=kind==='aliyun'?row?.refresh_token:row?.cookie
        if(typeof raw!=='string' || !raw.trim() || raw.length>32768 || /[\r\n\0]|多账号|示例|请填写|请参考/.test(raw))continue
        if(kind==='aliyun'){
          if(!/^[\x21-\x7e]{16,4096}$/.test(raw.trim())||/^x+$/i.test(raw.trim()))continue
          out[kind]=raw.trim()
        }else{
          const cookies=new Map()
          for(const pair of raw.split(';')) {
            const at=pair.indexOf('=')
            if(at<1)continue
            const name=pair.slice(0,at).trim(),value=pair.slice(at+1).trim()
            if(!/^[\w!#$%&'*+.^`|~-]+$/.test(name)||!value||/^x+$/i.test(value)||
                /^(path|domain|max-age|expires|samesite|secure|httponly)$/i.test(name))continue
            cookies.set(name,{name,value,path:'/',secure:true,httpOnly:true,sameSite:'Lax'})
          }
          if(!cookies.size)continue
          const state={cookies:domains[kind].flatMap(domain=>[...cookies.values()].map(c=>({...c,domain}))),origins:[]}
          if(kind==='v2ex' && row.proxy && String(row.proxy).trim()){
            // Only a local, operator-mounted HTTP proxy. Never persist or expose it.
            const proxy=URL.parse(String(row.proxy))
            if(proxy && proxy.protocol==='http:' && isIPv4(proxy.hostname) &&
              /^(?:10\.|192\.168\.|172\.(?:1[6-9]|2[0-9]|3[01])\.)/.test(proxy.hostname) &&
              !proxy.username&&!proxy.password&&!proxy.search&&!proxy.hash&&proxy.pathname==='/'){
              state.proxy={host:proxy.hostname,port:Number(proxy.port||80)}
            }else state.badProxy=true
          }
          out[kind]=state
        }
        break
      }
    }
  }catch { /* Absent, unreadable or malformed mounts never disclose private values. */ }
  return out
}

// Legacy Aliyun flow based on Sitoi/DailyCheckIn 25.12.9 (see THIRD_PARTY_NOTICES).
// No configurable destination, browser session access or redirects.
async function aliRequest(action,value) {
  const auth=action==='refresh'
  const url=auth?'https://auth.aliyundrive.com/v2/account/token':'https://member.aliyundrive.com/v1/activity/sign_in_list'
  const headers={'Content-Type':'application/json'}
  if(!auth)headers.Authorization=value
  const res=await fetch(url,{method:'POST',headers,redirect:'error',signal:AbortSignal.timeout(12000),
    body:JSON.stringify(auth?{grant_type:'refresh_token',refresh_token:value}:{})})
  if(!res.ok){await res.body?.cancel();return {denied:res.status===401||res.status===403}}
  const chunks=[]
  let n=0
  for await(const chunk of res.body){
    n+=chunk.length
    if(n>1024*1024)throw Error('unexpected response')
    chunks.push(chunk)
  }
  return JSON.parse(Buffer.concat(chunks).toString())
}
const login={status:'login',message:'旧版阿里云盘授权不可用。请核对授权，避免反复登录。'}
const uncertain={status:'unknown',message:'无法核实阿里云盘当日签到。请在 App 核对，今天不再自动重试。'}
const failed={status:'failed',message:'旧版阿里云盘登录服务不可用，未提交签到。'}
export async function runAliDci(dir,seed,{id,day,today,dry},request=aliRequest) {
  if(!seed || typeof id!=='string'|| !/^[a-zA-Z0-9_-]+$/.test(id))return login
  if(dry)return {status:'configured',message:'已找到 DCI 阿里云盘配置。未刷新授权或提交签到，无法确认线上有效性。'}
  let sent=false
  try{
    const fingerprint=createHash('sha256').update(seed).digest('hex')
    const folder=join(dir,'profiles')
    mkdirSync(folder,{recursive:true,mode:0o700})
    const file=join(folder,id+'.aliyun-dci.json')
    let token=seed
    if(existsSync(file)){
      const state=JSON.parse(readFileSync(file,'utf8'))
      if(state.fingerprint===fingerprint) token=state.token
    }
    if(today()!==day)return failed
    const auth=await request('refresh',token)
    if(!auth || typeof auth.access_token!=='string'|| !auth.access_token){
      return auth?.denied || auth?.code ? login : failed
    }
    if(typeof auth.refresh_token==='string' && auth.refresh_token && auth.refresh_token!==token){
      writeFileSync(file+'.tmp',JSON.stringify({fingerprint,token:auth.refresh_token}),{mode:0o600,flush:true})
      renameSync(file+'.tmp',file)
    }
    if(today()!==day)return failed
    sent=true
    const reply=await request('sign',auth.access_token)
    if(reply?.denied)return login
    const result=reply?.result
    if(today()!==day || reply?.success!==true || !Array.isArray(result?.signInLogs))return uncertain
    const index=Number(day.slice(-2))
    const log=result.signInLogs.find(row=>row?.signInDate===day || row?.date===day) ??
      result.signInLogs.find(row=>Number(row?.day)===index)
    if(!log || (log.signInDate && log.signInDate!==day) || (log.date && log.date!==day) ||
       !['normal','signed','success'].includes(log.status))return uncertain
    return {status:'success',message:'阿里云盘旧接口已确认当日签到。请在 App 查看奖励。'}
  }catch{return sent?uncertain:failed}
}
