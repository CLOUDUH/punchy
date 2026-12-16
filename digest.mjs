import {dailyTimes,effectiveZone,local,offset,scheduled} from './model.mjs'
import {classifyBark} from './bark.mjs'
import {rewardSites} from './sites.mjs'
import {currentEpicResult} from './epic.mjs'

const home='Asia/Shanghai'
const labels={success:'成功',already:'已打卡',failed:'失败',unknown:'待核对',login:'需登录',action:'待处理',idle:'无新增',handled:'已处理'}
const order=['failed','unknown','login','action','success','already']
const stamp=(day,time)=>Date.parse(day+'T'+time+':00Z')

// Assign a local task day to the Beijing date of its first scheduled slot.
// Its retries stay in the same report even across a timezone boundary.
function reportDay(zone,day,first) {
  if(zone===home)return day
  const wall=stamp(day,first)
  let guess=wall
  for(let i=0;i<3;i++){
    const here=local(zone,new Date(guess))
    const diff=wall-stamp(here.day,here.time)
    if(!diff)break
    guess+=diff
  }
  return local(home,new Date(guess)).day
}

export function trackExecution(data,task,entry) {
  if(entry.trigger==='dry' || !scheduled(task,entry.day))return
  const key=reportDay(entry.zone||effectiveZone(task,data.settings),entry.day,dailyTimes(task,entry.day)[0])
  const {processed,pending}=data.reports
  if(!processed.includes(key)&&!pending.includes(key))pending.push(key)
}

export function report(data,day=local(home).day,now=new Date()) {
  const rows=[]
  let total=0
  for(const t of data.tasks){
    if(!t.enabled)continue
    const zone=effectiveZone(t,data.settings)
    const current=local(zone,now).day
    const dates=zone===home?[day]:[offset(day,-1),day,offset(day,1)]
    for(const date of dates){
      if(!scheduled(t,date))continue
      const times=dailyTimes(t,date)
      if(reportDay(zone,date,times[0])!==day)continue
      total++
      const item=t.last?.day===date?t.last:date<current?
        data.history.find(x=>x.id===t.id && x.day===date && x.trigger!=='dry'):null
      if(item?.status==='running')continue
      if(!item){
        if(date<current)rows.push({name:t.name,status:'failed',message:'已错过执行日期'})
        continue
      }
      if(!Object.hasOwn(labels,item.status))continue
      if(['failed','login'].includes(item.status) && date>=current && item.time<times.at(-1))continue
      const row={name:t.name,status:item.status,message:item.message}
      const site=rewardSites[t.kind]
      if(site && item.status==='action'){
        // Only include template-owned public links. Never include an account
        // redirect, a LAN address, the webhook, or a URL from a custom task.
        if(site.mode==='offers'){
          const {fresh,last}=currentEpicResult(t,item,now)
          row.status=last.status
          row.message=last.message
          if(fresh.length)row.links=fresh.length===1 && /^https:\/\/store\.epicgames\.com\/zh-CN\/p\/[a-z0-9_-]+$/i.test(fresh[0].url)?[fresh[0].url]:[site.url]
        }else row.links=[site.url,...(site.claimUrl?[site.claimUrl]:[])]
      }
      rows.push(row)
    }
  }
  return {day,total,finished:rows.length,sent:data.reports.processed.includes(day),rows}
}

const line=s=>String(s||'').replace(/[\u0000-\u001f\u007f\u2028\u2029]+/g,' ').trim()

export function formatReport({day,rows},events) {
  const selected=rows.filter(r=>events.includes(classifyBark(r.status)))
    .sort((a,b)=>order.indexOf(a.status)-order.indexOf(b.status))
  if(!selected.length)return null
  const counts={success:0,failed:0,unknown:0,login:0,action:0}
  for(const row of selected)counts[row.status==='already'?'success':row.status]++
  const stats=Object.keys(counts).filter(k=>counts[k]).map(k=>labels[k]+' '+counts[k]).join(' · ')
  const title='Punchy 打卡汇总 · '+stats
  // Leave room for provider JSON framing and UTF-8 strings in a single push.
  let body=day+' · 共 '+selected.length+' 项'
  for(const [i,r] of selected.entries()){
    const detail=classifyBark(r.status)==='success'?'':' · '+line(r.message).slice(0,100)
    const links=r.links?.length?'\n'+r.links.join('\n'):''
    const next='\n'+labels[r.status]+'  '+line(r.name)+detail+links
    if(Buffer.byteLength(body+next)>2400){
      body+='\n其余 '+(selected.length-i)+' 项请查看执行记录'
      break
    }
    body+=next
  }
  const target=counts.action===1 && selected.find(row=>row.status==='action')?.links?.[0]
  return {title,body,status:'summary',...(target?{url:target}:{})}
}

// Reserve the delivery before network I/O. A restart or a concurrent tick must
// never repeat an uncertain push or execute a task again because a push failed.
export function collectReports(data) {
  const out=[]
  const today=local(home).day
  const floor=offset(today,-3)
  const {reports}=data
  for(const day of [...reports.pending].sort()){
    if(day>today)continue
    const batch=report(data,day)
    if(day>=floor && !batch.sent && batch.total>batch.finished)continue
    reports.pending=reports.pending.filter(d=>d!==day)
    if(day<floor || batch.sent || !batch.total)continue
    reports.processed.push(day)
    out.push(batch)
  }
  reports.processed=reports.processed.filter(d=>d>=floor)
  return out
}
