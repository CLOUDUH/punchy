import test from 'node:test'
import assert from 'node:assert/strict'

const startDate='2026-12-10T16:00:00.000Z',endDate='2026-12-17T16:00:00.000Z'
const discountSetting={discountType:'PERCENTAGE',discountPercentage:0}
const promo={startDate,endDate,discountSetting}
const windows=(...entries)=>({promotionalOffers:[{promotionalOffers:entries}]})
const price=(originalPrice,discountPrice)=>({totalPrice:{originalPrice,discountPrice}})
const game={
  id:'one',title:'示例一',productSlug:'example-1',status:'ACTIVE',offerType:'BASE_GAME',
  promotions:windows(promo),price:price(5000,0)
}
const expected={title:'示例一',url:'https://store.epicgames.com/zh-CN/p/example-1',endsAt:endDate}
const feed=elements=>Response.json({data:{Catalog:{searchStore:{elements}}}})
async function fixture(t,respond){
  t.mock.timers.enable({apis:['Date'],now:Date.parse(startDate)})
  const fetch=t.mock.method(globalThis,'fetch',respond)
  // A fresh module per test keeps the in-memory cache isolated.
  const {getEpicOffers:load}=await import('../epic-offers.mjs?'+encodeURIComponent(t.name))
  return {load,fetch}
}

test('Epic uses the fixed anonymous endpoint, coalesces concurrent reads and limits caching',async t=>{
  const {load,fetch}=await fixture(t,()=>feed([game,game,{...game,id:'alias'},{...game,productSlug:'alias'}]))
  const results=await Promise.all([load(),load(),load()])
  for(const result of results)assert.deepEqual(result,{checkedAt:startDate,offers:[expected]})
  const [url,options]=fetch.mock.calls[0].arguments
  assert.equal(url,'https://store-site-backend-static.ak.epicgames.com/freeGamesPromotions?locale=zh-CN&country=CN&allowCountries=CN')
  assert.equal(options.redirect,'error')
  assert.equal(options.credentials,'omit')
  assert.deepEqual(options.headers,{Accept:'application/json'})
  assert.ok(options.signal instanceof AbortSignal)
  t.mock.timers.tick(299999)
  assert.deepEqual(await load(),results[0])
  assert.equal(fetch.mock.callCount(),1)
  t.mock.timers.tick(1)
  assert.notEqual((await load()).checkedAt,startDate)
  assert.equal(fetch.mock.callCount(),2)
})

test('Epic accepts exact start but drops an offer on the end instant, before normal cache expiry',async t=>{
  const short=new Date(Date.parse(startDate)+5000).toISOString()
  const {load,fetch}=await fixture(t,()=>feed([{...game,promotions:windows({...promo,endDate:short})}]))
  assert.deepEqual((await load()).offers,[{...expected,endsAt:short}])
  t.mock.timers.tick(4999)
  assert.equal((await load()).offers.length,1)
  t.mock.timers.tick(1)
  assert.deepEqual((await load()).offers,[])
  assert.equal(fetch.mock.callCount(),2)
})

test('Epic excludes expired, future, ambiguous, paid, permanent, placeholder and non-game offers',async t=>{
  const vaulted={offerType:'OTHERS',categories:[{path:'freegames/vaulted'}],price:price(0,0)}
  const invalid=[
    {promotions:windows({...promo,startDate:'2026-11-30T00:00:00Z',endDate:startDate})},
    {promotions:windows({...promo,startDate:'2026-12-11T00:00:00Z'})},
    {promotions:windows({...promo,startDate:'2026-11-31T00:00:00Z'})},
    {promotions:windows({...promo,endDate:null})},
    {promotions:windows(promo,{...promo,endDate:'2026-12-12T00:00:00Z'})},
    {promotions:{upcomingPromotionalOffers:[{promotionalOffers:[promo]}]}},
    {promotions:windows({...promo,discountSetting:{...discountSetting,discountPercentage:50}})},
    {promotions:null},{price:price(0,0)},{price:price(100,'0')},{price:price(100,1)},
    {status:'INACTIVE'},{offerType:'ADD_ON'},{offerType:'OTHERS'},{categories:[{path:'games/trial'}]},
    {categories:[{path:'games/freeweekend'}]},{categories:[{path:'addons'}]},
    {...vaulted,title:'Mystery Game 2'},{...vaulted,title:'神秘游戏'},{...vaulted,productSlug:'[]'}
  ]
  const {load}=await fixture(t,()=>feed(invalid.map(input=>({...game,...input}))))
  assert.deepEqual((await load()).offers,[])
})

test('Epic constructs official URLs from bare product slugs only and strips control characters',async t=>{
  const mapping={pageType:'productHome',pageSlug:'real-slug'}
  const unsafe=['//another.test','https://another.test','../bad','bad#href','a?q=x','bad\\x','%2e%2e','ab/c',{},null]
  const {load}=await fixture(t,()=>feed([
    ...unsafe.map(productSlug=>({...game,productSlug})),
    {...game,productSlug:'[]',offerMappings:[mapping,{...mapping,pageSlug:'other'}]},
    {...game,title:'https://another.test/'},
    {...game,productSlug:'example-1/home',url:'https://another.test/'},
    {...game,id:'two',title:'二\u202e\n示例',productSlug:'[]',offerMappings:[mapping]},
    {...game,id:'three',title:'示例三',productSlug:null,catalogNs:{mappings:[{...mapping,pageSlug:'three'}]},
      offerType:'OTHERS',categories:[{path:'freegames/vaulted'}],price:price(0,0)}
  ]))
  assert.deepEqual((await load()).offers,[expected,
    {title:'二 示例',url:'https://store.epicgames.com/zh-CN/p/real-slug',endsAt:endDate},
    {title:'示例三',url:'https://store.epicgames.com/zh-CN/p/three',endsAt:endDate}
  ])
})

test('Epic fails closed on redirect, oversized body, invalid format and fetch errors, then recovers',async t=>{
  const valid=await feed([]).text()
  const invalid=[
    ()=>Response.redirect('https://another.test/'),
    ()=>Response.json({},{status:503}),
    ()=>new Response('<html>error</html>'),
    ()=>new Response(valid,{headers:{'content-type':'application/json','content-length':String(2*1024*1024+1)}}),
    ()=>new Response(' '.repeat(2*1024*1024)+valid,{headers:{'content-type':'application/json'}}),
    ()=>Response.json({errors:[{message:'private'}],data:{Catalog:{searchStore:{elements:[]}}}}),
    ()=>feed(null),()=>feed([{}]),()=>{throw Error('private')}
  ]
  const {load}=await fixture(t,()=>invalid.shift()())
  while(invalid.length)await assert.rejects(load(),{message:'暂时无法读取 Epic 中国区限免目录'})
  invalid.push(()=>feed([]))
  assert.deepEqual(await load(),{checkedAt:startDate,offers:[]})
})
