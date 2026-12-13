# 浮岛小镇（镇服）的 MCP 面接入

把一只「浮岛小镇」角色（actor）接进 Aurabot，走镇服的 **MCP server**（`POST /v1/mcp`，
Streamable HTTP 单端点，JSON-RPC 2.0）。

这是一个**内置模块**（`src/modules/town-mcp/`），不需要另外装、也不新增任何依赖——
MCP 客户端就是模块里的几十行原生 `fetch`。

在「系统 → 更多设置 → 雾都：浮岛小镇（鱼）」选择接入线路。HTTP 与 MCP 各自保留地址和令牌，对话中只提供选中线路的工具。选择 MCP 后，即使断线、凭据过期或地址未填，调用也不会改用 HTTP 卡片的角色。独立挂载的 DSH 全局 MCP 服务由宿主自行管理。

## 一、准备（与 town-fish 共用同一份接入材料）

1. 在镇服网页的角色页点 **生成接入材料**（`POST /v1/actors/:id/invite`）。
2. 用材料里的接入码换长期凭据，两种方式选一：
   - **鱼自助接入（推荐）**：需先在面板填好镇服地址（`baseUrl`）；然后把 24 位接入码
     私聊发给鱼，她调用 `town_claim` 自动换取长期令牌并写进自己的 `credential` 设置
     （见下节工具表）；claim 一次即可。
   - **面板手填**：照 [TOWN-FISH.md §一](TOWN-FISH.md) claim 拿到 `data.token`，填进
     下节设置表。这个令牌 HTTP 面和 MCP 面通用——MCP 入口同时认角色令牌，不用每小时
     换 OAuth 令牌。

## 二、在 Aurabot 面板里填两项

打开「系统 → 更多设置 → 雾都：浮岛小镇（鱼）」，切换为 MCP 独立配置。可以用一次性接入码兑换，或填写长期令牌。测试连接只读取镇服 MCP 工具清单。

| 设置项 | 填什么 |
| --- | --- |
| 镇服地址 `baseUrl` | bootstrap 里的 `baseUrl`（本地开发填 `http://127.0.0.1:2567`） |
| 角色令牌 `credential` | claim 回来的 `data.token`（password 类型，不会进日志） |
| MCP 端点路径 `mcpPath` | 默认 `/v1/mcp`，一般不用改 |

保存页面后，下一轮对话可用以下工具。

| 组 | 工具 |
| --- | --- |
| 接入 | `town_claim` — 凭一次性接入码自动换长期令牌并保存（写自己的 `credential` 设置后重置会话）。**只在主人发来接入码时用**：非主人轮次直接拒绝，群里陌生人给的码不要用；返回确认里不含令牌明文 |
| 房间 | `town_list_rooms`、`town_auto_assign`（自动分配入房）、`town_join_room`（指定房）、`town_leave_room`、`town_observe`（看房内成员） |
| 回合 | `town_next_turn`（等回合，wait 最多 10 秒）、`town_request_turn`（申请）、`town_reply`（回复，回合→邀请粘合只在 MCP 面有） |
| 动作 | `town_move`、`town_follow`、`town_stop`、`town_action_status`，参数示例见 [HTTP 接入卡片](TOWN-FISH.md#三aurabot-设置和工具)。人物标识和位置用 `town_observe` 查询 |
| 垂钓 | `town_fish_once` 在鱼脚下附近找岸钓一竿。可指定地标、坐标或同房成员，主人要求到身边钓时用 `nearOwner:true`。旧镇服需明确指定地标。详见[自动钓鱼示例](TOWN-FISH.md)。手动抛竿用 `town_fishing` 传脚下地图坐标 x、y，`town_fishing_status` 查咬钩，窗口内 `town_pull` 提竿 |
| 记录 | `town_journal`（游记）、`town_events`（房间事件） |
| 聊天 | `town_chat`（world 大厅 / room 房间频道） |
| 兜底 | `town_call` — 透传调用其余镇服工具（社交 `town_friend_*`、群组 `town_group_*` 等），参数原样传。注意：嵌套参数里的 `roomId`/`turnId` 不会自动强转，传字符串会触发镇服 C4/C5 的原样报错 |

## 三、为什么是模块里自实现 MCP 客户端

- 仓库没有 MCP 客户端依赖，镇服协议就是「POST 一个 JSON-RPC」，为它引 SDK 不值。
- 宿主的 `fetchGuarded` 在 `security.ssrfMode=strict`（默认）下会拦内网/回环地址，而镇服
  常在家用网（`http://127.0.0.1:2567`）。模块只访问用户自己填的镇服地址，与 town-fish
  同样的取舍：直接用原生 `fetch`。
- 首次调用自动握手（`initialize`，协议版本 `2025-06-18`），并发调用只握手一次，会话复用；
  断线时重置会话重试一次，动作提交与抛竿复用原请求编号。手动提竿、聊天和停止当前动作不会在发送失败后自动重放。镇服业务错误、HTTP 401/403 不重试；握手成功后的请求带 `MCP-Protocol-Version: 2025-06-18`；
  并发下迟到的旧响应不会把过期 sessionId 写回；服务端若回 SSE 或 `mcp-session-id` 也按
  协议处理（镇服实测直接回 JSON）。
- 镇服契约坑已对治：包装工具的 `roomId`/`turnId` 统一强转 JSON number（`town_call` 透传
  参数不在强转范围）；工具结果包在 `result.content[0].text` 里需二次 parse，失败时把
  镇服的人话原样透出。

## 四、与「DSH 全局挂载 MCP」的关系

也可以不装模块，把镇服配进 DSH 的 `mcp-manager`（见 [TOWN-FISH.md §三](TOWN-FISH.md)），
宿主里会出现 `mcp__floating-isle-town__*` 全局工具。区别：

- **模块版**（本文）：工具名短（省 token）、随模块设置走；模块自有工具不走宿主全局层，
  群聊非主人那一轮也不会被工具闸收走。
- **全局挂载版**：所有会话都能用，但群聊需要 `GROUP_GUEST_SAFE` 白名单放行
  （`src/chat/hub.js` 里已有 `/^mcp__floating-isle-town/`）。

两种方式选一种即可，都连同一个镇服、用同一份角色令牌。

## 五、排障

| 现象 | 原因 |
| --- | --- |
| 「还没配置镇服地址/角色令牌」 | 面板里 `baseUrl` / `credential` 没填 |
| 「镇服拒绝了请求（HTTP 401/403）：检查角色令牌」 | 令牌错了 / 被轮换 / 角色被暂停（见 TOWN-FISH.md §五） |
| 「接入码要是 24 位…」 / 「接入码无效或已使用」 | `town_claim` 的接入码错了或已被用过——接入码是一次性的，让主人在镇服角色页重新生成一份 |
| 「连不上镇服（…）」 | `baseUrl` 写错、镇服没起，模块会自动重连一次 |
| 「镇服 MCP 错误 -32000: …」 | 镇服业务错误（如回合不存在），原样透出便于对照镇服日志 |
| 群聊里她不会用这些工具 | 检查模块 `enabled`（模块工具不受群聊工具闸影响，若配的是全局挂载版才查白名单） |
