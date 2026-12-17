import {test,before,after} from 'node:test'
import assert from 'node:assert/strict'
import {once} from 'node:events'
import {createApp} from '../server.mjs'
import {mkdir,mkdtemp,readFile,rm,writeFile} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {chromium} from 'playwright-core'
import {Engine,executeSteps,executablePath} from '../engine.mjs'
import {preset} from '../model.mjs'

const day='2026-12-17'
let browser
before(async()=>{browser=await chromium.launch({executablePath})})
after(async()=>{await browser?.close()})

// The real button has a short accessible name and two lines of visible text.
// Keep the draw date, adjacent offers and unrelated actions in the fixture.
const markup=`<!doctype html><style>strong,small,span{display:block}</style>
  <div id="banner"></div>
  <main aria-label="好运天天见活动" style="height:320px;overflow:auto">
    <div class="DailyLuckActivity_period_heading__a"><h2>每天报名，好运相见</h2><span></span></div>
    <div class="DailyLuckActivity_period_date__b">
      <strong id="date">2026年12月17日(周四)</strong><span>报名日期(北京时间)</span>
    </div>
    <p>开奖时间 2026年12月18日(周五) 11:15</p>
    <button id="voucher">去生成代言VIP券</button>
    <button id="package">900 元，再给自己来 18 年 VIP</button>
    <button id="outside">报名好运天天见</button>
    <div style="height:550px">最近报名成功</div>
    <footer aria-label="报名操作">
      <p>再报名 2 天好运天天见，就有老乡星期五的报名资格。</p>
      <button id="daily" class="DailyLuckActivity_primary__x DailyLuckActivity_signup_control__c"
        aria-label="报名好运天天见" aria-describedby="info" type="button">
        <strong>报名好运天天见</strong><small id="info">免费报名 · 明天 11:15 开奖时无需在线</small>
      </button>
    </footer>
  </main>
  <script>
    const daily=document.querySelector('#daily')
    function done(){
      document.querySelector('h2 + span').innerText='已报名好运天天见'
      daily.ariaLabel=daily.innerText='已报名好运天天见，2026年12月18日(周五) 11:15 开奖'
    }
    if(localStorage.enrolled)done()
    document.addEventListener('click',e=>{
      const button=e.target.closest('button')
      if(!button)return
      localStorage.clicks=(localStorage.clicks||'')+button.id+';'
      if(button===daily){localStorage.enrolled='1';done()}
    })
  </script>`

async function fixture(t,extra=''){
  const task=preset()
  const page=await browser.newPage({viewport:{width:390,height:620},serviceWorkers:'block'})
  t.after(()=>page.close())
  let loads=0
  await page.route('**/*',route=>{
    if(route.request().url()!==task.url || route.request().method()!=='GET')return route.abort()
    loads++
    return route.fulfill({contentType:'text/html; charset=utf-8',body:markup+extra})
  })
  await page.goto(task.url)
  return {page,task,loads:()=>loads,clicks:()=>page.evaluate(()=>localStorage.clicks||''),
    run:async(dry=false,report)=>{
      const progress={clicked:false,report}
      const {status}=await executeSteps(page,task,dry,day,progress,()=>day)
      return {status,clicked:progress.clicked}
    }}
}

test('115 detects the two-line free signup below the fold and confirms exactly once after a fresh GET',async t=>{
  const {page,run,loads,clicks}=await fixture(t)
  assert.equal(await page.locator('#daily').innerText(),'报名好运天天见\n免费报名 · 明天 11:15 开奖时无需在线')
  assert.deepEqual(await run(true),{status:'ready',clicked:false})
  assert.equal(await clicks(),'')
  assert.deepEqual(await run(),{status:'success',clicked:true})
  assert.equal(loads(),2)
  assert.deepEqual(await run(),{status:'already',clicked:false})
  assert.equal(await clicks(),'daily;')
})

test('115 accepts a configured primary label after the stale date updates',async t=>{
  const {page,task,run,clicks}=await fixture(t)
  task.steps[0].value='报名好运天天见'
  await page.locator('#date').evaluate(el=>{
    el.innerText='2026年12月16日(周三)'
    setTimeout(()=>{el.innerText='2026年12月17日(周四)'},500)
  })
  assert.deepEqual(await run(true),{status:'ready',clicked:false})
  assert.equal(await clicks(),'')
})

