// One browser request owns one real execution. The stream can be closed at
// any point without retrying a POST or interrupting an in-flight submission.
const lost='观看连接中断。请先查看执行记录并到网站核对，避免重复提交。'

async function receive(route,id,signal,show){
  const response=await fetch('/api/'+route,{method:'POST',signal,
    headers:{'Content-Type':'application/json','X-Punchy':'1'},body:JSON.stringify({id})})
  if(!response.ok)throw Error((await response.json()).error)
  const reader=response.body.getReader()
  const decoder=new TextDecoder()
  let buffer=''
  try{
    for(;;){
      const {done,value}=await reader.read()
      if(done)throw Error(lost)
      buffer+=decoder.decode(value,{stream:true})
      let end
      while((end=buffer.indexOf('\n'))!==-1){
        const event=JSON.parse(buffer.slice(0,end))
        buffer=buffer.slice(end+1)
        if(event.type==='stage'||event.type==='waiting')show(event)
        if(event.type==='result')return event
        if(event.type==='error')throw Error(event.error)
      }
    }
  }finally{reader.releaseLock()}
}

export function watchExecution(task,route,log,outcome,started){
  const controller=new AbortController(),urls=[]
  const clock=new Intl.DateTimeFormat('zh-CN',{
    timeZone:task.plan.zone,hourCycle:'h23',hour:'2-digit',minute:'2-digit',second:'2-digit'
  })
  const render=({type,next,stage,step,at,image})=>{
    if(controller.signal.aborted)return
    if(type==='waiting'){
      outcome.textContent='等待 '+next+' 自动执行。观看不会提前打卡。'
      return
    }
    if(stage==='opened')started()
    const prefix=step&&task.steps.filter(s=>s.type==='text'||s.type==='css').length>1?'第 '+step+' 次 · ':''
    const labels={
      opened:'已打开任务网页',
      ready:prefix+'已找到目标按钮',
      clicked:prefix+'已自动点击',
      verified:'已核对网页上的成功标志',
      already:'网页显示已完成，跳过点击'
    }
    if(!Object.hasOwn(labels,stage))return
    const row=document.createElement('li'),time=document.createElement('time'),title=document.createElement('span')
    row.dataset.stage=stage
    time.textContent=clock.format(at)
    title.textContent=labels[stage]
    row.append(time,title)
    if(image){
      try{
        const bytes=Uint8Array.from(atob(image),char=>char.charCodeAt(0))
        const img=new Image()
        img.alt=stage==='ready'?'点击前的目标区域':'网页完成标志'
        img.src=URL.createObjectURL(new Blob([bytes],{type:'image/jpeg'}))
        urls.push(img.src)
        img.onerror=()=>img.remove()
        row.append(img)
      }catch{ /* Optional preview. The actual result comes from the engine. */ }
    }
    log.append(row)
    outcome.textContent=stage==='opened'?'正在核对登录状态和今日进度…':
      stage==='ready'?'准备点击，正在复核页面…':
      stage==='clicked'?'正在等待网站确认…':'正在保存执行结果…'
    log.scrollTop=log.scrollHeight
  }
  return {
    result:receive(route,task.id,controller.signal,render).catch(err=>{
      if(err instanceof TypeError||err instanceof SyntaxError)throw Error(lost)
      throw err
    }),
    dispose(){
      controller.abort()
      for(const url of urls)URL.revokeObjectURL(url)
      log.replaceChildren()
    }
  }
}
