import test from 'node:test'
import assert from 'node:assert/strict'
import {demoTemplates,runDemo,runSimulation} from '../simulation.mjs'

test('offline Chromium records only expected clicks and stops on ambiguous or partial actions',{timeout:75000},async()=>{
  const report=await runSimulation()
  assert.equal(report.offline,true)
  assert.equal(report.simulated,true)
  assert.equal(report.requests,0)
  assert.equal(report.total,30)
  assert.ok(report.results.every(row=>!('frames' in row)))
  assert.equal(report.passed,30,JSON.stringify(report.results.filter(row=>!row.pass)))
  assert.doesNotMatch(JSON.stringify(report),/https?:\/\//)
  const paths={
    jd:['模拟签到'], taobao:['模拟领币'], aliyunDev:['模拟签到','模拟领分'],
    microsoft:['核对模拟进度'], epic:['查看模拟条目','确认模拟入库']
  }
  for(const [kind,path] of Object.entries(paths)){
    const rows=report.results.filter(row=>row.kind===kind)
    assert.deepEqual(rows.map(r=>r.caseId),['normal','repeat','login','verify','rollover','guard'])
    const partial=kind==='aliyunDev'
    assert.deepEqual(rows.map(r=>r.outcome),['success','already','login','login','failed',partial?'unknown':'failed'])
    assert.deepEqual(rows.map(r=>r.clicks),[path,[],[],[],[],partial?['模拟签到']:[]])
    assert.notEqual(rows[0].before,rows[0].after)
    assert.equal(rows[1].before,rows[0].after)
    for(const r of rows.slice(1)){
      assert.ok(r.pass)
      if(r.caseId==='guard' && partial)assert.equal(r.after,'已签，领分前需验证')
      else assert.equal(r.before,r.after)
    }
  }
})

test('the demo catalog has five fixed templates and admits only known combinations',async()=>{
  assert.deepEqual(demoTemplates.map(m=>m.kind),['jd','taobao','aliyunDev','microsoft','epic'])
  for(const {scenarios} of demoTemplates)
    assert.deepEqual(scenarios.map(s=>s.caseId),['normal','repeat','login','verify','rollover','guard'])
  assert.equal(new Set(demoTemplates.map(m=>m.scenarios.at(-1).scenario)).size,5)
  for(const [kind,id] of [
    ['all','repeat'],['all','guard'],['jd','all'],['custom','normal'],['__proto__','normal'],
    ['epic','constructor'],['jd',undefined],[['jd'],'normal'],['jd',['verify']],[null,'normal']
  ])await assert.rejects(runDemo(kind,id),{code:400})
})

function checkFrames(row,states){
  assert.equal(row.frames.length,row.clicks.length+1)
  assert.deepEqual(row.frames.map(f=>f.state),states)
  assert.equal(new Set(row.frames.map(f=>f.png)).size,states.length)
  for(const {png} of row.frames){
    const bytes=Buffer.from(png,'base64')
    assert.equal(bytes.subarray(0,8).toString('hex'),'89504e470d0a1a0a')
    assert.equal(bytes.toString('base64'),png)
  }
}

test('one-click demo runs normal paths only, with genuine before, intermediate and final PNGs',{timeout:75000},async()=>{
  const report=await runDemo('all','normal')
  assert.equal(report.kind,'all')
  assert.equal(report.caseId,'normal')
  assert.ok(report.offline && report.simulated && report.requests===0)
  assert.equal(report.total,5)
  assert.equal(report.passed,5)
  assert.deepEqual(report.results.map(row=>row.kind),demoTemplates.map(m=>m.kind))
  const middle={aliyunDev:'已签，积分未领',epic:'模拟条目待确认'}
  for(const [index,row] of report.results.entries()){
    const template=demoTemplates[index]
    assert.equal(row.caseId,'normal')
    assert.deepEqual(row.clicks,template.steps)
    checkFrames(row,[template.start,middle[row.kind],template.finish].filter(Boolean))
  }
})

test('individual demos show only the selected scenario, including partial and repeat stops',{timeout:140000},async()=>{
  for(const [kind,caseId,clicks,states] of [
    ['aliyunDev','guard',['模拟签到'],['未签，积分未领','已签，领分前需验证']],
    ['epic','repeat',[],['已添加到本地模拟库']]
  ]){
    const report=await runDemo(kind,caseId)
    assert.equal(report.kind,kind)
    assert.equal(report.caseId,caseId)
    assert.equal(report.passed,1)
    assert.equal(report.total,1)
    assert.equal(report.results.length,1)
    const [row]=report.results
    assert.equal(row.kind,kind)
    assert.equal(row.caseId,caseId)
    assert.deepEqual(row.clicks,clicks)
    checkFrames(row,states)
  }
})
