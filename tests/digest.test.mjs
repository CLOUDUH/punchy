import {test} from 'node:test'
import assert from 'node:assert/strict'
import {formatReport} from '../digest.mjs'

test('summaries distinguish unknown outcomes, group existing successes and omit unselected items',()=>{
  const day='2026-12-16'
  const rows=[
    {name:'站点甲',status:'already'},
    {name:'站点乙',status:'unknown',message:'结果不明'},
    {name:'站点丙',status:'login',message:'请重新登录'},
    {name:'站点丁',status:'failed',message:'网络异常'},
    {name:'站点戊',status:'success'}
  ]
  const all=formatReport({day,rows},['success','failed','login'])
  assert.equal(all.title,'Punchy 打卡汇总 · 成功 2 · 失败 1 · 待核对 1 · 需登录 1')
  assert.equal(all.status,'summary')
  assert.ok(all.body.indexOf('站点丁')<all.body.indexOf('站点甲'))
  const filtered=formatReport({day,rows},['failed'])
  assert.doesNotMatch(filtered.body,/站点[甲丙戊]/)
  assert.match(filtered.body,/共 2 项/)
  assert.equal(formatReport({day,rows},[]),null)
})

test('a large digest remains a single bounded message and strips line breaks from names',()=>{
  const rows=Array.from({length:100},(_,i)=>({name:'站点\n'+i,status:'failed',message:'请检查网络'.repeat(25)}))
  const message=formatReport({day:'2026-12-16',rows},['failed'])
  assert.ok(Buffer.byteLength(message.body)<2600)
  assert.match(message.title,/失败 100/)
  assert.match(message.body,/请查看执行记录/)
  assert.doesNotMatch(message.body,/站点\n/)
})
