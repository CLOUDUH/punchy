const $=s=>document.querySelector(s), all=s=>[...document.querySelectorAll(s)]
const app=$('#app'), modal=$('#modal'), toast=$('#toast')
const esc=v=>String(v??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]))
const paths={
  grid:'M3 3h7v7H3zM14 3h7v7h-7zM3 14h7v7H3zM14 14h7v7h-7z',
  log:'M3 12a9 9 0 1 0 3-7L3 8m0-5v5h5m4-1v6l3 2',
  settings:'M4 7h5m5 0h6M4 17h9m5 0h2M14 7a2.5 2.5 0 1 1-5 0 2.5 2.5 0 1 1 5 0M18 17a2.5 2.5 0 1 1-5 0 2.5 2.5 0 1 1 5 0',
  calendar:'M4 5h16v16H4zM4 10h16M8 3v4m8-4v4',
  search:'M17 10a7 7 0 1 1-14 0 7 7 0 1 1 14 0m-2 5 6 6',
  plus:'M12 4v16M4 12h16', x:'M6 6l12 12M6 18 18 6', check:'M4 13l5 5L20 6',
  play:'M7 4v16l13-8Z', edit:'M4 16 16 4l4 4L8 20l-5 1ZM13 7l4 4',
  clock:'M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0M12 7v6l4 2',
  browser:'M3 4h18v16H3zM3 9h18M6 6.5h.3m3 0h.3',
  inspect:'M3 12Q12-3 21 12 12 27 3 12ZM15 12a3 3 0 1 1-6 0 3 3 0 1 1 6 0',
  arrow:'M5 12h14m-6-6 6 6-6 6', up:'M6 15l6-6 6 6', down:'M6 9l6 6 6-6',
  trash:'M3 6h18m-16 0 1 15h12l1-15M9 6V3h6v3m-5 4v7m4-7v7',
  world:'M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0M3 12h18M12 3q-9 9 0 18 9-9 0-18',
  back:'M20 12H4l7-7M4 12l7 7', reload:'M20 10a8 8 0 1 0 0 5M20 4v6h-6',
  lan:'M9 3h6v5H9zM3 16h6v5H3zM15 16h6v5h-6zM12 8v4M6 16v-4h12v4',
  bell:'M5 10a7 7 0 1 1 14 0v4l2 3H3l2-3zM10 21h4',
  list:'M4 6h1m4 0h11M4 12h1m4 0h11M4 18h1m4 0h11'
}
const icon=k=>'<svg class="i" viewBox="0 0 24 24" aria-hidden="true"><path d="'+paths[k]+'"/></svg>'
const logo='<div class="logo"><img src="/icon.svg" alt="">Punchy</div>'
const label={paused:'已暂停',expired:'已到期',done:'已完成',success:'打卡成功',already:'已打卡',pending:'待执行',scheduled:'等待中',running:'执行中',login:'需登录',failed:'失败',unknown:'需核对',ready:'可执行',configured:'仅检测到配置',open:'登录中',dry:'检查中'}
const badge=status=>`<span class="badge ${status}">${label[status]||'未知'}</span>`
const action=(key,title,glyph='',cls='',extra='')=>`<button type="button" data-action="${key}" class="${cls}" ${extra}>${glyph?icon(glyph):''}${title}</button>`
const mini=(key,title,glyph,extra='')=>action(key,'',glyph,'mini',`aria-label="${title}" title="${title}" ${extra}`)
const week=['一','二','三','四','五','六','日']
const attention=s=>['failed','unknown','login'].includes(s)
let state,tab='grid',query='',filter='all',historyId='',historyLimit=50,toaster,remote,refreshId=0
let draft
const tabs={grid:'任务看板',log:'执行记录',settings:'系统设置'}
const current=id=>state.tasks.find(t=>t.id===id)
const services=['v2ex','aliyun','fnos','iqiyi']
const service=t=>state.sites?.[t.kind]
const linked=t=>t.source==='dci'
const configured=t=>state.dci.includes(t.kind)
const refreshesToken=t=>linked(t)&&t.kind==='aliyun'
const tokenWarning='阿里云盘执行时会刷新授权，旧令牌可能失效，影响原登录或 DCI。请先暂停旧 DCI 的阿里云盘任务，并核对平台对第三方工具的使用限制。'
const sessionWarning='每个任务使用独立浏览器，无需复制 Cookie。网站可能限制设备数，登录后请确认办公电脑仍能访问，再启用任务。'
const iqiyiWarning='爱奇艺已公告自 2025 年 4 月 1 日起下线网页会员签到。仅在会员中心重新提供免费签到时执行，不参与旧版抽奖。'
const serviceMarks={'115':'115',v2ex:'V2',fnos:'fn',aliyun:'云',iqiyi:'iQ'}
function siteMark(kind,name){
  const mark=serviceMarks[kind]
  return `<span class="site ${mark?'site-'+kind:''}" aria-hidden="true">${mark|| (name?esc([...name][0]?.toUpperCase()):icon('world'))}</span>`
}
// Apply the same upper bound as the scheduler, so late retries stay on the same day.
function windows(times,jitter) {
  const starts=[...new Set(times.filter(Boolean))].sort()
  if(!starts.length)return []
  const minutes=s=>Number(s.slice(0,2))*60+Number(s.slice(3))
  const format=n=>[Math.floor(n/60),n%60].map(v=>String(v).padStart(2,'0')).join(':')
  const limit=Math.min(jitter,1439-minutes(starts.at(-1)))
  return starts.map(time=>limit?`${time}–${format(minutes(time)+limit)}`:time)
}
function taskHint(t,r) {
  if(linked(t)&&!configured(t))return '<p class="warning">未找到可用的 DCI 配置。请检查只读挂载，或暂停后改用浏览器登录。</p>'
  if(t.dciChanged)return '<p class="warning">DCI 登录信息已变化，任务已自动暂停。请核对账号后重新启用。</p>'
  if(attention(t.plan.status))return '<p class="warning">'+esc(t.last.message)+'</p>'
  if(t.enabled||r)return ''
  let copy=linked(t)?'先暂停旧 DCI 的同站任务，再检查状态。':'请先登录网站并检查状态，确认后打开右上角开关。'
  if(service(t)&&!linked(t))copy='请先登录网站并检查状态，确认办公电脑仍可使用后再启用。'
  if(refreshesToken(t))copy=tokenWarning+'检查状态仅检查本地配置。'
  if(t.kind==='aliyun'&&!linked(t))copy='网页可能要求在阿里云盘 App 内签到。'+copy
  if(t.kind==='iqiyi')copy=iqiyiWarning
  return '<p class="hint">'+esc(copy)+'</p>'
}
function note(s) {
  toast.textContent=s; toast.hidden=false
  clearTimeout(toaster);toaster=setTimeout(()=>toast.hidden=true,4600)
}
function error(e) {
  if(modal.open) {
    const box=$('#modal .error')
    if(box){box.hidden=false;box.textContent=e.message;box.scrollIntoView({block:'nearest'})}
  } else note(e.message)
}
async function api(route,body={}) {
  const r=await fetch('/api/'+route,{method:'POST',headers:{'Content-Type':'application/json','X-Punchy':'1'},body:JSON.stringify(body)})
  if(r.ok && route==='shot') return {blob:await r.blob(),origin:r.headers.get('X-Page-Origin')}
  const j=await r.json()
  if(!r.ok) throw Error(j.error)
  return j
}
function render() {
  app.innerHTML=`<header><div class="wrap">${logo}<nav>${Object.entries(tabs).map(([k,v])=>action('nav',v,k,tab===k?'active':'',`data-tab="${k}"`)).join('')}</nav><div class="system"><span class="online">${state.busy?'浏览器使用中':'调度正常'}</span><span class="lan">${icon('lan')}仅限局域网</span></div></div></header>
    <main class="wrap"><div id="view"></div></main>`
  const v=$('#view')
  if(tab==='settings') return settings(v)
  if(tab==='log') return historyView(v)
  const today=state.tasks.filter(t=>t.plan.today)
  const done=today.filter(t=>t.plan.done).length, failed=today.filter(t=>attention(t.plan.status)).length
  const date=new Date(state.now.day+'T00:00:00Z')
  v.innerHTML=`<section class="hero"><div class="stamp">${icon('calendar')}${date.getUTCFullYear()} 年 ${date.getUTCMonth()+1} 月 ${date.getUTCDate()} 日　星期${week[(date.getUTCDay()+6)%7]}</div>
    <div class="score"><strong>${done}</strong><span>/ ${today.length}</span>今日已完成</div>
    <div class="legend"><span>待执行 <b>${today.length-done-failed}</b></span><span>需关注 <b>${failed}</b></span><span>已暂停 <b>${state.tasks.filter(t=>!t.enabled).length}</b></span></div></section>
    ${state.notice?.ok===false?'<p class="warning">最近一次 Webhook 投递失败，请前往系统设置检查通知地址。</p>':''}
    ${state.bark.notice?.ok===false?'<p class="warning">最近一次 Bark 推送失败，请前往系统设置检查推送链接。</p>':''}
    <div class="heading"><h1>打卡任务 <small>${state.tasks.length}</small></h1><div class="search">${icon('search')}<input id="q" placeholder="搜索任务" aria-label="搜索任务" value="${esc(query)}"></div>
    ${action('new','新建任务','plus','primary')}</div>
    <div class="filters">${Object.entries({all:'全部',enabled:'已启用',issue:'需关注',paused:'已暂停'}).map(([k,v])=>action('filter',v,'',k===filter?'chosen':'',`data-filter="${k}"`)).join('')}</div>
    <div id="rows"></div>`
  $('#q').oninput=e=>{query=e.target.value;rows()}
  rows()
}
function rows(){
  const tasks=state.tasks.filter(t=>(t.name+' '+new URL(t.url).host).toLowerCase().includes(query.trim().toLowerCase()) && (filter==='all'||(filter==='issue'?attention(t.plan.status):filter==='paused'?!t.enabled:t.enabled)))
  $('#rows').innerHTML=tasks.map(card).join('') || `<div class="empty panel">${icon('list')}<h3>${state.tasks.length?'没有符合条件的任务':'还没有打卡任务'}</h3>${state.tasks.length?action('reset','清除筛选'):action('new','新建任务','plus','primary')}</div>`
}
function card(t){
  const p=t.plan, active=state.busy?.id===t.id, session=active&&state.own
  const status=active?(state.busy.mode==='open'?'open':state.busy.mode==='dry'?'dry':'running'):p.status
  const r=state.history.find(x=>x.id===t.id)
  const next=p.next?(p.due?'即将执行':(p.next.slice(0,10)===p.day?'今天':p.next.slice(0,10))+' '+p.next.slice(-5)):'—'
  const missing=linked(t)&&!configured(t)
  const disabled=state.busy||missing?'disabled':''
  const intervals=windows(t.times,t.jitter??30)
  return `<article class="panel task" data-id="${t.id}">
    <div class="line">${siteMark(t.kind,t.name)}
    <div class="name"><h2>${esc(t.name)}</h2><span>${esc(new URL(t.url).hostname)}${service(t)?(linked(t)?' · DCI':' · 独立浏览器'):''}</span></div>
    ${badge(status)}<button type="button" class="switch" role="switch" aria-checked="${t.enabled}" aria-label="${t.enabled?'暂停':'启用'}任务" data-action="toggle" ${active||(!t.enabled&&missing)?'disabled':''}></button></div>
    <div class="details">
      <div><span>${icon('clock')}执行时间</span><strong>${t.days.length===7?'每天':'周'+t.days.map(d=>week[d-1]).join('、')} ${esc(intervals[0])}${t.times.length>1?' <small>+'+(t.times.length-1)+' 次重试</small>':''}</strong>
        ${p.today&&t.jitter?'<small>今日计划 '+esc(p.actualTimes.join('、'))+'</small>':''}</div>
      <div><span>${icon('calendar')}截止日期</span><strong>${t.end||'长期'}</strong></div>
      <div><span>${icon('arrow')}下次执行</span><strong>${next}</strong></div>
      <div><span>${icon('log')}最近记录</span><strong>${r?esc((r.day===p.day?'今天':r.day.slice(5))+' '+r.time+' · '+label[r.status]):'暂无记录'}</strong></div>
    </div>
    ${taskHint(t,r)}
    <div class="actions">${action('history','记录','log','plain')}${action('edit','编辑','edit','plain',active?'disabled':'')}<i></i>
    ${linked(t)?'':action('open',session?'返回登录窗口':'登录网站','browser','',session?'':disabled)}${action('dry','检查状态','inspect','',disabled)}
    ${action('run','立即执行','play','tint',disabled||p.done||p.day<t.start||t.end&&p.day>t.end?'disabled':'')}</div>
  </article>`
}
function historyView(v){
  const items=state.history.filter(r=>!historyId||historyId===r.id)
  v.innerHTML=`<div class="heading"><h1>执行记录</h1><select id="history" aria-label="筛选任务"><option value="">全部任务</option>${state.tasks.map(t=>`<option value="${t.id}" ${t.id===historyId?'selected':''}>${esc(t.name)}</option>`).join('')}</select></div>
    <div class="panel logs">${items.slice(0,historyLimit).map(r=>`<div class="event"><div><b>${esc(r.name)}</b><p>${r.day} ${r.time} · ${esc(r.zone)}</p></div>${badge(r.status)}<span>${({dry:'状态检查',manual:'手动执行',auto:'自动执行'})[r.trigger]}</span><div>${esc(r.message)}</div></div>`).join('')||'<div class="empty">暂无执行记录</div>'}</div>
    <p>保留最近 500 条记录。${items.length>historyLimit?action('more','加载更多'):''}</p>`
  $('#history').onchange=e=>{historyId=e.target.value;historyView(v)}
}
function options(obj,selected){
  return Object.entries(obj).map(([k,v])=>`<option value="${esc(k)}" ${selected===k?'selected':''}>${esc(v)}</option>`).join('')
}
const barkEvents={success:['打卡成功','含当天已打卡'],failed:['打卡失败','含需人工核对的结果'],login:['登录失效','网站要求重新登录或验证']}
function settings(v) {
  v.innerHTML=`<div class="heading"><h1>系统设置</h1></div><section class="columns preferences">
    <form class="panel block" id="access"></form><form class="panel block" id="bark"></form>
    <form class="panel block" id="preferences"></form></section>`
  accessPanel($('#access'))
  barkPanel($('#bark'))
  generalPanel($('#preferences'))
}
// Reload just the saved panel so editing a second form never discards unsaved input.
async function savePanel(form,path,body,renderPanel,message) {
  await api(path,body)
  const updated=await api('state')
  if(!form.isConnected)return
  state=updated
  renderPanel(form)
  note(message)
}
function accessPanel(form) {
  const {client,ranges,automatic}=state.access
  form.innerHTML=`<div class="setting-title">${icon('lan')}<h2>局域网访问</h2><span class="badge done">${automatic?'自动识别':'自定义范围'}</span></div>
    <div class="access-summary">
      <div>当前设备 IP<strong>${esc(client)}</strong></div>
      <div>当前允许范围<strong>${esc(ranges.join('、')||'本机回环')}</strong></div>
    </div>
    <fieldset class="access-mode"><legend>访问方式</legend>
      <label><input type="radio" name="mode" value="auto" ${automatic?'checked':''}><span>自动识别</span></label>
      <label><input type="radio" name="mode" value="custom" ${automatic?'':'checked'}><span>自定义 IP 段</span></label>
    </fieldset>
    <p class="automatic">自动允许与主机内网 IPv4 前三段相同的设备（/24）。主机地址变化时，允许范围随之调整。</p>
    <div class="custom-ranges">
      <label>允许访问的 IP 段<textarea name="ranges" rows="3" spellcheck="false" placeholder="192.168.1.0/24&#10;10.0.0.20-10.0.0.35&#10;172.16.1.8" required>${automatic?'':esc(ranges.join('\n'))}</textarea></label>
      <p>仅支持内网 IPv4。可填 CIDR、起止地址或单个 IP，多条用逗号或换行分隔。请包含当前设备的 IP。</p>
    </div>
    <p class="warning">允许范围内的设备都能管理任务和使用网站登录状态。若 NAT 改写了来源 IP，请先用防火墙限制访问。</p>
    <div class="actions"><button class="primary">保存访问范围</button></div>`
  const {mode,ranges:field}=form.elements
  const change=()=>{
    const auto=mode.value==='auto'
    form.querySelector('.automatic').hidden=!auto
    form.querySelector('.custom-ranges').hidden=auto
    field.disabled=auto
  }
  form.onchange=change
  change()
  form.onsubmit=submit(async b=>{
    const ranges=b.mode==='custom'?field.value.trim():''
    if(b.mode==='custom'&&!ranges)throw Error('请填写允许访问的 IP 段，或选择自动识别')
    await savePanel(form,'access',{ranges},accessPanel,'访问范围已保存')
  })
}
function delivery(notice,channel){
  if(!notice)return ''
  const time=new Date(notice.at).toLocaleString('zh-CN',{hour12:false})
  return `<p class="${notice.ok?'hint':'warning'}">${esc(time)} · ${channel}${notice.ok?' 已响应':' 发送失败，请检查链接后重试'}</p>`
}
function barkPanel(form) {
  const {hasUrl,events,notice}=state.bark
  const enabled=hasUrl&&events.length
  form.innerHTML=`<div class="setting-title">${icon('bell')}<h2>Bark 推送</h2><span class="badge ${enabled?'done':''}">${enabled?'已开启':'未开启'}</span></div>
    <label>Bark 推送链接<input name="url" type="password" autocomplete="off" spellcheck="false" placeholder="${hasUrl?'已保存，留空沿用原链接':'https://api.day.app/KEY'}"></label>
    <p>粘贴 Bark App 中的公网 HTTPS 链接。保存后隐藏设备密钥，测试只使用已保存的链接。</p>
    <fieldset class="bark-events"><legend>通知选项</legend>
      ${Object.entries(barkEvents).map(([value,[title,desc]])=>`<label class="inline"><input type="checkbox" name="events" value="${value}" ${events.includes(value)?'checked':''}>${title}<small>${desc}</small></label>`).join('')}
    </fieldset>
    <p>仅在手动或定时执行时推送，检查状态不会推送。全部取消可暂停推送。</p>
    ${hasUrl?'<label class="inline"><input type="checkbox" name="clear">删除链接并关闭 Bark 推送</label>':''}
    <div role="status" class="delivery">${delivery(notice,'Bark')}</div>
    <div class="actions"><button class="primary">保存推送</button><button type="button" class="test" ${hasUrl?'':'disabled'}>测试推送</button></div>`
  const test=form.querySelector('.test')
  form.oninput=()=>{
    const clear=!!form.elements.clear?.checked
    form.elements.url.disabled=clear
    form.querySelector('fieldset').disabled=clear
    test.disabled=!hasUrl||clear||!!form.elements.url.value
  }
  form.onsubmit=submit(async b=>{
    const events=b.clear?[]:new FormData(form).getAll('events')
    await savePanel(form,'bark',{url:b.url?.trim()||'',clear:!!b.clear,events},barkPanel,'Bark 推送设置已保存')
  })
  test.onclick=async()=>{
    test.disabled=true
    const result=form.querySelector('.delivery')
    result.textContent='正在发送测试推送…'
    try{
      await api('bark/test')
      result.innerHTML='<p class="hint">Bark 已响应，请在设备上查看测试推送。</p>'
    }catch(e){
      result.innerHTML=`<p class="warning">Bark 测试失败 · ${esc(e.message)}</p>`
    }finally{form.oninput()}
  }
}
function generalPanel(form) {
  const s=state.settings
  form.innerHTML=`<div class="setting-title">${icon('clock')}<h2>调度与 Webhook</h2></div>
    <div class="general-fields">
      <label>默认时区<select name="zone">${options(Object.fromEntries([...new Set([s.zone,'Asia/Shanghai','UTC',...Intl.supportedValuesOf('timeZone')])].map(z=>[z,z])),s.zone)}</select></label>
      <label>Webhook 通知范围<select name="notify">${options({off:'关闭通知',error:'仅异常时',all:'所有执行结果'},s.notify)}</select></label>
      <label>HTTPS Webhook<input type="password" name="hook" autocomplete="off" placeholder="${s.hasHook?'已保存，留空沿用原地址':'https://…'}"></label>
    </div>
    <p>内置站点使用北京时间。通用网页按默认时区运行，保存后生效。</p>
    <p>Webhook 与 Bark 独立发送。向公网地址 POST JSON，字段为 title、body 和 status。测试使用已保存的地址。</p>
    ${s.hasHook?'<label class="inline"><input type="checkbox" name="clear">清除地址并关闭通知</label>':''}
    ${delivery(state.notice,'Webhook')}
    <div class="actions"><button class="primary">保存设置</button>${action('test','发送测试','','',s.hasHook?'':'disabled')}</div>`
  form.onsubmit=submit(async b=>{
    if(b.clear) b.notify='off'
    await savePanel(form,'settings',b,generalPanel,'设置已保存')
  })
}
function submit(callback) {
  return async e=>{
    e.preventDefault()
    const btn=e.submitter
    if(btn)btn.disabled=true
    try{await callback(Object.fromEntries(new FormData(e.target)))}
    catch(err){error(err)}finally{if(btn)btn.disabled=false}
  }
}
function show(title,html,cls='') {
  modal.className=cls
  modal.innerHTML=`<div class="modalhead"><h2>${esc(title)}</h2>${mini('close','关闭','x')}</div><div class="error" hidden></div>${html}`
  if(!modal.open)modal.showModal()
  modal.scrollTop=0
}
function choose(){
  const choices=[
    ['v2ex','V2EX','每日登录领取铜币'],
    ['aliyun','阿里云盘','好运签 · 可能需要 App'],
    ['fnos','飞牛社区','社区每日打卡'],
    ['iqiyi','爱奇艺','核对签到入口 · 不含抽奖'],
    ['115','115 · 好运天天见','每日免费报名'],
    ['custom','通用网页','自定义文字或 CSS 步骤']
  ]
  const missing=services.filter(kind=>!state.tasks.some(t=>t.kind===kind))
  show('新建任务',`<section class="choices">
    ${choices.map(([kind,title,desc])=>`<button data-action="template" data-kind="${kind}">${siteMark(kind)}<span><b>${title}</b><small>${desc}</small></span>${icon('arrow')}</button>`).join('')}
    </section>
    <div class="add-sites">
      <p>批量添加 V2EX、阿里云盘、飞牛社区和爱奇艺。跳过已有站点，默认暂停，使用独立浏览器。</p>
      ${action('addSites',missing.length?'批量添加（'+missing.length+'）':'已全部添加','plus','tint',missing.length?'':'disabled')}
    </div>`,'picker')
}
function sourcePanel(t) {
  return `<section class="source-panel">
    <div class="source-identity">${siteMark(t.kind)}<div><b>${esc(service(t).name)}</b><small>${esc(service(t).url)}</small></div></div>
    <label>登录方式<select name="source" ${t.enabled?'disabled':''}>
      <option value="browser">独立浏览器登录</option>
      ${configured(t)||linked(t)?`<option value="dci" ${linked(t)?'selected':''}>使用 DCI 配置</option>`:''}
    </select></label>
    ${t.enabled?'<p>请先暂停任务，再切换登录方式。</p>':''}
    <div id="loginHint"></div>
    <details><summary>如何使用已有的 DCI 配置</summary>
      <p>可将原 DCI 的单个配置文件只读挂载至 <code>/run/dci/config.json</code>，每站只使用第一条有效记录。请先暂停旧 DCI 的同站任务，避免重复提交。</p>
      <p>${configured(t)?'已识别此站记录，登录状态仍需核验。':'当前未识别到此站的可用记录。挂载并重启后刷新页面。'}</p>
    </details>
  </section>`
}
function loginHint(t) {
  const field=$('#editor [name=source]')
  const update=()=>{
    const dci=field.value==='dci'
    const extra=t.kind==='iqiyi'?iqiyiWarning:!dci?service(t).description:''
    $('#loginHint').innerHTML=`
      ${extra?'<p>'+esc(extra)+'</p>':''}
      ${dci?'<p class="hint">使用本站第一条有效记录，无需手动复制 Cookie。DCI 模式不提供交互式登录窗口。</p>':'<p class="hint">'+sessionWarning+'</p>'}
      ${dci&&t.kind==='v2ex'?'<p>如旧配置包含无认证的局域网 HTTP 代理，将仅对本站沿用。</p>':''}
      ${dci&&t.kind==='aliyun'?`<p class="warning">${tokenWarning}检查状态不刷新令牌。</p>
        <label class="inline"><input type="checkbox" name="dciConsent" required>已暂停旧任务，了解并接受授权失效风险</label>`:''}`
  }
  field.onchange=update
  update()
}
const input=(name,v,placeholder='',more='')=>`<input name="${name}" value="${esc(v)}" placeholder="${esc(placeholder)}" ${more}>`
function editor(t){
  draft=structuredClone(t)
  const is115=t.kind==='115',site=service(t)
  show(t.id?'编辑任务':site?'新建站点任务':is115?'新建 115 任务':'新建网页任务',`<form id="editor">
    <section class="body">
    <label>任务名称${input('name',t.name,'例如 每日签到','required maxlength="60"')}</label>
    ${site?sourcePanel(t):`<label>网页地址${input('url',t.url,'https://…','type="url" required maxlength="2048" '+(is115?'readonly':''))}</label>`}
    ${site?'':is115?`<p class="hint">仅在「好运天天见」页的报名日期为今天，且按钮文字符合规则时点击。点击后刷新核对结果。</p>
      <label>报名按钮文字${input('button',t.steps[0].value,'免费报名','required maxlength="50"')}</label><p>默认识别“免费报名”“立即报名”等常见文字。若检查失败，可按网页上的完整文字修改。</p>`:
      `<h3>操作步骤</h3><div id="steps"></div>${action('addStep','添加步骤','plus','plain')}
       <label>成功标志${input('success',t.success,'例如 今日已签到','required maxlength="300"')}</label>
       <p>页面出现这段可见文字时，跳过点击或判定成功。可用 {{date}} 代入当天日期（YYYY-MM-DD）。</p>
       <details ${t.scope||t.frame||t.login?'open':''}><summary>更多定位与登录设置</summary>
       <label>未登录提示文字${input('login',t.login,'例如 请先登录')}</label>
       <label>页面范围 · CSS${input('scope',t.scope,'例如 #checkin-panel')}</label>
       <label>内嵌页面 · iframe CSS${input('frame',t.frame,'例如 iframe#main')}</label>
       </details>`}
    <h3>执行计划 <small>${esc(t.kind==='custom'?state.settings.zone:'北京时间')}</small></h3>
    <div class="week">${week.map((d,i)=>`<label><input type="checkbox" name="day" value="${i+1}" ${t.days.includes(i+1)?'checked':''}><span>${d}</span></label>`).join('')}</div>
    <div id="times"></div>
    <div class="delay"><label>最大随机延迟（分钟）${input('jitter',t.jitter??30,'30','type="number" min="0" max="180" step="1" inputmode="numeric" required')}</label>
      <output id="windowPreview" aria-live="polite"></output></div>
    <p>可设 0–180 分钟，0 为准点执行。每日随机顺延，当天重试同步顺延，最晚 23:59。成功后当天不再重试。</p>
    <div class="pair"><label>开始日期${input('start',t.start,'','type="date"')}</label><label>截止日期（含当天）${input('end',t.end,'','type="date"')}</label></div>
    <p>日期留空表示不限。${t.enabled?'当前任务已启用，更改后可能立即补跑。':'保存后请先检查状态，确认后再启用。'}</p>
    </section>
    <footer>${t.id?action('delete','删除任务','trash','danger'):''}<i></i>${action('close','取消')}<button class="primary">保存任务</button></footer>
  </form>`,'editor')
  if(site)loginHint(t)
  renderSteps();renderTimes()
  $('#times').oninput=$('[name=jitter]').oninput=showWindows
  $('#editor').onsubmit=submit(async b=>{
    readDraft()
    const form=new FormData($('#editor'))
    const task={...draft,name:b.name,url:site?site.url:b.url,start:b.start,end:b.end,days:form.getAll('day').map(Number),jitter:Number(b.jitter)}
    if(site) {
      task.source=b.source||draft.source||'browser'
      if(refreshesToken(task)) task.dciConsent=!!b.dciConsent
    }else if(is115) task.steps[0].value=b.button
    else Object.assign(task,{success:b.success,login:b.login,scope:b.scope,frame:b.frame})
    await api('save',task)
    modal.close();filter='all';query='';await refresh();note('任务已保存')
  })
}
const stepTypes={text:'点击文字',css:'点击 CSS',wait:'等待文字',delay:'等待毫秒'}
const examples={text:'完整按钮文字',css:'例如 button#sign',wait:'要等到的文字',delay:'0 至 10000'}
function readDraft(){
  if($('#steps'))draft.steps=all('.step').map(row=>({type:row.querySelector('select').value,value:row.querySelector('input').value}))
  draft.times=all('#times input').map(e=>e.value)
}
function renderSteps(){
  if(!$('#steps'))return
  $('#steps').innerHTML=draft.steps.map((s,i)=>`<div class="step" data-index="${i}"><span>${i+1}</span>
    <select aria-label="操作类型">${options(stepTypes,s.type)}</select>
    ${input('value',s.value,examples[s.type],'required maxlength="300" aria-label="步骤内容"')}
    ${mini('moveUp','上移','up',i===0?'disabled':'')}${mini('moveDown','下移','down',i===draft.steps.length-1?'disabled':'')}${mini('removeStep','移除步骤','x',draft.steps.length===1?'disabled':'')}</div>`).join('')
  $('#steps').onchange=e=>{
    if(e.target.tagName==='SELECT') e.target.nextElementSibling.placeholder=examples[e.target.value]
  }
  $('[data-action=addStep]').disabled=draft.steps.length>=12
}
function renderTimes(){
  $('#times').innerHTML=draft.times.map((v,i)=>`<div data-index="${i}">${input('time',v,'','type="time" aria-label="执行时间" required')}${draft.times.length>1?mini('removeTime','移除时间','x'):''}</div>`).join('')+
    (draft.times.length<8?action('addTime','添加时间','plus','plain'):'')
  showWindows()
}
function showWindows(){
  const jitter=$('[name=jitter]')
  const slots=all('#times input').map(i=>i.value)
  const text=jitter.validity.valid?windows(slots,Number(jitter.value)).join('、'):''
  $('#windowPreview').textContent=text?'执行范围　'+text:''
}
async function refresh(auto=false) {
  const id=++refreshId
  const data=await api('state')
  if(id!==refreshId||auto&&(modal.open||tab==='settings'||document.activeElement?.matches('input,select,button:active')))return
  if(auto && $('.online')?.textContent!=='连接中断' && JSON.stringify([data.tasks,data.busy,data.notice,data.bark.notice,data.now,data.history[0]])===JSON.stringify([state.tasks,state.busy,state.notice,state.bark.notice,state.now,state.history[0]]))return
  state=data;render()
}
async function run(t,dry){
  const prompt=dry?(refreshesToken(t)?'仅检查本地 DCI 配置，不会刷新令牌。':'正在检查页面，不会点击任务按钮。'):'正在执行并核对结果…'
  show(dry?'检查状态':'正在执行',`<div class="block"><h3>${esc(t.name)}</h3><p class="working" data-id="${t.id}">${prompt}</p></div>`)
  const r=await api('run',{id:t.id,dry,dciConsent:!dry&&refreshesToken(t)})
  if(modal.open && $('.working')?.dataset.id===t.id) show(dry?'检查结果':'执行结果',`<section class="block"><h3>${esc(t.name)}　${badge(r.status)}</h3><p>${esc(r.message)}</p>${dry?'<p>检查不点击打卡按钮，不计入今日完成次数。访问网页本身可能更新登录状态。</p>':''}</section><footer><i></i>${action('close','知道了','','primary')}</footer>`)
  else note(r.message)
  await refresh()
}
async function openScreen(t) {
  if(linked(t))return
  const id=t.id
  show('登录网站',`<div class="block"><p class="opening">正在打开 ${esc(new URL(service(t)?.loginUrl||t.url).host)} …</p></div>`)
  if(!(state.own && state.busy?.id===id))await api('open',{id})
  if(!modal.open || !$('.opening')){await api('close',{id});return}
  show('登录网站 · '+t.name,`<div class="remote">
    <div class="tools">${mini('back','后退','back')}${mini('reload','刷新','reload')}<b id="origin"></b></div>
    <img id="screen" width="1200" height="800" alt="正在加载远程网页…" tabindex="0">
    <div class="tools"><input id="text" type="password" autocomplete="off" aria-label="向网页输入" placeholder="先点网页输入框，再在此输入文字">${action('type','输入')}${action('enter','回车')}${action('down','下滚')}${action('up','上滚')}</div>
    <p>核对域名后扫码或点击登录。网站设备限制可能导致办公电脑下线，请在登录后核实。5 分钟无操作或打开满 20 分钟自动保存并关闭。</p>
    </div><footer><i></i>${action('close','保存登录并关闭','check','primary')}</footer>`,'viewer')
  const img=$('#screen')
  let url,queue=Promise.resolve()
  const session=remote={id,drain:()=>queue,dispose:()=>{if(url)URL.revokeObjectURL(url)},send:act=>{
    queue=queue.then(()=>api('input',{id,action:act})).catch(error)
  }}
  const pos=e=>{
    const r=img.getBoundingClientRect()
    return {x:Math.max(0,Math.min(1199,Math.floor((e.clientX-r.left)*1200/r.width))),y:Math.max(0,Math.min(799,Math.floor((e.clientY-r.top)*800/r.height)))}
  }
  img.onclick=e=>{img.focus();session.send({type:'click',...pos(e)})}
  let last=0
  img.onwheel=e=>{
    e.preventDefault()
    if(Date.now()-last>110){last=Date.now();session.send({type:'scroll',...pos(e),delta:Math.sign(e.deltaY)*280})}
  }
  img.onkeydown=e=>{
    if(e.ctrlKey||e.metaKey||e.altKey||e.key==='Tab')return
    if(e.key.length===1){e.preventDefault();session.send({type:'text',text:e.key})}
    else if(['Enter','Backspace','Delete','ArrowLeft','ArrowRight','ArrowUp','ArrowDown','Home','End','PageUp','PageDown'].includes(e.key)){
      e.preventDefault();session.send({type:'key',key:e.key})
    }
  }
  $('#text').onkeydown=e=>{if(e.key==='Enter') $('[data-action=type]').click()}
  async function frame(){
    if(remote!==session)return
    try{
      const shot=await api('shot',{id})
      if(remote!==session)return
      if(url)URL.revokeObjectURL(url)
      img.src=url=URL.createObjectURL(shot.blob)
      $('#origin').textContent=shot.origin
      setTimeout(frame,850)
    }catch(e){if(remote===session)error(e)}
  }
  frame()
}
let saving=false
async function closeModal(){
  if(saving)return
  if(!remote){modal.close();return}
  const {id,dispose,drain}=remote
  saving=true;remote=null;dispose()
  modal.innerHTML='<div class="block">正在保存网站登录状态…</div>'
  try{
    await drain()
    await api('close',{id})
    await refresh()
    note('登录状态已保存')
  }finally{
    saving=false
    modal.close()
  }
}
modal.oncancel=e=>{e.preventDefault();closeModal().catch(error)}
document.addEventListener('click',async e=>{
  const btn=e.target.closest('button[data-action]')
  if(!btn||btn.disabled)return
  const key=btn.dataset.action
  const id=btn.closest('[data-id]')?.dataset.id
  const t=current(id)
  const i=Number(btn.closest('[data-index]')?.dataset.index)
  btn.disabled=true
  try {
    switch(key){
      case 'nav':tab=btn.dataset.tab;historyId='';await refresh();break
      case 'new':choose();break
      case 'addSites':{
        const {added}=await api('add-sites')
        modal.close();filter='all';query='';await refresh()
        note(added?'已添加 '+added+' 个暂停的任务，登录后请先检查状态':'所有站点均已添加')
        break
      }
      case 'template':{
        const kind=btn.dataset.kind
        const item={...state.template,id:undefined}
        if(kind==='custom')Object.assign(item,{kind,name:'',url:'',login:'',success:'',end:'',steps:[{type:'text',value:'签到'}],times:['08:30']})
        if(services.includes(kind)){
          const {name,url}=state.sites[kind]
          Object.assign(item,{kind,name,url,login:'',success:'',end:'',steps:[],times:['08:30'],source:'browser',enabled:false})
        }
        editor(item);break
      }
      case 'filter':filter=btn.dataset.filter;render();break
      case 'reset':filter='all';query='';render();break
      case 'history':historyId=id;tab='log';render();break
      case 'more':historyLimit+=50;render();break
      case 'test':await api('test');note('通知服务已响应');break
      case 'edit':editor(t);break
      case 'delete':if(confirm('删除任务及其登录状态和执行记录？此操作无法撤销。')){
        await api('delete',{id:draft.id});modal.close();await refresh()
      }break
      case 'toggle':
        if(!t.enabled && t.end && t.end<t.plan.day)throw Error('截止日期已过，请编辑任务')
        if(!t.enabled&&!confirm('启用「'+t.name+'」？若今天的执行时间已过，将立即补跑一次。请确认目标网站允许自动操作。'+
          (refreshesToken(t)?'\n'+tokenWarning+'确认接受此风险并启用？':service(t)?'\n请先暂停旧 DCI 的同站任务，确认办公电脑仍可正常访问。':'')))break
        await api('toggle',{id,enabled:!t.enabled,dciConsent:!t.enabled&&refreshesToken(t)});await refresh();break
      case 'addStep':case 'removeStep':case 'moveUp':case 'moveDown':{
        readDraft()
        const list=draft.steps
        if(key==='addStep')list.push({type:'text',value:''})
        else if(key==='removeStep')list.splice(i,1)
        else {const j=key==='moveUp'?i-1:i+1;[list[i],list[j]]=[list[j],list[i]]}
        renderSteps();break
      }
      case 'addTime':case 'removeTime':
        readDraft()
        if(key==='addTime')draft.times.push('')
        else draft.times.splice(i,1)
        renderTimes();break
      case 'close':await closeModal();break
      case 'run':
        if(confirm((t.last?.status==='unknown' && t.last.day===t.plan.day?'上次结果不明，请先确认未打卡。':'')+'立即执行「'+t.name+'」？将实际提交，忽略暂停、星期和随机延迟设置。'+
          (refreshesToken(t)?'\n'+tokenWarning+'确认接受此风险并执行？':'')))await run(t,false)
        break
      case 'dry':await run(t,true);break
      case 'open':await openScreen(t);break
      case 'reload':case 'back':remote.send({type:key});break
      case 'enter':remote.send({type:'key',key:'Enter'});break
      case 'up':case 'down':remote.send({type:'scroll',delta:key==='up'?-450:450});break
      case 'type':if($('#text').value){remote.send({type:'text',text:$('#text').value});$('#text').value=''}break
    }
  }catch(err){error(err)}
  finally{btn.disabled=false}
})
async function init(){
  await refresh()
  setInterval(()=>{
    if(state&&!modal.open&&tab!=='settings'&&!document.hidden)refresh(true).catch(()=>{const el=$('.online');if(el)el.textContent='连接中断'})
  },6000)
}
init().catch(()=>{app.textContent='无法连接 Punchy，请检查服务状态并使用局域网 IP 直接访问。'})
