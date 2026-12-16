import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Engine } from '../engine.mjs'
import { preset } from '../model.mjs'
import { communitySites } from '../community.mjs'

const day = '2026-12-16'
const custom = {
  id:'watch',kind:'custom',url:'https://fixture.test/',success:'已完成',
  login:'请登录',steps:[{type:'text',value:'签到'}]
}
async function fixture(t,render) {
  const dir = await mkdtemp(join(tmpdir(),'punchy-watch-'))
  const engine = new Engine(dir,{
    now:()=>new Date(day+'T12:00:00+08:00'),
    resolve:async()=>undefined,
    setup:ctx=>ctx.route('**/*',route=>route.fulfill({
      contentType:'text/html; charset=utf-8',
      body:'<!doctype html>'+render(route.request().url())
    }))
  })
  t.after(async()=>{await engine.shutdown();await rm(dir,{recursive:true,force:true})})
  return engine
}

const stages = events=>events.map(event=>event.stage)
function checkFrame(event) {
  const jpeg = Buffer.from(event.image,'base64')
  assert.equal(jpeg.readUInt16BE(),0xffd8)
  assert.equal(jpeg.readUInt16BE(jpeg.length-2),0xffd9)
}

test('115 preview shows only action and verified label, on a second visit there is no click',async t=>{
  let count = 0
  const engine = await fixture(t,()=> {
    count++
    return `<div class="DailyLuckActivity_period_heading__a">每天报名，好运相见</div>
      <div class="DailyLuckActivity_period_date__a">2026年12月16日报名日期(北京时间)</div>
      <footer aria-label="报名操作"><button type="button" class="DailyLuckActivity_signup_control__a">免费报名</button></footer>
      <script>
        const button=document.querySelector('button')
        function render(){
          if (!localStorage.done) return
          button.innerText='已报名好运天天见'
          document.querySelector('div').innerText+='已报名好运天天见'
        }
        render()
        button.onclick=()=>{localStorage.done=1;render()}
      </script>`
  })
  const task = preset()
  const events = []
  const onStage = e=>events.push(e)
  assert.equal((await engine.run(task,{day,onStage,dry:true})).status,'ready')
  assert.deepEqual(events,[])
  assert.equal((await engine.run(task,{day,onStage})).status,'success')
  assert.deepEqual(stages(events),['opened','ready','clicked','verified'])
  assert.ok(count>=3)
  assert.deepEqual(events[0],{stage:'opened'})
  assert.deepEqual(events[2],{stage:'clicked',step:1})
  checkFrame(events[1])
  checkFrame(events[3])
  events.length=0
  assert.equal((await engine.run(task,{day,onStage})).status,'already')
  assert.deepEqual(stages(events),['opened','already'])
  checkFrame(events[1])
})

test('a lost viewer and suppressed private controls do not interrupt multistep verification',async t=>{
  const engine = await fixture(t,()=>`
    <button id="start" onclick="this.nextElementSibling.hidden=false">test@example.test</button>
    <button hidden onclick="this.innerText='已完成'">签到</button>`)
  const task = {...custom,steps:[{type:'css',value:'#start'},{type:'wait',value:'签到'},...custom.steps]}
  const events=[]
  const state=await engine.run(task,{day,onStage:async e=>{events.push(e);throw Error('closed')}})
  assert.equal(state.status,'success')
  assert.deepEqual(stages(events),['opened','ready','clicked','ready','clicked','verified'])
  assert.deepEqual(events[1],{stage:'ready',step:1})
  assert.equal(events[3].step,2)
  assert.deepEqual(events[4],{stage:'clicked',step:2})
  checkFrame(events[3])
  checkFrame(events[5])
  assert.doesNotMatch(JSON.stringify([state,events]),/example\.test|fixture\.test|#start/)
})

test('a verification page is never captured and page changes after preview stop submission',async t=>{
  const engine = await fixture(t,()=>'<button onclick="this.innerText=\'已完成\'">签到</button>')
  for(const at of ['opened','ready']){
    const events=[]
    const state=await engine.run(custom,{day,onStage:async e=>{
      events.push(e)
      if(e.stage===at)await engine.current().evaluate(()=>document.body.append('请完成验证'))
    }})
    assert.equal(state.status,'login')
    assert.deepEqual(stages(events),at==='opened'?['opened']:['opened','ready'])
    assert.deepEqual(events[0],{stage:'opened'})
  }
})

test('a custom expired-session prompt takes priority over an old success label',async t=>{
  const engine = await fixture(t,()=>'<p>会话过期</p><span>已完成</span><button>签到</button>')
  const events=[]
  const result=await engine.run({...custom,login:'会话过期'},{day,onStage:e=>events.push(e)})
  assert.equal(result.status,'login')
  assert.deepEqual(events,[{stage:'opened'}])
})

test('the day guard still runs after button preview',async t=>{
  const engine = await fixture(t,()=>'<button>签到</button>')
  const events=[]
  const state=await engine.run(custom,{day,onStage:e=>{
    events.push(e)
    if(e.stage==='ready')engine.now=()=>new Date('2026-12-17T00:00:01+08:00')
  }})
  assert.equal(state.status,'failed')
  assert.match(state.message,/日期已切换/)
  assert.deepEqual(stages(events),['opened','ready'])
})

test('a CSS target that changes its action during preview is never clicked',async t=>{
  const engine = await fixture(t,()=>'<button id="submit" onclick="this.innerText=\'已完成\'">签到</button>')
  const events=[]
  const state=await engine.run({...custom,steps:[{type:'css',value:'#submit'}]},{day,onStage:async e=>{
    events.push(e)
    if(e.stage==='ready')await engine.current().locator('#submit').evaluate(el=>{el.innerText='其他操作'})
  }})
  assert.equal(state.status,'failed')
  assert.match(state.message,/页面在点击前已变化/)
  assert.deepEqual(stages(events),['opened','ready'])
})

for(const kind of ['v2ex','fnos']){
  test(kind+' reports one action only and verifies via the canonical page',async t=>{
    const task={kind,id:kind,url:communitySites[kind].url}
    let clicks=0
    const engine=await fixture(t,url=>{
      if(url!==task.url){clicks++;return '<p>处理中</p>'}
      if(kind==='v2ex'){
        return '<div id="Main">'+(clicks?'<span>每日登录奖励已领取</span>':
          '<input type="button" value="领取 X 铜币" onclick="location.href=\'/mission/daily/redeem?once=example\'">')+'</div>'
      }
      return '<script>window.discuz_uid=1</script><a class="btna" href="plugin.php?id=zqlj_sign&amp;sign=sample">'+
        (clicks?'今日已打卡':'点击打卡')+'</a>'
    })
    const events=[]
    const onStage=e=>events.push(e)
    assert.equal((await engine.run(task,{day,onStage})).status,'success')
    assert.deepEqual(stages(events),['opened','ready','clicked','verified'])
    checkFrame(events[1])
    checkFrame(events[3])
    assert.equal(clicks,1)
    events.length=0
    assert.equal((await engine.run({...task,source:'dci'},{day,onStage,dciState:{cookies:[]}})).status,'already')
    assert.deepEqual(events,[])
    assert.equal(clicks,1)
  })
}
