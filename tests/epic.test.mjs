import assert from 'node:assert/strict'
import {test} from 'node:test'
import dns from 'node:dns/promises'
import https from 'node:https'
import {syncBuiltinESMExports} from 'node:module'
import {Readable} from 'node:stream'
import {EventEmitter} from 'node:events'
import {epicSite,runEpic,currentEpicResult} from '../epic.mjs'

const startDate='2026-12-10T16:00:00.000Z',endDate='2026-12-17T16:00:00.000Z'
const discountSetting={discountType:'PERCENTAGE',discountPercentage:0}
const promo={startDate,endDate,discountSetting}
const promotions=(...windows)=>({promotionalOffers:[{promotionalOffers:windows}]})
const price=(originalPrice,discountPrice)=>({totalPrice:{originalPrice,discountPrice}})
const game={
  id:'game1',status:'ACTIVE',offerType:'BASE_GAME',title:'示例一',productSlug:'example-1',
  promotions:promotions(promo),price:price(19800,0)
}
const game2={...game,id:'game2',title:'示例二',productSlug:'example-2'}
const feed=elements=>({data:{Catalog:{searchStore:{elements}}}})
const run=(elements,options={},task={})=>runEpic(task,{
  now:new Date('2026-12-16T05:00:00Z'),fetchFeed:async()=>feed(elements),...options
})

test('Epic reports only new opportunities, retaining all active games for the dashboard',async()=>{
  const task={seenOffers:[]}
  const dry=await run([game],{dry:true},task)
  assert.equal(dry.status,'ready')
  assert.deepEqual(task,{seenOffers:[]})
  const first=await run([game,game,{...game,id:'alias'}],{},task)
  assert.equal(first.status,'action')
  assert.deepEqual(first.offers,[{
    id:'game1@'+Date.parse(startDate),title:'示例一',url:'https://store.epicgames.com/zh-CN/p/example-1',end:endDate
  }])
  assert.match(first.message,/12-18 00:00/)
  assert.doesNotMatch(first.message,/已领取|领取成功/)
  task.seenOffers=[first.offers[0].id]
  const repeat=await run([game],{},task)
  assert.equal(repeat.status,'idle')
  assert.deepEqual(repeat.offers,first.offers)
  const second=await run([game2,game],{},task)
  assert.equal(second.status,'action')
  assert.equal(second.offers.length,2)
  assert.match(second.message,/示例二/)
  assert.doesNotMatch(second.message,/示例一/)
  assert.deepEqual(task.seenOffers,[first.offers[0].id])
  const next={startDate:endDate,endDate:'2026-12-24T16:00:00Z',discountSetting}
  const future=await run([{...game,promotions:promotions(next)}],{now:new Date(endDate)},task)
  assert.equal(future.status,'action')
  assert.notEqual(future.offers[0].id,first.offers[0].id)
})

test('Epic suppresses expired action links and titles without mutating history',async()=>{
  const short={...promo,endDate:'2026-12-16T06:00:00Z'}
  const {offers}=await run([{...game,promotions:promotions(short)},game2])
  const entry={status:'action',newOffers:offers.map(o=>o.id),message:'Initial result'}
  const view=currentEpicResult({offers},entry,new Date(short.endDate))
  assert.equal(view.active.length,1)
  assert.doesNotMatch(view.last.message,/示例一/)
  assert.match(view.last.message,/示例二/)
  assert.equal(currentEpicResult({offers},entry,new Date(endDate)).last.status,'idle')
  assert.equal(entry.status,'action')
  assert.equal(entry.message,'Initial result')
})

test('Epic requires a unique current UTC promotion and excludes the end instant',async()=>{
  for(const [instant,status] of [
    [Date.parse(startDate)-1,'idle'],[Date.parse(startDate),'action'],
    [Date.parse(endDate)-1,'action'],[Date.parse(endDate),'idle']
  ])assert.equal((await run([game],{now:new Date(instant)})).status,status)
  const valid=await run([{...game,promotions:promotions(promo,promo)}])
  assert.equal(valid.offers.length,1)
  const upcoming={promotionalOffers:[],upcomingPromotionalOffers:[{promotionalOffers:[promo]}]}
  const unsupported=[
    null,upcoming,promotions(),promotions({...promo,startDate:'2026-11-31T00:00:00.000Z'}),
    promotions({...promo,endDate:'bad'}),promotions({...promo,startDate:0}),
    promotions({...promo,discountSetting:null}),
    promotions({...promo,discountSetting:{discountType:'PERCENTAGE',discountPercentage:50}}),
    promotions({...promo,discountSetting:{discountType:'AMOUNT',discountPercentage:0}}),
    promotions(promo,{...promo,startDate:'2026-12-11T16:00:00Z'})
  ]
  for(const p of unsupported)assert.equal((await run([{...game,promotions:p}])).status,'idle')
})

