import {test,before,after} from 'node:test'
import assert from 'node:assert/strict'
import {chromium} from 'playwright-core'
import {iqiyiSite,runIqiyi} from '../iqiyi.mjs'

const day='2026-12-16'
const task={kind:'iqiyi',url:iqiyiSite.url}
const host=iqiyiSite.url
let browser
before(async()=>{
  const executablePath=process.env.CHROME_PATH || (process.platform==='darwin'
    ? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome' : '/usr/bin/chromium')
  browser=await chromium.launch({executablePath,chromiumSandbox:process.platform!=='linux'})
})
after(async()=>browser?.close())

// Only local fixtures. Positive cases simulate a reintroduced free feature;
// they are not evidence that a production account can use the retired task.
const card=inside=>'<section><h2>会员每日签到</h2>'+inside+'</section>'
const sign='<button>免费签到</button>'
async function fixture(t,render,url=host) {
  const context=await browser.newContext({serviceWorkers:'block'})
  t.after(()=>context.close())
  let visits=0
  await context.route('**/*',route=>{
    if(route.request().url()!==url)return route.abort()
    return route.fulfill({contentType:'text/html; charset=utf-8',body:
      '<!doctype html><body><script>document.addEventListener("click",()=>localStorage.hits=Number(localStorage.hits || 0)+1,true)</script>'+render(++visits)})
  })
  const page=await context.newPage()
  await page.goto(url)
  const progress={clicked:false}
  return {page,progress,visits:()=>visits,hits:()=>page.evaluate(()=>Number(localStorage.hits||0)),
    run:options=>runIqiyi(page,task,{day,today:()=>day,progress,dry:false,...options})}
}

test('VIP hub has no membership check-in; do not click another service or request a fresh login',async t=>{
  const f=await fixture(t,()=>'<button>登录</button>会员中心 会员积分换好礼 摇一摇 签到赚金币，可提现<button>签到</button><span>今日已签到</span>')
  const result=await f.run()
  assert.equal(result.status,'failed')
  assert.match(result.message,/下线/)
  assert.equal(await f.hits(),0)
  assert.equal(f.progress.clicked,false)
})

test('retired, app-only, login, stale date, paid, ambiguous and unsafe controls never submit',async t=>{
  const f=await fixture(t,()=>card(sign))
  for(const [html,status] of [
    ['会员签到及任务服务将下线'+card(sign),'failed'],
    [card('请在爱奇艺 App 中完成签到'+sign),'failed'],
    [card('请先登录'+sign),'login'],
    [card('2026年12月15日'+sign),'failed'],
    [card('签到抽奖'+sign),'failed'],
    [card('开通会员'+sign),'failed'],
    [card('签到领奖'+sign),'failed'],
    [card(sign+sign),'failed'],
    [card('<form>'+sign+'</form>'),'failed'],
    [card('<button aria-label="免费签到">立即续费</button>'),'failed'],
    [card('<a href="/pay" role="button">签到</a>'),'failed'],
    [card(sign+'<span>今日已签到</span>'),'failed']
  ]) {
    await f.page.setContent(html)
    assert.equal((await f.run()).status,status,html)
    assert.equal(f.progress.clicked,false)
  }
})

test('cross-origin redirect and dates that roll over are blocked',async t=>{
  const other=await fixture(t,()=>card(sign),'https://www.iqiyi.com.example.test/vip/')
  assert.equal((await other.run()).status,'failed')
  assert.equal(other.progress.clicked,false)
  const f=await fixture(t,()=>card(sign))
  let checks=0
  assert.equal((await f.run({today:()=>++checks<3?day:'2026-12-17'})).status,'failed')
  assert.equal(f.progress.clicked,false)
  assert.equal(await f.hits(),0)
})

test('simulated future free check-in requires exact panel, dry check, one click and confirmation after reload',async t=>{
  const f=await fixture(t,n=>'<button>签到</button>'+card(n===1
    ? '<button onclick="this.outerHTML=\'&lt;span&gt;今日已签到&lt;/span&gt;\'">免费签到</button>'
    : '<span>今日已签到</span>'))
  assert.equal((await f.run({dry:true})).status,'ready')
  assert.equal(await f.hits(),0)
  assert.equal((await f.run()).status,'success')
  assert.equal(f.visits(),2)
  assert.equal((await f.run()).status,'already')
  assert.equal(await f.hits(),1)
})

test('unconfirmed action returns unknown without retrying',async t=>{
  const f=await fixture(t,n=>card(n===1?'<button onclick="this.innerText=\'今日已签到\'">免费签到</button>':'请先登录'))
  assert.equal((await f.run()).status,'unknown')
  assert.equal(f.progress.clicked,true)
  assert.equal(await f.hits(),1)
})
