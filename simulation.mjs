// Deliberately not part of sites.mjs. These are fixed local controls with
// invented labels and states. No URL, selectors, session or input from a user.
import {chromium} from 'playwright-core'
import {fileURLToPath} from 'node:url'
import {resolve} from 'node:path'
import {executeSteps,executablePath} from './engine.mjs'
import {ensure,local,offset} from './model.mjs'

const models=[
  {kind:'jd',name:'京东每日签到',steps:['模拟签到'],start:'今日未签',finish:'已记录模拟签到',
    guard:'同名按钮重复',blocked:'有两个同名操作',mode:'ambiguous'},
  {kind:'taobao',name:'淘宝淘金币',steps:['模拟领币'],start:'今日未领',finish:'已记录模拟领币',
    guard:'领取入口变更',blocked:'只有商品入口',mode:'missing'},
  {kind:'aliyunDev',name:'阿里云开发者社区',steps:['模拟签到','模拟领分'],start:'未签，积分未领',middle:'已签，积分未领',finish:'两步模拟完成',
    guard:'签到后出现验证',blocked:'已签，领分前需验证',mode:'partial'},
  {kind:'microsoft',name:'Microsoft Rewards',steps:['核对模拟进度'],start:'示例进度 3/3',finish:'模拟进度已核对',
    guard:'进度不足，按钮禁用',blocked:'示例进度 1/3',mode:'disabled'},
  {kind:'epic',name:'Epic 限免游戏',steps:['查看模拟条目','确认模拟入库'],start:'模拟价格 0 元',middle:'模拟条目待确认',finish:'已添加到本地模拟库',
    guard:'非零价格，入口不可用',blocked:'模拟价格 9 元',mode:'disabled'}
]
const cases=[
  ['normal','正常路径','success'],['repeat','同页再次执行','already'],
  ['login','未登录','login'],['verify','要求验证','login'],
  ['rollover','点击前跨日','failed'],['guard','特定异常','failed']
]
// Public display data is separate from the definitions used for execution.
const scenarioName=(model,id,label)=>id==='guard'?model.guard:label
export const demoTemplates=models.map(model=>({
  kind:model.kind,name:model.name,steps:[...model.steps],start:model.start,finish:model.finish,
  scenarios:cases.map(([caseId,label])=>({caseId,scenario:scenarioName(model,caseId,label)}))
}))
const markup=`<!doctype html><html lang="zh-CN"><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; form-action 'none'; base-uri 'none'">
<style>
*{box-sizing:border-box}body{margin:0;background:#edf5f3;color:#132d31;font:16px/1.5 "PingFang SC","Noto Sans CJK SC",sans-serif}
main{background:white;padding:24px 30px;margin:15px;border:1px solid #dbe6e0;border-radius:15px}
header,section{display:flex;align-items:center;justify-content:space-between;gap:8px}
header{font-size:15px;color:#08775d;font-weight:650}small{font-size:13px;color:#667e83;font-weight:400}
h1{font-size:25px;margin:14px 0}section{min-height:57px;border-top:1px solid #dbe6e0;padding-top:12px}
button{font:inherit;border-radius:8px;background:#08775d;color:white;font-weight:600;border:0;padding:9px 15px;white-space:nowrap}
button:disabled{background:#b8c6c3}#state{font-size:18px;font-weight:550}
</style></head><body><main><header>Punchy · 离线模拟<small>无真实账号或奖励</small></header>
<h1></h1><section><span id="state"></span><div id="controls"></div></section></main></body></html>`

// A visible, inert fixture. Recording happens in the page's event listener,
// separately from Playwright's click result and the engine's status code.
async function prepare(page,model,caseId){
  await page.setContent(markup)
  await page.evaluate(({model:m,id})=>{
    const state=document.querySelector('#state')
    const controls=document.querySelector('#controls')
    const mode=id==='guard'?m.mode:''
    document.querySelector('h1').textContent=m.name
    window.trace=[]
    document.querySelector('main').addEventListener('click',event=>{
      window.trace.push(event.target.innerText)
    },true)
    const button=(label,act,disabled=false)=>{
      const b=document.createElement('button')
      b.textContent=label
      b.disabled=disabled
      b.onclick=act
      controls.append(b)
    }
    const show=index=>{
      controls.replaceChildren()
      if(index===m.steps.length){state.textContent=m.finish;return}
      if(index===1 && mode==='partial'){state.textContent=m.blocked;return}
      state.textContent=index===0?m.start:m.middle
      if(mode)state.textContent=mode==='partial'?m.start:m.blocked
      if(id==='login')state.textContent='请先登录'
      if(id==='verify')state.textContent='请完成验证'
      if(mode==='missing')button('其他操作',()=>{state.textContent='错误操作'})
      else button(m.steps[index],()=>show(index+1),mode==='disabled')
      if(mode==='ambiguous')button(m.steps[index],()=>{state.textContent='错误操作'})
    }
    show(0)
  },{model,id:caseId})
}

