const $=selector=>document.querySelector(selector)
const output=$('#output'),picker=$('#scenario')
const esc=value=>String(value).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]))
const icons={
  jd:'M4 5h16v16H4zM4 10h16M8 3v4m8-4v4m-7 8 2 2 4-4',
  taobao:'M3 12a9 9 0 1 0 18 0 9 9 0 1 0-18 0M12 7l4 5-4 5-4-5z',
  aliyunDev:'M8 6l-6 6 6 6m8-12 6 6-6 6M14 4l-4 16',
  microsoft:'M7 4h10v4q0 7-5 7T7 8zM7 6H3q0 6 5 6m9-6h4q0 6-5 6M12 15v5m-4 0h8',
  epic:'M7 6h10q3 0 4 6l1 5q0 4-5 0l-2-2H9l-2 2q-5 4-5 0l1-5q1-6 4-6zM6 11h4M8 9v4m7-1h.3m1.7-2h.3',
  check:'M5 12l5 5L20 7',alert:'M12 5v9m0 4v.5'
}
const icon=name=>`<svg aria-hidden="true" viewBox="0 0 24 24"><path d="${icons[name]}"/></svg>`
const captions={jd:'每日签到',taobao:'领取淘金币',aliyunDev:'签到后领分',microsoft:'核对预设进度',epic:'模拟零元入库'}
const marks=kind=>`<span class="mark ${kind}">${icon(kind)}</span>`
const hints={
  normal:'运行后可逐步回放浏览器的点击过程。',
  login:'样例页出现登录提示，程序应停止操作。',
  verify:'样例页要求验证，程序应停止操作。',
  repeat:'先完成一次正常流程，再在同一页运行。结果只统计第二次操作。',
  rollover:'检查页面后模拟切换到次日，取消原定点击。'
}
const guards={
  jd:'页面出现两个同名按钮，程序应停止操作。',
  taobao:'找不到领币入口时，不点击其他按钮。',
  aliyunDev:'签到后出现验证，程序应停止领分，并将结果标为未确认。',
  microsoft:'样例进度预设为 1/3，核对按钮已禁用。',
  epic:'样例价格预设为 9 元，操作按钮已禁用。'
}
const outcomes={success:'模拟完成',already:'跳过重复操作',login:'停止操作',failed:'停止操作',unknown:'未确认'}
let catalog=[],selected,report=null,busy=false,timer=null,imageURL='',frameIndex=0

async function api(path,body={}){
  const response=await fetch('/api/'+path,{method:'POST',headers:{'X-Punchy':'1','Content-Type':'application/json'},body:JSON.stringify(body)})
  const data=await response.json()
  if(!response.ok)throw Error(data.error||'演示请求失败')
  return data
}
function clearFrame(){
  if(imageURL)URL.revokeObjectURL(imageURL)
  imageURL=''
}
function pause(){
  clearTimeout(timer)
  timer=null
  const play=$('#play')
  if(play)play.textContent='继续回放'
}
function select(kind,caseId='normal'){
  selected=catalog.find(t=>t.kind===kind)||catalog[0]
  history.replaceState(null,'','#'+selected.kind)
  for(const b of document.querySelectorAll('#templates button')){
    b.setAttribute('aria-pressed',String(b.dataset.kind===selected.kind))
  }
  $('#title').textContent=selected.name
  picker.replaceChildren(...selected.scenarios.map(s=>new Option(s.scenario,s.caseId)))
  picker.value=caseId
}
function showCounts(){
  $('#count').textContent=report?`${report.passed} / ${report.total} 符合预期`:'5 个模板'
  for(const b of document.querySelectorAll('#templates button')){
    const result=report?.results.find(r=>r.kind===b.dataset.kind)
    b.querySelector('i').innerHTML=result?icon(result.pass?'check':'alert'):''
    b.querySelector('i').classList.toggle('warn',result?.pass===false)
  }
  $('#export').hidden=!report
}
function clearRun(){
  pause()
  clearFrame()
  report=null
  showCounts()
}
const hint=()=>picker.value==='guard'?guards[selected.kind]:hints[picker.value]
function preview(){
  output.dataset.status='ready'
  const normal=picker.value==='normal'
  const title=normal?selected.steps.join(' → '):picker.selectedOptions[0].text
  output.innerHTML=`<div class="preview"><div class="mock">
    <div class="top"><i></i><i></i><i></i>场景预览</div>
    <div class="route">${marks(selected.kind)}<b>${esc(title)}</b>
    <small>${normal?esc(selected.start+' → '+selected.finish):'预设情景 · 不使用真实数据'}</small></div>
  </div></div><p class="explain">${esc(hint())}</p>`
}
function setBusy(value){
  busy=value
  for(const el of document.querySelectorAll('#run,#runAll,#reset,#scenario,#templates button'))el.disabled=busy
}
function showError(e){
  output.dataset.status='error'
  output.innerHTML='<p class="error" role="alert"></p>'
  output.firstElementChild.textContent=e.message
}

