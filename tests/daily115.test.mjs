import {test,before,after} from 'node:test'
import assert from 'node:assert/strict'
import {chromium} from 'playwright-core'
import {executeSteps,executablePath} from '../engine.mjs'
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

async function fixture(t){
  const task=preset()
  const page=await browser.newPage({viewport:{width:390,height:620},serviceWorkers:'block'})
  t.after(()=>page.close())
  let loads=0
  await page.route('**/*',route=>{
    if(route.request().url()!==task.url || route.request().method()!=='GET')return route.abort()
    loads++
    return route.fulfill({contentType:'text/html; charset=utf-8',body:markup})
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
