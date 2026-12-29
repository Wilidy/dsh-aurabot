# 内置适配器的平台协议

插件可以从 `ctx.bots` 取当前实例，再调用 `bot.internal(action, params)`。参数对象的键对应原生方法的参数名。以下示例均为读取操作。

| 平台 | 核对的实现 | 原生调用示例 |
| --- | --- | --- |
| IIROSE | adapter-iirose 0.15.3 | `bot.internal('getRoomMaxUsers', {})` |
| 云湖 | adapter-yunhupro 2.3.5 | `bot.internal('getGuildMembers', { guildId, page: 1, size: 20 })` |
| Telegram | @satorijs/adapter-telegram 4.5.11 | `bot.internal('getChatMember', { chat_id, user_id })` |
| 哔哩哔哩 | adapter-bilibili-dm 2.8.5 | `bot.internal('getVideoInfo', { bvid })` |

## 心跳与断线重连

OneBot、Satori 和蔷薇花园的「心跳间隔（秒）」按实例保存，默认 5 秒，可设为 1～30 的整数。OneBot 在核对账号后调用 `get_status`，不支持该接口时改用 `get_login_info`。连续两次异常时断开重连。网关若曾声明推送心跳的间隔，也会检查推送是否中断。聊天消息发送连续两次超时会单独告警，未确认送达的消息不会自动补发。

Satori 和沙盒适配器使用 Satori PING/PONG。云湖 WebSocket 和蔷薇花园使用协议层的 Ping/Pong 检查连接，连续两次收不到回执就重连。蔷薇花园还保留平台保活包，关闭心跳保活时两种检查都停用。云湖 Webhook 只接收请求。

已上线的 WebSocket 断开后，前 5 次每次等待 5 秒，随后每分钟重试一次。QQ 官方网关按服务端指定的周期检查心跳，优先恢复原会话，会话失效时重新登录。平台限流时延长等待，明确的凭据错误或平台封禁需人工处理。手动停用适配器会停止重试。

Telegram 长轮询和哔哩哔哩私信轮询失败时保留接收位置，默认采用相同的重试间隔，同时遵守平台要求的等待时间和本地轮询设置。Telegram 首次轮询超过重试次数、哔哩哔哩私信达到自动停止阈值后，会保留低频恢复探测。账号退出或授权失效时请先重新登录。哔哩哔哩评论轮询独立退避。

## IIROSE

WebSocket 首字节为 `0x01` 时先解压。适配器使用原项目的分包解析器区分房间快照、用户列表、公屏、私信、音乐、广播、撤回和管理回执。用户消息经发送者检查、会话内去重和消息段转换后进入宿主。历史合包可供查询，其中连接后的新消息也会触发消息事件。回执按前缀和可选匹配条件交给同一连接的等待者。

房间管理、媒体队列、商城、银行、广播及用户资料等操作的名称与参数见[原生方法表](./iirose/src/protocol/arguments.ts)。图片和视频使用平台客户端可访问的 HTTP(S) 地址。语音使用蔷薇的 `.weba` 地址标记。公屏和私信的撤回报文不同。名单和广播计数按机器人账号缓存在该实例的数据目录。

`getRoomMaxUsers` 查询当前房间。IIROSE 官方客户端把查询放在房间管理权限 `h` 下。平台回复 `am6120` 表示上限为 120 人，回复 `am6` 表示没有设置上限。两种情况下适配器分别返回 `120` 和 `null`。如果等待结束仍没有回执，适配器也返回 `null`，并记录“上限未知”。此时请先核对账号在目标房间的权限和连接状态。

## 云湖

WebSocket 和 Webhook 使用同一套事件解析。普通图文、语音、文件、视频、引用、指令和按钮事件按云湖载荷转换。图像、视频和文件的原生上传返回资源 Key，语音消息可通过 A2UI 播放。发送显式格式可使用 `yunhu:markdown`、`yunhu:html`、`yunhu:a2ui`。

公告、群成员、角色、流式文本和历史查询等操作见[原生方法表](./yunhu/src/protocol/arguments.ts)。传给原生频道方法的频道参数使用 `private:用户ID` 或 `group:群ID`。

## Telegram

通过长轮询接收更新。普通文本、媒体、编辑和成员事件使用宿主接口。图片通过 `getFile` 下载，插件拿到的附件内容不会包含 Bot Token。发送附件可使用 Telegram file ID、HTTP(S) 地址或支持的二进制内容。连续的图片和视频按 Bot API 每组最多十项发送。

原生方法名对应 Telegram Bot API 方法，请使用其原始字段名。传入 `Blob` 字段时适配器构建 multipart 请求。群成员列表调用 `getChatAdministrators`，返回管理员列表。获取指定成员可调用 `getGuildMember`。

## 哔哩哔哩

账号会话由社区插件「网上冲浪」管理。社区插件可声明依赖 `bilibili`，通过 `ctx.bilibili.account(uid)` 使用同一账号。私信支持文本、图片、撤回和按序号查询历史。视频评论使用 `BV:完整BVID` 频道和直接父评论路由。搜索、视频、用户、动态和直播订阅见[原生方法表](../modules/bilibili/protocol/arguments.ts)。动态、直播轮询与弹幕连接随实例释放。外部解析服务不会收到扫码 Cookie。

## 上游来源

IIROSE、云湖和哔哩哔哩的 `src/protocol` 目录包含移植后的上游代码及各自的许可证。移植调整了导入、传输、定时任务、缓存和宿主事件。运行时直接使用 AuraBot 的机器人实例。
