import {setTimeout as sleep} from 'node:timers/promises'

export const aliyunSite = Object.freeze({
  name:'阿里云盘 · 好运签',
  url:'https://pages.alipan.com/mobile-page/web/dailycheck.html?disableNav=YES',
  loginUrl:'https://www.alipan.com/sign/in',
  description:'仅识别官方「好运签」页面。网页可能要求前往 App，扫码登录不保证活动可用。请核对设备名额及平台对第三方工具的使用限制。'
})

const failed = message=>({status:'failed',message})
const manual = failed('「好运签」网页提示使用阿里云盘 App。请在 App 中核对今日签到，勿重复扫码。')
const login = {status:'login',message:'阿里云盘需要登录或验证。请先确认可用设备数，再使用官方登录页面。'}
const unknown = {status:'unknown',message:'已尝试签到，未确认当天结果。请在阿里云盘 App 核对，今天不再自动重试。'}
const success = {status:'success',message:'阿里云盘「好运签」页面已确认今日签到'}
const already = {status:'already',message:'阿里云盘「好运签」显示今日已签到'}
const ready = {status:'ready',message:'已识别「好运签」的签到按钮，未点击'}
const label = /^(?:立即签到|今日签到|每日签到|签到)$/
const completed = /^(?:今日|今天)(?:已签到|已完成签到|签到成功)[！!。]?$/
const loginOrigins = new Set(['https://auth.alipan.com','https://passport.alipan.com'])
const activity = new URL(aliyunSite.url)

function isActivity(url) {
  return url.origin===activity.origin && url.pathname===activity.pathname &&
    !url.username && !url.password && !url.hash &&
    (url.search==='' || url.search===activity.search)
}

async function inspect(page,day,clicked) {
  const url = new URL(page.url())
  if (loginOrigins.has(url.origin) || url.origin==='https://www.alipan.com' && url.pathname==='/sign/in') return login
  if (!isActivity(url)) return failed('未停留在阿里云盘官方「好运签」活动页，未操作')
  const body = page.locator('body')
  if (!await body.count()) return
  const visible = (await body.innerText()).replace(/[ \t]+/g,'')
  if (/扫码登录|请先登录|重新登录|登录已过期|安全验证|请完成验证/.test(visible)) return login

  // The public landing page uses artwork for “前往阿里云盘 App 解锁每日福利”.
  // A visit or a valid cloud-drive login does not prove check-in eligibility.
  if (/登录即可解锁以下福利|(?:前往|打开|请在)(?:阿里云盘)?App(?:内)?(?:完成|参与|解锁|签到)/i.test(visible)) return manual
  if (!/好运签/.test(await page.title())) return
  if (/活动已结束|活动已下线|签到已关闭/.test(visible)) return failed('阿里云盘「好运签」当前不可用，请核对活动状态')

  const dates = visible.matchAll(/(?:签到日期|当前日期|今日日期)[:：]?(\d{4})[-年/](\d{1,2})[-月/](\d{1,2})日?/g)
  for (const [,y,m,d] of dates) {
    if ([y,m.padStart(2,'0'),d.padStart(2,'0')].join('-')!==day) return failed('阿里云盘活动日期与今天不符，未操作')
  }
  if (await page.getByText(completed).filter({visible:true}).count()) return clicked ? success : already
  if (clicked) return
  const button = page.getByRole('button',{name:label}).filter({visible:true})
  const count = await button.count()
  if (count>1) return failed('存在多个签到目标，请在阿里云盘 App 中核对')
  if (!count || !await button.isEnabled()) return
  if (!label.test((await button.innerText()).trim()) ||
      await button.evaluate(el=>!!el.closest('a,form,[href],[formaction]'))) {
    return failed('无法确认是独立签到按钮，请在阿里云盘 App 中核对')
  }
  return {...ready,button}
}

export async function runAliyun(page,task,{dry,day,progress,today}) {
  if (task.kind!=='aliyun' || task.url!==aliyunSite.url) return failed('阿里云盘任务地址不正确，未操作')
  try {
    const until=Date.now()+8000
    let stableSince=0
    do {
      if (today()!==day) return failed('日期已切换，未操作')
      const state=await inspect(page,day,false)
      if (state && state.status!=='ready') return state
      if (!state) stableSince=0
      else if (!stableSince) stableSince=Date.now()
      else if (Date.now()-stableSince>=750) {
        if (today()!==day || !isActivity(new URL(page.url()))) return failed('日期或活动页面发生变化，未操作')
        if (dry) return ready
        // Pin the observed control. A redraw must never retarget a different offer.
        const handle=await state.button.elementHandle({timeout:1000})
        if (!isActivity(new URL(page.url())) || today()!==day || !label.test((await handle.innerText()).trim())) {
          return failed('日期或签到按钮发生变化，未操作')
        }
        progress.clicked=true
        await handle.click({timeout:4000})
        const deadline=Date.now()+6000
        do {
          const result=await inspect(page,day,true)
          if (today()!==day) return unknown
          if (result) return result.status==='success'?result:unknown
          await sleep(250)
        }while(Date.now()<deadline)
        return unknown
      }
      await sleep(250)
    }while(Date.now()<until)
    return failed('未看到明确的当日签到状态或按钮，请在阿里云盘 App 中核对')
  } catch {
    return progress.clicked ? unknown : failed('阿里云盘页面未能完成检查，请在 App 中核对')
  }
}
