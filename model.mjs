import { randomUUID } from 'node:crypto'

export const url115 = 'https://115.com/storage/endorse/anniversary?giftView=daily'
export class Problem extends Error {
  constructor(message, code = 400) { super(message); this.code = code }
}
export function ensure(condition, message, code) {
  if (!condition) throw new Problem(message, code)
}
export function clean(value, limit, optional = false) {
  ensure(typeof value === 'string' && value.trim().length <= limit && (optional || value.trim()), '请检查必填项和输入长度')
  return value.trim()
}
export function webUrl(value) {
  const s = clean(value, 2048)
  let url
  try { url = new URL(s) } catch {}
  ensure(url && ['https:', 'http:'].includes(url.protocol) && !url.username && !url.password, '请填写有效的 HTTP 或 HTTPS 地址，地址中不能带账号密码')
  return s
}

export function preset() {
  return {
    id:randomUUID(), name:'115 · 好运天天见', kind:'115', url:url115,
    enabled:false, start:'', end:'2027-02-19', times:['08:30','12:30','18:30','22:30'],
    days:[1,2,3,4,5,6,7], scope:'',frame:'',login:'扫码登录',success:'已报名好运天天见',
    steps:[{type:'text',value:'免费报名'}]
  }
}
function validDay(str) {
  return /^\d{4}-\d\d-\d\d$/.test(str) && Number.isFinite(Date.parse(str)) && new Date(str).toISOString().startsWith(str)
}
export function validate(input, old) {
  ensure(input && ['115','custom'].includes(input.kind) && (!old || old.kind === input.kind), '请检查任务类型')
  const t = preset()
  if (old) t.id = old.id
  t.kind = input.kind
  t.name = clean(input.name,60)
  t.enabled = input.enabled === true
  for (const k of ['start','end']) {
    t[k] = input[k] ?? ''
    ensure(t[k] === '' || (typeof t[k] === 'string' && validDay(t[k])), '日期无效')
  }
  ensure(!t.start || !t.end || t.start <= t.end, '截止日期不能早于开始日期')
  ensure(Array.isArray(input.times) && input.times.length && input.times.length <= 8 && input.times.every(x=>typeof x==='string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(x)), '请设置 1 至 8 个有效的执行时间')
  t.times = [...new Set(input.times)].sort()
  ensure(Array.isArray(input.days) && input.days.length && input.days.every(x=>Number.isInteger(x) && x>=1 && x<=7), '请至少选择一个星期')
  t.days = [...new Set(input.days)].sort()
  ensure(Array.isArray(input.steps) && input.steps.length && input.steps.length<=12, '请配置 1 至 12 个步骤')
  if (t.kind === '115') {
    const text = clean(input.steps[0]?.value,50)
    ensure(text.includes('报名') && !/VIP|支付|元|券|星期五|兑换|购买|已报名|取消|分享|套餐|开通|充值|授权|订阅|领取/i.test(text),'请填写免费报名按钮的文字')
    t.steps[0].value = text
  } else {
    t.url = webUrl(input.url)
    if (old && new URL(old.url).origin !== new URL(t.url).origin) throw new Problem('更换站点请新建任务，以隔离登录信息')
    for (const k of ['scope','frame','login','success']) t[k] = clean(input[k] ?? '',300,k!=='success')
    ensure(input.steps.some(s=>s?.type==="text" || s?.type==="css"),"请至少添加一个点击操作")
    t.steps = input.steps.map(s=>{
      ensure(['text','css','wait','delay'].includes(s?.type), '未知的操作类型')
      const value = clean(s.value,300)
      if(s.type==='delay') ensure(/^\d{1,5}$/.test(value) && Number(value)<=10000,'等待时间需在 0 至 10000 毫秒内')
      return {type:s.type,value}
    })
  }
  return t
}

const fmts = new Map()
export function local(zone, date = new Date()) {
  if(!fmts.has(zone)) fmts.set(zone, new Intl.DateTimeFormat('sv-SE',{timeZone:zone, year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hourCycle:'h23'}))
  const [day,time] = fmts.get(zone).format(date).split(' ')
  return {day,time}
}
export function offset(day,n) {
  return new Date(Date.parse(day)+86400000*n).toISOString().slice(0,10)
}
export function scheduled(t,day) {
  return t.enabled && (!t.start || day>=t.start) && (!t.end || day<=t.end) && t.days.includes(new Date(day).getUTCDay()||7)
}
export function effectiveZone(t,settings) { return t.kind === '115' ? 'Asia/Shanghai' : settings.zone }
export function plan(t,settings,now = new Date()) {
  const zone=effectiveZone(t,settings)
  const {day,time}=local(zone,now)
  const r=t.last?.day === day ? t.last : null
  const done=['success','already'].includes(r?.status)
  const held=['unknown','running'].includes(r?.status)
  const today=scheduled(t,day)
  const status=!t.enabled?'paused':t.end && day>t.end?'expired':done?'done':r?.status || (today?'pending':'scheduled')
  let due='',next=''
  if (t.enabled && status!=='expired') {
    const base = t.start && day<t.start ? t.start : day
    for (let i=0;i<=7 && !next;i++) {
      const when=offset(base,i)
      if(!scheduled(t,when)) continue
      if(when===day && (done || held)) continue
      for(const v of t.times) {
        if(when===day && v<=time) {
          if(!r || r.time<v) due=v
        } else { next=when+' '+v; break }
      }
      if(due) next=day+' '+due
    }
  }
  return {status,due,next,zone,day,today,done}
}
