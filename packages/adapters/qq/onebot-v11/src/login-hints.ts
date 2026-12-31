export const qqNotRunning = '未找到 QQ 进程，请先启动 QQ'
export const qqNotLoggedIn = '请在本机 QQ 客户端登录配置的机器人账号'
export const qqNotConnected = '内置协议端尚未连接 QQ，请确认客户端已登录'
export const qqWrongAccount = '本机 QQ 登录的账号与配置不一致，请切换到机器人账号'

export function oneBotLoginHint(reason?: string) {
  return [qqNotRunning, qqNotLoggedIn, qqNotConnected, qqWrongAccount].find(hint => hint === reason)
}
