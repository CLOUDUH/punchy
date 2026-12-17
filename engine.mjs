import {sites,runners} from './sites.mjs'
import { chromium } from 'playwright-core'
import { BlockList, connect, isIP } from 'node:net'
import { lookup } from 'node:dns/promises'
import { createServer, request } from 'node:http'
import { request as httpsRequest } from 'node:https'
import { access, mkdir, rename, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { ensure, local, preset, url115 } from './model.mjs'

const { scope, frame, success, login, steps } = preset()
export const default115 = { scope, frame, success, login, steps }
const desktop = { width:1200, height:800 }
const keys = new Set('Tab Enter Escape Backspace Delete ArrowLeft ArrowRight ArrowUp ArrowDown Home End PageUp PageDown'.split(' '))
export const executablePath = process.env.CHROME_PATH || (process.platform === 'darwin'
  ? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome' : '/usr/bin/chromium')

// Only public destinations. Reject mixed answers and IPv6 transition ranges.
// The proxy connects to the checked IP, not a second lookup by the browser.
const blocked = new BlockList()
for (const cidr of [
  '0.0.0.0/8','10.0.0.0/8','100.64.0.0/10','127.0.0.0/8','169.254.0.0/16',
  '172.16.0.0/12','192.0.0.0/24','192.0.2.0/24','192.88.99.0/24','192.168.0.0/16',
  '198.18.0.0/15','198.51.100.0/24','203.0.113.0/24','224.0.0.0/3','168.63.129.16/32',
  '2001::/23','2001:db8::/32','2002::/16','3fff::/20'
]) {
  const [ip,bits] = cidr.split('/')
  blocked.addSubnet(ip, Number(bits), isIP(ip) === 6 ? 'ipv6' : 'ipv4')
}
const unicast = new BlockList()
unicast.addSubnet('2000::', 3, 'ipv6')

async function publicAddress(hostname) {
  const host = hostname.replace(/^\[|\]$/g,'').replace(/\.$/,'')
  if (!isIP(host) && (!host.includes('.') || /\.(localhost|local|internal|lan|home|arpa)$/i.test(host))) return
  const records = isIP(host) ? [{address:host, family:isIP(host)}] : await Promise.race([
    lookup(host, { all:true, order:'ipv4first' }).catch(()=>[]),
    delay(8000, [], {ref:false})
  ])
  if (records.some(({address,family}) => family === 6
    ? !unicast.check(address,'ipv6') || blocked.check(address,'ipv6')
    : blocked.check(address,'ipv4'))) return
  return records[0]?.address
}

export async function publicURL(raw) {
  try {
    const u = new URL(raw)
    return ['http:','https:'].includes(u.protocol) && !u.username && !u.password && !!await publicAddress(u.hostname)
  } catch { return false }
}

// Deliver once without following redirects or resolving the hostname again.
// Keep the original hostname in the request for TLS certificate verification.
export async function postJSON(raw,object,accept) {
  try {
    const url = new URL(raw)
    if (url.protocol !== 'https:' || url.username || url.password) return false
    const signal = AbortSignal.timeout(9000)
    const address = await publicAddress(url.hostname)
    if (!address || signal.aborted) return false
    const body = Buffer.from(JSON.stringify(object))
    const family = isIP(address)
    return await new Promise(ok=>{
      const req = httpsRequest(url,{
        method:'POST', agent:false, signal,
        lookup:(_,options,done)=>options.all ? done(null,[{address,family}]) : done(null,address,family),
        headers:{'Content-Type':'application/json','Content-Length':body.length}
      },async res=>{
        const success = res.statusCode >= 200 && res.statusCode < 300
        if (!success || !accept) {
          ok(success)
          res.destroy()
          return
        }
        // Providers that report application errors in a 2xx JSON response.
        // Never return or log the raw response, which may echo credentials.
        try {
          const chunks = []
          let size = 0
          for await (const chunk of res) {
            size += chunk.length
            if (size > 8192) return ok(false)
            chunks.push(chunk)
          }
          ok(accept(JSON.parse(Buffer.concat(chunks).toString('utf8'))) === true)
        } catch { ok(false) }
      })
      req.on('error',()=>ok(false))
      req.end(body)
    })
  } catch { return false }
}

// CONNECT keeps TLS, certificates and secure WebSockets end-to-end.
// This filter complements, and cannot replace, the host's network policy.
async function browserProxy(resolve,v2proxy) {
  const sockets = new Set()
  const server = createServer(async (req,res)=>{
    function fail() {
      if (res.headersSent) return res.destroy()
      res.writeHead(403).end('Destination unavailable')
    }
    try {
      const url = new URL(req.url)
      if (url.protocol !== 'http:' || url.username || url.password) return fail()
      const address = await resolve(url.hostname)
      if (!address || res.destroyed) return fail()
      const headers = { ...req.headers, host:url.host, connection:'close' }
      delete headers['proxy-authorization']
      delete headers['proxy-connection']
      const upstream = request({
        host:address, port:url.port || 80, path:url.pathname + url.search,
        headers, method:req.method, agent:false
      }, response => {
        res.writeHead(response.statusCode, response.headers)
        response.on('error',()=>res.destroy()).pipe(res)
      })
      upstream.on('error',fail).setTimeout(30000,()=>upstream.destroy())
      res.on('close',()=>upstream.destroy())
      req.pipe(upstream)
    } catch { fail() }
  })
  server.on('connection', socket=>{
    sockets.add(socket)
    socket.on('close',()=>sockets.delete(socket))
  })
  server.on('connect',async (req,client,head)=>{
    try {
      client.on('error',()=>client.destroy())
      const target = new URL('https://' + req.url)
      if(v2proxy && ['v2ex.com','www.v2ex.com','edge.v2ex.com'].includes(target.hostname)) {
        if(target.port || target.username || target.password || target.pathname!=='/')return client.destroy()
        const tunnel=request({host:v2proxy.host,port:v2proxy.port,method:'CONNECT',agent:false,
          path:target.hostname+':443',headers:{host:target.hostname+':443'}})
        tunnel.setTimeout(12000,()=>tunnel.destroy())
        tunnel.on('error',()=>client.destroy())
        tunnel.on('connect',(response,upstream,extra)=>{
          if(response.statusCode!==200 || client.destroyed || extra.length){
            upstream.destroy();client.destroy();return
          }
          upstream.on('error',()=>client.destroy()).on('close',()=>client.destroy())
          upstream.setTimeout(120000,()=>upstream.destroy())
          client.on('close',()=>upstream.destroy())
          client.write('HTTP/1.1 200 Connection Established\r\n\r\n')
          if(head.length)upstream.write(head)
          client.pipe(upstream).pipe(client)
        })
        client.on('close',()=>tunnel.destroy())
        tunnel.end()
        return
      }
      const address = await resolve(target.hostname)
      if (!address || client.destroyed) return client.destroy()
      const upstream = connect(Number(target.port || 443),address,()=>{
        client.write('HTTP/1.1 200 Connection Established\r\n\r\n')
        if (head.length) upstream.write(head)
        client.pipe(upstream).pipe(client)
      })
      upstream.on('error',()=>client.destroy()).on('close',()=>client.destroy())
      client.on('close',()=>upstream.destroy())
      upstream.setTimeout(120000,()=>upstream.destroy())
    } catch { client.destroy() }
  })
  await new Promise((ok,fail)=>server.once('error',fail).listen(0,'127.0.0.1',ok))
  return {
    url:'http://127.0.0.1:' + server.address().port,
    close() { for (const socket of sockets) socket.destroy(); server.close() }
  }
}

const result = (status,message)=>({status,message})
const ready = result('ready','已找到操作目标，未点击')
const already = result('already','已找到成功标记，未重复操作')
const needLogin = result('login','请打开任务浏览器，完成登录或安全验证')
const unknown = result('unknown','已尝试点击，未确认结果。请人工核对，今日不会自动重试')
const variants = ['免费报名','立即报名','报名好运天天见','免费报名好运天天见','立即报名好运天天见',
  '马上报名','马上报名好运天天见','今天免费报名']
const normalize = s=>s.replace(/\s+/g,'')
const only = async loc=>await loc.count() === 1 && await loc.isEnabled()
const dailyButton = page=>page.locator('footer[aria-label="报名操作"] button[type="button"][class*="DailyLuckActivity_signup_control__"]:visible')
const challenge = result('challenge','115 需要安全验证，请在原页面手动完成。')

function dailyPage(page){
  const url=new URL(page.url())
  return url.origin==='https://115.com' && /^\/storage\/endorse\/anniversary(?:\/daily)?\/?$/.test(url.pathname)
}

// After a submission, only ask whether a human prompt is visible. Never
// interact with it, or return page text, images or frame URLs to the caller.
async function challenge115(page){
  if(!dailyPage(page))return false
  const prompt=/请.{0,6}完成.{0,6}验证|安全验证|人机验证|滑动|滑块|拼图验证|拖动|按住|验证码|verify you are human|drag the slider/i
  const widgets='iframe, [role="slider"], canvas, input[placeholder*="验证码"], input[aria-label*="验证码"]'
  for(const frame of page.frames()){
    const active=await frame.getByText(prompt).or(frame.locator(widgets)).filter({visible:true}).evaluateAll(nodes=>nodes.some(el=>{
      if(el.closest('button,a,[role="button"],[aria-hidden="true"],[hidden]') || !el.checkVisibility({checkOpacity:true}))return false
      const text=(el.innerText||'').replace(/\s+/g,'')
      if(/取消|已过期|超时|失败|未通过|失效|已通过|验证成功|重新验证/.test(text))return false
      if(el.tagName==='IFRAME'){
        return el.clientWidth>32 && el.clientHeight>32 &&
          /captcha|geetest|yidun|验证码|安全验证|人机验证|滑动验证|拼图验证/i.test([el.title,el.name,el.id,el.getAttribute('aria-label'),el.src].join(' '))
      }
      if(el.tagName==='INPUT')return !el.disabled && !!el.closest('dialog,[role="dialog"],[aria-modal="true"]')
      if(/拖动|按住|滑动/.test(text) && /滑块|拼图|验证|最右/.test(text) && !/如何|为什么|说明|规则|帮助/.test(text))return true
      if(/^(请.{0,6}完成.{0,6}验证|安全验证|人机验证|滑动验证|滑块验证|拼图验证|请.{0,4}输入验证码|verifyyouarehuman|dragtheslider.*)[。！.!：:]*$/i.test(text))return true
      return el.matches('canvas,[role="slider"]') && !!el.closest('[class*="captcha" i],[id*="captcha" i],[class*="geetest" i],[class*="yidun" i]')
    })).catch(()=>false)
    if(!active)continue
    // Visibility inside an iframe does not imply its outer iframe is visible.
    let visible=true
    for(let child=frame;child?.parentFrame();child=child.parentFrame()){
      const owner=await child.frameElement().catch(()=>null)
      if(!owner){visible=false;break}
      visible=await owner.evaluate(el=>el.checkVisibility({checkOpacity:true,checkVisibilityCSS:true}) &&
        !el.closest('[hidden],[aria-hidden="true"]') && el.clientWidth>32 && el.clientHeight>32).catch(()=>false)
      await owner.dispose()
      if(!visible)break
    }
    if(visible && dailyPage(page))return true
  }
  return false
}

// Keep only a category for a blocking notice that may disappear on navigation.
// A receipt, a toast or other members' activity is never proof of enrolment.
async function signupIssue(page){
  if(new URL(page.url()).origin!=='https://115.com')return
  const notices=await page.locator('[class*="DailyLuckActivity_notice__"]:visible, [class*="DailyLuckActivity_signup_guide__"]:visible, dialog:visible, [role="alert"]:visible').allInnerTexts()
  const text=normalize(notices.join(' '))
  if(/登录已失效|请先登录|登录后|取消验证|验证已超时|验证未通过|验证码加载失败|验证已失效|请重新验证|安全验证/.test(text))return 'login'
  if(/先领.{0,8}空间|请先领取.{0,8}空间/.test(text))return 'space'
}

// An observer only gets an isolated button / completion label. Never fall back
// to a viewport capture or expose a locator, its attributes, or the page URL.
async function preview(target) {
  if (await target.count()!==1) return
  const node = await target.elementHandle({timeout:500})
  try {
    await node.scrollIntoViewIfNeeded({timeout:750})
    const safe = el=>{
      if (window!==window.top || !el.isConnected || el.isContentEditable ||
          el.matches('input:not([type=button]):not([type=submit]),textarea,select,img,svg,canvas,video,iframe') ||
          el.querySelector('input,textarea,select,[contenteditable],img,canvas,video,iframe')) return false
      if (document.querySelector('input[type=password],input[autocomplete="one-time-code"]')?.getClientRects().length ||
          /请先登录|扫码登录|请完成验证|安全验证|人机验证|Verify you are human/i.test(document.body.innerText)) return false
      const label = (el.tagName==='INPUT' ? el.value : el.innerText || '').trim()
      if (!label || label.length>80 || /@|\d{7,}|https?:|密码|登录验证|验证码|扫码登录|安全验证|人机验证/i.test(label)) return false
      const {x,y,width,height}=el.getBoundingClientRect()
      return width>0 && height>0 && width<=560 && height<=128 &&
        el.contains(document.elementFromPoint(x+width/2,y+height/2))
    }
    if (!await node.evaluate(safe)) return
    const bytes = await node.screenshot({type:'jpeg',quality:88,timeout:1200})
    if (await node.evaluate(safe)) return bytes.toString('base64')
  } finally { await node.dispose() }
}

function observer(onStage) {
  let step = 0
  return async (stage,target)=>{
    const event = {stage}
    if (stage==='ready') step++
    if (stage==='ready' || stage==='clicked') event.step = step
    if (target) {
      const image = await preview(target).catch(()=>undefined)
      if (image) event.image = image
    }
    // A failed capture or disconnected viewer must never turn a submission
    // into a retry, or interrupt verification of a click already made.
    try { await onStage(event) } catch {}
  }
}

// CSS selectors can keep matching while a control changes its label or
// destination. Compare inside Chromium so those values never leave the page.
async function rememberAction(target) {
  return target.evaluateHandle(el=>{
    const read = node=>JSON.stringify([node.tagName,node.innerText,node.getAttribute('aria-label'),
      node.getAttribute('href'),node.getAttribute('onclick'),node.getAttribute('formaction'),
      node.matches('input[type=button],input[type=submit]') ? node.value : null])
    const expected = read(el)
    return node=>node===el && read(node)===expected
  })
}

async function inspect115(page,task,day) {
  if(!dailyPage(page))return needLogin
  // A guest sees the same signup button as a signed-in user.
  if (await page.getByText(/^(登录后看看我能领取多少|登录查看)$/).filter({visible:true}).count()) return needLogin
  const date = page.locator('[class*="DailyLuckActivity_period_date__"]:visible')
  const header = page.locator('[class*="DailyLuckActivity_period_heading__"]:visible')
  const button = dailyButton(page)
  if (await date.count() !== 1 || await button.count() !== 1 || await header.count() !== 1) return
  const label = normalize(await date.innerText())
  const dateParts = label.match(/^(\d{4})年(\d{1,2})月(\d{1,2})日.*报名日期[（(]北京时间[）)]/)
  if (!dateParts) return result('failed','未能识别 115 报名日期，未操作')
  const displayed = dateParts.slice(1).map(v=>v.padStart(2,'0')).join('-')
  if (displayed !== day) return result('failed','报名日期与北京时间当天不符，未操作')
  const raw = await button.innerText()
  const text = normalize(raw)
  const heading = normalize(await header.innerText())
  if (!heading.includes('每天报名，好运相见')) return
  if (text.startsWith('已报名好运天天见') && heading.includes('已报名好运天天见')) return already
  if (/登录|验证/.test(text)) return needLogin
  if (heading.includes('已报名') || /已报名|未开放|即将|截止|结束/.test(text)) return
  // The button has a short accessible name and a separate <small> explanation.
  // Only strip the verified free-entry notice. A new condition must fail closed.
  const title = text.replace(/免费报名[·•]明天11[:：]15开奖时无需在线$/,'')
  const configured = normalize(task.steps[0].value)
  const aria = await button.getAttribute('aria-label')
  const matches = configured===variants[0] ? variants.includes(title) : configured===title || configured===text
  if (!matches || !title.includes('报名') || /VIP|支付|元|券|星期五|兑换|购买|取消|分享|套餐|开通|充值|授权|订阅|领取|付费|¥|￥/i.test(text) ||
      (aria && ![text,title].includes(normalize(aria)))) {
    return result('failed','115 报名按钮或附加说明与免费报名规则不符，未点击')
  }
  // Keep both checks attached to the locator until Playwright actually clicks.
  // The subtitle can change without changing aria-label.
  const fullText = new RegExp('^\\s*'+[...text].map(c=>RegExp.escape(c)).join('\\s*')+'\\s*$')
  const target = button.filter({hasText:fullText}).and(page.getByRole('button',{name:aria || raw,exact:true}))
  if (!await only(target)) return result('failed','115 报名按钮不可用或名称不一致，未点击')
  return {...ready,target}
}

function selector(s) {
  ensure(!s.includes('>>'), '请使用单个 CSS 选择器')
  return 'css=' + s
}
function substitute(s,day) { return s.replaceAll('{{date}}',day) }
function rootFor(page,task) {
  const view = task.frame ? page.frameLocator(selector(task.frame)) : page
  return task.scope ? view.locator(selector(task.scope)) : view
}
function targetFor(page,task,step,day) {
  const root = rootFor(page,task)
  const value = substitute(step.value,day)
  const loc = step.type === 'css' ? root.locator(selector(value)) :
    root.getByText(value, { exact:step.type==='text' })
  return loc.filter({visible:true})
}
async function inspect(page,task,day,step) {
  if (new URL(page.url()).origin !== new URL(task.url).origin) return needLogin
  if (await page.locator('input[type=password]:visible,input[autocomplete="one-time-code"]:visible').count() ||
      await page.getByText(/扫码登录|请先登录|登录后参与|安全验证|请完成验证|人机验证|Verify you are human/i).filter({visible:true}).count()) return needLogin
  if (task.kind === '115') {
    return inspect115(page,task,day)
  }
  if (task.login) {
    const text = substitute(task.login,day)
    if (await page.getByText(text).filter({visible:true}).count() ||
        (task.frame && await page.frameLocator(selector(task.frame)).getByText(text).filter({visible:true}).count())) return needLogin
  }
  const marker = substitute(task.success,day)
  if (await rootFor(page,task).getByText(marker).filter({visible:true}).count()) return already
  if (!step || step.type === 'delay') return ready
  const target = targetFor(page,task,step,day)
  if (step.type === 'wait' ? await target.count() : await only(target)) return { ...ready, target }
}

// Wait for client-side rendering. Require a stable first actionable state.
async function observe(page,task,day,{step,verify=false,timeout=task.kind==='115'?16000:8000,settle=0,progress}={}) {
  const end = performance.now()+timeout
  let firstReady,firstTick,firstConfirmed,blockedAt,blocked
  do {
    // A redirect after submission can replace the document during a read.
    // Retry only the read-only verification in the original timeout window.
    let state
    try {state = await inspect(page,task,day,step)}
    catch(err){
      if(!verify || page.isClosed() || !/Execution context was destroyed|because of a navigation/i.test(err.message))throw err
    }
    if (progress && await challenge115(page)) return challenge
    if (progress && !progress.issue)progress.issue=await signupIssue(page).catch(()=>undefined)
    if (state?.status === 'already') {
      if (!verify || task.kind!=='115') return state
      // Wait for the account and enrollment markers to settle after navigation.
      firstConfirmed ??= performance.now()
      if (performance.now()-firstConfirmed>=500) return state
    } else firstConfirmed=undefined
    if (state?.status === 'login' || (!verify && state?.status === 'failed')) {
      if (task.kind!=='115') return state
      // 115 may briefly render its guest banner or yesterday's date before
      // resolving the account and period. Verification can wait its full window.
      if (blocked?.message!==state.message) {blocked=state;blockedAt=performance.now()}
      if (!verify && performance.now()-blockedAt>=2000) return state
    } else blocked=undefined
    if (state?.status === 'ready') {
      firstReady ??= performance.now()
      if (!verify && task.kind==='115') {
        // The server-rendered button may look actionable before hydration.
        // When this layout has a countdown, wait for the site to update it.
        const ticks=await page.locator('[class*="DailyLuckActivity_digits__"][role="timer"]:visible').allInnerTexts()
        if (ticks.length===1) firstTick ??= ticks[0]
        if (firstTick!==undefined && (ticks.length!==1 || ticks[0]===firstTick)) {
          await delay(250)
          continue
        }
      }
      if (!verify && performance.now()-firstReady >= settle) {
        if (task.kind!=='115') return state
        // The narrow layout puts the footer inside nested scrolling panels.
        // Trial checks visibility and actionability without dispatching a click.
        try {await state.target.click({trial:true,timeout:3500})}
        catch {return result('failed','115 报名按钮已变化或被遮挡，未点击')}
        return await inspect(page,task,day,step) || result('failed','115 报名区已变化，未点击')
      }
    } else firstReady=firstTick=undefined
    await delay(250)
  } while (performance.now()<end)
  // The signup button can precede a delayed success response. Only report
  // that it is still present after the full read-only observation window.
  if (verify && task.kind==='115' && firstReady!==undefined && performance.now()-firstReady>=1000) return ready
  if (firstTick!==undefined) return result('failed','115 开奖倒计时尚未更新，活动页可能未加载完成，未点击')
  return blocked || result('failed',task.kind==='115'
    ? '未找到唯一的 115 当日报名区，请在登录窗口检查活动页是否已加载'
    : '未找到唯一可用的目标，请检查登录、页面范围和步骤')
}

async function visit(page,url,builtin=false) {
  const response = await page.goto(url,{waitUntil:'domcontentloaded', timeout:30000})
  if (response?.status() === 401) return needLogin
  if (builtin && response?.status()===403) return result('failed','站点拒绝访问（403），无法判断是否已登录。请先检查访问条件，勿反复登录。')
  if (!response?.ok()) return result('failed','页面无法访问，请检查网址、网络和登录状态')
}

export async function executeSteps(page,task,dry,day,progress,today,afterClick) {
  const daily = task.kind === '115'
  const actions = daily ? task.steps.slice(0,1) : task.steps
  if (dry) {
    const step = actions.find(s=>s.type !== 'delay')
    const {status,message} = await observe(page,task,day,{step,settle:1000})
    return result(status,message)
  }
  for (const step of actions) {
    if (step.type === 'delay') {
      await delay(Number(step.value))
      continue
    }
    let state = await observe(page,task,day,{step,settle:progress.clicked ? 0 : 1000})
    if (progress.report && state.status==='ready' && step.type!=='wait') {
      const same = step.type==='css' ? await rememberAction(state.target) : null
      try {
        await progress.report('ready',state.target)
        // Capture and delivery can take time. Recheck the real page and
        // completion marker after both, before allowing a click.
        state = await inspect(page,task,day,step)
        if (!state || (same && state.target && !await state.target.evaluate((node,check)=>check(node),same))) {
          state = result('failed','页面在点击前已变化，未操作')
        }
      } finally { await same?.dispose() }
    }
    if (state.status === 'already' && progress.clicked) break
    if (state.status !== 'ready') return progress.clicked ? unknown : state
    if (step.type === 'wait') continue
    ensure(state.target && ['text','css'].includes(step.type),'无法识别点击目标')
    // The scheduler recorded a day before launching Chromium. Never spend
    // tomorrow's action against yesterday's schedule if loading ran late.
    if (today() !== day) return progress.clicked ? unknown : result('failed','日期已切换，未点击。请按新日期检查')
    progress.clicked = true
    await state.target.click({timeout:5000})
    if (progress.report) await progress.report('clicked')
    if (afterClick) await afterClick()
  }
  if (!progress.clicked) return result('failed','请添加一个点击步骤')
  const confirmed = result('success',daily ? '刷新后已确认当日 115 报名' : '已点击并确认成功标记')
  const initial = await observe(page,task,day,{verify:true,timeout:daily?12000:5000,progress:daily?progress:null})
  if (today() !== day) return unknown
  if (daily && (initial.status==='challenge' || await challenge115(page))) return challenge
  if (!daily && initial.status === 'already') return confirmed
  const unconfirmed=progress.issue?{...unknown,issue:progress.issue}:unknown
  // Revisit using a GET; reloading a POST response can resubmit a form.
  if (await visit(page,task.url)) return unconfirmed
  const verified = await observe(page,task,day,{verify:true})
  return today() === day && verified.status === 'already' ? confirmed : unconfirmed
}

export class Engine {
  constructor(dataDir,{resolve=publicAddress, setup, now=()=>new Date()}={}) {
    this.dataDir = dataDir
    this.profiles = join(dataDir,'profiles')
    this.resolve = resolve
    this.setup = setup
    this.now = now
  }
  fork() {
    return new Engine(this.dataDir,{resolve:this.resolve,setup:this.setup,now:this.now})
  }
  async confirmed115(task,day) {
    if (task.kind!=='115' || day!==local('Asia/Shanghai',this.now()).day) return false
    const state=await inspect(this.context.pages()[0],task,day)
    return state?.status==='already'
  }
  async open(task,{automatic=false,dciState,fresh=false}={}) {
    const builtin=Object.hasOwn(sites,task.kind)
    ensure(builtin || task.kind==='custom' || task.kind==='115','不支持的任务类型')
    const site=builtin?sites[task.kind]:null
    ensure(!site || task.url===site.url,'内置站点地址不正确')
    ensure(!['dci','stored'].includes(task.source)||(automatic && builtin && dciState),'旧会话不可用于交互登录')
    ensure(!this.browser && !this.proxy, '浏览器正在使用', 409)
    ensure(/^[a-zA-Z0-9_-]+$/.test(task.id), '无效的任务编号')
    ensure(task.kind !== '115' || task.url === url115,'115 活动地址不正确')
    const u = new URL(task.url)
    ensure(['https:','http:'].includes(u.protocol) && !u.username && !u.password,'仅支持 HTTP 和 HTTPS')
    try {
      await mkdir(this.profiles,{recursive:true,mode:0o700})
      this.file = join(this.profiles, task.id+'.json')
      const storageState = dciState ? {cookies:dciState.cookies,origins:[]} : fresh ? undefined : await access(this.file).then(()=>this.file,e=>{
        if (e.code !== 'ENOENT') throw e
      })
      this.proxy = await browserProxy(this.resolve,task.kind==='v2ex'?dciState?.proxy:null)
      this.browser = await chromium.launch({
        executablePath, headless:true, timeout:30000, chromiumSandbox:process.platform !== 'linux',
        proxy:{server:this.proxy.url,bypass:'<-loopback>'},
        args:['--force-webrtc-ip-handling-policy=disable_non_proxied_udp','--disable-quic']
      })
      this.context = await this.browser.newContext({
        storageState, locale:'zh-CN', viewport:desktop, timezoneId:builtin || task.kind === '115' ? 'Asia/Shanghai' : task.zone || 'Asia/Shanghai',
        acceptDownloads:false, serviceWorkers:'block'
      })
      this.context.setDefaultTimeout(5000)
      this.context.on('page',page=>page.on('framenavigated',frame=>{
        if (frame===page.mainFrame() && !/^(https?:\/\/|about:blank$)/.test(frame.url())) page.close().catch(()=>{})
      }))
      if (this.setup) await this.setup(this.context)
      const page = await this.context.newPage()
      const failure = await visit(page,site && !automatic?site.loginUrl:task.url,builtin)
      if (failure?.status === 'failed' && !builtin) throw new Error(failure.message)
      this.save = !dciState && !(automatic && (failure || fresh))
      return failure
    } catch (err) {
      await this.close().catch(()=>{})
      throw err
    }
  }
  async run(task,{dry=false,day,dciState,onStage,verifyOnly=false,holdChallenge=false}={}) {
    if (verifyOnly && (task.kind!=='115' || dciState || !day)) return result('failed','仅支持按报名日期核对 115 任务')
    const progress = { clicked:false }
    let outcome
    try {
      const builtin=Object.hasOwn(sites,task.kind)
      const today = ()=>local(builtin || task.kind==='115' ? 'Asia/Shanghai' : task.zone || 'Asia/Shanghai',this.now()).day
      day ||= today()
      if (verifyOnly && day!==today()) return result('unknown','报名日期已切换，未核对')
      // Retired membership service: check the public page without resuming
      // or overwriting a login profile left by a previous release.
      const retired=task.kind==='iqiyi'
      if(retired){dry=true;dciState=undefined}
      outcome=await this.open(task,{automatic:true,dciState,fresh:retired})
      if (!outcome && verifyOnly) {
        // Fresh GET with the task's saved profile. Never enter the action runner,
        // even when the free signup button is visible or dry was omitted.
        const state=await observe(this.context.pages()[0],task,day,{verify:true,timeout:8000})
        outcome=today()===day && ['already','login','ready'].includes(state.status)
          ? state : result('unknown','未能确认当日 115 报名结果，未点击')
      } else if (!outcome) {
        const page=this.context.pages()[0]
        if (!dry && !dciState && typeof onStage==='function' && ['115','custom','v2ex','fnos'].includes(task.kind)) {
          progress.report = observer(onStage)
          await progress.report('opened')
        }
        outcome=builtin ? await runners[task.kind](page,task,{dry,day,progress,today}) :
          await executeSteps(page,task,dry,day,progress,today)
        if (progress.report && ['success','already'].includes(outcome.status)) {
          const marker = builtin ? progress.marker : task.kind==='115' ? dailyButton(page) :
            rootFor(page,task).getByText(substitute(task.success,day),{exact:true}).filter({visible:true})
          await progress.report(outcome.status==='already'?'already':'verified',marker)
        }
      }
      if(dciState && outcome.status==='login'){
        outcome=result('login','登录已失效或需验证，请暂停任务后重新登录。')
      }
    } catch {
      outcome = progress.clicked ? unknown : result('failed','未完成页面检查，请检查网络、登录和操作规则')
    } finally {
      const keep=holdChallenge && task.kind==='115' && !dry && !verifyOnly && !dciState &&
        progress.clicked && outcome?.status==='challenge'
      try { if(!keep)await this.close({discard:verifyOnly}) }
      catch { outcome = progress.clicked ? unknown : result('failed','保存登录状态失败，请检查数据卷和写入权限') }
    }
    return outcome
  }
  current() {
    const page = this.context?.pages().at(-1)
    ensure(page && !page.isClosed(), '浏览器已关闭，请重新打开',409)
    return page
  }
  async shot() {
    return this.current().screenshot({type:'jpeg', quality:80, timeout:5000})
  }
  async input({type,x,y,delta,key,text}) {
    const page = this.current()
    if (type==='cancel') return page.mouse.up()
    if (['click','down','move','up'].includes(type) || (type==='scroll' && x!=null)) {
      ensure(Number.isFinite(x) && x>=0 && x<desktop.width && Number.isFinite(y) && y>=0 && y<desktop.height,'坐标超出范围')
      if (type==='click') return page.mouse.click(x,y)
      await page.mouse.move(x,y)
      if (type==='down') return page.mouse.down()
      if (type==='up') return page.mouse.up()
      if (type==='move') return
    }
    if (type==='scroll') {
      ensure(Number.isFinite(delta),'无效的滚动距离')
      return page.mouse.wheel(0,Math.min(2000,Math.max(-2000,delta)))
    }
    if (type==='text') {
      ensure(typeof text==='string' && text.length<=2048,'文字过长')
      return page.keyboard.insertText(text)
    }
    if (type==='key') {
      ensure(keys.has(key),'不支持该按键')
      return page.keyboard.press(key)
    }
    if (type==='reload') return page.reload({ waitUntil:'domcontentloaded',timeout:20000 })
    if (type==='back') return page.goBack({ waitUntil:'domcontentloaded',timeout:20000 })
    ensure(false,'未知的浏览器操作')
  }
  async close({discard=false}={}) {
    try {
      if (this.context && this.save && !discard) {
        const state = await this.context.storageState({indexedDB:true})
        await writeFile(this.file+'.tmp',JSON.stringify(state),{mode:0o600})
        await rename(this.file+'.tmp',this.file)
      }
    } finally {
      this.save = false
      await this.browser?.close().catch(()=>{})
      this.proxy?.close()
      this.proxy = this.context = this.browser = undefined
    }
  }
  async shutdown() { await this.close() }
}
