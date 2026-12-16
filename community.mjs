// Direct website flows only. The browser owns the session and executes the
// site's rendered button. Session selection is handled by the browser engine.
export const communitySites = {
  v2ex: {
    name:'V2EX',
    url:'https://www.v2ex.com/mission/daily',
    loginUrl:'https://www.v2ex.com/mission/daily',
    description:'领取每日登录铜币，重新打开任务页核对领取状态。'
  },
  fnos: {
    name:'飞牛社区',
    url:'https://club.fnnas.com/plugin.php?id=zqlj_sign',
    loginUrl:'https://club.fnnas.com/',
    description:'在飞牛官方社区签到，无需访问 NAS 管理后台。'
  }
}
const v2Origins=new Set(['https://www.v2ex.com','https://edge.v2ex.com','https://v2ex.com'])
const result=(status,message)=>({status,message})
const login=result('login','请在任务浏览器完成社区登录或安全验证')
const unknown=result('unknown','已尝试点击，回到签到页后未确认当日结果，请人工核对')
const changed=result('failed','未识别唯一的签到入口，请检查登录状态和页面是否变化')
const stale=result('failed','签到日期与当前日期不符，未点击')
const ready=result('ready','已识别签到按钮，未点击')
const verifyText=/人机验证|安全验证|请完成验证|请先登录|登录后才能|您需要先登录|Please sign in to continue|Verify you are human/i
const clean=text=>text.replace(/\s+/g,' ').trim()
const wait=ms=>new Promise(resolve=>setTimeout(resolve,ms))

