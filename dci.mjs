// Decode supported fields only. Never forward a configuration or a credential to the UI.
import {readFileSync,statSync,lstatSync,mkdirSync,writeFileSync,renameSync,rmSync,existsSync} from 'node:fs'
import {isIPv4} from 'node:net'
import {join} from 'node:path'
import {createHash} from 'node:crypto'
import {isDeepStrictEqual} from 'node:util'

const keys={v2ex:'V2EX',fnos:'FNNASCLUB',aliyun:'ALIYUN',iqiyi:'IQIYI'}
// A Cookie header has no original domain metadata. Never hand it to wildcard subdomains.
const domains={v2ex:['www.v2ex.com','edge.v2ex.com','v2ex.com'],fnos:['club.fnnas.com'],iqiyi:['www.iqiyi.com']}
const maxHeader=32768,maxCookies=128,maxFile=256*1024
const allowedKind=kind=>['v2ex','fnos','aliyun'].includes(kind)
const validId=id=>typeof id==='string' && /^[a-zA-Z0-9_-]{1,128}$/.test(id)
const placeholder=/^(?:x+|your[_ -]?(?:cookie|refresh[_ -]?token)|placeholder|example)$/i

function privateProxy(raw){
  if(typeof raw!=='string'||raw.length>256)return
  const match=/^http:\/\/([\d.]+)(?::(\d{1,5}))?\/?$/i.exec(raw.trim())
  if(!match)return
  const host=match[1],port=Number(match[2]||80)
  if(isIPv4(host) && /^(?:10\.|192\.168\.|172\.(?:1[6-9]|2[0-9]|3[01])\.)/.test(host) &&
     port>=1 && port<=65535)return {host,port}
}

