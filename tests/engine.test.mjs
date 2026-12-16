import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { createServer } from 'node:http'
import { createServer as createTCP } from 'node:net'
import { Engine, publicURL, postJSON } from '../engine.mjs'
import { preset } from '../model.mjs'

const day = '2026-12-16'
const custom = {
  id:'sample', kind:'custom', url:'https://fixture.test/',
  success:'已完成 {{date}}', login:'请登录', steps:[{ type:'text', value:'签到' }]
}
async function fixture(t, render) {
  const dir = await mkdtemp(join(tmpdir(),'punchy-'))
  const engine = new Engine(dir, {
    resolve:async ()=>undefined,
    now:()=>new Date('2026-12-16T12:00:00+08:00'),
    setup:context=>context.route('**/*',async route=>{
      const url = new URL(route.request().url())
      await route.fulfill({contentType:'text/html; charset=utf-8', body:'<!doctype html>' + render(url)})
    })
  })
  t.after(async ()=>{ await engine.shutdown(); await rm(dir,{recursive:true,force:true}) })
  return {engine,dir}
}

test('unknown task kinds cannot open a retired template as a custom website',async t=>{
  const {engine}=await fixture(t,()=>'<button>签到</button>')
  await assert.rejects(engine.open({...custom,kind:'jd'}),/不支持的任务类型/)
  assert.ok(!engine.browser && !engine.proxy)
})

test('non-public targets, credentials and non-web schemes are denied', async ()=>{
  for (const url of ['file:///etc/hosts','ftp://1.1.1.1','http://x:y@1.1.1.1','http://localhost','http://0x7f000001',
    'https://127.1','http://10.1.1.1','http://169.254.169.254','http://172.16.0.1','http://192.168.2.5',
    'http://100.64.0.2','http://[::ffff:127.0.0.1]','http://[::1]','http://[fe80::1]','https://[2002:7f00:1::]']) {
    assert.equal(await publicURL(url),false,url)
  }
  assert.equal(await publicURL('https://1.1.1.1'),true)
  assert.equal(await publicURL('https://[2606:4700:4700::1111]'),true)
  assert.equal(await postJSON('https://127.0.0.1',{}),false)
  assert.equal(await postJSON('http://1.1.1.1',{}),false)
})

test('interactive input, screenshot, isolated session cookies, dry check and duplicate prevention', async t=>{
  const {engine,dir} = await fixture(t,()=>`
    <body style="margin:0"><input style="width:200px;height:50px">
    <button>签到</button><span></span>
    <script>
      if (!document.cookie.includes('ok=1')) document.querySelector('span').innerText='请登录'
      document.querySelector('input').oninput=e=>{
        if(e.target.value==='测试') document.cookie='ok=1; Secure; SameSite=Lax'
      }
      function update(){if(localStorage.done) document.querySelector('span').innerText='已完成 2026-12-16'}
      document.querySelector('button').onclick=()=>{localStorage.done=1; update()}
      update()
    </script>`)
  await engine.open(custom)
  await engine.input({type:'click',x:40,y:25})
  await engine.input({type:'text',text:'测试'})
  await engine.input({type:'key',key:'Tab'})
  await assert.rejects(engine.input({type:'key',key:'Control+T'}))
  await assert.rejects(engine.input({type:'click',x:1200,y:25}))
  assert.equal((await engine.shot()).readUInt16BE(),0xffd8)
  await engine.close()
  assert.equal((await stat(join(dir,'profiles','sample.json'))).mode & 0o777,0o600)
  assert.equal((await engine.run(custom,{dry:true,day})).status,'ready')
  assert.equal((await engine.run(custom,{day})).status,'success')
  assert.equal((await engine.run(custom,{day})).status,'already')
  assert.equal((await engine.run({...custom,id:'other'},{day})).status,'login')
})

test('frame and scope support: CSS, wait, delay, exact text and dynamic date', async t=>{
  const {engine} = await fixture(t,url=>url.pathname==='/' ? '<iframe src="/inner"></iframe>' : `
    <aside>已完成 2026-12-16</aside>
    <section><button id="begin" onclick="this.nextSibling.hidden=false">打开</button><div hidden>
    <button onclick="this.innerText='已完成 2026-12-16'">确认</button></div></section>`)
  const task = { ...custom, frame:'iframe',scope:'section',steps:[
    {type:'css',value:'#begin'},{type:'wait',value:'确认'},
    {type:'delay',value:'10'},{type:'text',value:'确认'}] }
  assert.equal((await engine.run(task,{day})).status,'success')
})

