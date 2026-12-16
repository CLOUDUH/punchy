import {createServer} from 'node:http'
import {readFileSync,writeFileSync,rmSync,mkdirSync,existsSync,renameSync} from 'node:fs'
import {randomBytes,timingSafeEqual,scrypt} from 'node:crypto'
import {promisify} from 'node:util'
import {join,resolve} from 'node:path'
import {fileURLToPath} from 'node:url'
import {Engine,postJSON} from './engine.mjs'
import {Problem,ensure,clean,webUrl,preset,validate,plan,local,effectiveZone} from './model.mjs'

const token=()=>randomBytes(24).toString('hex')
const hash=async (s,salt)=> (await promisify(scrypt)(s,salt,64)).toString('hex')
const match=(a,b)=>typeof a==='string' && typeof b==='string' && Buffer.byteLength(a)===Buffer.byteLength(b) && timingSafeEqual(Buffer.from(a),Buffer.from(b))
const pass=(s)=>{ ensure(typeof s==='string' && s.length>=10 && s.length<=128,'管理密码需要 10 至 128 位');return s }
const authTime=12*3600
const labels={success:'已完成',already:'已打卡',login:'需要登录',failed:'执行失败',unknown:'请人工核对'}
const staticTypes={'/':'text/html','/app.js':'text/javascript','/style.css':'text/css','/icon.svg':'image/svg+xml','/hills.svg':'image/svg+xml'}