test('115 post-click GET waits for a transient guest banner to disappear',async t=>{
  const {run,loads,clicks}=await fixture(t,`<script>
    if(localStorage.enrolled){
      const banner=document.querySelector('#banner')
      banner.innerText='登录查看'
      setTimeout(()=>{banner.innerText='查看领取记录'},500)
    }
  </script>`)
  assert.deepEqual(await run(),{status:'success',clicked:true})
  assert.equal(loads(),2)
  assert.equal(await clicks(),'daily;')
})

test('115 waits for a visible countdown to update before clicking the server-rendered button',async t=>{
  const {page,run,clicks}=await fixture(t,`<script>
    const clock=document.createElement('div')
    clock.className='DailyLuckActivity_digits__a'
    clock.setAttribute('role','timer')
    clock.innerText='01时40分48秒'
    document.querySelector('#date').after(clock)
    document.addEventListener('click',()=>{
      if(clock.innerText.endsWith('48秒'))localStorage.early='1'
    },true)
    setTimeout(()=>{clock.innerText='01时40分47秒'},2400)
  </script>`)
  assert.deepEqual(await run(),{status:'success',clicked:true})
  assert.equal(await clicks(),'daily;')
  assert.equal(await page.evaluate(()=>localStorage.early),undefined)
})

test('115 guest banner wins over the same visible enrollment button',async t=>{
  const {page,run,clicks}=await fixture(t)
  await page.locator('#banner').evaluate(el=>{
    el.innerHTML='<span>登录后看看我能领取多少</span><button>登录查看</button>'
  })
  assert.deepEqual(await run(),{status:'login',clicked:false})
  assert.equal(await clicks(),'')
})

test('115 waits for the account banner to finish loading before a dry verdict',async t=>{
  const {page,run,clicks}=await fixture(t)
  await page.locator('#banner').evaluate(el=>{
    el.innerText='登录查看'
    setTimeout(()=>{el.innerText='查看领取记录'},500)
  })
  assert.deepEqual(await run(true),{status:'ready',clicked:false})
  assert.equal(await clicks(),'')
})

test('115 does not report ready when the final accessible name belongs to another action',async t=>{
  const {page,run,clicks}=await fixture(t)
  await page.locator('#daily').evaluate(el=>el.setAttribute('aria-labelledby','package'))
  assert.deepEqual(await run(true),{status:'failed',clicked:false})
  assert.equal(await clicks(),'')
})

test('115 rechecks the full subtitle after preview, even if the accessible name stays unchanged',async t=>{
  const {page,task,run,clicks}=await fixture(t)
  for(const offer of ['购买 VIP 后报名','领取代言券','报名老乡星期五']){
    await page.goto(task.url)
    let changed=false
    const result=await run(false,async stage=>{
      if(stage!=='ready')return
      await page.locator('#daily small').evaluate((el,msg)=>{el.innerText+=' · '+msg},offer)
      changed=true
    })
    assert.ok(changed)
    assert.deepEqual(result,{status:'failed',clicked:false},offer)
    assert.equal(await clicks(),'')
  }
})

test('115 remembers a transient verification notice without treating a dialog as proof',async t=>{
  const {page,task,clicks}=await fixture(t,`<script>
    daily.onclick=e=>{
      e.stopPropagation()
      localStorage.clicks='daily;'
      const banner=document.querySelector('#banner')
      banner.innerHTML='<div class="DailyLuckActivity_notice__a">验证未通过，请重新验证。</div>'
      setTimeout(()=>banner.replaceChildren(),2000)
    }
  </script>`)
  const result=await executeSteps(page,task,false,day,{clicked:false},()=>day)
  assert.equal(result.status,'unknown')
  assert.equal(result.issue,'login')
  assert.equal(await clicks(),'daily;')
})

