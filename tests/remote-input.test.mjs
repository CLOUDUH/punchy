import {test} from 'node:test'
import assert from 'node:assert/strict'
import {once} from 'node:events'
import {mkdtemp,rm} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {chromium} from 'playwright-core'
import {Engine,executablePath} from '../engine.mjs'
import {createApp} from '../server.mjs'

test('remote viewer relays mouse drags, individual taps and scrolling on a scaled local drawing pad',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'punchy-input-'))
  const url='https://fixture.test/drawing'
  const body=`<!doctype html><body style="margin:0;height:1800px">
    <button style="width:160px;height:80px">Tap</button>
    <div style="width:840px;height:260px;background:silver"></div>
    <script>
      window.taps=0
      window.events=[]
      document.querySelector('button').onclick=()=>taps++
      const pad=document.querySelector('div')
      for(const name of ['pointerdown','pointermove','pointerup']){
        pad.addEventListener(name,e=>{
          if(e.buttons || name==='pointerup')events.push([name,e.clientX,e.clientY])
        })
      }
    </script>`
  const engine=new Engine(dir,{
    resolve:async()=>undefined,
    setup:ctx=>ctx.route('**/*',route=>route.request().url()===url?
      route.fulfill({contentType:'text/html',body}):route.abort())
  })
  const app=createApp(dir,engine,undefined,{dciPath:join(dir,'missing')})
  let browser
  t.after(async()=>{
    await browser?.close()
    await app.stop()
    await rm(dir,{recursive:true,force:true})
  })
  app.server.listen(0,'127.0.0.1')
  await once(app.server,'listening')
  const origin='http://127.0.0.1:'+app.server.address().port
  const saved=await fetch(origin+'/api/save',{method:'POST',
    headers:{origin,'x-punchy':'1','content-type':'application/json'},
    body:JSON.stringify({kind:'custom',url,name:'画板',times:['08:00'],days:[1],steps:[{type:'text',value:'Tap'}],success:'Done'})})
  assert.equal(saved.status,200)
  browser=await chromium.launch({executablePath})
  const page=await browser.newPage({viewport:{width:600,height:890},hasTouch:true})
  await page.goto(origin)
  await page.locator('.task').filter({hasText:'画板'}).locator('[data-action=open]').click()
  const img=page.locator('#screen[src]')
  await img.waitFor()
  assert.equal(await img.evaluate(el=>getComputedStyle(el).touchAction),'none')
  const box=await img.boundingBox()
  const point=(x,y)=>[box.x+x*box.width/1200,box.y+y*box.height/800]
  const pad=engine.current()
  await page.mouse.click(...point(50,40))
  await pad.waitForFunction(()=>taps===1)
  await page.touchscreen.tap(...point(80,40))
  await pad.waitForFunction(()=>taps===2)
  await page.mouse.move(...point(120,120))
  await page.mouse.down()
  await page.mouse.move(...point(290,150))
  await pad.waitForFunction(()=>events.some(([name])=>name==='pointermove'))
  await page.mouse.move(...point(540,210))
  await page.mouse.up()
  await pad.waitForFunction(()=>events.some(([name])=>name==='pointerup'))
  const rows=await pad.evaluate(()=>events)
  assert.deepEqual(rows.filter(([name])=>name!=='pointermove').map(r=>r[0]),['pointerdown','pointerup'])
  for(const [[,x,y],a,b] of [[rows[0],120,120],[rows.at(-1),540,210]]){
    assert.ok(Math.abs(x-a)<5 && Math.abs(y-b)<5)
  }
  await page.mouse.wheel(0,200)
  await pad.waitForFunction(()=>scrollY>0)
  assert.equal(await pad.evaluate(()=>taps),2)
  for(const type of ['down','move','up']){
    await assert.rejects(engine.input({type,x:-1,y:42}),/坐标/)
  }
})
