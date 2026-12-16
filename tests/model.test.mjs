import test from 'node:test'
import assert from 'node:assert/strict'
import {dailyTimes, local, offset, plan, preset, Problem, scheduled, url115, validate} from '../model.mjs'

const settings={zone:'UTC'}
const now=new Date('2026-12-16T05:20:00Z') // Wednesday, 13:20 in Shanghai
const daily={...preset(),enabled:true,jitter:0}
const custom={...daily,kind:'custom',name:'Web',url:'https://example.test/check',success:'Completed {{date}}',
  steps:[{type:'wait',value:'Ready'},{type:'delay',value:'100'},{type:'css',value:'#check'}]}

test('115 keeps Beijing time when the global zone changes; custom tasks use that zone',()=>{
  const midnight=new Date('2026-12-31T16:00:00Z')
  assert.deepEqual(local('Asia/Shanghai',midnight),{day:'2027-01-01',time:'00:00'})
  assert.equal(plan(daily,settings,midnight).day,'2027-01-01')
  assert.equal(plan(custom,settings,midnight).day,'2026-12-31')
  assert.equal(offset('2028-02-28',1),'2028-02-29')
  assert.equal(plan(custom,settings,now).next,'2026-12-16 08:30')
})

test('automatic runs include the last calendar day and exclude dates outside the range',()=>{
  const task={...daily,start:'2027-02-19'}
  assert.equal(plan(task,settings,now).next,'2027-02-19 08:30')
  assert.equal(scheduled(task,'2027-02-18'),false)
  assert.equal(scheduled(task,'2027-02-19'),true)
  assert.equal(plan(task,settings,new Date('2027-02-19T15:59:59Z')).due,'22:30')
  const expired=plan(task,settings,new Date('2027-02-19T16:00:00Z'))
  assert.equal(expired.status,'expired')
  assert.equal(expired.next,'')
  assert.equal(expired.due,'')
  assert.equal(plan(preset(),settings,now).next,'')
})

test('one catch-up per missed group, then wait until the next slot',()=>{
  const first=plan(daily,settings,now)
  assert.equal(first.due,'12:30')
  const failed={...daily,last:{day:first.day,time:'13:20',status:'failed'}}
  const retry=plan(failed,settings,now)
  assert.equal(retry.due,'')
  assert.equal(retry.next,'2026-12-16 18:30')
  assert.equal(plan(failed,settings,new Date('2026-12-16T10:30Z')).due,'18:30')
})

test('same-day completion and uncertain outcomes suppress automatic replay, including later slots',()=>{
  for(const status of ['success','already','unknown','running']) {
    const task={...daily,last:{day:'2026-12-16',time:'08:30',status}}
    const p=plan(task,settings,now)
    assert.equal(p.done,['success','already'].includes(status))
    assert.equal(p.due,'')
    assert.equal(p.next,'2026-12-17 08:30')
    assert.equal(plan(task,settings,new Date('2026-12-17T01:00Z')).due,'08:30')
  }
})

test('weekday selection handles Sunday, next week and a repeated DST hour',()=>{
  const weekly={...custom,days:[7],times:['01:30']}
  assert.equal(plan(weekly,settings,now).next,'2026-12-20 01:30')
  const dst={...weekly,last:{day:'2026-11-01',time:'01:30',status:'failed'}}
  const p=plan(dst,{zone:'America/New_York'},new Date('2026-11-01T06:31Z'))
  assert.equal(p.due,'')
  assert.equal(p.next,'2026-11-08 01:30')
})

test('115 template fixes the target URL, success text and action type',()=>{
  const result=validate({...daily,url:'https://other.test',success:'irrelevant',steps:[{type:'css',value:'立即报名'}]})
  assert.equal(result.url,url115)
  assert.equal(result.success,daily.success)
  assert.deepEqual(result.steps,[{type:'text',value:'立即报名'}])
  for(const value of ['购买 VIP 报名','报名老乡星期五','取消报名','领取','已报名']) {
    assert.throws(()=>validate({...daily,steps:[{type:'text',value}]}),Problem)
  }
})

test('custom rules normalize schedules, preserve task identity and keep account boundaries',()=>{
  const result=validate({...custom,times:['23:35','00:00','23:35'],days:[7,3,1,3],name:'   ABC   ',last:{status:'success'}})
  assert.deepEqual(result.times,['00:00','23:35'])
  assert.deepEqual(result.days,[1,3,7])
  assert.equal(result.name,'ABC')
  assert.equal(result.last,undefined)
  assert.notEqual(result.id,custom.id)
  assert.equal(validate({...custom,url:'https://example.test/next'},result).id,result.id)
  assert.throws(()=>validate({...custom,url:'https://other.test'},result),Problem)
  assert.throws(()=>validate(daily,result),Problem)
})

