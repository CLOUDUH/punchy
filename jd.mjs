import {setTimeout as wait} from 'node:timers/promises'

const entry='https://interact.jd.com/'
export const jdSite={
  name:'京东每日签到',url:entry,loginUrl:entry,
  description:'自动核对互动中心的京豆签到状态。待签到时提醒你去京东领取，不代签或抽奖。'
}
const login={status:'login',message:'请在任务浏览器中登录京东或完成安全验证'}
const failed={status:'failed',message:'未能核实今日京豆签到状态，请查看京东互动中心'}
const authHosts=new Set(['passport.jd.com','passport.m.jd.com','plogin.m.jd.com','safe.jd.com','verify.jd.com'])

async function inspect(page,day) {
  const url=new URL(page.url())
  if(url.protocol!=='https:' || url.username || url.password || url.port)return failed
  if(authHosts.has(url.hostname))return login
  if(url.hostname!=='interact.jd.com' || !['/','/index.html'].includes(url.pathname))return failed
  const prompt=/请(?:先)?登录|登录后(?:参与|领取|签到)|登录(?:已)?(?:失效|过期)|扫码登录|安全验证|人机验证|请完成验证|拖动滑块/
  if(await page.getByText(prompt).filter({visible:true}).count() ||
     await page.locator('input[type=password]:visible,iframe[src*="passport.jd.com"]:visible').count())return login

  // Keep account text in Chromium. Only a daily state and an explicitly
  // labelled numeric balance can cross this boundary, never a user identifier.
  const view=await page.getByText(/签到|已签|京豆/).filter({visible:true}).evaluateAll((nodes,day)=>{
    const text=el=>el.innerText?.replace(/\s+/g,'')||''
    const markers=new Map(),balances=new Set()
    for(const node of nodes) {
      if(node.closest('[aria-hidden=true],[inert]') || !node.checkVisibility({opacityProperty:true,visibilityProperty:true}))continue
      const balance=text(node).match(/^(?:我的京豆|京豆余额|可用京豆)[：:]?(\d{1,8})(?:京豆|个)?$/)
      if(balance)balances.add(balance[1])
      const button=node.closest('button,a,[role=button]')
      const marker=button||node
      const label=text(marker)
      const done=/^(?:今日|今天)?(?:京豆)?(?:已(?:经)?签到|签到成功|签到已完成)(?:[，,·]?(?:明天|明日)再来)?[!！]?$/.test(label)
      const pending=/^(?:今日未签到|去签到|立即签到|点击签到|马上签到)(?:领(?:随机|\d+)?京豆)?$/.test(label) ||
        (button && /^签到(?:领(?:随机|\d+)?京豆)?$/.test(label))
      if(!done && !pending)continue
      // Scope each marker to the closest compact sign-in card. Neither a
      // neighbouring shop's completed task nor accumulated streaks prove today.
      const boundary=marker.closest('section,article,li,[role=region],[role=listitem]')||document.body
      let box=marker.parentElement
      for(let depth=0;box && boundary.contains(box) && depth<5;depth++,box=box.parentElement) {
        const copy=text(box)
        if(copy.length>400 || /入会|店铺|关注|购物|返豆|抽奖|补签|昨日|昨天|历史签到|签到记录/.test(copy))break
        if(!/京豆(?:已)?签到|签到(?:领|得|赢|送)(?:随机|\d+)?京豆|天天签到|每日签到|连续签到|已连签/.test(copy))continue
        const date=copy.match(/(?:签到日期|今天|今日)[：:]?(20\d{2})[-/.年](\d{1,2})[-/.月](\d{1,2})/)
        if(date && [date[1],date[2].padStart(2,'0'),date[3].padStart(2,'0')].join('-')!==day)return {ambiguous:true}
        markers.set(marker,done?'already':'action')
        break
      }
    }
    if(markers.size>1)return {ambiguous:true}
    return {status:[...markers.values()][0],balance:balances.size===1?[...balances][0]:undefined}
  },day)
  if(view.ambiguous)return failed
  if(!view.status)return
  const balance=view.balance?'，当前余额 '+view.balance+' 京豆':''
  return view.status==='already'
    ? {status:'already',message:'京东互动中心显示今日已签到'+balance}
    : {status:'action',message:'请前往京东互动中心完成今日签到'+balance}
}

export async function runJD(page,task,{day,dry,today}) {
  if(task.kind!=='jd' || task.url!==entry)return failed
  // The page may briefly render a generic action before loading the account.
  const until=Date.now()+4500
  let previous
  do {
    if(today()!==day)return failed
    const before=page.url()
    const state=await inspect(page,day).catch(()=>undefined)
    if(state && before===page.url() && today()===day) {
      if(previous===state.message) {
        if(dry && state.status==='action')return {status:'ready',message:'已找到京东签到入口，未代签'}
        return state
      }
      previous=state.message
    }else previous=undefined
    await wait(350)
  } while(Date.now()<until)
  return failed
}
