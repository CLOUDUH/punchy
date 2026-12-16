import {test,before,after} from 'node:test'
import assert from 'node:assert/strict'
import {chromium} from 'playwright-core'
import {communitySites,runCommunity} from '../community.mjs'

let browser
before(async()=>{
  browser=await chromium.launch({executablePath:process.env.CHROME_PATH||'/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'})
})
after(async()=>{await browser?.close()})
const day='2026-12-16'
const v2button='<input type="button" class="super normal button" value="领取 X 铜币" onclick="location.href = \'/mission/daily/redeem?once=1234\';">'
const fnbutton='<a class="btna" href="plugin.php?id=zqlj_sign&amp;sign=abc123">点击打卡</a>'
const v2done='<h1>每日登录奖励已领取</h1>'
const fndone='<a class="btna" href="plugin.php?id=zqlj_sign&amp;sign=abc123">今日已打卡</a>'

async function fixture(t,kind,initial,completed,{url=communitySites[kind].url}={}) {
  const task={kind,url:communitySites[kind].url}
  const page=await browser.newPage()
  if(kind==='fnos')await page.addInitScript(()=>{window.discuz_uid='42'})
  page.setDefaultTimeout(2500)
  t.after(()=>page.close())
  const counts={actions:0,entries:0}
  const content=markup=>({contentType:'text/html; charset=utf-8',body:'<!doctype html><div id="Main"><section class="box">'+markup+'</section></div>'})
  await page.route('**/*',async route=>{
    const address=new URL(route.request().url())
    if([url,task.url].includes(address.href)){
      counts.entries++
      return route.fulfill(content(counts.actions?completed:initial))
    }
    counts.actions++
    return route.fulfill(content('<p>签到成功</p>'))
  })
  await page.goto(url)
  async function run(dry=false,today=()=>day){
    const progress={clicked:false}
    const state=await runCommunity(page,task,{dry,day,progress,today})
    return {status:state.status,clicked:progress.clicked}
  }
  return {page,run,counts}
}

for(const [kind,initial,done] of [['v2ex',v2button,v2done],['fnos',fnbutton,fndone]]){
  test(kind+' inspects read-only and confirms one action on a fresh daily page',async t=>{
    const {run,counts}=await fixture(t,kind,initial,done)
    assert.deepEqual(await run(true),{status:'ready',clicked:false})
    assert.equal(counts.actions,0)
    assert.deepEqual(await run(),{status:'success',clicked:true})
    assert.equal(counts.entries,2)
    assert.deepEqual(await run(),{status:'already',clicked:false})
    assert.equal(counts.actions,1)
  })
  test(kind+' stops before midnight rollover, duplicate buttons and changed destination',async t=>{
    const {run,counts,page}=await fixture(t,kind,initial,done)
    assert.deepEqual(await run(false,()=> '2026-12-17'),{status:'failed',clicked:false})
    await page.locator('#Main').evaluate((el,html)=>{el.innerHTML=html+html},initial)
    assert.deepEqual(await run(),{status:'failed',clicked:false})
    await page.locator('#Main').evaluate((el,html)=>{el.innerHTML=html},
      kind==='v2ex'?initial.replace('/mission/daily/redeem','https://example.test/mission/daily/redeem'):initial.replace('plugin.php','https://example.test/plugin.php'))
    assert.deepEqual(await run(),{status:'failed',clicked:false})
    assert.equal(counts.actions,0)
  })
  test(kind+' login or security requirements never trigger a click',async t=>{
    const {run,counts}=await fixture(t,kind,'<p>请先登录</p>'+initial,done)
    assert.deepEqual(await run(),{status:'login',clicked:false})
    assert.equal(counts.actions,0)
  })
}
test('V2EX recognizes current edge host, date mismatch and balance-only completed state',async t=>{
  const {run,page,counts}=await fixture(t,'v2ex','<h1>每日登录奖励 20261215</h1>'+v2button,v2done,
    {url:'https://edge.v2ex.com/mission/daily'})
  assert.deepEqual(await run(),{status:'failed',clicked:false})
  await page.locator('h1').evaluate(el=>{el.textContent='每日登录奖励 20261216'})
  assert.deepEqual(await run(true),{status:'ready',clicked:false})
  await page.locator('input').evaluate(el=>{el.setAttribute('onclick',"location.href = '/balance';");el.value='查看账户余额'})
  assert.deepEqual(await run(),{status:'already',clicked:false})
  assert.equal(counts.actions,0)
})
test('V2EX sign-in redirect is not mistaken for a daily action',async t=>{
  const {run}=await fixture(t,'v2ex',v2button,v2done,{url:'https://edge.v2ex.com/signin?next=%2Fmission%2Fdaily'})
  assert.deepEqual(await run(true),{status:'login',clicked:false})
})
test('post-click verification failure never reports success, even on a success splash',async t=>{
  const {run,counts}=await fixture(t,'fnos',fnbutton,'<p>请完成验证</p>')
  assert.deepEqual(await run(),{status:'unknown',clicked:true})
  assert.equal(counts.actions,1)
  assert.equal(counts.entries,2)
})

test('off-origin base URL blocks an otherwise plausible community action',async t=>{
  const {run,counts}=await fixture(t,'fnos','<base href="https://untrusted.test/">'+fnbutton,fndone)
  assert.deepEqual(await run(),{status:'failed',clicked:false})
  assert.equal(counts.actions,0)
})
test('fnOS guest login links take precedence over an available sign button',async t=>{
  const {run,counts}=await fixture(t,'fnos','<a href="member.php?mod=logging&amp;action=login">登录</a>'+fnbutton,fndone)
  assert.deepEqual(await run(),{status:'login',clicked:false})
  assert.equal(counts.actions,0)
})

test('fnOS guest with a visible sign link and hidden login form must never be actionable',async t=>{
  const {run,counts,page}=await fixture(t,'fnos','<form hidden id="lsform"><input type=password></form>'+fnbutton,fndone)
  for(const uid of [0,'0','']){
    await page.evaluate(v=>{window.discuz_uid=v},uid)
    for(const dry of [true,false])assert.deepEqual(await run(dry),{status:'login',clicked:false})
  }
  await page.evaluate(()=>{delete window.discuz_uid})
  assert.deepEqual(await run(),{status:'failed',clicked:false})
  await page.evaluate(()=>{window.discuz_uid=42;document.title='2026年12月15日 - 天天打卡 飞牛私有云论坛 fnOS'})
  assert.deepEqual(await run(),{status:'failed',clicked:false})
  await page.evaluate(()=>{document.title='2026年12月16日 - 天天打卡 飞牛私有云论坛 fnOS'})
  assert.deepEqual(await run(true),{status:'ready',clicked:false})
  assert.equal(counts.actions,0)
})
