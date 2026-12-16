import {postJSON} from './engine.mjs'
import {clean,ensure} from './model.mjs'

// A link copied from Bark may contain example title, subtitle, body and
// query options. Keep only the root server URL and the single device key.
export function normalizeBark(raw) {
  const text = clean(raw,2048)
  const url = URL.parse(text)
  ensure(url && /^https:\/\//i.test(text) && !url.username && !url.password &&
    !/[\\\r\n\t]/.test(text), '请输入不含账号密码的 Bark HTTPS 推送链接')
  const parts = url.pathname.replace(/\/$/,'').slice(1).split('/')
  const key = parts[0]
  ensure(parts.length <= 4 && /^[A-Za-z0-9._~-]{1,256}$/.test(key) &&
    !/^(push|register|ping|healthz)$/i.test(key), '请从 Bark 复制包含设备密钥的推送链接')
  return url.origin + '/' + key
}

export function classifyBark(status) {
  if (status==='success' || status==='already') return 'success'
  if (status==='failed' || status==='unknown') return 'failed'
  if (status==='login') return 'login'
  if (status==='action') return 'action'
  return null
}

export async function sendBark(raw,{title,body,url:target}) {
  try {
    const url = new URL(normalizeBark(raw))
    // Bark V2 accepts the key in the JSON body, keeping it out of the URL.
    return await postJSON(url.origin+'/push',{
      device_key:url.pathname.slice(1),title,body,group:'Punchy',...(target?{url:target}:{})
    },result=>result?.code===200)
  } catch { return false }
}