test('a second step that cannot be verified after a click never counts as success', async t=>{
  const {engine} = await fixture(t,()=>'<button onclick="this.innerText=\'请登录\'">签到</button>')
  const task = {...custom,steps:[...custom.steps,{type:'text',value:'确认'}]}
  assert.equal((await engine.run(task,{day})).status,'unknown')
})

test('midnight during page loading prevents an action on the next date', async t=>{
  const {engine} = await fixture(t,()=>'<button onclick="this.innerText=\'已完成 2026-12-16\'">签到</button>')
  engine.now = ()=>new Date('2026-12-17T00:00:01+08:00')
  const state = await engine.run(custom,{day})
  assert.equal(state.status,'failed')
  assert.match(state.message,/日期已切换/)
})

function dailyMarkup(action='免费报名') {
  // Minimal enrollment, draw and promotion sections. Wrong-target clicks break the page.
  return `<div class="DailyLuckActivity_period_heading__test"><h2>每天报名，好运相见</h2><span></span></div>
    <div class="DailyLuckActivity_period_date__test">
      <strong>2026年12月16日(周三)</strong><span>报名日期(北京时间)</span>
    </div>
    <p>2026年12月17日(周四) 11:15 开奖</p>
    <button onclick="document.body.innerHTML=''">${action}</button>
    <footer aria-label="报名操作"><a>去生成代言VIP券</a>
    <button type="button" class="DailyLuckActivity_primary__xyz DailyLuckActivity_signup_control__xyz"
      aria-label="${action}"><strong>${action}</strong></button></footer>
    <script>
      const btn=document.querySelector('footer button')
      function render() {
        if (localStorage.done) {
          document.querySelector('span').innerText='已报名好运天天见'
          btn.ariaLabel=btn.innerText='已报名好运天天见，2026年12月17日(周四) 11:15 开奖'
        }
      }
      btn.onclick=()=>{localStorage.done='yes';render()}
      render()
    </script>`
}

test('115 checks enrollment date, uses only the free footer button and confirms on reload', async t=>{
  let loads=0
  const {engine} = await fixture(t,()=>{loads++;return dailyMarkup('立即报名')})
  const task = preset()
  const wrong = await engine.run(task,{day:'2026-12-17'})
  assert.equal(wrong.status,'failed')
  assert.match(wrong.message,/日期/)
  assert.equal((await engine.run(task,{day,dry:true})).status,'ready')
  const before = loads
  assert.equal((await engine.run(task,{day})).status,'success')
  assert.ok(loads>=before+2)
  assert.equal((await engine.run(task,{day})).status,'already')
})

test('proxy pins host and denies an HTTP redirect to loopback', async t=>{
  const dir = await mkdtemp(join(tmpdir(),'punchy-'))
  let blockedHits=0
  const server=createServer((req,res)=>{
    res.setHeader('Content-Type','text/html; charset=utf-8')
    if (req.url==='/redirect') res.writeHead(302,{location:'http://127.0.0.1:'+server.address().port+'/private'})
    if (req.url==='/private') blockedHits++
    res.end('<meta charset="utf-8"><span>已完成 2026-12-16</span>')
  })
  await new Promise(ok=>server.listen(0,'127.0.0.1',ok))
  const engine = new Engine(dir,{resolve:async host=>host==='fixture.test'?'127.0.0.1':undefined})
  t.after(async ()=>{await engine.shutdown();server.close();await rm(dir,{recursive:true,force:true})})
  const url = 'http://fixture.test:'+server.address().port
  assert.equal((await engine.run({...custom,url},{day})).status,'already')
  assert.equal((await engine.run({...custom,url:url+'/redirect'},{day})).status,'failed')
  assert.equal(blockedHits,0)
})

test('proxy forwards an encrypted TLS handshake and never treats a failed TLS connection as a click', async t=>{
  const dir = await mkdtemp(join(tmpdir(),'punchy-'))
  let handshake = false
  const server = createTCP(socket=>{
    socket.on('error',()=>socket.destroy())
    socket.once('data',data=>{
      handshake ||= data[0]===0x16 && data[1]===0x03
      socket.destroy()
    })
  })
  await new Promise(ok=>server.listen(0,'127.0.0.1',ok))
  const engine = new Engine(dir,{resolve:async host=>host==='fixture.test'?'127.0.0.1':undefined})
  t.after(async ()=>{await engine.shutdown();server.close();await rm(dir,{recursive:true,force:true})})
  const url = 'https://fixture.test:'+server.address().port
  assert.equal((await engine.run({...custom,url},{day})).status,'failed')
  assert.ok(handshake)
})