for(const [name,content,delay] of [
  ['a visible gesture prompt','<div>请拖动下方滑块完成拼图</div>',0],
  ['a delayed iframe prompt','<iframe srcdoc="<p>请完成安全验证</p>"></iframe>',5300],
  ['a labeled challenge iframe','<iframe title="滑动验证码"></iframe>',0],
  ['a dialog asking for a verification code','<div role="dialog"><input placeholder="请输入验证码"></div>',0],
  ['an accessible challenge widget','<div class="captcha"><div role="slider" style="height:40px"></div></div>',0]
]){
  test('115 preserves the submitted page for a human when it displays '+name,async t=>{
    const {page,task,loads,clicks}=await fixture(t)
    await page.evaluate(({content,delay})=>{
      daily.onclick=e=>{
        e.stopPropagation()
        localStorage.clicks=(localStorage.clicks||'')+'daily;'
        setTimeout(()=>{document.querySelector('#banner').innerHTML=content},delay)
      }
    },{content,delay})
    const outcome=await executeSteps(page,task,false,day,{clicked:false},()=>day)
    assert.deepEqual(outcome,{status:'challenge',message:'115 需要安全验证，请在原页面手动完成。'})
    assert.equal(loads(),1)
    assert.equal(await clicks(),'daily;')
    assert.equal(await page.locator('#banner > *').count(),1)
  })
}

test('115 ignores hidden challenges, cancelled prompts and ordinary button labels',async t=>{
  const {page,run,loads,clicks}=await fixture(t)
  await page.evaluate(()=>{
    daily.onclick=()=>{
      document.querySelector('#banner').innerHTML=`
        <div style="opacity:0">请按住滑块完成拼图</div>
        <iframe hidden title="滑动验证码" srcdoc="<p>请拖动滑块完成拼图</p>"></iframe>
        <div role="alert">已取消滑动验证，尚未报名。</div>
        <p>为什么需要滑动验证？</p>
        <button>滑动验证</button>`
    }
  })
  assert.deepEqual(await run(),{status:'success',clicked:true})
  assert.equal(loads(),2)
  assert.equal(await clicks(),'daily;')
})

test('115 hands the original page to a viewer and rechecks the site after it reports enrollment',async t=>{
  t.mock.timers.enable({apis:['Date'],now:Date.parse(day+'T10:35:00+08:00')})
  const task={...preset(),enabled:true,jitter:0}
  const dir=await mkdtemp(join(tmpdir(),'punchy-handoff-'))
  await writeFile(join(dir,'db.json'),JSON.stringify({
    settings:{zone:'Asia/Shanghai',notify:'off',hook:''},tasks:[task],history:[]
  }))
  let loads=0,submitted=0
  const engine=new Engine(dir,{
    resolve:async()=>undefined,
    setup:async context=>{
      context.on('console',msg=>{if(msg.text()==='submitted')submitted++})
      await context.route('**/*',route=>{
        if(route.request().url()!==task.url || route.request().method()!=='GET')return route.abort()
        loads++
        return route.fulfill({contentType:'text/html; charset=utf-8',body:markup+`<script>
          daily.onclick=e=>{
            e.stopPropagation()
            console.log('submitted')
            document.querySelector('#banner').innerText='请完成安全验证'
          }
        </script>`})
      })
    }
  })
  const app=createApp(dir,engine,undefined,{dciPath:join(dir,'missing')})
  const page=await browser.newPage({viewport:{width:390,height:800}})
  t.after(async()=>{
    await page.close()
    await app.stop()
    await rm(dir,{recursive:true,force:true})
  })
  app.server.listen(0,'127.0.0.1')
  await once(app.server,'listening')
  await app.tick()
  const original=engine.current()
  await page.goto('http://127.0.0.1:'+app.server.address().port)
  await page.getByRole('button',{name:'去验证',exact:true}).click()
  await page.locator('#screen[src]').waitFor()
  assert.equal(engine.current(),original)
  assert.equal(loads,1)
  assert.equal(submitted,1)
  assert.match(await page.locator('dialog .hint').innerText(),/原页面/)
  // The local fixture publishes the positive status. No real website or puzzle is involved.
  await original.evaluate(()=>{
    document.querySelector('#banner').replaceChildren()
    localStorage.enrolled='1'
    done()
  })
  t.mock.timers.tick(1500)
  await page.locator('dialog').waitFor({state:'hidden',timeout:12000})
  await app.tick()
  await page.reload()
  await page.locator('.task .done').waitFor()
  assert.equal(loads,2)
  assert.equal(submitted,1)
  const saved=JSON.parse(await readFile(join(dir,'db.json'),'utf8'))
  assert.deepEqual(saved.history.map(entry=>entry.status),['already','verifying','challenge'])
})

