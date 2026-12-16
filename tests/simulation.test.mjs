import test from 'node:test'
import assert from 'node:assert/strict'
import {runSimulation} from '../simulation.mjs'

test('offline Chromium records only expected clicks and stops on ambiguous or partial actions',{timeout:75000},async()=>{
  const report=await runSimulation()
  assert.equal(report.offline,true)
  assert.equal(report.simulated,true)
  assert.equal(report.requests,0)
  assert.equal(report.total,30)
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