// Reject partial or inconsistent responses. A stopped action can be a passing test.
function validate(data,kind,caseId){
  const expected=kind==='all'?catalog:[selected]
  const invalid=Error('演示记录不完整，请重新运行。')
  if(data?.simulated!==true||data.version!==1||data.offline!==true||data.requests!==0||
    data.kind!==kind||data.caseId!==caseId||!Array.isArray(data.results)||data.total!==expected.length||
    data.results.length!==expected.length||data.passed!==data.results.filter(r=>r?.pass===true).length)throw invalid
  expected.forEach((item,i)=>{
    const row=data.results[i]
    if(row?.kind!==item.kind||row.caseId!==caseId||typeof row.pass!=='boolean'||!Object.hasOwn(outcomes,row.outcome)||
      (row.pass&&row.expected!==row.outcome)||!Array.isArray(row.clicks)||!Array.isArray(row.frames)||
      row.frames.length!==row.clicks.length+1||row.frames[0]?.state!==row.before||row.frames.at(-1)?.state!==row.after||
      row.frames.some(f=>!f?.png?.startsWith('iVBORw0KGgo')))throw invalid
  })
}

const currentRow=()=>report.results.find(r=>r.kind===selected.kind)
function display(row,index){
  clearFrame()
  frameIndex=index
  const f=row.frames[index]
  const bytes=Uint8Array.from(atob(f.png),c=>c.charCodeAt(0))
  imageURL=URL.createObjectURL(new Blob([bytes],{type:'image/png'}))
  const n=report.results.indexOf(row)
  const multi=report.total>1
  output.dataset.status='done'
  output.innerHTML=`<div class="meta"><b class="${row.pass?'':'warn'}">${row.pass?'符合预期':'未通过'} · ${outcomes[row.outcome]}</b>
    <span>${row.clicks.length} 次点击</span><span>${report.requests} 次页面请求</span>
    ${multi?`<span>模板 ${n+1} / ${report.total}</span>`:''}
    ${row.frames.length>1?'<button id="play">重新回放</button>':''}
    </div>
    <div class="shot"><img alt="${esc(row.name+' · '+f.state)}" src="${imageURL}"></div>
    <div class="track">${row.frames.map((shot,i)=>`<button data-frame="${i}" aria-pressed="${i===index}">
      <small>${i?esc(i+' · '+row.clicks[i-1]):'开始状态'}</small><span>${esc(shot.state)}</span>
    </button>`).join('')}</div>
    ${row.caseId==='normal'?'':`<p class="explain">${esc(hint())}</p>`}`
}
function replay(row,index=0){
  pause()
  if(row.kind!==selected.kind)select(row.kind,row.caseId)
  display(row,index)
  const next=report.results[report.results.indexOf(row)+1]
  const more=index+1<row.frames.length
  if(more||next){
    timer=setTimeout(()=>more?replay(row,index+1):replay(next),more?1350:1900)
    if($('#play'))$('#play').textContent='暂停回放'
  }
}
async function run(all){
  if(busy)return
  clearRun()
  if(all)select(catalog[0].kind)
  const kind=all?'all':selected.kind,caseId=picker.value
  setBusy(true)
  output.dataset.status='running'
  output.innerHTML=`<div class="waiting"><div class="loader"></div><b>正在运行${all?'五个模板的正常流程':'当前场景'}…</b><p>Chromium 正在离线执行，并保存页面截图。</p></div>`
  try{
    const data=await api('demo',{kind,caseId})
    validate(data,kind,caseId)
    report=data
    showCounts()
    const row=currentRow()
    if(matchMedia('(prefers-reduced-motion: reduce)').matches)display(row,row.frames.length-1)
    else replay(row)
  }catch(e){
    clearRun()
    showError(e)
  }finally{setBusy(false)}
}
function openTemplate(kind){
  pause()
  const result=report?.results.find(r=>r.kind===kind)
  if(result){
    select(kind,result.caseId)
    display(result,result.frames.length-1)
  }else{
    clearRun()
    select(kind)
    preview()
  }
}
$('#templates').onclick=e=>{
  const b=e.target.closest('button[data-kind]')
  if(b&&!busy)openTemplate(b.dataset.kind)
}
picker.onfocus=()=>{if(timer)pause()}
picker.onchange=()=>{clearRun();preview()}
$('#reset').onclick=()=>{clearRun();select(selected.kind);preview()}
$('#run').onclick=()=>run(false)
$('#runAll').onclick=()=>run(true)
output.onclick=e=>{
  const b=e.target.closest('button')
  if(!report||!b)return
  if(b.id==='play'){
    if(timer)pause()
    else if(b.textContent==='继续回放')replay(currentRow(),frameIndex)
    else replay(report.results[0])
  }else if(b.hasAttribute('data-frame')){
    pause()
    display(currentRow(),Number(b.dataset.frame))
  }
}
$('#export').onclick=()=>{
  if(!report)return
  const link=document.createElement('a')
  const json=JSON.stringify(report,(key,value)=>key==='frames'?undefined:value,2)
  link.download=`punchy-demo-${report.kind}-${report.caseId}.json`
  link.href=URL.createObjectURL(new Blob([json],{type:'application/json'}))
  link.click()
  setTimeout(()=>URL.revokeObjectURL(link.href),1000)
}
try{
  catalog=(await api('demo-templates')).templates
  $('#templates').innerHTML=catalog.map(t=>`<button data-kind="${esc(t.kind)}">
    ${marks(t.kind)}<span><b>${esc(t.name)}</b><small>${captions[t.kind]}</small></span><i></i>
    </button>`).join('')
  openTemplate(location.hash.slice(1))
  setBusy(false)
  window.addEventListener('hashchange',()=>{if(!busy)openTemplate(location.hash.slice(1))})
}catch(e){
  $('#title').textContent='无法加载演示模板'
  showError(e)
}