async function lookupFixture(t,script){
  const task=preset()
  const dir=await mkdtemp(join(tmpdir(),'punchy-verify-'))
  const profile=join(dir,'profiles',task.id+'.json')
  await mkdir(join(dir,'profiles'))
  const saved=JSON.stringify({cookies:[],origins:[{origin:'https://115.com',localStorage:[{name:'fixture',value:'yes'}]}]})
  await writeFile(profile,saved)
  const requests=[],events=[]
  const engine=new Engine(dir,{
    now:()=>new Date(day+'T12:00:00+08:00'),resolve:async()=>undefined,
    setup:async context=>{
      context.on('console',msg=>{if(['click','scroll'].includes(msg.text()))events.push(msg.text())})
      await context.route('**/*',route=>{
        const req=route.request()
        if(req.url()!==task.url)return route.abort()
        requests.push(req.method())
        return route.fulfill({contentType:'text/html; charset=utf-8',body:markup+`<script>
          // A trial click scrolls this offscreen footer even without firing click.
          document.addEventListener('scroll',()=>console.log('scroll'),true)
          document.addEventListener('click',()=>console.log('click'),true)
          const banner=document.querySelector('#banner')
          if(localStorage.fixture==='yes'){
            localStorage.clear()
            ${script}
          }
        </script>`})
      })
    }
  })
  t.after(async()=>{await engine.shutdown();await rm(dir,{recursive:true,force:true})})
  const check=async(options={})=>{
    const state=await engine.run(task,{day,verifyOnly:true,dry:true,onStage:e=>events.push(e.stage),...options})
    assert.deepEqual(events,[])
    assert.equal(await readFile(profile,'utf8'),saved)
    return state.status
  }
  return {engine,task,check,requests}
}

test('115 read-only lookup resumes the profile and waits through guest and ready states for proof',async t=>{
  const {check,requests}=await lookupFixture(t,`
    banner.innerText='登录查看'
    setTimeout(()=>{banner.innerText='查看领取记录'},500)
    setTimeout(done,2300)
  `)
  assert.equal(await check(),'already')
  assert.deepEqual(requests,['GET'])
})

test('115 lookup reports a persistent signup button without clicking, trial scrolling or overwriting profile',async t=>{
  const {check,requests}=await lookupFixture(t,'')
  assert.equal(await check({dry:false}),'ready')
  assert.deepEqual(requests,['GET'])
})

test('115 lookup ignores other signups, mismatched dates and incomplete evidence without trial clicks',async t=>{
  const {check,requests}=await lookupFixture(t,`
    document.querySelector('#outside').innerText='已报名好运天天见'
    setTimeout(()=>{
      document.querySelector('#date').innerText='2026年12月16日(周三)'
      done()
    },1800)
    setTimeout(()=>{
      document.querySelector('h2 + span').innerText=''
      document.querySelector('#date').innerText='2026年12月17日(周四)'
    },3500)
  `)
  assert.equal(await check(),'unknown')
  assert.deepEqual(requests,['GET'])
})

test('115 lookup rejects other sites and expired days, including midnight during a lookup',async t=>{
  const {engine,task,check,requests}=await lookupFixture(t,'done()')
  assert.equal((await engine.run({...task,kind:'custom'},{day,verifyOnly:true})).status,'failed')
  assert.equal(await check({day:'2026-12-16'}),'unknown')
  assert.deepEqual(requests,[])
  engine.now=()=>new Date(requests.length?'2026-12-18T00:00:01+08:00':'2026-12-17T23:59:59+08:00')
  assert.equal(await check(),'unknown')
  assert.deepEqual(requests,['GET'])
})
