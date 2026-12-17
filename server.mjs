import {createServer} from 'node:http'
import {readFileSync,writeFileSync,rmSync,mkdirSync,existsSync,renameSync} from 'node:fs'
import {randomBytes,createHash} from 'node:crypto'
import {lanPolicy,parseRanges} from './lan.mjs'
import {normalizeBark,sendBark} from './bark.mjs'
import {report,trackExecution,collectReports,formatReport} from './digest.mjs'
import {join,resolve} from 'node:path'
import {fileURLToPath} from 'node:url'
import {sites} from './sites.mjs'
import {readDci,parseDci,readCredential,writeCredential,clearCredential,runAliDci} from './dci.mjs'
import {Engine,postJSON} from './engine.mjs'
import {onlineSites,officialCode} from './online.mjs'
import {getEpicOffers} from './epic-offers.mjs'
import {Problem,ensure,clean,webUrl,preset,validate,plan,local,effectiveZone,defaultJitter} from './model.mjs'

const token=()=>randomBytes(24).toString('hex')
const checkDelays=[30000,120000,300000]
const beijing='Asia/Shanghai'
const checking=t=>t.kind==='115' && t.last?.status==='verifying'
const canAssist=t=>t.kind==='115' && t.last?.day===local(beijing).day &&
  (t.last.status==='challenge' || (t.last.trigger==='verify' && ['failed','unknown','login'].includes(t.last.status)))
const needsHuman='请在 Punchy 的 115 任务中点“去验证”，手动完成网站验证。'
function queueCheck(entry,checks=0){
  const delay=checkDelays[checks]
  const interval=delay<60000?delay/1000+' 秒':delay/60000+' 分钟'
  Object.assign(entry,{status:'verifying',checks,verifyAt:Date.now()+delay,
    message:`尚未确认报名，约 ${interval}后自动核对（第 ${checks+1}/${checkDelays.length} 次），不会重复点击。`})
}
const staticTypes={'/':'text/html','/app.js':'text/javascript','/watch.js':'text/javascript','/style.css':'text/css','/icon.svg':'image/svg+xml','/hills.svg':'image/svg+xml'}

// The five retired templates never claimed rewards. Remove their tasks before
// recovery or scheduling so an old task cannot fall through to generic clicks.
// The existing atomic database write saves this local archive with the upgrade.
function retireRewardTasks(data) {
  if(data.bark?.events)data.bark.events=data.bark.events.filter(event=>event!=='action')
  const kinds=new Set(['jd','taobao','aliyunDev','microsoft','epic'])
  const retired=data.tasks.filter(t=>kinds.has(t.kind))
  if(!retired.length)return
  const ids=new Set(retired.map(t=>t.id))
  const archive=data.retiredRewards??={tasks:[],history:[]}
  for(const t of retired){
    t.enabled=false
    archive.tasks.push(t)
    delete data.dciBindings[t.id]
  }
  archive.history.push(...data.history.filter(row=>ids.has(row.id)))
  data.tasks=data.tasks.filter(t=>!ids.has(t.id))
  data.history=data.history.filter(row=>!ids.has(row.id))
}

