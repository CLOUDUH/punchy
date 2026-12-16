import test from 'node:test'
import assert from 'node:assert/strict'
import {once} from 'node:events'
import {mkdtemp,readFile,rm} from 'node:fs/promises'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {chromium} from 'playwright-core'
import {createApp} from '../server.mjs'
import {executablePath} from '../engine.mjs'

test('demo page runs the five offline templates, exports traces and stops on verification',{timeout:90000},async t=>{
  const dir=await mkdtemp(join(tmpdir(),'punchy-demo-ui-'))
  const app=createApp(dir,undefined,undefined,{dciPath:join(dir,'none')})
  let browser
  t.after(async()=>{
    await browser?.close()
    await app.stop()
    await rm(dir,{recursive:true,force:true})
  })
  app.server.listen(0,'127.0.0.1')
  await once(app.server,'listening')
  const origin='http://127.0.0.1:'+app.server.address().port
  browser=await chromium.launch({executablePath})
  const page=await browser.newPage({viewport:{width:1260,height:880},serviceWorkers:'block'})
  page.setDefaultTimeout(10000)
  const unexpected=[],calls=[]
  page.on('pageerror',error=>unexpected.push(error.message))
  await page.context().route('**/*',route=>{
    const req=route.request(),url=new URL(req.url())
    if(url.origin!==origin||url.pathname.startsWith('/api/')&&!['/api/demo-templates','/api/demo'].includes(url.pathname)){
      unexpected.push(req.url())
      return route.abort()
    }
    if(url.pathname==='/api/demo')calls.push(req.postDataJSON())
    return route.continue()
  })
  const selected=page.locator('button[data-kind][aria-pressed=true]')
  const scenario=page.locator('#scenario')
  const done=page.locator('#output[data-status=done]')
  const fits=async()=>assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=360))
  async function run(button){
    const [response]=await Promise.all([
      page.waitForResponse(origin+'/api/demo',{timeout:30000}),
      page.locator(button).click()
    ])
    assert.equal(response.status(),200)
    const report=await response.json()
    assert.equal(report.offline,true)
    assert.equal(report.requests,0)
    await done.waitFor({timeout:20000})
    // Select a two-step result to pause autoplay and inspect the intermediate frame.
    if(button==='#runAll'){
      await page.locator('button[data-kind=aliyunDev]').click()
      assert.equal(await done.locator('button[data-frame]').count(),3)
      await done.locator('button[data-frame="1"]').click()
      const mid=report.results.find(r=>r.kind==='aliyunDev').frames[1]
      assert.ok((await done.locator('img').getAttribute('alt')).includes(mid.state))
    }
    const image=done.locator('img').first()
    await image.waitFor()
    assert.ok(await image.evaluate(async img=>{await img.decode();return img.naturalWidth>0}))
    return report.results
  }
  await page.goto(origin+'/demo')
  assert.equal(await selected.getAttribute('data-kind'),'jd')
  assert.equal(await page.locator('button[data-kind]').count(),5)
  assert.deepEqual(await scenario.locator('option').evaluateAll(opts=>opts.map(o=>o.value).sort()),
    ['guard','login','normal','repeat','rollover','verify'])
  assert.equal(calls.length,0)
  const rows=await run('#runAll')
  assert.deepEqual(rows.map(r=>r.kind).sort(),['aliyunDev','epic','jd','microsoft','taobao'])
  assert.ok(rows.every(r=>r.caseId==='normal'&&r.pass&&r.outcome==='success'))
  assert.equal(rows.flatMap(r=>r.clicks).length,7)
  const [download]=await Promise.all([page.waitForEvent('download'),page.locator('#export').click()])
  const exported=JSON.parse(await readFile(await download.path(),'utf8'))
  assert.deepEqual(exported.results,rows.map(({frames,...trace})=>trace))
  assert.doesNotMatch(JSON.stringify(exported),/iVBORw0KGgo/)

  await page.setViewportSize({width:360,height:720})
  await fits()
  await page.locator('#reset').click()
  assert.equal(await done.count(),0)
  await page.locator('button[data-kind=epic]').click()
  assert.equal(await selected.getAttribute('data-kind'),'epic')
  assert.equal(new URL(page.url()).hash,'#epic')
  await scenario.selectOption('verify')
  const verified=await run('#run')
  assert.equal(verified.length,1)
  assert.equal(verified[0].outcome,'login')
  assert.deepEqual(verified[0].clicks,[])
  assert.match(await done.innerText(),/0 次点击/)
  await fits()
  await page.locator('#reset').click()
  assert.equal(await done.count(),0)
  assert.deepEqual(calls,[{kind:'all',caseId:'normal'},{kind:'epic',caseId:'verify'}])
  assert.deepEqual(unexpected,[])
})