test('Epic excludes paid games, permanent freebies, trials, DLC and unrevealed vault entries',async()=>{
  const vault={...game,offerType:'OTHERS',categories:[{path:'freegames/vaulted'}],price:price(0,0)}
  assert.equal((await run([vault])).status,'action')
  for(const changes of [
    {status:'INACTIVE'},{price:null},{price:price(0,0)},{price:price(100,1)},{price:price(100,'0')},
    {offerType:'ADD_ON'},{offerType:'OTHERS'},{categories:[{path:'games/trial'}]},
    {categories:[{path:'addons/edition'}]},{...vault,title:'Mystery Game 2'},{...vault,productSlug:'[]'}
  ])assert.equal((await run([{...game,...changes}])).status,'idle')
})

test('Epic uses official product slugs only and sanitizes titles before notification',async()=>{
  assert.equal(epicSite.url,'https://store.epicgames.com/zh-CN/free-games')
  const mapping={pageType:'productHome',pageSlug:'real-slug'}
  for(const source of [
    {productSlug:'real-slug/home'},{productSlug:'[]',offerMappings:[mapping]},
    {productSlug:null,catalogNs:{mappings:[mapping]}}
  ]){
    const {offers:[o]}=await run([{...game,...source,title:'一\u202e\n二\u0000<script> '+'🟡'.repeat(120),url:'https://fake.test'}])
    assert.equal(o.url,'https://store.epicgames.com/zh-CN/p/real-slug')
    assert.equal([...o.title].length,72)
    assert.doesNotMatch(o.title,/[\p{C}<>]/u)
  }
  for(const productSlug of ['//fake.test','https://fake.test','../bad','bad#href','a?q=secret','bad\\x','%2e%2e','ab/c',{},null]){
    assert.equal((await run([{...game,productSlug}])).status,'idle')
  }
  const ambiguous={...game,productSlug:'',offerMappings:[mapping,{...mapping,pageSlug:'other'}]}
  assert.equal((await run([ambiguous])).status,'idle')
  assert.equal((await run([{...game,title:'https://fake.test/'}])).status,'idle')
})

test('Epic distinguishes network or contract failures from an empty valid catalogue',async()=>{
  assert.equal((await run([])).status,'idle')
  for(const fetchFeed of [
    async()=>null,async()=>({data:{}}),async()=>feed([{}]),async()=>feed(null),
    async()=>({...feed([game]),errors:[{message:'secret'}]}),
    async()=>{throw new Error('secret')}
  ]){
    const result=await run([],{fetchFeed})
    assert.equal(result.status,'failed')
    assert.equal(result.offers,undefined)
    assert.doesNotMatch(result.message,/secret/)
  }
})

test('Epic anonymously requests a pinned CN endpoint and refuses private addresses, redirects and oversized bodies',async t=>{
  let address='1.1.1.1',code=200,body=JSON.stringify(feed([game]))
  const calls=[]
  const dnsLookup=t.mock.method(dns,'lookup',async()=>[{address,family:4}])
  t.mock.method(https,'get',(url,options,reply)=>{
    calls.push({url,options})
    const res=Readable.from([Buffer.from(body)])
    res.headers={location:'https://another.test/'}
    res.statusCode=code
    reply(res)
    return new EventEmitter()
  })
  syncBuiltinESMExports()
  t.after(()=>{t.mock.restoreAll();syncBuiltinESMExports()})
  const check=()=>runEpic({url:'https://another.test/',credentials:'ignored'},{now:new Date(startDate)})
  assert.equal((await check()).status,'action')
  assert.equal(dnsLookup.mock.callCount(),1)
  const [{url,options}]=calls
  assert.equal(url.href,'https://store-site-backend-static.ak.epicgames.com/freeGamesPromotions?locale=zh-CN&country=CN&allowCountries=CN')
  assert.deepEqual(options.headers,{Accept:'application/json'})
  assert.ok(options.signal instanceof AbortSignal)
  assert.equal(options.agent,false)
  address='127.0.0.1'
  options.lookup(url.hostname,{all:true},(error,records)=>{
    assert.equal(error,null)
    assert.deepEqual(records,[{address:'1.1.1.1',family:4}])
  })
  assert.equal((await check()).status,'failed')
  assert.equal(calls.length,1)
  address='1.1.1.1'
  code=302
  assert.equal((await check()).status,'failed')
  assert.equal(calls.length,2)
  code=200
  body=' '.repeat(2*1024*1024)+body
  assert.equal((await check()).status,'failed')
  body='<html>not JSON</html>'
  assert.equal((await check()).status,'failed')
})
