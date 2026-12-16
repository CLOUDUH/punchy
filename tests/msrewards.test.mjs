import {test,before,after} from 'node:test'
import assert from 'node:assert/strict'
import {chromium} from 'playwright-core'
import {microsoftSite,runMicrosoft} from '../msrewards.mjs'

const day='2026-12-16',task={kind:'microsoft',url:microsoftSite.url}
let browser
before(async()=>{
  const executablePath=process.env.CHROME_PATH||(process.platform==='darwin'
    ? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome' : '/usr/bin/chromium')
  browser=await chromium.launch({executablePath,chromiumSandbox:process.platform!=='linux'})
})
after(async()=>browser?.close())

async function fixture(t){
  const context=await browser.newContext({serviceWorkers:'block'})
  t.after(()=>context.close())
  let requests=0,clicks=0
  await context.route('**/*',route=>{
    requests++
    return route.fulfill({contentType:'text/html; charset=utf-8',body:'<!doctype html><body></body>'})
  })
  const page=await context.newPage()
  await page.exposeFunction('clicked',()=>clicks++)
  await page.goto(task.url)
  const check=async(html,options={})=>{
    await page.setContent('<body onclick="clicked()"><h1>Microsoft Rewards</h1><p>fake@example.test</p>'+html+
      '<a href="/activity">问答</a><button>搜索</button></body>')
    const progress={clicked:false},before=requests
    const result=await runMicrosoft(page,task,{day,today:()=>day,dry:false,progress,...options})
    assert.equal(progress.clicked,false)
    assert.equal(clicks,0)
    assert.equal(requests,before)
    assert.doesNotMatch(result.message,/example|@|private/i)
    return result
  }
  return {page,check}
}

test('Microsoft reads Chinese and English Daily Set progress without completing any activities',async t=>{
  const {check}=await fixture(t)
  const html='<h2>每日集(1/3 活动)</h2><p>已完成</p><h3>连续打卡 7/7</h3>'
  const pending=await check(html)
  assert.equal(pending.status,'action')
  assert.match(pending.message,/1\/3.*2 项/)
  assert.equal((await check(html,{dry:true})).status,'ready')
  assert.equal((await check('<p>Daily set</p><p>2 of 3 activities completed</p>')).status,'action')
  const streak=await check('<h2>Daily set streak</h2><p>3/7</p><button>Activity: 0/3 &gt;</button>')
  assert.equal(streak.status,'action')
  assert.match(streak.message,/0\/3/)
  assert.equal((await check('<h2>每日活动</h2><p>3/3</p>')).status,'already')
  assert.equal((await check('<div aria-label="Daily Set completed">✔</div>')).status,'already')
  assert.equal((await check('<div>You’ve completed today’s daily set!</div>')).status,'already')
})

test('Microsoft rejects unrelated, stale or incomplete evidence and waits for dashboard rendering',async t=>{
  const {check}=await fixture(t)
  const partial='<h2>每日集</h2><p>0/3 活动</p>'
  assert.equal((await check(partial,{today:()=> '2026-12-17'})).status,'failed')
  assert.equal((await check('<p>每日集已完成</p><script>setTimeout(()=>document.querySelector("p:last-of-type").textContent="每日集 2/3",100)</script>')).status,'action')
  const ambiguous='<h2>Daily set</h2><p>Completed</p><p>3/3</p><h2>Daily set streak 7/7</h2>'+
    '<p hidden>每日集已完成</p><p hidden aria-label="daily set completed">✓</p>'+
    '<p>Daily set 3/3 days</p><p>Yesterday’s daily set completed</p><p>每日集 3/3 天</p>'
  assert.equal((await check(ambiguous)).status,'failed')
  assert.equal((await check('<p>每日集已完成</p>'+partial)).status,'failed')
})

test('Microsoft guest, verification and URL checks precede daily progress',async t=>{
  const {page,check}=await fixture(t)
  const complete='<h2>Daily Set (3/3 activities)</h2>'
  assert.equal((await check('<button>登录</button>'+complete)).status,'login')
  assert.equal((await check('<p>Verify your identity</p>'+complete)).status,'login')
  assert.equal((await check('<input type="password">'+complete)).status,'login')
  for(const [url,status] of [
    ['https://login.live.com/oauth20_authorize.srf?private=1','login'],
    ['https://rewards.bing.com/about','login'],
    ['https://rewards.bing.com.example.test/dashboard','failed'],
    ['https://rewards.microsoft.com/redeem','failed'],
    ['https://rewards.microsoft.com/','already']
  ]){
    await page.goto(url)
    assert.equal((await check(complete)).status,status)
  }
})
