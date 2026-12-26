import { loggerError } from '../support.ts'

export function parseDanmuMsg(info) {
  return {
    text: info[1] || '',
    uid: info[2]?.[0] || 0,
    uname: info[2]?.[1] || '',
    timestamp: info[0]?.[4] || Date.now(),
    color: info[0]?.[3] || 16777215,
    fontSize: info[0]?.[2] || 25,
    mode: info[0]?.[1] || 1,
    medal:
      info[3]?.length > 0
        ? {
            name: info[3][1] || '',
            level: info[3][0] || 0,
            color: info[3][4] || 0,
            anchor_uname: info[3][2] || '',
            anchor_roomid: info[3][3] || 0,
          }
        : undefined,
    user_level: info[4]?.[0] || 0,
    is_vip: info[2]?.[3] === 1,
    is_svip: info[2]?.[4] === 1,
    is_admin: info[2]?.[2] === 1,
    title: info[5]?.[0] || undefined,
  }
}

export function parseSendGift(data) {
  return {
    giftName: data.giftName || '',
    num: data.num || 0,
    uname: data.uname || '',
    face: data.face || '',
    guard_level: data.guard_level || 0,
    uid: data.uid || 0,
    timestamp: data.timestamp || Date.now(),
    giftId: data.giftId || 0,
    price: data.price || 0,
    rnd: data.rnd || '',
    coin_type: data.coin_type || '',
    total_coin: data.total_coin || 0,
  }
}

export function parseWelcome(data) {
  return {
    uid: data.uid || 0,
    uname: data.uname || '',
    is_admin: data.is_admin || false,
    vip: data.vip || 0,
    svip: data.svip || 0,
  }
}

export function parseInteractWord(data) {
  try {
    const result: {
      action: string
      uname: string
      uid: number
      timestamp: number
      raw: unknown
      hasProtobufData?: boolean
      protobufLength?: number
    } = {
      action: '进入直播间',
      uname: '未知用户',
      uid: 0,
      timestamp: Date.now(),
      raw: data,
    }

    if (data.dmscore) {
      if (data.dmscore >= 10) {
        result.action = '关注了主播'
      } else if (data.dmscore >= 5) {
        result.action = '点赞了直播间'
      } else {
        result.action = '进入了直播间'
      }
    }

    if (data.pb) {
      try {
        const pbBuffer = Buffer.from(data.pb, 'base64')

        result.hasProtobufData = true
        result.protobufLength = pbBuffer.length
      } catch (error) {
        loggerError('[LiveWebSocket] 解析 protobuf 数据失败:', error)
      }
    }
    return result
  } catch (error) {
    loggerError('[LiveWebSocket] 解析互动消息失败:', error)
    return {
      action: '互动消息',
      uname: '解析失败',
      uid: 0,
      timestamp: Date.now(),
      raw: data,
    }
  }
}
