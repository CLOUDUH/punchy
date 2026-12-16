import {test} from 'node:test'
import assert from 'node:assert/strict'
import {mkdtemp,readFile,rm} from 'node:fs/promises'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {once} from 'node:events'
import {chromium} from 'playwright-core'
import {createApp} from '../server.mjs'

function fixture(){
  const sites={jd:'京东每日签到',taobao:'淘宝淘金币',aliyunDev:'阿里云开发者社区',microsoft:'Microsoft Rewards',epic:'Epic'}
  const results=Object.entries(sites).flatMap(([kind,name])=>[
    {kind,name,scenario:'正常',caseId:'normal',outcome:'success',expected:'success',clicks:['打开','模拟签到'],before:'待测试',after:'模拟完成',pass:true},
    ...['repeat','login','verify','rollover','guard'].map(caseId=>({
      kind,name,scenario:'中断',caseId,outcome:'failed',expected:'failed',clicks:[],before:'验证',after:'<停止>',pass:true
    }))
  ])
  const startedAt='2026-01-01T00:00:00Z'
  return {version:1,simulated:true,startedAt,finishedAt:startedAt,browser:'Chromium',offline:true,requests:0,
    passed:results.length,total:results.length,results}
}

test('settings simulation runs only on demand, shows traces, exports only test data and handles failures', {timeout:45000},async t=>{
  const dir=await mkdtemp(join(tmpdir(),'punchy-lab-ui-'))
  const app=createApp(dir,undefined,undefined,{dciPath:join(dir,'none'),simulate:()=>{throw Error('Unexpected live simulation')}})
  let browser
  t.after(async()=>{
    await browser?.close()
    await app.stop()
    await rm(dir,{recursive:true,force:true})
  })
  app.server.listen(0,'127.0.0.1')
  await once(app.server,'listening')
  const origin='http://127.0.0.1:'+app.server.address().port
  browser=await chromium.launch({executablePath:process.env.CHROME_PATH||'/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'})
  const page=await browser.newPage()
  page.setDefaultTimeout(6000)
  const unexpected=[],calls=[]
  page.on('pageerror',e=>unexpected.push(e.message))
  let payload=fixture(),waiting=Promise.withResolvers()
  await page.route('**/*',async route=>{
    const req=route.request(),url=new URL(req.url())
    if(url.origin!==origin||url.pathname.startsWith('/api/')&&!['/api/state','/api/simulate'].includes(url.pathname)){
      unexpected.push(req.url())
      return route.abort()
    }
    if(url.pathname!=='/api/simulate')return route.continue()
    calls.push([req.method(),req.postDataJSON(),req.headers()['x-punchy']])
    await waiting.promise
    return route.fulfill(payload?{json:{...payload,ignored:'private'}}:{status:409,json:{error:'浏览器使用中'}})
  })
  const click=name=>page.getByRole('button',{name,exact:true}).click()
  await page.goto(origin)
  await click('系统设置')
  const bark=page.locator('#bark input[name=url]')
  await bark.fill('unsaved')
  assert.equal(calls.length,0)
  const dialog=page.locator('dialog')
  await click('模拟点击测试')
  await dialog.getByText(/正在使用独立浏览器/).waitFor()
  waiting.resolve()
  await dialog.getByText('测试通过 · 30/30 项检查通过').waitFor()
  assert.deepEqual(calls,[['POST',{},'1']])
  assert.equal(await dialog.locator('details').count(),5)
  await dialog.locator('summary').first().click()
  const group=dialog.locator('details[open]')
  assert.match(await group.innerText(),/待测试 → 点击「打开」→「模拟签到」 → 模拟完成/)
  assert.match(await group.innerText(),/未点击 → <停止>\s+通过 · 已停止/)
  const exported=page.waitForEvent('download')
  await click('导出 JSON')
  assert.deepEqual(JSON.parse(await readFile(await (await exported).path(),'utf8')),payload)
  await click('关闭')
  assert.equal(await bark.inputValue(),'unsaved')
  assert.equal(await dialog.locator('details').count(),0)

  await page.setViewportSize({width:360,height:700})
  payload.results[6].pass=false
  payload.passed--
  await click('模拟点击测试')
  await dialog.getByText('测试未通过 · 29/30 项检查通过').waitFor()
  assert.match(await group.innerText(),/淘宝淘金币/)
  assert.equal(await dialog.evaluate(d=>d.scrollWidth<=d.clientWidth),true)
  await click('关闭')
  payload={...fixture(),requests:1}
  await click('模拟点击测试')
  await dialog.getByText(/离线隔离检查未通过/).waitFor()
  assert.match(await dialog.innerText(),/测试未通过/)
  await click('关闭')
  for(const problem of ['missing','duplicate','mismatch']){
    payload=fixture()
    if(problem==='missing'){payload.results.pop();payload.total--;payload.passed--}
    if(problem==='duplicate')payload.results[1]=payload.results[0]
    if(problem==='mismatch')payload.results[0].outcome='failed'
    await click('模拟点击测试')
    await dialog.getByText('测试报告不完整，请重新测试。').waitFor()
    assert.equal(await dialog.locator('footer').count(),0)
    await click('关闭')
  }
  payload=null
  await click('模拟点击测试')
  await dialog.getByText('浏览器使用中',{exact:true}).waitFor()
  assert.equal(await dialog.locator('footer').count(),0)
  await click('关闭')

  waiting=Promise.withResolvers()
  payload=fixture()
  const sent=page.waitForRequest(origin+'/api/simulate')
  await click('模拟点击测试')
  await sent
  await click('关闭')
  waiting.resolve()
  await page.waitForLoadState('networkidle')
  assert.equal(await dialog.isVisible(),false)
  assert.equal(calls.length,8)
  assert.deepEqual(unexpected,[])
})
