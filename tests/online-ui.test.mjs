import test from 'node:test'
import assert from 'node:assert/strict'
import {once} from 'node:events'
import {mkdtemp,readFile,rm} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {chromium} from 'playwright-core'
import {executablePath} from '../engine.mjs'
import {onlineSites} from '../online.mjs'
import {createApp} from '../server.mjs'

test('official tools and pins stay in settings, separate from tasks, logins and results',{timeout:60000},async t=>{
  const dir=await mkdtemp(join(tmpdir(),'punchy-online-ui-'))
  const game={title:'Fixture & <b>game</b>',url:'https://store.epicgames.com/zh-CN/p/fixture',
    endsAt:new Date(Date.now()+86400000).toISOString()}
  const epicOffers=t.mock.fn(async()=>({checkedAt:new Date().toISOString(),offers:[game]}))
  const app=createApp(dir,undefined,undefined,{dciPath:join(dir,'none'),epicOffers})
  let browser
  t.after(async()=>{
    await browser?.close()
    await app.stop()
    await rm(dir,{recursive:true,force:true})
  })
  const read=async()=>JSON.parse(await readFile(join(dir,'db.json'),'utf8'))
  const initial=await read()
  app.server.listen(0,'127.0.0.1')
  await once(app.server,'listening')
  const origin='http://127.0.0.1:'+app.server.address().port
  browser=await chromium.launch({executablePath})
  const page=await browser.newPage({viewport:{width:1260,height:880},serviceWorkers:'block'})
  page.setDefaultTimeout(10000)
  const unexpected=[],calls=[]
  page.on('pageerror',error=>unexpected.push(error.message))
  // Inspect destinations without sending the browser to any external site.
  await page.context().route('**/*',route=>{
    const req=route.request(),url=new URL(req.url())
    if(url.origin!==origin||url.pathname.startsWith('/demo')||
      (url.pathname.startsWith('/api/')&&!['/api/state','/api/pin','/api/epic-offers'].includes(url.pathname))){
      unexpected.push(req.url())
      return route.abort()
    }
    if(['/api/pin','/api/epic-offers'].includes(url.pathname))calls.push(req.postDataJSON())
    return route.continue()
  })
  await page.goto(origin)
  const dialog=page.locator('dialog[open]'),panel=page.locator('dialog.online[open]')
  const pin=panel.locator('[data-action=pin]'),cards=dialog.locator('article[data-online]')
  const settings=()=>page.getByRole('button',{name:'系统设置'}).click()
  const tools=()=>page.getByRole('button',{name:'官网工具'}).click()
  const fits=async()=>{
    const size=await dialog.evaluate(d=>({panel:d.className,scroll:d.scrollWidth,width:d.clientWidth,
      document:document.documentElement.scrollWidth,viewport:innerWidth}))
    assert.ok(size.scroll<=size.width&&size.document<=size.viewport,JSON.stringify(size))
  }
  async function open(kind){
    await tools()
    assert.equal(await cards.count(),5)
    assert.equal(await dialog.locator('.success,.done,[data-action=run],[data-action=open],[data-action=template]').count(),0)
    assert.match(await dialog.innerText(),/不参与自动打卡/)
    await fits()
    await dialog.locator('button[data-kind='+kind+']').click()
    await pin.waitFor()
    const links=panel.locator('.official-links a')
    assert.deepEqual(await links.evaluateAll(items=>items.map(a=>a.href)),onlineSites[kind].links.map(l=>l.url))
    assert.ok(await links.evaluateAll(items=>items.every(a=>a.target==='_blank'&&
      a.relList.contains('noopener')&&a.relList.contains('noreferrer'))))
    const qr=panel.locator('img.official-qr').first()
    await qr.waitFor()
    assert.equal(await qr.evaluate(img=>img.src),origin+'/qr/'+kind+'/0.svg')
    assert.ok(await qr.evaluate(async img=>{await img.decode();return img.naturalWidth>0}))
    assert.equal(await panel.locator('input[type=password],.success,.done').count(),0)
    await fits()
  }
  const close=()=>dialog.locator('[data-action=close]').click()
  const taskTotal=page.locator('.heading h1 small')
  await taskTotal.waitFor()
  const before=await taskTotal.innerText()
  await page.locator('.heading [data-action=new]').click()
  const grid=dialog.locator('.choices')
  assert.equal(await grid.count(),1)
  assert.equal(await grid.evaluate(g=>getComputedStyle(g).display),'grid')
  assert.deepEqual(await grid.locator('button[data-kind]').evaluateAll(buttons=>buttons.map(b=>b.dataset.kind)),
    ['115','v2ex','fnos','aliyun','iqiyi','custom'])
  assert.doesNotMatch(await dialog.innerText(),/离线演示|官网工具/)
  await close()
  await settings()
  const zone=page.locator('[name=zone]')
  await zone.selectOption('UTC')
  await open('taobao')
  await pin.click()
  await cards.first().waitFor()
  assert.match(await cards.first().innerText(),/淘宝淘金币[\s\S]+已固定/)
  await close()
  assert.equal(await zone.inputValue(),'UTC')
  await page.reload()
  await taskTotal.waitFor()
  assert.equal(await taskTotal.innerText(),before)
  assert.equal(await page.locator('#rows [data-online]').count(),0)
  await settings()
  await tools()
  assert.match(await cards.first().innerText(),/淘宝淘金币[\s\S]+已固定/)
  await cards.first().locator('[data-action=onlinePanel]').click()
  assert.equal(await pin.innerText(),'取消固定')
  await pin.click()
  await cards.first().waitFor()
  assert.doesNotMatch(await dialog.innerText(),/已固定/)
  await close()
  await open('jd')
  await panel.locator('[data-action=onlineTools]').click()
  assert.equal(await cards.count(),5)
  await close()
  await page.setViewportSize({width:375,height:812})
  for(const kind of ['aliyunDev','microsoft']){
    await open(kind)
    await close()
  }
  assert.equal(epicOffers.mock.callCount(),0)
  await open('epic')
  const offers=panel.locator('.offers')
  await offers.locator('a').waitFor()
  assert.equal(await offers.locator('a').first().getAttribute('href'),game.url)
  assert.ok((await offers.innerText()).includes(game.title))
  await fits()
  await close()
  epicOffers.mock.mockImplementation(async()=>{throw Error('private-fixture-marker')})
  await open('epic')
  await offers.getByText(/无法|失败/).first().waitFor()
  assert.doesNotMatch(await panel.innerText(),/private-fixture-marker/)
  assert.ok(await panel.locator('.official-links a').first().isVisible())
  await fits()
  assert.deepEqual(calls,[{kind:'taobao',pinned:true},{kind:'taobao',pinned:false},{},{}])
  assert.deepEqual(await read(),initial)
  assert.deepEqual(unexpected,[])
})
