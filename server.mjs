import {createServer} from 'node:http'
import {readFileSync,writeFileSync,rmSync,mkdirSync,existsSync,renameSync} from 'node:fs'
import {randomBytes,createHash} from 'node:crypto'
import {lanPolicy,parseRanges} from './lan.mjs'
import {normalizeBark,sendBark} from './bark.mjs'
import {report,trackExecution,collectReports,formatReport} from './digest.mjs'
import {join,resolve} from 'node:path'
import {fileURLToPath} from 'node:url'
import {sites,dciSites,rewardSites,noBrowser} from './sites.mjs'
import {runEpic,currentEpicResult} from './epic.mjs'
import {readDci,parseDci,readCredential,writeCredential,clearCredential,runAliDci} from './dci.mjs'
import {Engine,postJSON} from './engine.mjs'
import {Problem,ensure,clean,webUrl,preset,validate,plan,local,effectiveZone,defaultJitter} from './model.mjs'

const token=()=>randomBytes(24).toString('hex')
const staticTypes={'/':'text/html','/app.js':'text/javascript','/style.css':'text/css','/icon.svg':'image/svg+xml','/hills.svg':'image/svg+xml'}

export function createApp(dir,engine=new Engine(dir),deliverBark=sendBark,{dciPath,aliRequest,fetchFeed,deliverHook=postJSON}={}) {
  // Do not re-read an entire mounted configuration on every dashboard poll.
  const dci=readDci(dciPath)
  mkdirSync(dir,{recursive:true,mode:0o700})
  const file=join(dir,'db.json')
  const fresh=!existsSync(file)
  const data=fresh ? {
    settings:{zone:'Asia/Shanghai',notify:'off',hook:''},notice:null,
    tasks:local('Asia/Shanghai').day<='2027-02-19'?[preset()]:[],history:[]
  } : JSON.parse(readFileSync(file,'utf8'))
  data.ranges ??= []
  data.reports ??= {pending:[],processed:[]}
  data.dciBindings ??= {}
  const linked=t=>t.source==='dci'||t.source==='stored'
  const credential=t=>t.source==='stored'?readCredential(dir,t.id,t.kind):
    t.source==='dci'?dci[t.kind]:undefined
  const fingerprint=value=>value && createHash('sha256').update(JSON.stringify(value)).digest('hex')
  function pauseChanged(t,value){
    if(!t.enabled || (!linked(t) && t.kind!=='aliyun'))return false
    if(value && data.dciBindings[t.id]===fingerprint(value))return false
    t.enabled=false
    t.dciChanged=true
    delete data.dciBindings[t.id]
    return true
  }
  function bindSession(t){
    if(linked(t) && t.enabled) data.dciBindings[t.id]=fingerprint(credential(t))
    else delete data.dciBindings[t.id]
    delete t.dciChanged
  }
  function publicTask(t){
    const {source,seenOffers,...task}=t
    if(rewardSites[t.kind]?.mode==='inspect')task.profileSaved=existsSync(join(dir,'profiles',t.id+'.json'))
    if(task.offers){
      const {active,last}=currentEpicResult(t,t.last)
      task.offers=active
      task.last=last
    }
    return {...task,hasCredential:!!credential(t),plan:plan(task,data.settings)}
  }
  function confirmRefresh(t,body){
    ensure(t.kind!=='iqiyi','爱奇艺原会员签到已下线，仅可检查入口')
    if(t.kind==='aliyun'){
      ensure(credential(t),'请先导入配置或在任务中填写阿里云盘刷新令牌')
      ensure(body.dciConsent===true,'请先暂停原阿里云盘任务，确认刷新授权可能影响原登录')
    }
    if(linked(t))ensure(credential(t),'登录信息不可用，请先重新登录或导入配置')
  }
  function useExisting(item){
    if(item.kind!=='iqiyi' && dci[item.kind] && !data.tasks.some(t=>t.kind===item.kind)){
      item.source='dci'
    }
    return item
  }
  function templateTask(kind){
    return validate({...preset(),kind,name:sites[kind].name,end:'',times:['08:30']},null,sites)
  }
  function importSessions(body){
    ensure(!busy,'任务正在使用中，请稍后再导入',409)
    const parsed=parseDci(body)
    const kinds=['v2ex','fnos','aliyun'].filter(k=>parsed[k])
    ensure(kinds.length,'未识别到可用的 V2EX、飞牛社区或阿里云盘记录')
    ensure(!parsed.v2ex?.badProxy,'V2EX 代理格式不支持，请核对原配置。仅支持无认证的内网 HTTP 代理，未导入或改为直连。')
    const skipped=[],changes=[]
    for(const kind of kinds){
      const existing=data.tasks.filter(t=>t.kind===kind)
      const old=existing[0]
      // An obsolete Aliyun browser profile may exist even after a guest check.
      // Keep that file for rollback, but do not let it block the token template.
      const activeProfile=old && kind!=='aliyun' && old.source==='browser' &&
        existsSync(join(dir,'profiles',old.id+'.json'))
      if(old && (existing.length>1 || old.enabled || credential(old) || activeProfile)){
        skipped.push(kind)
        continue
      }
      const task=old?{...old}:templateTask(kind)
      task.source='stored'
      delete task.dciChanged
      changes.push({task,old})
    }
    ensure(data.tasks.length+changes.filter(c=>!c.old).length<=100,'剩余任务名额不足')
    const previous=data.tasks
    const written=[]
    try {
      const updated=[...previous]
      for(const {task,old} of changes){
        writeCredential(dir,task.id,task.kind,parsed[task.kind])
        written.push(task)
        if(old)updated[previous.indexOf(old)]=task
        else updated.push(task)
      }
      data.tasks=updated
      save()
    } catch(e) {
      data.tasks=previous
      for(const task of written){
        rmSync(join(dir,'profiles',task.id+'.credential.json'),{force:true})
      }
      throw e
    }
    return {imported:written.map(t=>t.kind),skipped}
  }
  let allowed=lanPolicy(data.ranges)
  data.bark ??= {url:'',events:[],notice:null}
  const save=()=>{
    const tmp=file+'.tmp'
    writeFileSync(tmp,JSON.stringify(data),{mode:0o600,flush:true})
    renameSync(tmp,file)
  }
  function record(t,entry) {
    data.history.unshift({id:t.id,name:t.name,...entry})
    data.history.length=Math.min(data.history.length,500)
  }
  for(const t of data.tasks) {
    t.jitter ??= defaultJitter
    // Never start an unattended run on a substituted or missing account.
    if(t.kind==='iqiyi'){
      t.enabled=false
      t.source='browser'
      delete data.dciBindings[t.id]
    }
    pauseChanged(t,credential(t))
    if(t.last?.status==='running') {
      Object.assign(t.last,{status:'unknown',message:'上次执行中断，请在目标网站核对后再运行'})
      record(t,t.last)
      trackExecution(data,t,t.last)
    }
  }
  // One-way upgrade from the old administrator database.
  delete data.auth
  save()
  let busy=null,stopping=false,live=null
  const persistNotice=(ok)=>{
    data.notice={ok,at:Date.now()}
    save()
  }
  async function notify(title,body,status) {
    const {hook}=data.settings
    ensure(hook && await deliverHook(hook,{title,body,status}),'通知服务未返回成功状态')
  }
  async function pushBark(title,body,url) {
    const channel=data.bark
    let ok=false
    try { ok=!!(channel.url && await deliverBark(channel.url,{title,body,...(url?{url}:{})})) }
    catch { /* Never log a URL containing a device key. */ }
    if(data.bark===channel) {
      channel.notice={ok,at:Date.now()}
      save()
    }
    return ok
  }
  async function flushReports() {
    if(!data.reports.pending.length)return
    const count=data.reports.pending.length
    const batches=collectReports(data)
    if(data.reports.pending.length===count)return
    save()
    for(const batch of batches){
      const jobs=[]
      const {notify:mode,hook}=data.settings
      if(hook && mode!=='off'){
        const payload=formatReport(batch,mode==='all'?['success','failed','login','action']:['failed','login'])
        if(payload){
          const persist=ok=>{if(data.settings.hook===hook)persistNotice(ok)}
          jobs.push(notify(payload.title,payload.body,payload.status).then(()=>persist(true),()=>persist(false)))
        }
      }
      if(data.bark.url){
        const payload=formatReport(batch,data.bark.events)
        if(payload)jobs.push(pushBark(payload.title,payload.body,payload.url))
      }
      await Promise.all(jobs)
    }
  }
  async function execute(t,trigger) {
    ensure(!busy && !stopping,'浏览器正在使用，请稍后再试',409)
    const creds=credential(t)
    if(pauseChanged(t,creds)){
      save()
      if(trigger==='auto')return
      throw new Problem('登录信息已变化，已自动暂停，请核对后再试')
    }
    const p=plan(t,data.settings)
    const dry=trigger==='dry',check=trigger==='check'
    if(!dry && !check) {
      ensure(!p.done,'今天已完成，无需重复执行',409)
      ensure((!t.end||p.day<=t.end) && (!t.start||p.day>=t.start),'不在任务日期范围内')
      if(noBrowser(t))ensure(!(t.last?.day===p.day && ['handled','action','idle'].includes(t.last.status)),'今天已检查，请查看任务卡片',409)
    }
    busy={id:t.id,mode:trigger}
    const entry={trigger,at:Date.now(),...local(p.zone),zone:p.zone,status:'running'}
    try {
      if(!dry && !check){ t.last=entry;trackExecution(data,t,entry);save() }
      let result
      try {
        if(t.kind==='epic')result=await runEpic(t,{dry,fetchFeed})
        else if(rewardSites[t.kind]?.mode==='reminder')result=dry
          ?{status:'ready',message:'本地提醒已就绪，未访问网站'}
          :{status:'action',message:rewardSites[t.kind].reminder}
        else if(t.kind==='aliyun' && !creds)result={status:'login',message:'未保存阿里云盘刷新令牌，请在编辑任务中填写或导入原配置。'}
        else if(linked(t) && !creds)result={status:'login',message:'登录信息不可用，请重新登录或导入原配置。'}
        else if(t.kind==='v2ex' && creds?.badProxy)result={status:'failed',message:'原代理设置不兼容，仅支持无认证的内网 HTTP 代理。未改为直连。'}
        else if(t.kind==='aliyun'){
          result=await runAliDci(dir,creds,{id:t.id,day:p.day,dry,today:()=>local(p.zone).day},aliRequest)
        }else result=await engine.run({...t,zone:p.zone},{day:p.day,dry,dciState:creds})
      }
      catch {result={status:dry||check?'failed':'unknown',message:'浏览器异常退出，请核对网站状态'}}
      if(t.kind==='epic' && result.offers && !dry){
        const seen=new Set(t.seenOffers)
        t.offers=result.offers
        const fresh=t.offers.filter(o=>!seen.has(o.id))
        if(fresh.length)entry.newOffers=fresh.map(o=>o.id)
        // If the daily report already went out, keep new games eligible for
        // tomorrow's report while still free.
        if(p.today && !data.reports.processed.includes(p.day)){
          t.seenOffers=[...seen,...fresh.map(o=>o.id)].slice(-200)
        }
      }
      Object.assign(entry,{status:result.status,message:result.message})
      if(check){
        // Only a verified daily state can start the schedule. A login check
        // before today's slot must not consume it or send an early digest.
        if(['already','action'].includes(entry.status) && (!t.end || p.day<=t.end))t.enabled=true
        if(t.last?.day===p.day || (plan(t,data.settings).today && entry.time>=p.actualTimes[0])){
          t.last=entry
          trackExecution(data,t,entry)
        }
      }
      record(t,entry)
      save()
      if(!dry) await flushReports()
      return entry
    } finally {busy=null}
  }
  async function release(replace=false) {
    if(!live) return
    const session=live
    live=null
    try {
      await session.chain
      const t=session.replaceTask
      await engine.close({discard:(!!t||session.inspect)&&!replace})
      if(t && replace){
        t.source='browser'
        bindSession(t)
        save()
        clearCredential(dir,t.id)
      }
    }
    finally {busy=null}
  }
  async function tick() {
    if(stopping) return
    const now=Date.now()
    if(live && (now-live.last>5*60000 || now-live.start>20*60000)) await release()
    if(busy) return
    const t=data.tasks.find(x=>plan(x,data.settings).due)
    if(t) await execute(t,'auto')
    else await flushReports()
  }
  const timer=setInterval(()=>tick().catch(()=>console.error('调度异常，请检查数据卷和浏览器')),10000)
  timer.unref()
  async function handle(req,res) {
    res.setHeader('Cache-Control','no-store')
    res.setHeader('X-Content-Type-Options','nosniff')
    res.setHeader('Content-Security-Policy',"default-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'; object-src 'none'; img-src 'self' blob:")
    res.setHeader('Referrer-Policy','same-origin')
    res.setHeader('Cross-Origin-Resource-Policy','same-origin')
    const send=(obj,status=200,type='application/json')=>{
      res.writeHead(status,{'Content-Type':type})
      res.end(type==='application/json'?JSON.stringify(obj):obj)
    }
    try {
      ensure(allowed(req),'仅允许授权的内网设备通过局域网 IPv4 直接访问，请检查来源地址、网段及代理。',403)
      const path=req.url
      if(req.method==='GET' && path==='/health') return send({ok:true})
      if(req.method==='GET' && Object.hasOwn(staticTypes,path)) {
        return send(readFileSync(new URL('./public'+(path==='/'?'/index.html':path),import.meta.url)),200,staticTypes[path]+'; charset=utf-8')
      }
      ensure(req.headers['x-punchy']==='1' && req.method==='POST' && req.headers['content-type']==='application/json','无效请求',403)
      const limit=path==='/api/import'?256*1024:65536
      let size=0,buf=[]
      for await(const b of req){size+=b.length;ensure(size<=limit,'请求太大',413);buf.push(b)}
      let body
      try {body=JSON.parse(Buffer.concat(buf).toString())} catch {}
      ensure(body && typeof body==='object','无效请求')
      ensure(allowed(req),'访问范围已更改',403)
      // The cookie only isolates an open interactive website window between devices.
      const sid=req.headers.cookie?.match(/(?:^|;\s*)punchy_view=([0-9a-f]{48})(?:;|$)/)?.[1]
      const own=!!live && live.sid===sid && live.peer===req.socket.remoteAddress
      if(path==='/api/state'){
        const {hook,...settings}=data.settings
        const {url,events,notice}=data.bark
        const {rows,...digest}=report(data)
        return send({sites,digest,access:allowed.describe(req),bark:{hasUrl:!!url,events,notice},settings:{...settings,hasHook:!!hook},notice:data.notice,
          tasks:data.tasks.map(publicTask),history:data.history,
          now:local(settings.zone),busy,own,template:preset()})
      }
      if(path==='/api/access'){
        const ranges=parseRanges(body.ranges)
        const next=lanPolicy(ranges)
        ensure(next(req),'新规则会阻止当前设备访问，请保留当前来源 IP 或所在网段')
        const previous=data.ranges
        data.ranges=ranges
        try {save()} catch(err){data.ranges=previous;throw err}
        allowed=next
        return send({ok:true,access:allowed.describe(req)})
      }
      if(path==='/api/bark'){
        const {events}=body
        ensure(Array.isArray(events) && events.every(e=>['success','failed','login','action'].includes(e)),'请检查 Bark 通知选项')
        const previous=data.bark
        const url=body.clear===true?'':body.url?normalizeBark(body.url):previous.url
        const enabled=body.clear===true?[]:[...new Set(events)]
        ensure(url || !enabled.length,'请先填写 Bark 推送链接')
        data.bark={url,events:enabled,notice:url===previous.url?previous.notice:null}
        try {save()} catch(err){data.bark=previous;throw err}
        return send({ok:true})
      }
      if(path==='/api/bark/test'){
        ensure(data.bark.url,'请先保存 Bark 推送链接')
        ensure(await pushBark('Punchy · 测试通知','Bark 推送已连接'),'Bark 未确认送达，请检查已保存的链接、设备密钥和网络')
        return send({ok:true})
      }
      if(path==='/api/settings'){
        const zone=clean(body.zone,80)
        ensure(['UTC',...Intl.supportedValuesOf('timeZone'),'Asia/Shanghai'].includes(zone),'请从列表选择时区')
        ensure(['off','all','error'].includes(body.notify),'请检查通知设置')
        const hook=body.clear?'':body.hook?webUrl(body.hook):data.settings.hook
        ensure(!hook || new URL(hook).protocol==='https:','请使用 HTTPS 通知地址')
        ensure(hook || body.notify==='off','请填写通知地址')
        ensure(!busy,'浏览器使用中，稍后再保存')
        if(hook!==data.settings.hook) data.notice=null
        data.settings={zone,hook,notify:body.notify};save()
        return send({ok:true})
      }
      if(path==='/api/test'){
        try{ await notify('Punchy · 测试通知','通知通道连接正常','test');persistNotice(true) }
        catch {persistNotice(false);throw new Problem('发送失败，请检查已保存的公网 HTTPS 通知地址和响应状态')}
        return send({ok:true})
      }
      if(path==='/api/import')return send(importSessions(body))
      if(path==='/api/add-sites'||path==='/api/add-rewards'){
        const group=path==='/api/add-sites'?dciSites:rewardSites
        const added=Object.keys(group).filter(kind=>!data.tasks.some(t=>t.kind===kind))
          .map(kind=>{
            const task=templateTask(kind)
            if(group===dciSites)return useExisting(task)
            task.enabled=noBrowser(task)
            return task
          })
        ensure(added.length+data.tasks.length<=100,'剩余任务名额不足')
        data.tasks.push(...added)
        save();return send({added:added.length})
      }
      const t=data.tasks.find(x=>x.id===body.id)
      if(path==='/api/save') {
        ensure(!body.id || t,'任务不存在')
        ensure(t || data.tasks.length<100,'最多保存 100 个任务')
        ensure(!t || busy?.id!==t.id,'任务正在使用中')
        if(t && pauseChanged(t,credential(t))){
          save()
          throw new Problem('登录信息已变化，已自动暂停，请核对后再试')
        }
        const item=validate(body,t,sites)
        if(Object.hasOwn(sites,item.kind)) {
          ensure(!item.enabled || t?.enabled || (!t && noBrowser(item)),'请先保存暂停的任务，再从看板启用')
          if(!t)useExisting(item)
          if(item.kind==='aliyun' && body.refreshToken){
            ensure(!item.enabled && !t?.enabled,'请先暂停任务再更新授权')
            ensure(body.dciConsent===true,'请确认阿里云盘令牌的使用风险')
            const value=parseDci({ALIYUN:[{refresh_token:body.refreshToken}]}).aliyun
            ensure(value,'阿里云盘刷新令牌格式不正确')
            ensure(!data.tasks.some(o=>o.kind==='aliyun' && o.id!==item.id && credential(o)===value),'已存在相同授权的阿里云盘任务')
            writeCredential(dir,item.id,item.kind,value)
            item.source='stored'
          }
        }
        if(t) Object.assign(t,item)
        else data.tasks.push(item)
        bindSession(t||item)
        save();return send({id:item.id,hasCredential:!!credential(item)})
      }
      ensure(t,'找不到任务',404)
      if(path==='/api/run'){
        if(Object.hasOwn(body,'afterVisit')){
          ensure(rewardSites[t.kind]?.mode==='inspect' && !body.dry && t.enabled &&
            plan(t,data.settings).status==='action' && t.last.at===body.afterVisit,
            '该任务已更新，本次不再复查',409)
        }
        if(!body.dry)confirmRefresh(t,body)
        return send(await execute(t,body.dry?'dry':'manual'))
      }
      if(path==='/api/open') {
        ensure(!['aliyun','iqiyi'].includes(t.kind) && !noBrowser(t),'此模板无需打开浏览器')
        ensure(!linked(t)||!t.enabled,'请先暂停任务再重新登录')
        ensure(!busy && !stopping,'浏览器正在使用',409)
        busy={id:t.id,mode:'open'}
        try {
          // Re-login always starts clean. Imported cookies are never exposed in an interactive window.
          await engine.open({...t,source:'browser',zone:effectiveZone(t,data.settings)},{fresh:linked(t)})
          const viewer=token()
          res.setHeader('Set-Cookie','punchy_view='+viewer+'; HttpOnly; SameSite=Strict; Path=/api; Max-Age=1200')
          live={replaceTask:linked(t)?t:null,inspect:rewardSites[t.kind]?.mode==='inspect',sid:viewer,peer:req.socket.remoteAddress,start:Date.now(),last:Date.now(),chain:Promise.resolve()}
        } catch {busy=null;throw new Problem('无法启动浏览器或打开站点，请检查网址、网络与容器日志')}
        return send({ok:true})
      }
      if(['/api/shot','/api/input','/api/close'].includes(path)){
        ensure(own && busy?.id===t.id,'登录窗口已关闭，请重新打开',409)
        if(path==='/api/close'){
          const verify=live.inspect && body.replace===true
          await release(body.replace===true)
          if(verify){
            const result=await execute(t,'check')
            return send({ok:true,result,enabled:t.enabled})
          }
          return send({ok:true})
        }
        const shot=path==='/api/shot'
        if(!shot) live.last=Date.now()
        const job=live.chain.then(()=>shot?engine.shot():engine.input(body.action))
        live.chain=job.catch(()=>{})
        const result=await job
        if(shot && engine.current) res.setHeader("X-Page-Origin",new URL(engine.current().url()).origin)
        return shot?send(result,200,'image/jpeg'):send({ok:true})
      }
      ensure(t.id!==busy?.id,'任务正在使用中')
      if(path==='/api/handled'){
        const {day,time}=local('Asia/Shanghai')
        ensure(noBrowser(t) && t.last?.day===day && t.last.status==='action' && t.last.at===body.at,
          '待处理记录已变化，请刷新后再试',409)
        t.last={day,time,zone:'Asia/Shanghai',trigger:'handled',at:Date.now(),status:'handled',message:'已手动标记处理，未核验权益到账'}
        record(t,t.last)
      } else if(path==='/api/delete'){
        rmSync(join(dir,'profiles',t.id+'.json'),{force:true})
        rmSync(join(dir,'profiles',t.id+'.json.tmp'),{force:true})
        clearCredential(dir,t.id)
        delete data.dciBindings[t.id]
        data.tasks=data.tasks.filter(x=>x!==t)
        data.history=data.history.filter(x=>x.id!==t.id)
      } else if(path==='/api/toggle') {
        if(body.enabled===true) {
          confirmRefresh(t,body)
        }
        t.enabled=body.enabled===true
        bindSession(t)
      } else throw new Problem('未知请求',404)
      save();return send({ok:true})
    } catch(err) {
      if(!(err instanceof Problem)) console.error('请求失败',err.name,err.code ?? '')
      send({error:err instanceof Problem?err.message:'操作失败，请检查网站、浏览器或存储状态'},err instanceof Problem?err.code:500)
    }
  }
  const server=createServer(handle)
  async function stop(){
    stopping=true;clearInterval(timer)
    const closed=new Promise(r=>server.close(r))
    await release()
    await engine.shutdown()
    await closed
  }
  return {server,tick,stop}
}
if(process.argv[1] && fileURLToPath(import.meta.url)===resolve(process.argv[1])) {
  process.umask(0o077)
  const port=Number(process.env.PORT||8080)
  if(process.argv[2]==='--reset-access'){
    const origin='http://127.0.0.1:'+port
    const response=await fetch(origin+'/api/access',{method:'POST',
      headers:{origin,'X-Punchy':'1','Content-Type':'application/json'},body:JSON.stringify({ranges:''})})
    if(!response.ok) throw new Error('恢复失败，请确认 Punchy 服务正在运行')
    console.log('已恢复自动网段设置')
  }else{
    const app=createApp(process.env.DATA_DIR||'/data')
    app.server.listen(port,'0.0.0.0',()=>console.log('Punchy is ready'))
    for(const signal of ['SIGINT','SIGTERM']) process.once(signal,()=>app.stop().then(()=>process.exit(0)))
  }
}
