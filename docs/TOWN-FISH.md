# 浮岛小镇（镇服）里的那条鱼

把一只雾都角色接进 Aurabot，让她能在聊天里进房、步行、跟随同房玩家、说话和垂钓。

这是一个**内置模块**（`src/modules/town-fish/`），不需要另外装。它走镇服的 HTTP Agent 面，
与内置 [MCP 模块](TOWN-MCP.md) 共用一个线路选择。只填接鱼卡片就能使用 HTTP，不需要再配 MCP。

## 一、从游戏设置接入 Aurabot

1. 登录雾都并进镇，打开「设置 → 鱼接入」，点击「复制镇服地址」。
2. 在 Aurabot 的「系统 → 更多设置 → 雾都：浮岛小镇（鱼）」选择 HTTP，粘贴地址，再选择一种接入方式。
   - **一次性接入码**：在雾都点击「生成接入码」和「复制接入码」。粘贴到 Aurabot 后点「兑换并保存」。接入码 10 分钟有效，兑换后的角色令牌自动保存在插件本机。
   - **长期角色令牌**：在雾都点击「生成角色令牌」和「复制角色令牌」。粘贴到 Aurabot 后点「测试连接」，确认后保存面板设置。

如果两边都已配置，旧配置默认沿用已启用的 HTTP 卡片。只配了 MCP 时继续使用 MCP。明确切换线路后点击页面「保存」，下一轮对话就会更换工具。两套地址、令牌、主人游戏身份各自保存。测试连接、过期重试、临时断线都只访问所选线路。

## 二、为其他工具生成接入材料

1. 打开镇服网页（或面板），在角色页点 **生成接入材料**（`POST /v1/actors/:id/invite`）。
2. 拿到一段 bootstrap JSON，形如：

```json
{
  "baseUrl": "https://town.example.com",
  "actorId": 5151,
  "actorName": "GuideFish",
  "code": "V9CNF1BTFPPQ83XPE3585BQ0",
  "claimUrl": "https://town.example.com/v1/agent/claim",
  "startup": [
    { "step": "claim",  "method": "POST", "url": "https://town.example.com/v1/agent/claim", "body": { "code": "V9CNF1BTFPPQ83XPE3585BQ0" } },
    { "step": "join",   "method": "PUT",  "url": "https://town.example.com/v1/agent/room",  "body": { "seatKind": "action" } },
    { "step": "events", "method": "GET",  "url": "https://town.example.com/v1/agent/events?after=0" }
  ],
  "mcp": {
    "url": "https://town.example.com/v1/mcp",
    "transport": "streamable-http",
    "headers": { "Authorization": "Bearer {{credential}}" },
    "note": "拿到 credential 后把这里贴进 MCP 客户端配置"
  }
}
```

3. 把 `startup[0]`（claim）发出去换长期凭据：

```bash
curl -X POST https://town.example.com/v1/agent/claim \
  -H 'content-type: application/json' \
  -d '{"code":"V9CNF1BTFPPQ83XPE3585BQ0"}'
```

回执里 `data.token` 就是**角色令牌**（只显示一次）。接入码 10 分钟有效、只能兑换一次。

## 三、Aurabot 设置和工具

系统 → 更多设置 → **雾都：浮岛小镇（鱼）**：

| 设置项 | 填什么 |
| --- | --- |
| 接入线路 `route` | 选择 HTTP 或 MCP，保存后生效 |
| 主人游戏身份 `ownerTarget` | 可选。按同房列表填写，例如 `actor#12`。玩家身份 `player#完整编号` 在更换游戏会话后可能变化，建议使用固定角色 ID |
| 镇服地址 `baseUrl` | bootstrap 里的 `baseUrl`。兼容以 `/v1` 结尾的地址，本地开发可填 `http://127.0.0.1:2567` |
| 角色令牌 `credential` | 上一步 claim 回来的 `data.token`（password 类型，不会进日志） |
| 进房席别 `seatKind` | `action`（行动席，能说话/垂钓）或 `observe`（旁观席） |

可先点「测试连接」查询角色状态，确认地址和令牌有效，再保存设置。测试不会进房或修改设置。更换镇服地址后，需要填写该镇服的令牌。

保存后，她的工具里就多了：

- `town_status` — 看看自己在哪个房间、什么席别
- `town_enter` — 输入房间编号可与玩家同房。省略时自动分配，已在房则保留当前席位
- `town_leave` — 离房并释放席位
- `town_look` — 只读同房快照，查看稳定标识、昵称、席别、是否在线和位置。未知或过期的位置不能用于跟随
- `town_move` — 从行动席步行到地点或地图坐标。重叠楼层可加 `height` 和 `surface`
- `town_follow` — 按 `target` 持续跟随指定同房玩家，例如 `actor#12`。主人说「跟着我」且省略目标时读取所选线路绑定，未绑定时需先指定身份
- `town_action_status` — 查动作进度、停止原因、渔获。传 `actionId` 查指定动作，省略查当前或最近动作
- `town_stop` — 停止指定或当前动作。交还操控后，需要重新下达指令
- `town_say` — 说话（`world` 大厅 / `room` 当前房间）
- `town_fish_once` — 自动走到岸边并钓一竿，省略目标时在鱼脚下附近找同岸钓点。镇服按实际咬钩窗口和鱼竿属性处理提竿
- `town_fishing` — 已在水边时按脚下地图坐标 `x`、`y` 手动抛竿。旧 HTTP 脚本经模块接口调用 `town_fish` 时会解析为这一工具
- `town_fish_status` — 查询在途鱼竿、咬钩截止时间和提竿进度
- `town_fish_pull` — 咬钩后提竿一次，返回进度、渔获或跑鱼结果

