import qrcode from 'qrcode-generator'

// QR codes contain only a fixed first-party URL. Never accept a supplied
// destination or embed credentials or customer identifiers.
export const onlineSites={
  jd:{
    name:'京东每日签到',description:'京东互动中心',
    hint:'用本人账号进入互动中心，找到“领京豆”并确认今日签到。网页未显示入口时，请在京东 App 搜索“领京豆”。',
    links:[{title:'打开京东互动中心',url:'https://interact.jd.com/'}]
  },
  taobao:{
    name:'淘宝淘金币',description:'淘金币网页版',
    hint:'在淘金币页面登录并核对今天的领取状态。如页面要求使用手机，请在淘宝 App 搜索“淘金币”。',
    links:[{title:'打开淘金币',url:'https://huodong.taobao.com/wow/z/tbhome/pc-growth/tao-coin'}]
  },
  aliyunDev:{
    name:'阿里云开发者社区',description:'任务中心与积分商城',
    hint:'建议在电脑上登录，在任务中心完成每日签到，再到积分商城查看并领取待领积分。',
    links:[{title:'打开任务中心',url:'https://developer.aliyun.com/mission'},
      {title:'进入积分商城',url:'https://developer.aliyun.com/score'}]
  },
  microsoft:{
    name:'Microsoft Rewards',description:'每日活动与积分面板',
    hint:'登录本人的 Microsoft 账号，在“赚取”页面查看可用活动。完成活动后，可回到账户面板核对积分。',
    links:[{title:'查看积分任务',url:'https://rewards.bing.com/earn'},
      {title:'查看账户面板',url:'https://rewards.bing.com/dashboard'}]
  },
  epic:{
    name:'Epic 限免游戏',description:'查询当前限免游戏',
    hint:'登录 Epic 商城，先核对账号、地区、版本和最终价格。本人确认领取后，再到游戏库核实。',
    links:[{title:'打开免费游戏专区',url:'https://store.epicgames.com/zh-CN/free-games/'}]
  }
}

const codes=new Map()
export function officialCode(path){
  const match=/^\/qr\/([a-zA-Z]+)\/(\d)\.svg$/.exec(path)
  if(!match||!Object.hasOwn(onlineSites,match[1]))return
  const url=onlineSites[match[1]].links[Number(match[2])]?.url
  if(!url)return
  if(!codes.has(url)){
    const code=qrcode(0,'M')
    code.addData(url)
    code.make()
    codes.set(url,code.createSvgTag(6))
  }
  return codes.get(url)
}
