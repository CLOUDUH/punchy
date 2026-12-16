import {get} from 'node:https'
import {isIP} from 'node:net'
import {local} from './model.mjs'

const store='https://store.epicgames.com/zh-CN'
const endpoint='https://store-site-backend-static.ak.epicgames.com/freeGamesPromotions?locale=zh-CN&country=CN&allowCountries=CN'
export const epicSite={
  name:'Epic 限免游戏',
  url:store+'/free-games',
  loginUrl:store+'/free-games',
  description:'自动检查中国区 PC 限免游戏，仅在出现新游戏时提醒。打开商城确认领取，无需在 Punchy 登录。'
}

// Public catalogue only. Keep TLS verification on the original hostname and
// connect only to the same public address that was checked. No redirects.
async function fetchCatalogue() {
  const {publicAddress}=await import('./engine.mjs')
  const url=new URL(endpoint)
  const signal=AbortSignal.timeout(12000)
  const address=await publicAddress(url.hostname)
  if(!address || signal.aborted)throw new Error('Epic unavailable')
  const family=isIP(address)
  const res=await new Promise((resolve,reject)=>{
    get(url,{
      agent:false,signal,headers:{Accept:'application/json'},
      lookup:(_,options,done)=>options.all?done(null,[{address,family}]):done(null,address,family)
    },resolve).on('error',reject)
  })
  const limit=2*1024*1024
  if(res.statusCode!==200 || Number(res.headers['content-length'])>limit){
    res.destroy()
    throw new Error('Unexpected response')
  }
  const chunks=[]
  let size=0
  for await(const chunk of res){
    size+=chunk.length
    if(size>limit)throw new Error('Catalogue too large')
    chunks.push(chunk)
  }
  return JSON.parse(Buffer.concat(chunks).toString('utf8'))
}

function productSlug(item) {
  // A bare slug is data, never a link. Never use the URL from the feed.
  const valid=s=>typeof s==='string' && /^[a-z0-9][a-z0-9_-]{0,159}$/i.test(s)
  const product=typeof item.productSlug==='string'?item.productSlug.replace(/\/home$/,''):''
  if(valid(product))return product
  for(const mappings of [item.offerMappings,item.catalogNs?.mappings]){
    if(!Array.isArray(mappings))continue
    const slugs=new Set(mappings.filter(m=>m?.pageType==='productHome' && valid(m.pageSlug)).map(m=>m.pageSlug))
    if(slugs.size>1)return
    if(slugs.size===1)return [...slugs][0]
  }
}

function timestamp(value) {
  if(typeof value!=='string' || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,3})?Z$/.test(value))return
  const ms=Date.parse(value)
  if(Number.isFinite(ms) && new Date(ms).toISOString().startsWith(value.slice(0,19)))return ms
}

function currentOffer(item,now) {
  if(item?.status!=='ACTIVE' || typeof item.id!=='string' || !/^[a-z0-9_-]{1,96}$/i.test(item.id))return
  const price=item.price?.totalPrice
  if(price?.discountPrice!==0 || !Number.isSafeInteger(price.originalPrice) || price.originalPrice<0)return
  const categories=Array.isArray(item.categories)?item.categories.map(c=>c?.path):[]
  // Holiday "vault" entries are placeholders even after reveal. Both prices
  // can be zero; require the explicit vault category and a real product page.
  const vault=item.offerType==='OTHERS' && categories.includes('freegames/vaulted')
  if(!vault && (!['BASE_GAME','EDITION','BUNDLE'].includes(item.offerType) || !price.originalPrice))return
  if(categories.some(c=>/^(?:addons|dlc|demos|freegames\/freetoplay|games\/(?:demo|trial|freeweekend|freetoplay))(?:\/|$)/i.test(c)))return
  const slug=productSlug(item)
  if(!slug || typeof item.title!=='string')return
  const title=item.title.replace(/[\p{Cc}\p{Cf}\s<>]+/gu,' ').trim()
  if(!title || /:\/\/|www\.|mystery game|神秘游戏/i.test(title))return
  const groups=item.promotions?.promotionalOffers
  if(!Array.isArray(groups))return
  let start,end
  for(const group of groups){
    if(!Array.isArray(group?.promotionalOffers))continue
    for(const promo of group.promotionalOffers){
      const from=timestamp(promo?.startDate),until=timestamp(promo?.endDate)
      if(!(from<=now && now<until))continue
      const discount=promo.discountSetting
      // Epic's percentage is the fraction *charged*, 0 for a giveaway.
      if(discount?.discountType!=='PERCENTAGE' || discount.discountPercentage!==0)return
      if(start!==undefined && (from!==start || until!==end))return
      start=from
      end=until
    }
  }
  if(start===undefined)return
  return {id:item.id+'@'+start,title:[...title].slice(0,72).join(''),url:store+'/p/'+slug,end:new Date(end).toISOString()}
}

function describe(offers) {
  return offers.slice(0,2).map(o=>{
    const {day,time}=local('Asia/Shanghai',new Date(o.end))
    return [...o.title].slice(0,26).join('')+'（'+day.slice(5)+' '+time+' 截止）'
  }).join('、')+(offers.length>2?'等 '+offers.length+' 款':'')
}

// Limit both the dashboard and a delayed digest to unexpired games.
// The original run record remains unchanged.
export function currentEpicResult(task,entry,now=new Date()) {
  const active=(task.offers||[]).filter(o=>Date.parse(o.end)>now.getTime())
  const fresh=active.filter(o=>entry?.newOffers?.includes(o.id))
  const last=entry?.status!=='action'?entry:fresh.length
    ? {...entry,message:'新限免，需在商城领取 '+describe(fresh)}
    : {...entry,status:'idle',message:'本次发现的限免已结束'}
  return {active,fresh,last}
}

export async function runEpic(task,{dry=false,now,fetchFeed=fetchCatalogue}={}) {
  try {
    const feed=await fetchFeed()
    const elements=feed?.data?.Catalog?.searchStore?.elements
    const ms=(now??new Date()).getTime()
    if(!Number.isFinite(ms) || !Array.isArray(elements) || elements.length>100 ||
       (feed.errors && (!Array.isArray(feed.errors) || feed.errors.length)) ||
       elements.some(item=>!item || typeof item.id!=='string'))throw new Error('Invalid catalogue')
    const offers=[]
    for(const item of elements){
      const offer=currentOffer(item,ms)
      if(offer && !offers.some(o=>o.id===offer.id || o.url===offer.url))offers.push(offer)
    }
    const seen=new Set(task.seenOffers)
    const fresh=offers.filter(o=>!seen.has(o.id))
    if(dry)return {status:'ready',message:offers.length?'当前限免 '+describe(offers):'已检查中国区，暂无可确认的限免游戏',offers}
    if(!fresh.length)return {status:'idle',message:offers.length?'本期限免没有新增游戏':'中国区暂无可确认的限免游戏',offers}
    return {status:'action',message:'新限免，需在商城领取 '+describe(fresh),offers}
  } catch {
    return {status:'failed',message:'无法读取 Epic 中国区限免列表，请检查网络或稍后重试'}
  }
}