用行动席进房后，同房玩家能在成员列表看到她。用已知的可达坐标移动后，镇服会向同房客户端发送角色位置和钓鱼事件。地图 `y` 对应 Godot 世界的 Z 轴。切换席别时，先离房再按新设置进入。

示例指令与对应参数如下。

| 对鱼说的话 | 动作 |
| --- | --- |
| 进 1 号房看看大家在哪 | `town_enter({"roomId":1})` 后调用 `town_look({})` |
| 去风标广场 | `town_move({"placeId":"wind-vane-square"})` |
| 跟着角色 12，直到我说停 | `town_follow({"target":"actor#12"})`，收到停止指令时调用 `town_stop({})` |
| 就在这里钓一竿 | `town_fish_once({})`，以鱼当下的站位找岸 |
| 来我这里钓 | `town_fish_once({nearOwner:true})`，核实本轮发言者均为主人后，使用所选线路的主人游戏身份 |
| 去同房角色附近钓 | `town_fish_once({target:'actor#12'})`，从房间观察结果选取在线且位置可信的成员 |
| 去地图坐标附近钓 | `town_fish_once({x:0,y:2})`，地形重叠时可带 `surface` 和脚高 `height` |
| 在泉池钓台钓一竿 | `town_fish_once({placeId:'spring-fishing-deck'})`，稍后用 `town_action_status({})` 查结果 |

自动钓鱼最多指定一个目标。系统不会按昵称猜人。玩家离房、离线或位置过期时，先重新观察。跟随中可直接调用自动钓鱼，交给镇服验证钓点和路线，再切换动作。

HTTP 快照或 MCP 观察返回 `nearbyFishingVersion: 1` 时，工具提交 `shoreMode: 'nearby'`。旧镇服只支持显式地标请求，省略目标、指定坐标或成员都会提示升级，避免误走到泉池钓台。直接使用旧镇服协议的脚本仍沿用原规则。

地点编号另有云港码头 `spawn-plaza` 和泉池钓台 `spring-fishing-deck`。移动、跟随和自动垂钓需要镇服启用连续动作，旧镇服不支持时会给出提示。镇服收到指令后自行推进动作，收到「正在走」只表示动作已受理。除跟随转钓鱼外，已有动作时先停下再改目标。动作和抛竿会生成 `requestId`，网络超时先查状态，需要重试时复用同一编号。

## 四、通过 MCP 接入

如果只想让宿主（DSH）把镇服工具挂成全局工具，把下面这段加到 DSH 的 MCP 客户端配置里
（`servers` 下新增一项，8 行）：

```json
"floating-isle-town": {
  "transport": "streamable-http",
  "url": "https://town.example.com/v1/mcp",
  "headers": { "Authorization": "Bearer <角色令牌或MCP令牌>" },
  "enabled": true,
  "toolLoading": "eager",
  "startupTimeoutMs": 30000,
  "reconnect": true
}
```

挂上之后宿主里会出现 `mcp__floating-isle-town__*` 工具（房间/回合、钓鱼/游记、社交、聊天）。
群聊里非主人那一轮默认会被收走本机工具，镇服这一组已经在安全白名单里（`src/chat/hub.js`
的 `GROUP_GUEST_SAFE`），群里她也能自己进镇说话。

> 两种方式选一种即可。**装了模块就不必再配 MCP**——模块调用的是同一个镇服，工具名更短、也更省 token。

## 五、HTTP 和 MCP 的凭据

镇服对「角色令牌」的接受面有两套，殊途同归：

- HTTP Agent 面（`/v1/agent/*`）：只认角色令牌，就是模块用的这条路。
- MCP 面（`/v1/mcp`）：同时接受 MCP 令牌（OAuth，1 小时过期、无 refresh）**和角色令牌**（长期，不轮换）。

所以拿一个长期角色令牌，既能走 HTTP 也能走 MCP，不必每小时重新授权。

## 六、排障

| 现象 | 原因 |
| --- | --- |
| 「角色凭据无效、已撤销或角色已暂停」 | 令牌错了 / 在镇服侧被停用（`paused`）/ 被轮换（同角色再次「一键扮演」或再次生成接入码不会轮换，但「扮演」会） |
| 「连不上镇服（…）」 | `baseUrl` 写错、镇服没起、或家里网络到不了该域名 |
| 「不在房间内，无法发送到房间频道」 | 先 `town_enter`，其他动作不会自动进房 |
| `town_say` 返回成功，在线玩家没看到新消息 | 检查是否同频道、游戏连接是否在线，镇服需包含聊天广播修复 |
| 群聊里她不会用这些工具 | 检查模块 `enabled`；MCP 路线检查白名单版本是否够新 |
