import {test,before,after} from 'node:test'
import assert from 'node:assert/strict'
import {chromium} from 'playwright-core'
import {jdSite,runJD} from '../jd.mjs'

let browser
before(async()=>{
  browser=await chromium.launch({executablePath:process.env.CHROME_PATH||'/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'})
})
after(async()=>{await browser?.close()})
const task={kind:'jd',url:jdSite.url}
const day='2026-12-16'
const card=label=>'<section><h2>天天签到</h2><button>'+label+'</button></section>'

async function fixture(t,html,url=jdSite.url) {
  const page=await browser.newPage()
  const requests=[]
  t.after(()=>page.close())
  await page.route('**/*',route=>{
    requests.push(route.request().url())
    return route.fulfill({contentType:'text/html; charset=utf-8',body:'<!doctype html><body onclick="document.body.dataset.clicked=1">'+html+'</body>'})
  })
  await page.goto(url)
  async function run(options={}) {
    const progress={clicked:false}
    const state=await runJD(page,task,{day,dry:false,progress,today:()=>day,...options})
    assert.deepEqual(requests,[url])
    assert.equal(progress.clicked,false)
    assert.equal(await page.locator('body').getAttribute('data-clicked'),null)
    return state
  }
  return {page,run}
}

test('JD only reports the daily sign card and labelled balance without taking an action',async t=>{
  const {page,run}=await fixture(t,'<span>昵称 用户甲</span><strong>我的京豆：1234</strong>'+
    card('立即签到')+'<section>店铺签到<button>今日已签到</button></section><button>去抽奖</button>')
  assert.equal((await run({dry:true})).status,'ready')
  const pending=await run()
  assert.equal(pending.status,'action')
  assert.match(pending.message,/1234 京豆/)
  assert.doesNotMatch(pending.message,/用户甲/)
  await page.locator('button').first().evaluate(el=>{el.disabled=true;el.textContent='今日已签到'})
  assert.equal((await run()).status,'already')
  assert.equal((await run({today:()=> '2026-12-17'})).status,'failed')
})

test('JD login redirect and visible verification stop inspection',async t=>{
  const redirect='https://passport.jd.com/new/login.aspx?ReturnUrl=https%3A%2F%2Finteract.jd.com%2F'
  assert.equal((await (await fixture(t,card('今日已签到'),redirect)).run()).status,'login')
  assert.equal((await (await fixture(t,'<p>安全验证</p>'+card('已签到'))).run()).status,'login')
  assert.equal((await (await fixture(t,card('已签到'),'https://interact.jd.com.example.test/')).run()).status,'failed')
})

test('JD rejects conflicting, stale and unrelated daily markers',async t=>{
  const {page,run}=await fixture(t,card('已签到')+card('去签到'))
  assert.equal((await run()).status,'failed')
  await page.setContent('<article><h2>京豆签到</h2><p>签到日期：2026年12月15日</p><b>已签到</b></article>')
  assert.equal((await run()).status,'failed')
  await page.setContent('<div hidden>'+card('今日已签到')+'</div>'+
    '<div aria-hidden="true">'+card('今日已签到')+'</div>'+
    '<section>店铺<button>签到领京豆</button></section>'+
    '<section>抽奖机会<button>去签到</button></section>'+
    '<section>每日签到关注店铺<button>已签到</button></section>'+
    '<section>入会领京豆<button>立即签到</button></section>'+
    '<section>购物返豆<button>今日已签到</button></section><p>已连签 5 天</p>')
  assert.equal((await run()).status,'failed')
})

test('JD reads settled state, ignoring stale initial text, numbers without labels and hidden prompts',async t=>{
  const {run}=await fixture(t,'<span hidden>请登录</span><span>手机号 13900000000</span>'+
    '<p>京豆余额：13900000000</p>'+card('立即签到')+
    '<script>setTimeout(()=>document.querySelector("button").textContent="已签到",160)</script>')
  const state=await run()
  assert.equal(state.status,'already')
  assert.doesNotMatch(state.message,/13900000000/)
})
