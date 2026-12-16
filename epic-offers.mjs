// Anonymous public CN catalogue. Never follow links supplied by the feed.
const endpoint='https://store-site-backend-static.ak.epicgames.com/freeGamesPromotions?locale=zh-CN&country=CN&allowCountries=CN'
const limit=2*1024*1024
const ttl=5*60*1000

async function catalogue(){
  const response=await fetch(endpoint,{
    headers:{Accept:'application/json'},credentials:'omit',redirect:'error',signal:AbortSignal.timeout(10000)
  })
  if(response.status!==200 || !/^application\/json(?:;|$)/i.test(response.headers.get('content-type')||'') ||
    Number(response.headers.get('content-length'))>limit){
    await response.body?.cancel()
    throw Error('Invalid response')
  }
  const chunks=[]
  let bytes=0
  for await(const chunk of response.body){
    bytes+=chunk.length
    if(bytes>limit)throw Error('Catalogue too large')
    chunks.push(chunk)
  }
  const feed=JSON.parse(Buffer.concat(chunks).toString('utf8'))
  const items=feed?.data?.Catalog?.searchStore?.elements
  if(!Array.isArray(items) || items.length>100 || items.some(item=>typeof item?.id!=='string') ||
    (feed.errors!=null && (!Array.isArray(feed.errors)||feed.errors.length)))throw Error('Invalid catalogue')
  return items
}

function productSlug(item){
  const valid=slug=>typeof slug==='string' && /^[a-z0-9][a-z0-9_-]{0,159}$/i.test(slug)
  const product=typeof item.productSlug==='string'?item.productSlug.replace(/\/home$/,''):''
  if(valid(product))return product
  for(const mappings of [item.offerMappings,item.catalogNs?.mappings]){
    if(!Array.isArray(mappings))continue
    const slugs=new Set(mappings.filter(m=>m?.pageType==='productHome' && valid(m.pageSlug)).map(m=>m.pageSlug))
    if(slugs.size>1)return
    if(slugs.size===1)return [...slugs][0]
  }
}

function utc(value){
  if(typeof value!=='string'||!/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,3})?Z$/.test(value))return
  const ms=Date.parse(value)
  if(Number.isFinite(ms)&&new Date(ms).toISOString().startsWith(value.slice(0,19)))return ms
}

function currentOffer(item,now){
  if(item.status!=='ACTIVE'||!item.id||typeof item.title!=='string')return
  const price=item.price?.totalPrice
  if(price?.discountPrice!==0||!Number.isSafeInteger(price.originalPrice)||price.originalPrice<0)return
  const categories=Array.isArray(item.categories)?item.categories.map(c=>c?.path):[]
  if(categories.some(c=>/^(?:addons|dlc|demos|freegames\/freetoplay|games\/(?:demo|trial|freeweekend|freetoplay))(?:\/|$)/i.test(c)))return
  // Revealed holiday offers sometimes have a zero original price and type OTHERS.
  const vault=item.offerType==='OTHERS'&&categories.includes('freegames/vaulted')
  if(!vault&&(!['BASE_GAME','EDITION','BUNDLE'].includes(item.offerType)||!price.originalPrice))return
  const slug=productSlug(item)
  const title=item.title.replace(/[\p{Cc}\p{Cf}\s<>]+/gu,' ').trim()
  if(!slug||!title||/:\/\/|www\.|mystery game|神秘游戏/i.test(title))return
  const groups=item.promotions?.promotionalOffers
  if(!Array.isArray(groups))return
  let start,end
  for(const group of groups){
    if(!Array.isArray(group?.promotionalOffers))continue
    for(const promo of group.promotionalOffers){
      const from=utc(promo?.startDate),until=utc(promo?.endDate)
      if(!(from<=now&&now<until))continue
      // Epic encodes the percentage still charged. Require both the public price and this value to be zero.
      const discount=promo.discountSetting
      if(discount?.discountType!=='PERCENTAGE'||discount.discountPercentage!==0)return
      if(start!==undefined&&(from!==start||until!==end))return
      start=from
      end=until
    }
  }
  if(end!==undefined)return {
    title:[...title].slice(0,96).join(''),
    url:'https://store.epicgames.com/zh-CN/p/'+slug,
    endsAt:new Date(end).toISOString()
  }
}

let cached,expires,pending
async function refresh(){
  const items=await catalogue()
  const now=Date.now(),offers=[],ids=new Set()
  for(const item of items){
    const offer=currentOffer(item,now)
    if(!offer||ids.has(item.id)||offers.some(o=>o.url===offer.url))continue
    ids.add(item.id)
    offers.push(offer)
  }
  // Never carry a cached promotion beyond its exact end time.
  expires=Math.min(now+ttl,...offers.map(o=>Date.parse(o.endsAt)))
  cached={checkedAt:new Date(now).toISOString(),offers}
  return cached
}

export async function getEpicOffers(){
  if(cached&&Date.now()<expires)return cached
  if(!pending)pending=refresh().catch(()=>{
    throw Error('暂时无法读取 Epic 中国区限免目录')
  }).finally(()=>{pending=null})
  return pending
}
