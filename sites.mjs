import {communitySites,runCommunity} from './community.mjs'
import {aliyunSite,runAliyun} from './aliyun.mjs'
import {iqiyiSite,runIqiyi} from './iqiyi.mjs'
import {jdSite,runJD} from './jd.mjs'
import {microsoftSite,runMicrosoft} from './msrewards.mjs'
import {epicSite} from './epic.mjs'

// Keep the original batch and its credential sources separate from rewards.
export const dciSites=Object.freeze({...communitySites,aliyun:aliyunSite,iqiyi:iqiyiSite})
const developer='https://developer.aliyun.com/mission'
const coins='https://huodong.taobao.com/wow/z/tbhome/pc-growth/tao-coin'
const inspect=(site,description)=>({...site,mode:'inspect',hint:site.description,description})
export const rewardSites=Object.freeze({
  jd:inspect(jdSite,'自动核对京豆签到'),
  taobao:{
    name:'淘宝淘金币',url:coins,loginUrl:coins,mode:'reminder',
    description:'每日提醒，直达淘金币页',
    hint:'淘宝限制第三方程序访问。用本机浏览器打开淘金币网页版即可签到，Punchy 不接触淘宝账号。',
    reminder:'请在淘金币网页版签到，已领可忽略'
  },
  aliyunDev:{
    name:'阿里云开发者社区',url:developer,loginUrl:developer,
    claimUrl:'https://developer.aliyun.com/score',mode:'reminder',
    description:'电脑端签到与领分提醒',reminder:'请在电脑端签到，再到积分商城领分，7 天内有效',
    hint:'请在电脑上签到，再到积分商城领分。待领积分 7 天后失效。社区限制自动访问，Punchy 仅生成本地提醒。'
  },
  microsoft:inspect(microsoftSite,'自动核对每日集进度'),
  epic:{...epicSite,mode:'offers',description:'自动发现国区限免游戏',hint:epicSite.description}
})
export const sites=Object.freeze({...dciSites,...rewardSites})
export const runners=Object.freeze({
  v2ex:runCommunity,fnos:runCommunity,aliyun:runAliyun,iqiyi:runIqiyi,
  jd:runJD,microsoft:runMicrosoft
})
export const noBrowser=t=>['offers','reminder'].includes(rewardSites[t.kind]?.mode)