async function checkModel(browser,model,day,monitor,{capture,selected}){
  const context=await browser.newContext({
    offline:true,serviceWorkers:'block',acceptDownloads:false,locale:'zh-CN',
    viewport:{width:600,height:219},deviceScaleFactor:1.5
  })
  try{
    context.on('request',()=>monitor.requests++)
    await context.route('**/*',route=>route.abort())
    const page=await context.newPage()
    page.setDefaultTimeout(3500)
    const suite=[]
    for(const [caseId,label,expected] of cases){
      // Repeat the operation against the actual state produced by the first case.
      const setup=selected==='repeat' && caseId==='normal'
      if(selected && caseId!==selected && !setup)continue
      if(caseId!=='repeat')await prepare(page,model,caseId)
      const guard=caseId==='guard', partial=guard && model.mode==='partial'
      const task={
        kind:'custom',url:'about:blank',scope:'main',success:model.finish,
        login:caseId==='login'?'请先登录':partial?'需验证':'请完成验证',
        steps:model.steps.map(value=>({type:'text',value}))
      }
      const before=await page.locator('#state').innerText()
      const count=await page.evaluate(()=>window.trace.length)
      if(capture && caseId==='normal')await capture(model.kind,'before',await page.screenshot())
      // Record the actual view after each click, including the middle of a two-step flow.
      const frames=[]
      const record=selected===caseId ? async()=>{
        if(page.url()!=='about:blank')throw new Error('Unexpected demo page')
        const state=await page.locator('#state').innerText()
        frames.push({state,png:(await page.screenshot()).toString('base64')})
      } : undefined
      if(record)await record()
      const today=()=>caseId==='rollover'?offset(day,1):day
      const status=await executeSteps(page,task,false,day,{clicked:false},today,record)
      const after=await page.locator('#state').innerText()
      const clicks=await page.evaluate(from=>window.trace.slice(from),count)
      if(capture && caseId==='normal')await capture(model.kind,'after',await page.screenshot())
      const want=partial?'unknown':expected
      const sequence=caseId==='normal'?model.steps:partial?[model.steps[0]]:[]
      const initial=caseId==='repeat'?model.finish:caseId==='login'?'请先登录':caseId==='verify'?'请完成验证':
        guard&&!partial?model.blocked:model.start
      const final=caseId==='normal'?model.finish:partial?model.blocked:initial
      const pass=page.url()==='about:blank' && status.status===want && before===initial &&
        after===final && clicks.length===sequence.length && sequence.every((button,i)=>clicks[i]===button) &&
        (!record || (frames.length===clicks.length+1 && frames[0].state===before &&
          frames.at(-1).state===after && (frames.length<3 || frames[1].state===model.middle)))
      if(setup){
        if(!pass)throw new Error('Demo prerequisite failed')
        continue
      }
      suite.push({
        kind:model.kind,name:model.name,caseId,scenario:scenarioName(model,caseId,label),
        outcome:status.status,expected:want,clicks,before,after,pass,...(record?{frames}:{})
      })
    }
    return suite
  }finally{await context.close()}
}

// Capture, if supplied by a local test, receives only the static fixture images.
// Neither this helper nor the HTTP route accepts an account or an external URL.
export async function runSimulation(capture){
  return runOffline(models,{capture})
}

export async function runDemo(kind,caseId){
  const group=kind==='all' ? models : models.filter(model=>model.kind===kind)
  ensure(group.length && cases.some(([id])=>id===caseId) && (kind!=='all'||caseId==='normal'),
    '请选择有效的演示模板和场景')
  const report=await runOffline(group,{selected:caseId})
  return {...report,kind,caseId}
}

async function runOffline(group,options){
  const start=new Date()
  const browser=await chromium.launch({
    executablePath,headless:true,chromiumSandbox:process.platform!=='linux',timeout:20000,
    args:['--disable-background-networking','--disable-component-update','--disable-quic']
  })
  const monitor={requests:0}
  const timeout=setTimeout(()=>browser.close().catch(()=>{}),45000)
  try{
    const day=local('Asia/Shanghai',start).day
    const results=(await Promise.all(group.map(m=>checkModel(browser,m,day,monitor,options)))).flat()
    if(monitor.requests!==0)throw new Error('Unexpected request in offline fixture')
    return {
      version:1,simulated:true,startedAt:start.toISOString(),finishedAt:new Date().toISOString(),
      browser:browser.version(),offline:true,requests:monitor.requests,
      passed:results.filter(r=>r.pass).length,total:results.length,results
    }
  }finally{
    clearTimeout(timeout)
    await browser.close()
  }
}

if(process.argv[1] && fileURLToPath(import.meta.url)===resolve(process.argv[1])){
  const report=await runSimulation()
  console.log(JSON.stringify(report,null,2))
  if(report.passed!==report.total)process.exitCode=1
}