// Only bind an actionable locator to an exact, validated attribute.
function bind(locator,attr,value,page) {
  return locator.and(page.locator('['+attr+'='+JSON.stringify(value)+']'))
}
function dailyLink(src,base,origin) {
  if (!src) return false
  let target
  try {target=new URL(src,base)} catch {return false}
  return target.origin===origin && !target.username && !target.password &&
    target.pathname==='/mission/daily/redeem' && !target.hash &&
    /^\?once=[a-z0-9_-]+$/i.test(target.search)
}
async function v2ex(page,day,url) {
  if(url.pathname!=='/mission/daily' || url.search) return changed
  const main=page.locator('#Main:visible')
  if(await main.count()!==1)return
  const text=clean(await main.innerText())
  const title=/每日登[录錄入][奖獎][励勵]|daily (?:login|sign.in) (?:reward|bonus)/i
  const stamp=text.match(/(?:每日登[录錄入][奖獎][励勵]|daily (?:login|sign.in) (?:reward|bonus))\s*(20\d\d)[-/.]?(\d\d)[-/.]?(\d\d)/i)
  if(stamp && stamp.slice(1).join('-')!==day)return stale
  const completed=/每日登[录錄入][奖獎][励勵]已[领領]取|(?:已[领領]取|已[经經][领領]取)(?:今日的?)?(?:每日)?登[录錄入][奖獎][励勵]|daily (?:login|sign.in) (?:reward|bonus) (?:has (?:already )?been |already )?(?:claimed|redeemed|collected)|(?:claimed|redeemed|collected) (?:your |the |today.s )?daily (?:login|sign.in) (?:reward|bonus)/i.test(text)
  const buttons=main.locator('input[type="button"][onclick*="/mission/daily/redeem"]:visible,button[onclick*="/mission/daily/redeem"]:visible,a[href*="/mission/daily/redeem"]:visible')
  const count=await buttons.count()
  const balance=main.locator('input[type="button"][onclick*="/balance"]:visible')
  const redeemed=completed || (title.test(text) && await balance.count()===1 &&
    /^(?:window\.)?location\.href\s*=\s*(['"])\/balance\1;?$/.test((await balance.getAttribute('onclick')).trim()))
  if(redeemed)return count?changed:result('already','V2EX 今天的登录奖励已领取')
  if(!count)return
  if(count!==1 || !await buttons.isEnabled())return changed
  const tag=await buttons.evaluate(el=>el.tagName)
  const label=clean(tag==='INPUT'?await buttons.inputValue():await buttons.innerText())
  if(!/^(?:[领領]取\s*(?:X|\d+)\s*[铜銅][币幣]|[领領]取(?:今日的?)?登[录錄入][奖獎][励勵]|(?:claim|redeem|collect|get) (?:x|\d+) (?:copper|bronze)(?: coins?)?|(?:claim|redeem|collect|get) (?:your )?daily (?:login|sign.in) (?:reward|bonus))$/i.test(label))return changed
  const link=tag==='A'
  const attr=link?'href':'onclick'
  const value=await buttons.getAttribute(attr)
  const path=link?value:value?.trim().match(/^(?:window\.)?location(?:\.href)?\s*=\s*(['"])([^'"]+)\1;?$/)?.[2]
  if(!dailyLink(path,await buttons.evaluate(el=>el.baseURI),url.origin) ||
    (link && await buttons.getAttribute('onclick')!==null))return changed
  const target=bind(buttons,attr,value,page).and(page.getByRole(link?'link':'button',{name:label,exact:true}))
  return {target}
}

async function fnos(page,url,day) {
  if(url.pathname!=='/plugin.php' || url.search!=='?id=zqlj_sign')return changed
  // The public Discuz guest page also renders a working-looking sign link.
  // Only read a boolean from the page. Never store or report the user's ID.
  const member=await page.evaluate(()=>{
    if(typeof discuz_uid==='undefined')return null
    return /^[1-9]\d*$/.test(String(discuz_uid))
  })
  if(member===false)return login
  if(member!==true)return result('failed','未能确认飞牛社区的登录身份，未操作')
  const date=(await page.title()).match(/^(20\d\d)年(\d{1,2})月(\d{1,2})日/)
  if(date && [date[1],date[2].padStart(2,'0'),date[3].padStart(2,'0')].join('-')!==day)return stale
  const controls=page.locator('a.btna:visible,button.btna:visible,a[href*="id=zqlj_sign"][href*="sign="]:visible')
  const labels=(await controls.allInnerTexts()).map(clean)
  const matching=labels.map((text,i)=>({text,i})).filter(({text})=>/^(?:今日已打卡|今日已签到|已签到|点击打卡|立即签到|点击签到)$/.test(text))
  if(!matching.length)return
  if(matching.length!==1)return changed
  const [{text,i}]=matching
  if(text.includes('已'))return result('already','飞牛社区今天已签到')
  const button=controls.nth(i)
  const value=await button.getAttribute('href')
  if(!value || !await button.isEnabled() || await button.getAttribute('onclick')!==null)return changed
  const link=new URL(await button.evaluate(el=>el.href))
  if(link.origin!==url.origin || link.username || link.password || link.pathname!=='/plugin.php' ||
     link.hash || !/^\?id=zqlj_sign&sign=[a-z0-9_-]+$/i.test(link.search))return changed
  const target=bind(controls,'href',value,page).and(page.getByRole('link',{name:text,exact:true}))
  return {target}
}

async function inspect(page,kind,day) {
  const url=new URL(page.url())
  const v2=kind==='v2ex'
  if(!(v2?v2Origins.has(url.origin):url.origin==='https://club.fnnas.com'))return login
  if(url.pathname==='/signin' || url.searchParams.get('mod')==='logging' ||
     await page.locator('a.top[href^="/signin"]:visible,a[href*="mod=logging"][href*="action=login"]:visible').count() ||
     await page.locator('form[action*="/signin"]:visible,#lsform:visible,#loginform:visible,input[type=password]:visible,input[autocomplete="one-time-code"]:visible').count() ||
     await page.getByText(verifyText).filter({visible:true}).count())return login
  return v2?v2ex(page,day,url):fnos(page,url,day)
}

async function observe(page,kind,day,verify=false) {
  const end=performance.now()+3500
  do {
    const state=await inspect(page,kind,day)
    if(state?.status)return state
    if(state?.target && !verify) {
      if(await state.target.count()!==1)return changed
      return state
    }
    await wait(200)
  } while(performance.now()<end)
  return changed
}

export async function runCommunity(page,task,{dry,day,progress,today}) {
  const {kind}=task
  if(!Object.hasOwn(communitySites,kind) || task.url!==communitySites[kind].url)return changed
  try {
    if(progress.report) {
      // Only a short, exact completion label may be shown. Avoid capturing
      // the surrounding community page or the user's balance.
      progress.marker = (kind==='v2ex'
        ? page.locator('#Main').getByText(/^每日登[录錄入][奖獎][励勵]已[领領]取$/)
        : page.getByText(/^(今日已打卡|今日已签到|已签到)$/)).filter({visible:true})
    }
    const first=await observe(page,kind,day)
    if(today()!==day)return stale
    if(!first.target)return first
    if(dry)return ready
    if(progress.report)await progress.report('ready',first.target)
    // Revalidate immediately before the single click; never retry a possibly
    // completed action in this invocation, including navigation timeouts.
    const state=await inspect(page,kind,day)
    if(!state?.target)return state||changed
    if(await state.target.count()!==1 || !await state.target.isEnabled())return changed
    if(today()!==day)return stale
    progress.clicked=true
    await state.target.click({timeout:5000})
    if(progress.report)await progress.report('clicked')
    await wait(650)
    if(today()!==day)return unknown
    // A fresh read of the canonical page verifies the persisted result.
    const response=await page.goto(task.url,{waitUntil:'domcontentloaded',timeout:20000})
    if(!response?.ok())return unknown
    const verified=await observe(page,kind,day,true)
    if(today()!==day || verified.status!=='already')return unknown
    return result('success',kind==='v2ex'?'已核对 V2EX 今日登录奖励领取成功':'已核对飞牛社区今日签到成功')
  } catch {
    return progress.clicked?unknown:changed
  }
}
