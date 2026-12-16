import assert from 'node:assert/strict'
import {test,before,after} from 'node:test'
import {chromium} from 'playwright-core'
import {aliyunSite,runAliyun} from '../aliyun.mjs'

let browser
const task = {kind:'aliyun',url:aliyunSite.url}
const day = '2026-12-16'
before(async()=>{
  browser=await chromium.launch({executablePath:process.env.CHROME_PATH || (process.platform==='darwin'
    ? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome' : '/usr/bin/chromium')})
})
after(async()=>browser?.close())

// Intercept all traffic. The guest text and page title were observed on the
// public activity. The authenticated variants are synthetic contract tests.
async function fixture(t) {
  const page=await browser.newPage()
  t.after(()=>page.close())
  await page.route('**/*',route=>route.fulfill({contentType:'text/html; charset=utf-8',body:'<!doctype html><body></body>'}))
  await page.goto(task.url)
  const show=body=>page.setContent('<title>好运签</title><body onclick="window.clicks++"><script>window.clicks=0</script>'+body+'</body>')
  const run=options=>runAliyun(page,task,{dry:false,day,progress:{clicked:false},today:()=>day,...options})
  return {page,show,run,clicks:()=>page.evaluate(()=>window.clicks)}
}

test('Alipan distinguishes the guest landing page, mobile-only state and login from proof of attendance',async t=>{
  const {page,show,run,clicks}=await fixture(t)
  for(const text of ['登录即可解锁以下福利 每日登录，必得奖励','前往阿里云盘 App 解锁每日福利','请在 App 内完成签到']) {
    await show('<p>'+text+'</p><button>签到</button>')
    const result=await run()
    assert.equal(result.status,'failed')
    assert.match(result.message,/App/)
    assert.equal(await clicks(),0)
  }
  await show('<p>请先登录</p><button>签到</button>')
  assert.equal((await run()).status,'login')
  await page.goto(aliyunSite.loginUrl)
  assert.equal((await run()).status,'login')
})

test('Alipan checks day, URL and unique button identity, rejecting promotion and form targets',async t=>{
  const {page,show,run,clicks}=await fixture(t)
  for(const body of [
    '<p>签到日期：2026年12月15日</p><p>今日已签到</p>',
    '<button>签到</button><button>立即签到</button>',
    '<button aria-label="签到">开通会员</button>',
    '<form><button>签到</button></form>',
    '<a role="button" href="/buy">签到</a>'
  ]) {
    await show(body)
    assert.equal((await run()).status,'failed')
    assert.equal(await clicks(),0)
  }
  await show('<button>签到</button>')
  assert.equal((await run({today:()=> '2026-12-17'})).status,'failed')
  for(const url of ['https://pages.alipan.com/other','https://pages.alipan.com.example.test/mobile-page/web/dailycheck.html']) {
    await page.goto(url)
    await show('<button>签到</button>')
    assert.equal((await run()).status,'failed')
    assert.equal(await clicks(),0)
  }
})

test('Alipan never clicks on a dry run, confirms explicit current-day success and avoids duplicates',async t=>{
  const {show,run,clicks}=await fixture(t)
  await show('<div>签到日期：2026-12-16</div><span hidden>今日已签到</span><div>昨天已签到</div>'+
    '<button onclick="this.textContent=\'今日已签到\'">立即签到</button><button>领取奖励</button>')
  assert.equal((await run({dry:true})).status,'ready')
  assert.equal(await clicks(),0)
  const progress={clicked:false}
  assert.equal((await run({progress})).status,'success')
  assert.equal(progress.clicked,true)
  assert.equal(await clicks(),1)
  assert.equal((await run()).status,'already')
  assert.equal(await clicks(),1)
})

test('Alipan preserves uncertain status when a click leads to verification',async t=>{
  const {show,run,clicks}=await fixture(t)
  await show('<button onclick="this.textContent=\'安全验证\'">立即签到</button>')
  assert.equal((await run()).status,'unknown')
  assert.equal(await clicks(),1)
})
