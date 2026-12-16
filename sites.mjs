import {communitySites,runCommunity} from './community.mjs'
import {aliyunSite,runAliyun} from './aliyun.mjs'
import {iqiyiSite,runIqiyi} from './iqiyi.mjs'

export const sites=Object.freeze({...communitySites,aliyun:aliyunSite,iqiyi:iqiyiSite})
export const runners=Object.freeze({v2ex:runCommunity,fnos:runCommunity,aliyun:runAliyun,iqiyi:runIqiyi})
