import {setTimeout as pause} from 'node:timers/promises'

// The old PC membership task page was retired on 2025-04-01 and now redirects
// to the VIP hub. Do not substitute its lottery, shopping or coin promotions.
const hub='https://www.iqiyi.com/vip/'
export const iqiyiSite=Object.freeze({
  name:'爱奇艺 · 会员签到检测',
  url:hub,
  loginUrl:hub,
  description:'原会员签到已于 2025 年 4 月下线。仅在会员中心重新提供明确的免费签到时可执行，不抽奖或领券。登录前请核对设备名额。'
})

const failed=message=>({status:'failed',message})
const unavailable=failed('爱奇艺原会员签到已下线，未发现可用的会员每日签到入口。请保持暂停，无需反复登录。')
const changed=failed('爱奇艺会员中心页面已变化或无法确认免费签到，未操作')
const stale=failed('日期已切换或签到日期不是今天，未操作')
const login={status:'login',message:'请先确认爱奇艺可用设备名额，再在会员中心登录或完成安全验证'}
const unknown={status:'unknown',message:'已尝试签到，无法确认爱奇艺当日结果。请人工核对，今天不再自动重试。'}
const ready={status:'ready',message:'已找到会员每日签到入口，尚未点击'}
const already={status:'already',message:'爱奇艺会员中心显示今日已签到'}
const done={status:'success',message:'重新访问爱奇艺会员中心后确认今日已签到'}

const heading=/^(?:爱奇艺)?(?:VIP)?会员(?:每日)?签到$/
const complete=/^(?:今日|今天)(?:已签到|签到成功|已完成签到)[!！。]?$/
const action=/^(?:免费签到|立即签到|今日签到|签到)$/
const danger=/购买|充值|付费|支付|开通|续费|订阅|抽奖|摇一摇|领[取券奖]|兑换|分享|金币|提现|补签|下线|已结束|[¥￥元]/
function isHub(page) {
  const url=new URL(page.url())
  return url.origin==='https://www.iqiyi.com' && /^\/vip\/?$/.test(url.pathname) &&
    !url.search && !url.hash && !url.username && !url.password
}

async function probe(page,day) {
  if(!isHub(page)) return changed
  const body=page.locator('body')
  if(!await body.count())return
  const text=await body.innerText()
  if(/会员签到及任务服务将下线|会员签到(?:服务)?已下线/.test(text))return unavailable
  if(/扫码登录|请先登录|登录已失效|安全验证|账号保护|账号存在异常|设备超限/.test(text))return login
  // Require a visible membership-specific panel. Match neither the whole page
  // nor an unrelated widget advertising “签到赚金币，可提现”.
  const title=page.getByRole('heading',{name:heading})
  const panel=page.locator('section:visible,article:visible,[role="region"]:visible').filter({has:title})
  const count=await panel.count()
  if(!count)return
  if(count!==1 || await title.count()!==1)return changed
  const content=(await panel.innerText()).replace(/[ \t]+/g,'')
  if(/(?:打开|前往|请在|仅限)(?:爱奇艺)?(?:App|客户端)/i.test(content))return failed('该签到需要使用爱奇艺 App，请在 App 中核对')
  if(/登录/.test(content))return login
  if(danger.test(content))return changed
  for(const [,year,month,date] of content.matchAll(/(20\d{2})[年/.\-](\d{1,2})[月/.\-](\d{1,2})日?/g)) {
    if([year,month.padStart(2,'0'),date.padStart(2,'0')].join('-')!==day)return stale
  }
  const status=panel.getByText(complete).filter({visible:true})
  const button=panel.getByRole('button',{name:action})
  const n=await button.count()
  if(await status.count())return n===0 ? already : changed
  if(n!==1 || !await button.isEnabled())return changed
  if(!action.test((await button.innerText()).trim()) ||
    await button.evaluate(el=>el.tagName!=='BUTTON' || !!el.closest('a,form,[form],[href],[formaction]')))return changed
  return {...ready,button}
}

export async function runIqiyi(page,task,{dry,day,progress,today}) {
  if(task.kind!=='iqiyi' || task.url!==hub)return changed
  try {
    // Allow time for a logged-in page to settle. The former service is gone;
    // the standard VIP hub alone is not a reason to ask for a new login.
    const deadline=Date.now()+4000
    let first
    do {
      if(today()!==day)return stale
      const result=await probe(page,day)
      if(!isHub(page))return changed
      if(today()!==day)return stale
      if(result?.status!=='ready') {
        if(result)return result
        first=undefined
      } else if(!first) {
        first=await result.button.elementHandle({timeout:1000})
      } else {
        if(!await result.button.evaluate((el,candidate)=>el===candidate,first))return changed
        if(!isHub(page) || today()!==day)return stale
        if(dry)return ready
        progress.clicked=true
        await first.click({timeout:3000})
        // A transient message or merely finding the hub never proves success.
        await page.getByText(complete).filter({visible:true}).first().waitFor({timeout:3000}).catch(()=>{})
        if(!isHub(page) || today()!==day)return unknown
        const response=await page.goto(hub,{waitUntil:'domcontentloaded',timeout:15000})
        if(!response?.ok())return unknown
        const end=Date.now()+4000
        do {
          if(!isHub(page) || today()!==day)return unknown
          const verified=await probe(page,day)
          if(verified===already && isHub(page) && today()===day)return done
          if(verified && verified.status!=='ready')return unknown
          await pause(300)
        }while(Date.now()<end)
        return unknown
      }
      await pause(first?750:300)
    }while(Date.now()<deadline)
    return unavailable
  }catch{
    return progress.clicked ? unknown : changed
  }
}