test('malformed dates, protocols, schedules and steps are rejected before saving',()=>{
  for(const diff of [
    {days:[]},{days:[0]},{times:[]},{times:['24:00']},{times:['1:00']},
    {start:'2026-02-29'},{end:'2026-04-31'},{start:'2027-02-20'},
    {url:'https://name:password@example.test'},{url:'file:///etc/hosts'},{url:'javascript:void(0)'},
    {success:'   '},{steps:[]},{steps:[{type:'delay',value:'10001'},...custom.steps]},
    {steps:[{type:'script',value:'...'}]},{steps:Array(13).fill(custom.steps[2])}
  ]) assert.throws(()=>validate({...custom,...diff}),Problem)
})

test('jitter is an optional integer, defaults to 30 minutes for old and new tasks and can be disabled',()=>{
  assert.equal(preset().jitter,30)
  const legacy={...custom,id:'legacy'}
  delete legacy.jitter
  assert.equal(validate(legacy).jitter,30)
  assert.equal(validate(legacy,{...legacy,jitter:7}).jitter,7)
  assert.equal(validate({...legacy,jitter:0}).jitter,0)
  assert.equal(validate({...legacy,jitter:180}).jitter,180)
  for(const jitter of [-1,181,1.5,null,'30',true,NaN,Infinity]) {
    assert.throws(()=>validate({...legacy,jitter}),Problem)
  }
  const date='2026-12-16'
  assert.deepEqual(dailyTimes(legacy,date),dailyTimes({...legacy,jitter:30},date))
  assert.deepEqual(dailyTimes({...legacy,jitter:0},date),legacy.times)
})

test('daily shift varies across tasks and dates, preserves every slot and survives a restart',()=>{
  const task={...daily,id:'task-a',times:['08:54','08:55','09:00','20:31'],jitter:30}
  const minutes=s=>Number(s.slice(0,2))*60+Number(s.slice(3))
  const seen=new Set()
  let distinct=0
  for(let i=0;i<366;i++) {
    const date=offset('2028-01-01',i)
    const slots=dailyTimes(task,date)
    const delta=minutes(slots[0])-minutes(task.times[0])
    assert.ok(delta>=0 && delta<=task.jitter)
    seen.add(delta)
    assert.equal(new Set(slots).size,task.times.length)
    for(const [j,slot] of slots.entries()) assert.equal(minutes(slot)-minutes(task.times[j]),delta)
    assert.deepEqual(dailyTimes(JSON.parse(JSON.stringify(task)),date),slots)
    if(dailyTimes({...task,id:'task-b'},date)[0]!==slots[0]) distinct++
  }
  assert.equal(seen.size,31)
  assert.ok(distinct>300)
})

test('daily shift cannot wrap past midnight or run after the final local day',()=>{
  const task={...daily,id:'late',times:['22:30','23:55'],jitter:180}
  for(let i=0;i<90;i++) {
    const [first,last]=dailyTimes(task,offset('2027-01-01',i))
    assert.ok(first>='22:30' && first<='22:34')
    assert.ok(last>='23:55' && last<='23:59')
  }
  assert.deepEqual(dailyTimes({...task,times:['08:00','23:59']},task.end),['08:00','23:59'])
  assert.equal(plan(task,settings,new Date('2027-02-19T15:59:59Z')).due,dailyTimes(task,task.end)[1])
  const expired=plan(task,settings,new Date('2027-02-19T16:00:00Z'))
  assert.equal(expired.next,'')
  assert.equal(expired.due,'')
})

test('shifted times determine due, next-day preview, catch-up and replay suppression',()=>{
  const task={...custom,id:'check',jitter:30}
  const day='2026-12-16'
  const times=dailyTimes(task,day)
  assert.ok(times[0]>task.times[0])
  const at=slot=>new Date(day+'T'+slot+'Z')
  const p=plan(task,settings,at(task.times[0]))
  assert.deepEqual(p.actualTimes,times)
  assert.equal(p.due,'')
  assert.equal(p.next,day+' '+times[0])
  assert.equal(plan(task,settings,at(times[0])).due,times[0])
  assert.equal(plan(task,settings,at('13:30')).due,times[1])
  const failed={...task,last:{day,time:'13:30',status:'failed'}}
  const retry=plan(failed,settings,at('13:30'))
  assert.equal(retry.due,'')
  assert.equal(retry.next,day+' '+times[2])
  assert.equal(plan(failed,settings,at(times[2])).due,times[2])
  const tomorrow=offset(day,1)
  for(const status of ['already','success','unknown','running']) {
    const held=plan({...task,last:{day,time:times[0],status}},settings,at('23:59'))
    assert.equal(held.due,'')
    assert.equal(held.next,tomorrow+' '+dailyTimes(task,tomorrow)[0])
  }
  const friday=offset(day,2)
  assert.equal(plan({...task,days:[5]},settings,at('08:00')).next,friday+' '+dailyTimes(task,friday)[0])
  const shanghai={...task,kind:'115'}
  assert.deepEqual(plan(shanghai,settings,at('16:00')).actualTimes,dailyTimes(shanghai,tomorrow))
})