function parseRow(kind,row){
  const raw=kind==='aliyun'?row?.refresh_token:row?.cookie
  if(typeof raw!=='string' || raw.length>maxHeader || /[\x00-\x1f\x7f]|多账号|示例|请填写|请参考/.test(raw))return
  if(kind==='aliyun'){
    const token=raw.trim()
    if(/^[\x21-\x7e]{16,4096}$/.test(token) && !placeholder.test(token))return token
    return
  }
  const cookies=new Map()
  for(const pair of raw.split(';')){
    const at=pair.indexOf('=')
    if(at<1)continue
    const name=pair.slice(0,at).trim(),value=pair.slice(at+1).trim()
    if(!/^[\w!#$%&'*+.^`|~-]{1,256}$/.test(name) || !/^[\x21-\x7e]+$/.test(value) ||
       placeholder.test(value) || /^(path|domain|max-age|expires|samesite|secure|httponly)$/i.test(name))continue
    if(name.length+value.length>4096)return
    cookies.set(name,{name,value,path:'/',secure:true,httpOnly:true,sameSite:'Lax'})
    if(cookies.size>maxCookies)return
  }
  if(!cookies.size)return
  const state={cookies:domains[kind].flatMap(domain=>[...cookies.values()].map(c=>({...c,domain}))),origins:[]}
  if(kind==='v2ex' && row.proxy!=null && row.proxy!==false && row.proxy!==''){
    const proxy=privateProxy(row.proxy)
    if(proxy)state.proxy=proxy
    else state.badProxy=true // Never silently send the session over a direct connection.
  }
  return state
}

// Shared by the local legacy mount and a filtered dashboard import.
export function parseDci(document){
  const out=Object.create(null)
  for(const [kind,key] of Object.entries(keys)){
    if(!Array.isArray(document?.[key]))continue
    for(const row of document[key].slice(0,128)){
      const value=parseRow(kind,row)
      if(value){out[kind]=value;break}
    }
  }
  return out
}
export function readDci(file='/run/dci/config.json'){
  try{
    const st=statSync(file)
    if(st.isFile() && st.size<=1024*1024)return parseDci(JSON.parse(readFileSync(file,'utf8').replace(/^\uFEFF/,'')))
  }catch { /* Unreadable and malformed files must not leak private values. */ }
  return Object.create(null)
}

// Reconstruct a normalized state from the primary host, then compare every field.
// This detects tampered domains, paths, extra origins, duplicate cookies and unsafe proxies.
function validCredential(kind,value){
  if(!allowedKind(kind))return false
  if(kind==='aliyun')return typeof value==='string' && value===parseRow(kind,{refresh_token:value})
  const cookies=value?.cookies,hosts=domains[kind]
  if(!Array.isArray(cookies) || !cookies.length || cookies.length%hosts.length || cookies.length>maxCookies*hosts.length)return false
  const pairs=[]
  for(const c of cookies.slice(0,cookies.length/hosts.length)){
    if(typeof c?.name!=='string' || typeof c.value!=='string' || c.name.length+c.value.length>4096)return false
    pairs.push(c.name+'='+c.value)
  }
  const row={cookie:pairs.join(';')}
  if(value.badProxy===true)row.proxy='unsupported'
  else if(typeof value.proxy?.host==='string' && Number.isInteger(value.proxy.port)){
    row.proxy='http://'+value.proxy.host+':'+value.proxy.port
  }
  return isDeepStrictEqual(value,parseRow(kind,row))
}

function writePrivate(file,record){
  const payload=JSON.stringify(record)
  if(Buffer.byteLength(payload)>maxFile)throw Error('记录过长')
  const tmp=file+'.tmp'
  // Discard interrupted output before exclusive creation, including any stale symlink.
  rmSync(tmp,{force:true})
  try{
    writeFileSync(tmp,payload,{mode:0o600,flush:true,flag:'wx'})
    renameSync(tmp,file)
  }catch(err){
    rmSync(tmp,{force:true})
    throw err
  }
}
export function writeCredential(dir,id,kind,value){
  if(!validId(id)||!validCredential(kind,value))throw Error('登录信息无效')
  const folder=join(dir,'profiles')
  mkdirSync(folder,{recursive:true,mode:0o700})
  if(!lstatSync(folder).isDirectory())throw Error('登录目录无效')
  writePrivate(join(folder,id+'.credential.json'),{id,kind,value})
}
export function readCredential(dir,id,kind){
  if(!validId(id)||!allowedKind(kind))return
  try{
    const folder=join(dir,'profiles'),file=join(folder,id+'.credential.json')
    if(!lstatSync(folder).isDirectory())return
    const st=lstatSync(file)
    if(!st.isFile() || st.size>maxFile)return
    const record=JSON.parse(readFileSync(file,'utf8'))
    if(record?.id===id && record.kind===kind && Object.keys(record).length===3 &&
       validCredential(kind,record.value))return record.value
  }catch { /* Never expose a parser error containing an imported secret. */ }
}
export function clearCredential(dir,id){
  if(!validId(id))throw Error('无效的任务编号')
  const folder=join(dir,'profiles')
  if(!existsSync(folder))return
  if(!lstatSync(folder).isDirectory())throw Error('登录目录无效')
  for(const suffix of ['.credential.json','.aliyun-dci.json']){
    const file=join(folder,id+suffix)
    rmSync(file,{force:true})
    rmSync(file+'.tmp',{force:true})
  }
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
  if(!seed || !validId(id))return login
  if(dry)return {status:'configured',message:'阿里云盘授权已保存。未刷新授权或提交签到，无法确认线上有效性。'}
  let sent=false
  try{
    const fingerprint=createHash('sha256').update(seed).digest('hex')
    const folder=join(dir,'profiles')
    mkdirSync(folder,{recursive:true,mode:0o700})
    if(!lstatSync(folder).isDirectory())return failed
    const file=join(folder,id+'.aliyun-dci.json')
    let token=seed
    if(existsSync(file)){
      const st=lstatSync(file)
      if(!st.isFile() || st.size>maxFile)return failed
      const state=JSON.parse(readFileSync(file,'utf8'))
      if(state.fingerprint===fingerprint) token=state.token
    }
    if(today()!==day)return failed
    const auth=await request('refresh',token)
    if(!auth || typeof auth.access_token!=='string'|| !auth.access_token){
      return auth?.denied || auth?.code ? login : failed
    }
    if(typeof auth.refresh_token==='string' && auth.refresh_token && auth.refresh_token!==token){
      writePrivate(file,{fingerprint,token:auth.refresh_token})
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
