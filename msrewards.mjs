import {setTimeout as pause} from 'node:timers/promises'

const dashboard='https://rewards.bing.com/earn'
export const microsoftSite=Object.freeze({
  name:'Microsoft Rewards',
  url:dashboard,
  loginUrl:dashboard,
  description:'登录后自动核对每日集进度。剩余活动由本人完成，不代为搜索、答题或兑换。'
})

const login={status:'login',message:'请在任务浏览器登录 Microsoft Rewards 或完成身份验证'}
const changed={status:'failed',message:'未确认 Microsoft Rewards 每日集进度，请检查所在地区是否提供该活动及页面显示'}
const stale={status:'failed',message:'检查期间已跨日，请按新日期重新检查每日集'}
const rewards=new Set(['https://rewards.bing.com','https://rewards.microsoft.com'])
const accounts=new Set(['https://login.live.com','https://login.microsoftonline.com','https://account.live.com'])
const daily=/^(?:每日(?:集|任务集?|活动|设置)|(?:today['’]s )?daily set)(?:[：:]?\s*)(.*)$/i
const fraction=/^[（(]?\s*(?:已完成\s*)?([0-3])\s*(?:\/|／|of)\s*3\s*(?:(?:项|个)?\s*(?:活动|任务)|activities|tasks)?\s*(?:已完成|completed?)?\s*[）)]?$/i
const activity=/^(?:activities|activity|活动|任务)\s*[：:]\s*([0-3])\s*[/／]\s*3\s*(?:[>›〉]|$)/i
const done=/^(?:已(?:全部)?完成|(?:is )?complete(?:d)?|all activities completed)[！!。.]?$/i
const onlyToday=/^(?:(?:你|您)?(?:已|已经)(?:完成|做完)(?:今天的|今日的?)?每日(?:集|任务集?|活动|设置)|you(?:['’]ve| have) completed (?:your |today['’]s )?daily set)[！!。.]?$/i
const challenge=/^(?:登录|请先登录|请完成验证|安全验证|验证你的身份|登录以继续|sign in|sign in to continue|verify your identity|verify (?:that )?you(?: are|['’]re) human)[!！.。]?$/im

// A green tick on ONE activity and e.g. a 7/7 streak do not establish
// completion. Only trust a Daily Set summary, never an isolated checkmark.
function progress(lines){
  const counts=new Set()
  for(const [i,line] of lines.entries()){
    if(onlyToday.test(line))counts.add(3)
    const match=daily.exec(line)
    if(!match)continue
    // Some dashboards render the fraction immediately below the heading.
    // Never accept a standalone "Completed" on the next card as a summary.
    const value=match[1]
    if(done.test(value))counts.add(3)
    const n=fraction.exec(value||lines[i+1]||'')
    if(n)counts.add(Number(n[1]))
    // In the streak layout, "Activity: 1/3" can follow a separate
    // "3/7" day counter. Never treat that counter as activity progress.
    const adjacent=value.replace(/^(?:streak|连胜)\s*/i,'')||lines[i+1]||''
    const counter=/^\d\s*\/\s*7$/.test(adjacent)?lines[i+2]:adjacent
    const activityCount=activity.exec(counter)
    if(activityCount)counts.add(Number(activityCount[1]))
  }
  return counts.size===1?[...counts][0]:null
}

async function inspect(page){
  const u=new URL(page.url())
  if(accounts.has(u.origin))return login
  if(!rewards.has(u.origin)||u.username||u.password)return changed
  if(/^\/(?:about|signin|login)\/?$/i.test(u.pathname))return login
  if(!/^\/(?:dashboard\/?|earn\/?)?$/i.test(u.pathname))return changed
  const body=await page.locator('body').innerText({timeout:1500})
  const lines=body.split(/\n/).map(s=>s.replace(/\s+/g,' ').trim()).filter(Boolean)
  if(lines.some(s=>challenge.test(s)) ||
     await page.locator('input[type=password]:visible,iframe[title*="captcha" i]:visible').count())return login
  if(/(?:account (?:has been |is )?suspended|帐户已暂停|账户已暂停|此区域不可用|not available in your (?:region|market))/i.test(body))return changed
  // Some versions present the aggregate progress as an accessible label.
  const labels=await page.locator('[aria-label]:visible,img[alt]:visible').evaluateAll(nodes=>
    nodes.map(n=>n.getAttribute('aria-label')||n.getAttribute('alt')||'')
      .filter(s=>/daily set|每日/i.test(s)).map(s=>s.replace(/\s+/g,' ').trim()))
  // Keep labels separate so two unrelated elements can't form a fraction.
  const count=progress([...lines,'',...labels])
  if(page.url()!==u.href)return
  return count
}

// The engine already opened the dashboard. No activity links, searches,
// quizzes, redemptions, account APIs or other reward-earning actions.
export async function runMicrosoft(page,task,{day,dry,today}){
  if(task.kind!=='microsoft'||task.url!==dashboard)return changed
  const deadline=Date.now()+5000
  let previous
  try{
    do{
      const state=await inspect(page)
      if(today()!==day)return stale
      if(state===login||state===changed)return state
      if(Number.isInteger(state)&&state===previous){
        if(state===3)return {status:'already',message:'Microsoft Rewards 显示每日集已完成'}
        return {status:dry?'ready':'action',message:'每日集已完成 '+state+'/3，剩余 '+(3-state)+' 项请在 Rewards 面板完成'}
      }
      previous=state
      await pause(350)
    }while(Date.now()<deadline)
  }catch{
    // Never put document content, account names, or error URLs in reports.
  }
  return changed
}