export function createApp(dir,engine=new Engine(dir)) {
  mkdirSync(dir,{recursive:true,mode:0o700})
  const file=join(dir,'db.json')
  const fresh=!existsSync(file)
  const data=fresh ? {
    auth:null,settings:{zone:'Asia/Shanghai',notify:'off',hook:''},notice:null,
    tasks:local('Asia/Shanghai').day<='2027-02-19'?[preset()]:[],history:[]
  } : JSON.parse(readFileSync(file,'utf8'))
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
    if(t.last?.status==='running') {
      Object.assign(t.last,{status:'unknown',message:'上次执行中断，请在目标网站核对后再运行'})
      record(t,t.last)
    }
  }
  save()
  const setupCode=data.auth?null:randomBytes(6).toString('hex')
  if(setupCode) console.log('Punchy 首次设置码 / setup code:',setupCode)
  const sessions=new Map()
  let attempts=[],busy=null,stopping=false,live=null
  const persistNotice=(ok)=>{
    data.notice={ok,at:Date.now()}
    save()
  }
  async function notify(title,body,status) {
    const {hook}=data.settings
    ensure(hook && await postJSON(hook,{title,body,status}),'通知服务未返回成功状态')
  }
  async function execute(t,trigger) {
    ensure(!busy && !stopping,'浏览器正在使用，请稍后再试',409)
    const p=plan(t,data.settings)
    const dry=trigger==='dry'
    if(!dry) {
      ensure(!p.done,'今天已完成，无需重复执行',409)
      ensure((!t.end||p.day<=t.end) && (!t.start||p.day>=t.start),'不在任务日期范围内')
    }
    busy={id:t.id,mode:trigger}
    const entry={trigger,at:Date.now(),...local(p.zone),zone:p.zone,status:'running'}
    try {
      if(!dry){ t.last=entry;save() }
      let result
      try { result=await engine.run({...t,zone:p.zone},{day:p.day,dry}) }
      catch {result={status:dry?'failed':'unknown',message:'浏览器异常退出，请核对网站状态'}}
      Object.assign(entry,{status:result.status,message:result.message})
      record(t,entry)
      save()
      if(!dry && (data.settings.notify==='all' || (data.settings.notify==='error' && !['already','success'].includes(entry.status)))) {
        try { await notify('Punchy · '+labels[entry.status],t.name+' · '+entry.day+' '+entry.time+'\n'+entry.message,entry.status);persistNotice(true) }
        catch { persistNotice(false) }
      }
      return entry
    } finally {busy=null}
  }
  async function release() {
    if(!live) return
    const session=live
    live=null
    try { await session.chain; await engine.close() }
    finally {busy=null}
  }
  async function tick() {
    if(stopping) return
    const now=Date.now()
    for(const [s,exp] of sessions) if(exp<=now) sessions.delete(s)
    if(live && (now-live.last>5*60000 || now-live.start>20*60000 || !sessions.has(live.sid))) await release()
    if(!data.auth || busy) return
    const t=data.tasks.find(x=>plan(x,data.settings).due)
    if(t) await execute(t,'auto')
  }
  const timer=setInterval(()=>tick().catch(()=>console.error('调度异常，请检查数据卷和浏览器')),10000)
  timer.unref()
  async function handle(req,res) {
    res.setHeader('Cache-Control','no-store')
    res.setHeader('X-Content-Type-Options','nosniff')
    res.setHeader('Content-Security-Policy',"default-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'; object-src 'none'; img-src 'self' blob:")
    res.setHeader('Referrer-Policy','no-referrer')
    const send=(obj,status=200,type='application/json')=>{
      res.writeHead(status,{'Content-Type':type})
      res.end(type==='application/json'?JSON.stringify(obj):obj)
    }
    try {
      const path=req.url
      if(req.method==='GET' && path==='/health') return send({ok:true})
      if(req.method==='GET' && Object.hasOwn(staticTypes,path)) {
        return send(readFileSync(new URL('./public'+(path==='/'?'/index.html':path),import.meta.url)),200,staticTypes[path]+'; charset=utf-8')
      }
      ensure(req.headers['x-punchy']==='1' && req.method==='POST' && req.headers['content-type']==='application/json','无效请求',403)
      if(req.headers.origin) ensure(new URL(req.headers.origin).host===req.headers.host,'请检查代理 Host 配置',403)
      let size=0,buf=[]
      for await(const b of req){size+=b.length;ensure(size<=65536,'请求太大',413);buf.push(b)}
      let body
      try {body=JSON.parse(Buffer.concat(buf).toString())} catch {}
      ensure(body && typeof body==='object','无效请求')
      const sid=req.headers.cookie?.match(/(?:^|;\s*)punchy=([0-9a-f]{48})(?:;|$)/)?.[1]
      const logged=sessions.get(sid)>Date.now()
      if(path==='/api/auth') return send({setup:!data.auth,logged})
      if(path==='/api/login') {
        attempts=attempts.filter(x=>x>Date.now()-60000)
        ensure(attempts.length<8,'尝试过多，请稍后重试',429)
        attempts.push(Date.now())
        const prev=data.auth
        if(!prev) {
          ensure(match(body.code,setupCode),'设置码不正确，请查看容器日志',401)
          const salt=token(), digest=await hash(pass(body.password),salt)
          ensure(!data.auth,'已完成初始化')
          data.auth={salt,digest};save()
        } else {
          ensure(typeof body.password==='string' && body.password.length<=128 && match(await hash(body.password,prev.salt),prev.digest) && prev===data.auth,'管理密码不正确',401)
        }
        attempts=[]
        const id=token()
        sessions.set(id,Date.now()+authTime*1000)
        res.setHeader('Set-Cookie','punchy='+id+'; HttpOnly; SameSite=Strict; Path=/; Max-Age='+authTime+(req.headers['x-forwarded-proto']==='https'?'; Secure':''))
        return send({ok:true})
      }
      ensure(logged,'请重新登录',401)
      if(path==='/api/logout'){
        sessions.delete(sid)
        if(live?.sid===sid) await release()
        res.setHeader('Set-Cookie','punchy=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0')
        return send({ok:true})
      }
      if(path==='/api/state'){
        const {hook,...settings}=data.settings
        return send({settings:{...settings,hasHook:!!hook},notice:data.notice,
          tasks:data.tasks.map(t=>({...t,plan:plan(t,settings)})),history:data.history,
          now:local(settings.zone),busy,own:live?.sid===sid,template:preset()})
      }
      if(path==='/api/password') {
        const prev=data.auth
        ensure(typeof body.old==='string' && match(await hash(body.old,prev.salt),prev.digest),'原密码不正确')
        const salt=token(),digest=await hash(pass(body.password),salt)
        ensure(data.auth===prev,'请重新登录')
        data.auth={salt,digest};save()
        for (const s of sessions.keys()) if(s!==sid) sessions.delete(s)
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
      const t=data.tasks.find(x=>x.id===body.id)
      if(path==='/api/save') {
        ensure(!body.id || t,'任务不存在')
        ensure(t || data.tasks.length<100,'最多保存 100 个任务')
        ensure(!t || busy?.id!==t.id,'任务正在使用中')
        const item=validate(body,t)
        if(t) Object.assign(t,item)
        else data.tasks.push(item)
        save();return send({id:item.id})
      }
      ensure(t,'找不到任务',404)
      if(path==='/api/run') return send(await execute(t,body.dry?'dry':'manual'))
      if(path==='/api/open') {
        ensure(!busy && !stopping,'浏览器正在使用',409)
        busy={id:t.id,mode:'open'}
        try {
          await engine.open({...t,zone:effectiveZone(t,data.settings)})
          live={sid,start:Date.now(),last:Date.now(),chain:Promise.resolve()}
        } catch {busy=null;throw new Problem('无法启动浏览器或打开站点，请检查网址、网络与容器日志')}
        return send({ok:true})
      }
      if(['/api/shot','/api/input','/api/close'].includes(path)){
        ensure(live?.sid===sid && busy?.id===t.id,'登录窗口已关闭，请重新打开',409)
        if(path==='/api/close'){await release();return send({ok:true})}
        const shot=path==='/api/shot'
        if(!shot) live.last=Date.now()
        const job=live.chain.then(()=>shot?engine.shot():engine.input(body.action))
        live.chain=job.catch(()=>{})
        const result=await job
        if(shot && engine.current) res.setHeader("X-Page-Origin",new URL(engine.current().url()).origin)
        return shot?send(result,200,'image/jpeg'):send({ok:true})
      }
      ensure(t.id!==busy?.id,'任务正在使用中')
      if(path==='/api/delete'){
        rmSync(join(dir,'profiles',t.id+'.json'),{force:true})
        rmSync(join(dir,'profiles',t.id+'.json.tmp'),{force:true})
        data.tasks=data.tasks.filter(x=>x!==t)
        data.history=data.history.filter(x=>x.id!==t.id)
      } else if(path==='/api/toggle') {
        t.enabled=body.enabled===true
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
  return {server,tick,stop,setupCode}
}
if(process.argv[1] && fileURLToPath(import.meta.url)===resolve(process.argv[1])) {
  process.umask(0o077)
  const app=createApp(process.env.DATA_DIR||'/data')
  app.server.listen(Number(process.env.PORT||8080),'0.0.0.0',()=>console.log('Punchy is ready'))
  for(const signal of ['SIGINT','SIGTERM']) process.once(signal,()=>app.stop().then(()=>process.exit(0)))
}