export function createApp(dir,engine=new Engine(dir),deliverBark=sendBark,{dciPath,aliRequest,deliverHook=postJSON,epicOffers=getEpicOffers}={}) {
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
  retireRewardTasks(data)
  // Store public shortcuts separately. They have no credentials, slots or run history.
  const pinned=Array.isArray(data.pinned)?data.pinned:[]
  data.pinned=[...new Set(pinned.filter(k=>typeof k==='string'&&Object.hasOwn(onlineSites,k)))]
  const linked=t=>t.source==='dci'||t.source==='stored'
  const watchable=t=>!linked(t) && ['115','v2ex','fnos','custom'].includes(t.kind)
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
    const {source,...task}=t
    const assist=canAssist(t)?{canAssist:true,hasLiveChallenge:parked?.task===t && Date.now()<parked.until}:{}
    return {...task,...assist,hasCredential:!!credential(t),watchable:watchable(t),plan:plan(t,data.settings)}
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
  // Keep the original enrolment date even if a read crosses Beijing midnight.
  // Only positive evidence from that date can complete a pending submission.
  function checked(t,status,message,{afterAssist=false}={}){
    const {day,time,checks,enableOnSuccess}=t.last
    const now=local(beijing)
    const entry={trigger:'verify',at:Date.now(),day,time:now.day===day?now.time:time,zone:beijing,checks,status,message}
    if(status==='already' && enableOnSuccess){
      t.enabled=true
      bindSession(t)
    }
    if(['challenge','verifying'].includes(status) && enableOnSuccess)entry.enableOnSuccess=true
    if(status==='verifying'){
      if(afterAssist)Object.assign(entry,{checks:0,issue:'challenge',verifyAt:Date.now()})
      else{
        queueCheck(entry,checks)
        if(t.last.issue)entry.issue=t.last.issue
        entry.readyCount=t.last.readyCount
      }
    }
    t.last=entry
    record(t,entry)
    trackExecution(data,t,entry)
  }
  function cancelCheck(t){
    if(checking(t))checked(t,'unknown','已停止自动核对，当天不会自动重复提交。')
  }
  function expiredCheck(t){
    if(!checking(t) || t.last.day===local(beijing).day)return false
    checked(t,'unknown','报名日期已过，未能确认当日报名。')
    return true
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
    // Pick up today's interrupted run or the old version's unconfirmed click.
    // A finished/cancelled check already has a counter and must stay terminal.
    const last=t.last
    const interrupted=last?.status==='running'
    const legacy=t.enabled && last?.status==='unknown' && last.checks===undefined
    if(t.kind==='115' && (interrupted || legacy) && last.day===local(beijing).day){
      queueCheck(last)
      record(t,last)
      trackExecution(data,t,last)
    }else if(interrupted) {
      Object.assign(t.last,{status:'unknown',message:'上次执行中断，请在目标网站核对后再运行'})
      record(t,t.last)
      trackExecution(data,t,t.last)
    }else if(checking(t) && !expiredCheck(t) && last.checks>=checkDelays.length){
      checked(t,'unknown','最后一次自动核对中断，未能确认报名，今天不会自动重复提交。')
    }
  }
  // One-way upgrade from the old administrator database.
  delete data.auth
  save()
  let busy=null,stopping=false,live=null,parked=null
  // Retain at most one unclaimed challenge. Only a normal LAN viewer with
  // its own session cookie can request pixels or send input after claiming it.
  async function discardParked(t){
    if(!parked || parked.task!==t)return
    const {browser}=parked
    parked=null
    await browser.close({discard:true}).catch(()=>{})
  }
  const persistNotice=(ok)=>{
    data.notice={ok,at:Date.now()}
    save()
  }
  async function notify(title,body,status) {
    const {hook}=data.settings
    ensure(hook && await deliverHook(hook,{title,body,status}),'通知服务未返回成功状态')
  }
  async function pushBark(title,body) {
    const channel=data.bark
    let ok=false
    try { ok=!!(channel.url && await deliverBark(channel.url,{title,body})) }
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
        const payload=formatReport(batch,mode==='all'?['success','failed','login']:['failed','login'])
        if(payload){
          const persist=ok=>{if(data.settings.hook===hook)persistNotice(ok)}
          jobs.push(notify(payload.title,payload.body,payload.status).then(()=>persist(true),()=>persist(false)))
        }
      }
      if(data.bark.url){
        const payload=formatReport(batch,data.bark.events)
        if(payload)jobs.push(pushBark(payload.title,payload.body))
      }
      await Promise.all(jobs)
    }
  }
  // Subscribers are scoped to one task and one scheduled slot. Registering
  // never runs the task or changes when it is due. A changed session,
  // schedule or manual takeover invalidates the pending observation.
  const waiting=new Map()
  function cancelWait(t){
    const view=waiting.get(t)
    if(view){
      waiting.delete(t)
      view.cancel()
    }
  }
  async function verify115(t){
    busy={id:t.id,mode:'verify'}
    try{
      const entry=t.last
      // Reserve each read before opening Chromium. A restart cannot reset the budget.
      entry.checks++
      entry.verifyAt=Date.now()+(checkDelays[entry.checks]??0)
      save()
      let result
      try{
        result=await engine.run({...t,zone:beijing},{day:entry.day,dry:true,verifyOnly:true})
      }catch{ /* Never persist page data, credentials or exception details. */ }
      if(!expiredCheck(t)){
        if(result?.status==='ready')entry.readyCount=(entry.readyCount||0)+1
        if(result?.status==='already')checked(t,'already','自动核对已确认今天的 115 报名。')
        else if(entry.issue==='challenge' && result?.status==='ready')checked(t,'challenge','页面仍显示报名入口。'+needsHuman)
        else if(entry.checks<checkDelays.length)checked(t,'verifying')
        else if(entry.issue==='challenge')checked(t,'challenge','仍未确认 115 报名。'+needsHuman)
        else if(result?.status==='login'||entry.issue==='login')checked(t,'login','115 要求登录或验证，未确认报名。今天不会自动重复提交。')
        else if(entry.issue==='space')checked(t,'failed','115 提示需要先领取空间，未执行领取操作。今天不会自动重复提交。')
        else if(entry.readyCount===entry.checks)checked(t,'failed',`自动核对 ${entry.checks} 次均只看到报名入口，未确认报名。今天不会自动重复提交。`)
        else checked(t,'unknown',`已自动核对 ${entry.checks} 次，未能读取当日已报名标志。今天不会自动重复提交。`)
      }
      save()
      await flushReports()
    }finally{busy=null}
  }
  async function execute(t,trigger,{onStage,enableOnSuccess=false}={}) {
    ensure(!busy && !stopping,'浏览器正在使用，请稍后再试',409)
    const creds=credential(t)
    if(pauseChanged(t,creds)){
      save()
      if(trigger==='auto')return
      throw new Problem('登录信息已变化，已自动暂停，请核对后再试')
    }
    const p=plan(t,data.settings)
    const dry=trigger==='dry'
    ensure(parked?.task!==t,'原报名页正在等待安全验证，请点“去验证”。',409)
    if(!dry) {
      ensure(p.status!=='challenge','请先完成 115 安全验证，不能重复报名。',409)
      ensure(t.kind!=='115'||!parked,'另一个 115 任务正在等待验证，请稍后再试。',409)
      ensure(!checking(t),'正在自动核对报名结果，无需再次提交',409)
      ensure(!p.done,'今天已完成，无需重复执行',409)
      ensure((!t.end||p.day<=t.end) && (!t.start||p.day>=t.start),'不在任务日期范围内')
    }
    if(trigger!=='auto')cancelWait(t)
    busy={id:t.id,mode:trigger}
    const entry={trigger,at:Date.now(),...local(p.zone),zone:p.zone,status:'running'}
    if(t.kind==='115' && enableOnSuccess)entry.enableOnSuccess=true
    try {
      if(!dry){ t.last=entry;trackExecution(data,t,entry);save() }
      let result
      try {
        if(t.kind==='aliyun' && !creds)result={status:'login',message:'未保存阿里云盘刷新令牌，请在编辑任务中填写或导入原配置。'}
        else if(linked(t) && !creds)result={status:'login',message:'登录信息不可用，请重新登录或导入原配置。'}
        else if(t.kind==='v2ex' && creds?.badProxy)result={status:'failed',message:'原代理设置不兼容，仅支持无认证的内网 HTTP 代理。未改为直连。'}
        else if(t.kind==='aliyun'){
          result=await runAliDci(dir,creds,{id:t.id,day:p.day,dry,today:()=>local(p.zone).day},aliRequest)
        }else result=await engine.run({...t,zone:p.zone},{day:p.day,dry,dciState:creds,
          ...(t.kind==='115'&&!dry?{holdChallenge:true}:{}),...(onStage?{onStage}:{})})
      }
      catch {result={status:dry?'failed':'unknown',message:'浏览器异常退出，请核对网站状态'}}
      Object.assign(entry,{status:result.status,message:result.message})
      if(!dry && t.kind==='115' && entry.status==='challenge'){
        if(!stopping && entry.day===local(beijing).day){
          const browser=engine
          engine=browser.fork()
          parked={task:t,browser,until:Date.now()+5*60000}
          entry.message=needsHuman
          entry.reportAfter=Date.now()+30000
        }else{
          await engine.close({discard:true})
          entry.message='原验证窗口已关闭，未确认当日报名。'
        }
      }else if(!dry && t.kind==='115' && entry.status==='unknown' && local(beijing).day===entry.day){
        if(['login','space'].includes(result.issue))entry.issue=result.issue
        queueCheck(entry)
      }else delete entry.enableOnSuccess
      if(enableOnSuccess && ['success','already'].includes(entry.status)){
        t.enabled=true
        bindSession(t)
        trackExecution(data,t,entry)
      }
      record(t,entry)
      const confirmedByCheck=dry && t.kind==='115' && result.status==='already' &&
        t.last?.day===entry.day && entry.day===local(beijing).day &&
        (checking(t) || t.last.status==='unknown' || canAssist(t))
      if(confirmedByCheck)checked(t,'already','检查状态时已确认今日 115 报名。')
      save()
      if(!dry || confirmedByCheck)await flushReports()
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
      await session.browser.close({discard:!!t&&!replace})
      const target=session.assistTask
      if(target && target.last.day===local(beijing).day){
        checked(target,'verifying','正在重新读取 115 当日报名结果，不会再次提交。',{afterAssist:true})
        save()
      }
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
    if(parked && (now>=parked.until || parked.task.last.day!==local(beijing).day))await discardParked(parked.task)
    if(live && (now-live.last>5*60000 || now-live.start>20*60000 ||
        (live.assistTask && live.assistTask.last.day!==local(beijing).day)))await release()
    for(const [task,view] of waiting)if(!view.valid())cancelWait(task)
    if(busy) return
    for(const task of data.tasks)if(expiredCheck(task))save()
    const pending=data.tasks.find(t=>checking(t) && t.last.verifyAt<=now)
    if(pending)return verify115(pending)
    const t=data.tasks.find(x=>(!parked || x.kind!=='115') && plan(x,data.settings).due)
    if(!t)return flushReports()
    const view=waiting.get(t)
    if(!view)return execute(t,'auto')
    waiting.delete(t)
    await view.run()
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
        const file=path==='/'?'/index.html':path
        return send(readFileSync(new URL('./public'+file,import.meta.url)),200,staticTypes[path]+'; charset=utf-8')
      }
      if(req.method==='GET'&&path.startsWith('/qr/')){
        const svg=officialCode(path)
        ensure(svg,'入口不存在',404)
        return send(svg,200,'image/svg+xml; charset=utf-8')
      }
      if(req.method==='GET'&&path.startsWith('/demo'))throw new Problem('页面不存在',404)
      ensure(req.headers['x-punchy']==='1' && req.method==='POST' && req.headers['content-type']==='application/json','无效请求',403)
      const limit=path==='/api/import'?256*1024:['/api/pin','/api/epic-offers'].includes(path)?1024:65536
      let size=0,buf=[]
      for await(const b of req){size+=b.length;ensure(size<=limit,'请求太大',413);buf.push(b)}
      let body
      try {body=JSON.parse(Buffer.concat(buf).toString())} catch {}
      ensure(body && typeof body==='object','无效请求')
      ensure(allowed(req),'访问范围已更改',403)
      if(path==='/api/pin'){
        const {kind,pinned}=body
        ensure(!Array.isArray(body)&&Object.keys(body).length===2&&typeof kind==='string'&&
          Object.hasOwn(onlineSites,kind)&&typeof pinned==='boolean','请检查站点和固定状态')
        if(data.pinned.includes(kind)!==pinned){
          const previous=data.pinned
          data.pinned=pinned?[...previous,kind]:previous.filter(k=>k!==kind)
          try {save()} catch(err){data.pinned=previous;throw err}
        }
        return send({pinned:data.pinned})
      }
      if(path==='/api/epic-offers'){
        ensure(!Array.isArray(body)&&!Object.keys(body).length,'只支持查询 Epic 公开目录')
        try {return send(await epicOffers())}
        catch {throw new Problem('暂时无法读取 Epic 中国区限免目录，请到商城核对。',503)}
      }
      // The cookie only isolates an open interactive website window between devices.
      const sid=req.headers.cookie?.match(/(?:^|;\s*)punchy_view=([0-9a-f]{48})(?:;|$)/)?.[1]
      const own=!!live && live.sid===sid && live.peer===req.socket.remoteAddress
      if(path==='/api/state'){
        const {hook,...settings}=data.settings
        const {url,events,notice}=data.bark
        const {rows,...digest}=report(data)
        return send({sites,onlineSites,pinned:data.pinned,digest,access:allowed.describe(req),bark:{hasUrl:!!url,events,notice},settings:{...settings,hasHook:!!hook},notice:data.notice,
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
        ensure(Array.isArray(events) && events.every(e=>['success','failed','login'].includes(e)),'请检查 Bark 通知选项')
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
      if(path==='/api/add-sites'){
        const added=Object.entries(sites).filter(([kind])=>!data.tasks.some(t=>t.kind===kind))
          .map(([kind])=>useExisting(templateTask(kind)))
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
          ensure(!item.enabled || t?.enabled,'请先保存暂停的任务，再从看板启用')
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
        if(t) {
          cancelWait(t)
          if(!item.enabled){cancelCheck(t);delete t.last?.enableOnSuccess}
          Object.assign(t,item)
          if(!t.enabled)await discardParked(t)
        }
        else data.tasks.push(item)
        bindSession(t||item)
        save();return send({id:item.id,hasCredential:!!credential(item)})
      }
      ensure(t,'找不到任务',404)
      if(path==='/api/watch'||path==='/api/start'||path==='/api/watch-next'){
        ensure(!Array.isArray(body)&&Object.keys(body).length===1&&watchable(t),'只支持使用浏览器登录的打卡任务')
        const enableOnSuccess=path==='/api/start'
        if(enableOnSuccess)ensure(!t.enabled,'任务已经启用，请刷新后再试',409)
        // This response is the only viewer. Never put a frame in busy, live,
        // task history, notifications, or the interactive login endpoints.
        const write=event=>{
          if(res.destroyed||res.writableEnded)return
          if(!allowed(req)){res.destroy();return}
          if(!res.headersSent)res.writeHead(200,{'Content-Type':'application/x-ndjson; charset=utf-8'})
          res.write(JSON.stringify(event)+'\n')
        }
        const stream=({stage,step,image})=>{
          if(!['opened','ready','clicked','verified','already'].includes(stage))return
          const event={type:'stage',stage,at:Date.now()}
          if(Number.isInteger(step)&&step>0&&step<=12)event.step=step
          if(['ready','verified','already'].includes(stage)&&typeof image==='string'&&
            image.length<=256*1024&&image.startsWith('/9j/')&&/^[A-Za-z0-9+/]+=*$/.test(image))event.image=image
          write(event)
        }
        const run=async()=>{
          try {
            const entry=await execute(t,path==='/api/watch-next'?'auto':'manual',{onStage:stream,enableOnSuccess})
            write({type:'result',entry,enabled:t.enabled,next:plan(t,data.settings).next})
          } catch(err) {
            if(!res.headersSent)throw err
            write({type:'error',error:'执行记录未能确认，请先到网站核对结果。'})
          }
          res.end()
        }
        if(path!=='/api/watch-next')return await run()
        const {next,day,zone}=plan(t,data.settings)
        ensure(!stopping&&busy?.id!==t.id&&!waiting.has(t),'任务正在使用或已有人等待观看',409)
        ensure(t.enabled&&next.startsWith(day+' '),'今天没有待执行的计划',409)
        const view={
          run,
          valid:()=>!res.destroyed&&allowed(req)&&effectiveZone(t,data.settings)===zone&&plan(t,data.settings).next===next,
          cancel:()=>{
            write({type:'error',error:'任务或计划发生变化，已停止观看。请刷新看板。'})
            res.end()
          }
        }
        waiting.set(t,view)
        res.once('close',()=>{if(waiting.get(t)===view)waiting.delete(t)})
        write({type:'waiting',next})
        return
      }
      if(path==='/api/run'){
        if(!body.dry)confirmRefresh(t,body)
        return send(await execute(t,body.dry?'dry':'manual'))
      }
      if(path==='/api/open') {
        const assist=body.challenge===true
        if(assist)ensure(canAssist(t),'没有可处理的当日 115 验证，请刷新看板。',409)
        else ensure(parked?.task!==t,'115 已保留原报名页，请点“去验证”。',409)
        ensure(!checking(t),'正在核对原账号的报名结果，请稍后再更换登录。',409)
        ensure(!['aliyun','iqiyi'].includes(t.kind),'此模板无需打开浏览器')
        ensure(!linked(t)||!t.enabled,'请先暂停任务再重新登录')
        ensure(!busy && !stopping,'浏览器正在使用',409)
        cancelWait(t)
        busy={id:t.id,mode:assist?'assist':'open'}
        try {
          if(parked?.task===t && Date.now()>=parked.until)await discardParked(t)
          const resumed=assist && parked?.task===t
          const browser=resumed?parked.browser:engine
          // Reopening an expired verification is interactive only. Never replay a submission.
          if(resumed)parked=null
          else await browser.open({...t,source:'browser',zone:effectiveZone(t,data.settings)},{fresh:linked(t)})
          const viewer=token()
          res.setHeader('Set-Cookie','punchy_view='+viewer+'; HttpOnly; SameSite=Strict; Path=/api; Max-Age=1200')
          live={browser,assistTask:assist?t:null,replaceTask:linked(t)?t:null,sid:viewer,peer:req.socket.remoteAddress,
            start:Date.now(),last:Date.now(),chain:Promise.resolve()}
          if(assist)return send({ok:true,resumed})
        } catch {busy=null;throw new Problem('无法启动浏览器或打开站点，请检查网址、网络与容器日志')}
        return send({ok:true})
      }
      if(['/api/shot','/api/input','/api/close'].includes(path)){
        ensure(own && busy?.id===t.id,'登录窗口已关闭，请重新打开',409)
        if(path==='/api/close'){await release(body.replace===true);return send({ok:true})}
        const shot=path==='/api/shot'
        if(!shot) live.last=Date.now()
        const session=live
        const {browser}=session
        const job=session.chain.then(async()=>{
          if(!shot)return browser.input(body.action)
          if(session.assistTask && browser.confirmed115 && Date.now()>=(session.inspectAt||0)){
            session.inspectAt=Date.now()+1000
            if(await browser.confirmed115(t,t.last.day).catch(()=>false))return null
          }
          return browser.shot()
        })
        live.chain=job.catch(()=>{})
        const result=await job
        if(shot && result===null){res.writeHead(204);res.end();return}
        if(shot && browser.current)res.setHeader("X-Page-Origin",new URL(browser.current().url()).origin)
        return shot?send(result,200,'image/jpeg'):send({ok:true})
      }
      ensure(t.id!==busy?.id,'任务正在使用中')
      if(path==='/api/delete'){
        cancelWait(t)
        rmSync(join(dir,'profiles',t.id+'.json'),{force:true})
        rmSync(join(dir,'profiles',t.id+'.json.tmp'),{force:true})
        clearCredential(dir,t.id)
        delete data.dciBindings[t.id]
        data.tasks=data.tasks.filter(x=>x!==t)
        data.history=data.history.filter(x=>x.id!==t.id)
        await discardParked(t)
      } else if(path==='/api/toggle') {
        if(body.enabled===true) {
          confirmRefresh(t,body)
        }
        cancelWait(t)
        t.enabled=body.enabled===true
        if(!t.enabled){
          cancelCheck(t)
          delete t.last?.enableOnSuccess
          await discardParked(t)
        }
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
    for(const task of waiting.keys())cancelWait(task)
    const closed=new Promise(r=>server.close(r))
    if(parked)await discardParked(parked.task)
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
