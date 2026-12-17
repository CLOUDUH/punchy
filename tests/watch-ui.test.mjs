import {test} from 'node:test'
import assert from 'node:assert/strict'
import {chromium} from 'playwright-core'
import {mkdtemp,readFile,rm} from 'node:fs/promises'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {once} from 'node:events'
import {createApp} from '../server.mjs'
import {Engine} from '../engine.mjs'
import {local} from '../model.mjs'

test('browser login once, first run, next scheduled run after restart and unattended third day',{timeout:90000},async t=>{
  const dir=await mkdtemp(join(tmpdir(),'punchy-view-'))
  t.mock.timers.enable({apis:['Date'],now:Date.parse('2026-12-16T08:29:00+08:00')})
  let app,browser,engine,origin,logins=0
  const errors=[],clicks=[]
  t.after(async()=>{
    await browser?.close()
    await app?.stop()
    await rm(dir,{recursive:true,force:true})
  })
  // Only intercept the target site. Punchy's HTTP server, browser profile,
  // scheduler, UI, clicks and streaming response all use production code.
  const setup=async context=>context.route('**/*',async route=>{
    const req=route.request(),url=new URL(req.url())
    const {day}=local('Asia/Shanghai')
    if(url.origin!=='https://fixture.test')return route.abort()
    const signedIn=(await req.headerValue('cookie'))?.includes('sid=local-test')
    if(url.pathname==='/auth'){
      logins++
      return route.fulfill({headers:{'set-cookie':'sid=local-test; Path=/; Secure; HttpOnly'},body:'ok'})
    }
    if(!signedIn)return route.fulfill({contentType:'text/html; charset=utf-8',
      body:`<button style="width:140px;height:60px" onclick="fetch('/auth').then(()=>location.reload())">请先登录</button>`})
    if(url.pathname==='/check'&&req.method()==='POST'){
      clicks.push(day)
      return route.fulfill({body:'ok'})
    }
    const body=clicks.includes(day)?'<span>今日已签到</span>':
      `<button style="font-size:20px;padding:10px 36px;background:#046253;color:white;border:0;border-radius:8px" onclick="fetch('/check',{method:'POST'}).then(()=>location.reload())">签到</button>`
    return route.fulfill({contentType:'text/html; charset=utf-8',body})
  })
  const restart=async()=>{
    await app?.stop()
    engine=new Engine(dir,{setup,resolve:async()=>undefined})
    app=createApp(dir,engine,undefined,{dciPath:join(dir,'missing')})
    app.server.listen(0,'127.0.0.1')
    await once(app.server,'listening')
    origin='http://127.0.0.1:'+app.server.address().port
  }
  await restart()
  browser=await chromium.launch({executablePath:process.env.CHROME_PATH||'/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'})
  const page=await browser.newPage({viewport:{width:1100,height:840}})
  page.setDefaultTimeout(16000)
  page.on('pageerror',err=>errors.push(err.message))
  page.on('dialog',dialog=>dialog.accept())
  const click=name=>page.getByRole('button',{name,exact:true}).click()
  const snap=async name=>{if(process.env.PREVIEW_DIR)await page.screenshot({path:join(process.env.PREVIEW_DIR,name+'.png')})}
  const verify=async name=>{
    await page.locator('.watch footer [data-action=close]').filter({hasText:'知道了'}).waitFor()
    assert.equal(await page.locator('.watch .success').count(),1,await page.locator('dialog').innerText())
    assert.deepEqual(await page.locator('#stages li').evaluateAll(rows=>rows.map(x=>x.dataset.stage)),['opened','ready','clicked','verified'])
    assert.match(await page.locator('#planHint').innerText(),/已启用.*下次执行/)
    await page.waitForFunction(()=>[...document.querySelectorAll('#stages img')].some(img=>img.src.startsWith('blob:')&&img.naturalWidth>0))
    assert.ok(await page.locator('dialog').evaluate(el=>el.scrollWidth<=el.clientWidth))
    await snap(name)
    await click('知道了')
    assert.equal(await page.locator('dialog img').count(),0)
    await page.locator('.task:has-text("每日签到") [role=switch][aria-checked=true]').waitFor()
    assert.ok(await page.locator('.task:has-text("每日签到") [data-action=run]').isDisabled())
    await app.tick()
  }
  await page.goto(origin)
  await page.locator('.heading [data-action=new]').click()
  await page.locator('[data-kind=custom]').click()
  for(const [name,value] of Object.entries({name:'每日签到',url:'https://fixture.test/',success:'今日已签到',jitter:'0'})){
    await page.locator('#editor [name='+name+']').fill(value)
  }
  await click('保存并登录')
  const screen=page.locator('#screen[src]')
  await screen.waitFor()
  const box=await screen.boundingBox()
  await page.mouse.click(box.x+52*box.width/1200,box.y+24*box.height/800)
  await engine.current().getByText('签到',{exact:true}).waitFor()
  await click('保存并自动打卡')
  await verify('first-run')
  assert.deepEqual(clicks,['2026-12-16'])

  await page.goto('about:blank')
  t.mock.timers.tick(86400000)
  await restart()
  await page.setViewportSize({width:375,height:790})
  await page.goto(origin)
  await click('观看定时打卡')
  await page.getByText(/等待 2026-12-17 08:30 自动执行/).waitFor()
  await app.tick()
  assert.equal(clicks.length,1)
  t.mock.timers.tick(60000)
  await app.tick()
  await verify('scheduled')
  assert.deepEqual(clicks,['2026-12-16','2026-12-17'])
  await page.close()
  t.mock.timers.tick(86400000)
  await app.tick()
  await app.tick()
  assert.deepEqual(clicks,['2026-12-16','2026-12-17','2026-12-18'])
  assert.equal(logins,1)
  const db=await readFile(join(dir,'db.json'),'utf8')
  assert.deepEqual(JSON.parse(db).history.map(x=>x.trigger),['auto','auto','manual'])
  assert.doesNotMatch(db,/local-test|blob:|\/9j\//)
  assert.deepEqual(errors,[])
})

test('115 watcher and dashboard follow a delayed confirmation without another submission',async t=>{
  t.mock.timers.enable({apis:['Date'],now:Date.parse('2026-12-17T07:15:00+08:00')})
  const dir=await mkdtemp(join(tmpdir(),'punchy-verify-view-'))
  const calls=[]
  const app=createApp(dir,{
    async run(task,options){
      calls.push([options.dry,!!options.verifyOnly])
      return {status:options.verifyOnly?'already':'unknown',message:'fixture'}
    },
    async shutdown(){}
  },undefined,{dciPath:join(dir,'empty')})
  let browser
  t.after(async()=>{
    await browser?.close()
    await app.stop()
    await rm(dir,{recursive:true,force:true})
  })
  app.server.listen(0,'127.0.0.1')
  await once(app.server,'listening')
  browser=await chromium.launch({executablePath:process.env.CHROME_PATH||'/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'})
  const page=await browser.newPage({viewport:{width:390,height:800}})
  page.on('dialog',dialog=>dialog.accept())
  await page.goto('http://127.0.0.1:'+app.server.address().port)
  const task=page.locator('.task').filter({hasText:'好运天天见'})
  await task.locator('[data-action=toggle]').click()
  await task.locator('[aria-checked=true]').waitFor()
  await task.locator('[data-action=run]').click()
  await page.locator('#runStatus .verifying').waitFor()
  await task.locator('.verifying').waitFor()
  assert.match(await task.innerText(),/下次核对/)
  assert.ok(await task.locator('[data-action=run]').isDisabled())
  t.mock.timers.tick(30000)
  await app.tick()
  await page.locator('#runStatus .already').waitFor({timeout:18000})
  assert.match(await page.locator('#outcome').innerText(),/自动核对已确认/)
  await page.getByRole('button',{name:'知道了'}).click()
  await task.locator('.done').waitFor()
  assert.ok(await task.locator('[data-action=run]').isDisabled())
  assert.deepEqual(calls,[[false,false],[true,true]])
})
