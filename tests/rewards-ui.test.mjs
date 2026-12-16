import {test} from 'node:test'
import assert from 'node:assert/strict'
import {once} from 'node:events'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {mkdtemp,rm} from 'node:fs/promises'
import {chromium} from 'playwright-core'
import {createApp} from '../server.mjs'

test('rewards dashboard: batch activation, signed-in checks, verified links, reminders and digest controls',{timeout:60000},async t=>{
  const dir=await mkdtemp(join(tmpdir(),'punchy-reward-ui-'))
  const opened=[],checks=[],errors=[]
  let browser,screen,complete=false
  const engine={
    async open(task){opened.push(task.kind)},
    async shot(){return screen},async close(){},async shutdown(){},
    async run(task){
      checks.push(task.kind)
      return complete?{status:'already',message:'今日已签到'}:{status:'action',message:'请在网站完成签到'}
    }
  }
  const game={
    id:'demo',status:'ACTIVE',offerType:'BASE_GAME',productSlug:'example',
    title:'A & B <example> '+ 'x'.repeat(66),
    price:{totalPrice:{originalPrice:100,discountPrice:0}},
    promotions:{promotionalOffers:[{promotionalOffers:[{
      startDate:'2020-01-01T00:00:00Z',endDate:'2090-01-01T00:00:00Z',
      discountSetting:{discountType:'PERCENTAGE',discountPercentage:0}
    }]}]}
  }
  const app=createApp(dir,engine,async()=>false,{
    fetchFeed:async()=>({data:{Catalog:{searchStore:{elements:[game]}}}})
  })
  t.after(async()=>{
    await browser?.close()
    await app.stop()
    await rm(dir,{recursive:true,force:true})
  })
  app.server.listen(0,'127.0.0.1')
  await once(app.server,'listening')
  browser=await chromium.launch({executablePath:process.env.CHROME_PATH||'/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'})
  const page=await browser.newPage({viewport:{width:375,height:812}})
  page.setDefaultTimeout(9000)
  page.on('pageerror',e=>errors.push(e.message))
  page.on('dialog',async d=>{errors.push(d.message());await d.dismiss()})
  screen=await page.screenshot({type:'jpeg'})
  const snap=async name=>{if(process.env.PREVIEW_DIR)await page.screenshot({path:join(process.env.PREVIEW_DIR,name+'.png'),fullPage:!await page.locator('dialog').isVisible()})}
  const card=kind=>page.locator('.task:has(.site-'+kind+')')
  const click=name=>page.getByRole('button',{name,exact:true}).click()
  const newTask=()=>page.locator('.heading [data-action=new]').click()
  const enabled=kind=>card(kind).locator('[role=switch]').getAttribute('aria-checked')
  await page.goto('http://127.0.0.1:'+app.server.address().port)
  await newTask()
  const dialog=page.locator('dialog')
  await snap('rewards-mobile')
  await dialog.locator('[data-kind=epic]').click()
  assert.equal(await dialog.locator('[name=time]').inputValue(),'08:30')
  assert.equal(await dialog.locator('[name=jitter]').inputValue(),'30')
  await click('保存并启用')
  await card('epic').waitFor()
  assert.equal(await enabled('epic'),'true')
  assert.equal(await card('epic').locator('[data-action=open]').count(),0)
  await newTask()
  assert.match(await dialog.locator('[data-action=addRewards]').innerText(),/补齐 4 项/)
  await dialog.locator('[data-action=addRewards]').click()
  await card('microsoft').waitFor()
  assert.equal(await enabled('aliyunDev'),'true')
  assert.equal(await enabled('taobao'),'true')
  for(const kind of ['jd','microsoft'])assert.equal(await enabled(kind),'false')
  assert.equal(await card('epic').count(),1)
  assert.equal(await card('v2ex').count(),0)
  assert.deepEqual(opened,[])
  for(const kind of ['epic','aliyunDev','taobao']){
    const task=card(kind)
    if(await task.locator('[data-action=run]').count())await task.locator('[data-action=run]').click()
    await task.locator('.badge.action').waitFor()
  }
  const links=kind=>card(kind).getByRole('link').evaluateAll(items=>items.map(a=>a.href))
  assert.deepEqual(await links('epic'),['https://store.epicgames.com/zh-CN/p/example'])
  assert.deepEqual(await links('aliyunDev'),['https://developer.aliyun.com/mission','https://developer.aliyun.com/score'])
  assert.deepEqual(await links('taobao'),['https://huodong.taobao.com/wow/z/tbhome/pc-growth/tao-coin'])
  assert.equal(await card('taobao').locator('[data-action=open]').count(),0)
  assert.match(await card('epic').innerText(),/北京时间截止/)
  await card('jd').getByRole('button',{name:'登录并检查'}).click()
  await page.locator('#screen[src]').waitFor()
  await click('保存并检查')
  await dialog.waitFor({state:'hidden'})
  assert.deepEqual(opened,['jd'])
  assert.deepEqual(checks,['jd'])
  assert.equal(await enabled('jd'),'true')
  // A check before today's scheduled time is recorded in history only.
  if(!await card('jd').locator('.badge.action').count())await card('jd').locator('[data-action=run]').click()
  await card('jd').getByRole('button',{name:'打开处理'}).waitFor()
  assert.deepEqual(await links('jd'),['https://interact.jd.com/'])
  // Stub the entire opened tab. Headless Chromium may leave the parent in
  // focus, so also emulate foreground transitions explicitly.
  await page.context().route('https://**/*',route=>route.fulfill({body:'offline'}))
  const before=checks.length
  const received=page.waitForResponse(r=>r.url().endsWith('/api/run')&&r.request().postDataJSON().afterVisit)
  const popup=page.waitForEvent('popup')
  await card('jd').getByRole('link').click()
  await (await popup).close()
  await page.bringToFront()
  await page.evaluate(()=>{
    for(const event of ['blur','focus','blur','focus'])window.dispatchEvent(new Event(event))
  })
  assert.equal((await received).status(),200)
  assert.equal(checks.length,before+1)
  assert.equal(await page.locator('.score strong').innerText(),'0')
  await page.locator('[data-filter=action]').click()
  assert.equal(await page.locator('.task').count(),4)
  assert.equal(await page.evaluate(()=>document.body.scrollWidth),375)
  await page.evaluate(()=>window.scrollTo(0,0))
  await snap('rewards-actions')
  await card('aliyunDev').getByRole('button',{name:'标为已处理'}).click()
  await card('aliyunDev').waitFor({state:'detached'})
  complete=true
  await card('jd').getByRole('button',{name:'立即检查'}).click()
  await card('jd').waitFor({state:'detached'})
  assert.equal(await page.locator('.score strong').innerText(),'1')
  await click('全部')
  await card('aliyunDev').locator('.badge.handled').waitFor()
  await page.setViewportSize({width:1280,height:940})
  await newTask()
  assert.ok(await dialog.locator('[data-action=addRewards]').isDisabled())
  await snap('rewards-desktop')
  await page.keyboard.press('Escape')
  await click('系统设置')
  const bark=page.locator('#bark')
  await bark.locator('[name=url]').fill('https://bark.example.test/mock-key')
  await bark.locator('[name=events][value=action]').check()
  await click('保存推送')
  await page.getByText('Bark 推送设置已保存').waitFor()
  await page.reload()
  await click('系统设置')
  await bark.waitFor()
  assert.deepEqual(await bark.locator('[name=events]:checked').evaluateAll(items=>items.map(x=>x.value)),['action'])
  assert.deepEqual(errors,[])
})
