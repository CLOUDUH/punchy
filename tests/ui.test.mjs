import {test} from 'node:test'
import assert from 'node:assert/strict'
import {chromium} from 'playwright-core'
import {mkdtemp,rm} from 'node:fs/promises'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {once} from 'node:events'
import {createApp} from '../server.mjs'
import {Engine} from '../engine.mjs'

test('dashboard: onboarding, custom task, interactive login, check, click, history, mobile and settings', {timeout:90000}, async t=>{
  const dir=await mkdtemp(join(tmpdir(),'punchy-ui-'))
  const engine=new Engine(dir,{setup:context=>context.route('**/*',route=>route.fulfill({
    contentType:'text/html; charset=utf-8',body:`<button id="auth" onclick="localStorage.login=1; location.reload()">登录</button>
    <button id="sign" onclick="localStorage.check=1; location.reload()">签到</button>
    <script>if(localStorage.check) document.body.textContent="今日已签到";else document.getElementById(localStorage.login?'auth':'sign').remove()</script>`
  }))})
  const app=createApp(dir,engine)
  t.after(async()=>{await app.stop();await rm(dir,{recursive:true,force:true})})
  app.server.listen(0,'127.0.0.1')
  await once(app.server,'listening')
  const browser=await chromium.launch({executablePath:process.env.CHROME_PATH||'/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'})
  t.after(()=>browser.close())
  const page=await browser.newPage({viewport:{width:1350,height:850}})
  page.setDefaultTimeout(12000)
  const errors=[]
  page.on('pageerror',e=>errors.push(e.message))
  page.on('console',m=>{if(m.type()==='error')errors.push(m.text())})
  page.on('dialog',d=>d.accept())
  const click=name=>page.getByRole('button',{name,exact:true}).click()
  const fill=(name,v)=>page.locator('[name="'+name+'"]').fill(v)
  const snap=async(name)=>{if(process.env.PREVIEW_DIR)await page.screenshot({path:join(process.env.PREVIEW_DIR,name+'.png'),fullPage:true})}
  await page.goto('http://127.0.0.1:'+app.server.address().port)
  await fill('code',app.setupCode)
  await fill('password','not-real-test')
  await fill('confirm','not-real-test')
  await click('设置并进入')
  await page.locator('.hero').waitFor()
  await page.waitForTimeout(300)
  await snap('dashboard')
  await page.setViewportSize({width:390,height:844})
  await page.waitForTimeout(350)
  await snap('mobile')
  await click('新建任务')
  await page.getByText('通用网页').click()
  await fill('name','示例站点')
  await fill('url','https://checkin.test/')
  await fill('success','今日已签到')
  await click('添加步骤')
  await page.locator('.step select').last().selectOption('wait')
  await page.locator('.step input').last().fill('今日已签到')
  await snap('editor')
  await click('保存任务')
  const task=page.locator('.task').filter({hasText:'示例站点'})
  await task.waitFor()
  assert.equal(await page.evaluate(()=>document.body.scrollWidth),390)
  await page.setViewportSize({width:1280,height:960})
  await task.getByRole('button',{name:'登录网站',exact:true}).click()
  await page.locator('#screen[src]').waitFor()
  assert.equal(await page.locator('#origin').innerText(),'https://checkin.test')
  await snap('remote')
  const screen=await page.locator('#screen').boundingBox()
  await page.mouse.click(screen.x+22*screen.width/1200,screen.y+18*screen.height/800)
  await page.waitForTimeout(500)
  assert.equal(await engine.current().evaluate(()=>localStorage.login),'1')
  await click('保存登录并关闭')
  await page.getByText('登录状态已保存').waitFor()
  await task.getByRole('button',{name:'检查状态',exact:true}).click()
  await page.locator('dialog .badge,dialog .error:not([hidden])').waitFor()
  assert.equal(await page.locator('dialog .badge').count(),1,await page.locator('dialog').innerText())
  assert.equal(await page.locator('dialog .ready').count(),1,await page.locator('dialog').innerText())
  await click('知道了')
  await task.getByRole('button',{name:'立即执行',exact:true}).click()
  await page.locator('dialog .success').waitFor()
  await click('知道了')
  await task.getByRole('button',{name:'记录',exact:true}).click()
  await page.locator('.event .success').waitFor()
  await click('系统设置')
  await page.locator('[name=zone]').selectOption('UTC')
  await click('保存设置')
  await page.getByText('设置已保存').waitFor()
  await click('任务看板')
  await task.getByRole('button',{name:'编辑',exact:true}).click()
  await click('删除任务')
  await task.waitFor({state:'detached'})
  assert.deepEqual(errors,[])
})
