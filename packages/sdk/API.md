# AuraBot 插件 API 3

插件是一个 ES 模块，具名导出 `name`、可选的 `config` 和 `apply(ctx, config)`。从 `ctx` 取服务，注册的资源随插件卸载自动回收。

统一从 `aurabot` 导入 `Schema`、`h`、`Bot` 和类型。这个名称由宿主解析，无需从 npm 安装同名包，也无需在插件清单中添加该依赖。主框架内用 `pnpm clone` 和 `pnpm new` 新建的插件直接引用 `packages/sdk/aurabot.d.ts`。独立测试和打包时，在插件仓库根目录安装依赖，由模板把同一个导入名链接到主框架源码的 `packages/sdk`。自定义框架目录时先设置 `AURABOT_FRAMEWORK_DIR`。发布时保留原导入，勿把框架打入 ZIP。

模板仓库把可加载、可发布的插件放在 `modules/<插件名>/`。用 `pnpm new weather` 创建后，在插件仓库运行 `pnpm install` 并提交锁文件。`examples/auto-reply/` 仅供参考，开发模式与发布流程都会跳过它。

所有 Bot 地位相同。插件不要假设某个平台是「主平台」，按 `session.platform`、`session.bot` 或 `ctx.bots` 取账号。

## 本地开发

首次在 V2 主框架根目录执行 `pnpm install --frozen-lockfile`。开发框架在该目录运行 `pnpm dev`。开发平级社区插件时在社区仓库或新版模板仓库根目录运行同一命令，额外加载当前仓库 `data/modules/` 或 `modules/` 下的源码。自定义主框架路径用 `AURABOT_FRAMEWORK_DIR`。通过 `pnpm clone` 放在主框架 `plugins/` 下的仓库也可以直接从主框架启动。详见[本地联调](https://aureth-labs.github.io/dsh-aurabot-qq-docs/dev/module-quickstart)。

## 插件清单与生命周期

在 `package.json` 中声明 `"aurabot": { "api": 3 }`。宿主加载入口并调用 `apply(ctx, config)`，每个实例使用自己的配置和作用域。

Canvas 已移除 `ctx.profileId`、`ctx.profileScope`、`ctx.storageScopes`、`ctx.withProfile()` 和 `ctx.updateGroupConfig()`。用分组配置插件实例。后台投递需带上原始目标和登录身份，在发送前重新检查当前权限与账号。

用 `ctx.on('dispose', cleanup)` 登记停用时要执行的回调。需要同时描述资源的创建和释放时，使用 `ctx.effect(setup)`。宿主立即调用 `setup`，并在停用时调用其返回的清理函数或对象的 `dispose()`。`ctx.setTimeout(fn, ms)` 和 `ctx.setInterval(fn, ms)` 注册的定时器随实例停用而取消。

插件在 `aurabot.provides` 中声明自己提供的服务名，例如 `["bilibili", "platform-accounts"]`。市场根据本机实际安装的清单和已注册的服务检查 `aurabot.requires`。运行时仍需用 `ctx.provide` 注册服务，消费方用 `inject` 声明依赖。安装后请启用服务提供方。

## 网上冲浪中的哔哩哔哩服务

在「网上冲浪 → 管理平台账号 → 哔哩哔哩」中扫码，或沿用适配器已登录的 UID。声明 `export const inject = ['bilibili']` 后，插件可通过 `ctx.bilibili` 使用服务。关闭聊天适配器后，以下调用仍可使用。

```ts
const service = ctx.bilibili!
const account = service.account(uid) // uid 来自插件配置，service.accounts() 可列出已登录的 UID
const receipt = await account.comments.create({ bvid, text })
await account.comments.reply({ bvid, rootRpid, parentRpid, text })
```

`receipt.rpid` 是新评论的字符串 ID。回复一级评论时，`rootRpid` 和 `parentRpid` 都填该评论 ID；回复楼中楼时，分别填写一级评论和直接父评论 ID。平台未确认写入结果时，请先核对站内记录。私信支持 `account.messages.sendText(to, text)`、`sendImage(to, blob)` 和 `recall(to, messageId)`。其他平台查询可使用 `account.internal('getVideoInfo', { bvid })`。聊天通知轮询和引用回复继续由适配器管理。

### 监听关注动态

同一个账号服务实例按 UID 共享轮询。`sourceInstance` 对应 `ctx.bilibili.instanceId`，取服务提供方的配置 UUID。订阅两份服务时，即使登录相同 UID，也要核对来源。首次读取建立基线，随后每 60 秒读取一次，遇到错误延迟重试。订阅方应在模块卸载或最后一个订阅取消时释放监听。

```ts
ctx.on('bilibili/feed-update', (item) => {
  if (item.sourceInstance !== ctx.bilibili?.instanceId || item.accountUid !== uid) return
  ctx.logger.debug(item.authorUid, item.dynamicId, item.type)
})
const stop = ctx.bilibili!.account(uid).dynamics.watch()
ctx.on('dispose', stop)
```

事件类型为 `BilibiliFeedUpdate`，账号、作者、动态 ID 均为字符串，`publishedAt` 为毫秒时间戳。插件按 `type` 筛选，读取 `authorName`、`text` 和 `images` 组成推送。使用 `chat/quote-source` 和当前回合 `sourceMessage(messageId)?.replyId` 关联群内的推送回执，匹配时同时校验平台、机器人实例、登录账号和群。

### 指定发布账号

`ctx.bilibili.accounts()` 返回本机已保存登录态的 UID。每个适配器实例用自己的 `selfId` 收发私信和回复评论。社区插件在自己的配置中保存发布 UID，每次用 `account(uid)` 选定发件人。多个插件可以并发选择不同账号。账号退出或 UID 未登录时，调用会报错。

```ts
import { openAsBlob } from 'node:fs'
import type { Ctx } from 'aurabot'

export const inject = ['bilibili']

// 在命令或事件处理器中调用，uid、文件路径和投稿分区来自插件配置或用户输入。
async function publishUpdate(ctx: Ctx, uid: string, imagePath: string) {
  const account = ctx.bilibili!.account(uid)
  const image = await openAsBlob(imagePath, { type: 'image/png' })
  return account.dynamics.publish({ text: '新一期制作进度', images: [image] })
}

async function submitEpisode(ctx: Ctx, uid: string, videoPath: string, tid: number) {
  const account = ctx.bilibili!.account(uid)
  return account.videos.submit({
    file: await openAsBlob(videoPath),
    fileName: 'episode.mp4',
    title: '制作记录第一期',
    tid,
    tags: ['制作记录'],
    copyright: 1,
    description: '本期记录从草稿到成片的过程。',
  })
}
```

使用发布时的同一个 UID 调用 `await account.dynamics.remove(dynamicId)` 可以删除该条动态。动态 ID 始终按字符串传递。

纯文字动态只传 `{ text }`，图文动态按 `images` 顺序发布，最多九张，返回 `{ dynamicId }`。视频按平台给出的分片大小上传，合并成功后提交单个视频稿件。自制稿传 `copyright: 1`，转载稿传 `copyright: 2` 和 `source`。返回的 `{ aid, bvid }` 表示平台已接受投稿，审核状态以创作中心为准。最终提交出现 `outcome === 'unknown'` 时，请先在该 UID 的空间或创作中心核对记录，再决定是否重发。

## 最小例子

```ts
import { Schema, type Ctx } from 'aurabot'

export const name = '打招呼'
export const usage = '设置问候语后，在聊天中发送 `/hello` 查看回复。'

export const config = Schema.object({
  reply: Schema.string().default('你好呀～').description('回复内容'),
})

export function apply(ctx: Ctx, config: { reply: string }) {
  ctx.command('hello').description('打个招呼').action(({ session }) => session.send(config.reply))
}
```

| 形态 | 放哪 | 适合 |
| --- | --- | --- |
| 单文件脚本 | `data/modules/<id>.js` 或 `.mjs` | 关键词回复、链接解析、提醒工具、AI 自主扩展脚本（无需 `package.json`） |
| 文件夹 | `modules/<id>/index.ts` 或 `package.json` 的 `main` | 分文件、带依赖、带面板 |

发行插件以 package.json 的作用域包名标识，例如 `@aurabot-plugin/ping`。模板仓的每个 modules 子目录都是独立的包。

### 单文件 JS 脚本与 AI 自主开发规范

单文件脚本直接放在 `data/modules/<id>.js`（也兼容 `.mjs`），无需 `package.json` 或编译步骤。宿主加载器会自动按 ESM 解析，并把 `aurabot` 映射到宿主内置的 `Schema`、`h` 与类型实现：

- 命名规则：`<id>` 必须匹配 `^[a-z][a-z0-9-]{1,39}$`（小写字母开头，仅含小写字母、数字和 `-`），单文件不超过 256 KB。
- 导出约定：必须具名导出 `export function apply(ctx, config)`；推荐同时导出 `name`、`description`、`version`、`author`、`tags`、`usage`、`config`（`Schema.object({...})`）。
- 类型提示：脚本顶部可添加 `/// <reference path="./aurabot.d.ts" />` 与 JSDoc `@param {import('aurabot').Ctx} ctx`，无需写 TypeScript 也能在编辑器里获得完整补全。
- AI 自主开发约束：模型为自己或主人扩展功能时，**只允许**编写单文件 ESM JS 脚本并写入 `data/modules/<id>.js`（禁止创建多文件目录或引用目录外的框架内部源码 `../`）。

## 导出

| 导出 | 说明 |
| --- | --- |
| `name` / `version` / `description` | 插件名称、版本与列表简介。市场简介来自包清单的 `description` |
| `usage` | 可选字符串。以 Markdown 编写使用说明，显示在插件配置页顶部。省略时隐藏说明 |
| `config`（或 `Config`） | `Schema.object({...})`；面板表单和默认值都从它派生 |
| `inject` | 依赖的服务名数组，服务就绪后才调用 `apply` |
| `kind = 'adapter'` | 适配器插件 |
| `kind = 'service'` | 服务插件。在包清单的 `aurabot.kind` 中同步声明分类。可在 `apply` 的返回值中提供 `checkService(): boolean`，仅同步检查本机配置或依赖，禁止访问网络、执行生成或启动推理。首次启用和配置变化时执行，已有相同配置的可用性记录时直接读取。用户手动测试或将停用的实例重新开启时调用 `testService()` 实测服务。注册服务处理业务请求时按实际结果更新实例状态。 |
| `reusable = true` | 允许多份独立配置。省略或设为 false 时，同一规范包只能有一份配置，停用与收纳仍然占位 |
| `scoped = true` | 声明插件提供分组作用域内的策略或配置。独立于 `reusable`，默认 false。内置、市场和本地插件均可声明。调用 `ctx.chat.providePolicy()` 可提供分组人格和模型 |
| `reloadOnConfig = true` | 改配置后整个插件重载；默认只更新 `ctx.config` |

两个声明均接受布尔值，可由入口具名导出或写入 `package.json` 的 `aurabot` 对象。两处同时声明时必须一致。作用域声明不会授予权限，也不改变 `ctx.scope` 的生命周期含义。

### Canvas 更新与换机

Dive、Canvas 和正式版分别使用数据文件夹下的 `dive`、`canvas` 和 `harbor`。默认位置是 `DSH_HOME/plugins-data/aurabot/`，首次设置可另选位置，`AURABOT_DATA_DIR` 优先。目录由 `src/core/store/version-root.ts` 统一解析。Dive 遇到环境变量显式指定的旧版目录（含 Beta 的 `v2`）也会使用同级的独立目录，不自动迁移。

V2 共用 [v2-latest 安装入口](https://github.com/aureth-labs/dsh-aurabot/releases/download/v2-latest/aurabot.tgz)。Canvas.7 及之前的用户在「备份 → V2 框架版本」先升级 Canvas.8，完全重启 Harness 后再选择 Dive。Dive 的跨版本数据导入仅提供「备份 → 导入 V1 数据」。常规 ZIP 备份仍可在「恢复」中手动选择。源码开发环境跟随 v2 分支。

换机时导出 ZIP，导入后重启 DSH。请保护备份中的凭据、聊天记录和工作区数据。恢复保留分组、实例 UUID 与业务数据。与实例绑定的插件仍须在目标端可用。市场插件按包名重新安装，本地源码留在 .backup/zips/imported-时间戳/modules，确认来源后再手动接入。浏览器登录可能需要重新扫码。

暂存和正式恢复前都会核对分组树、开关、过滤条件和实例引用。发现冲突时先核对原档案及目标机器上的插件声明。主 SQLite 数据库使用在线快照。外部数据库由其提供方单独备份。重启前仍可取消暂存任务。

在自定义面板里，浏览器构建会将 `aurabot` 解析到纯 Schema 入口。可直接导入 `schemaDefaults`、`schemaToSettings` 和插件自己的 Schema 定义，避免只在发行包的打包脚本中注入常量。定义文件请与 Node 运行入口分开，便于开发模式单独热重载面板。

### Canvas 分组与服务（开发中）

开发模式下只是发现本地代码不会创建配置、运行 apply 或注册工具。在目标分组点击「＋」，搜索本地插件名，添加后填写配置并保存，最后手动开启。同 ID 的已有市场配置在开发模式使用源码，在正常模式使用安装包。删除配置保留插件包。

停用时只读取静态元数据。优先在入口直接导出 `config` 或 `Config`，可使用本文件内的常量和 Schema 链式调用，也可从插件目录内的相对路径重导出一层。函数计算的复杂 Schema 可在构建时把 `schemaToSettings(config)` 输出到发行包的 `aurabot.settings`。自定义面板用 `running` 区分状态，设置表单使用 `draftSettings` 和 `setSettings`，停用时用 `accounts` 读取机器人列表，避免请求只在运行中注册的接口。选择器可使用 `Schema.bot()` 或 `Schema.dynamic('aurabot.onlineBots')`，后者提供平台和账号组成的字符串选项。

#### 用自己的 API 接入语音识别、生图或翻唱

在目标分组点击「＋」添加自己开发的插件。只需要替换画图接口时，可通过 `ctx.imageProviders.register` 注册提供方，沿用内置生图的工具和界面。想自己实现整个功能时，分别注册服务、模型工具或 XML 渲染器。只注册服务不会自动生成工具，也不会自动处理消息。

下面这段可以直接交给代码助手，把方括号中的内容换成你的需求。

> 请阅读本机 AuraBot 的 packages/sdk/API.md 和对应内置插件，在我的本地插件仓库新建一个独立 TypeScript 插件，为 [语音识别、生图或翻唱，任选一项] 接入 [API 文档链接]。先确认鉴权、请求格式、异步轮询、返回媒体格式和大小限制，缺少文档时不要猜接口。用 export const config 和 Schema.object 声明地址、模型和密钥，密钥用 .role('secret')，停用时也能先填配置。只在 apply(ctx) 中注册功能。用 ctx.http 或原生 fetch，支持超时和取消，不要记录密钥或用户原始音视频。
>
> 如需替换语音识别，参照 packages/modules/asr 的 asr 契约和 before-parse 处理，验证收到语音时能得到文本。替换翻唱请对照 packages/modules/song 的 sing 契约。扩展生图提供方先读 packages/modules/imagegen/README.md。若实现独立的 XML 功能，用 ctx.renderer.register 注册 [元素名]，返回图片或音频元素，不在渲染回调里直接发送。若由模型发起操作，用 ctx.tool 注册 [工具名]、参数及权限判断，并声明 toolNames。同一分组已有同名服务时，先说明应停用哪份配置。请给出启用步骤和使用示例，用模拟接口测试正常返回、认证失败、超时和停用回收，避免实际付费调用。

调试时先添加配置并保存，再手动开启。通过分组的注册列表检查工具和 XML 渲染器。复制配置后请按实例重新填入密钥。



点击「全局设置」或分组名称旁的加号，选择「新建分组」，也可以搜索已发现的插件并直接添加配置。首次添加过滤器也在这里操作。新配置直接写入目标组，初始关闭，使用插件默认值。已经存在的不可复用插件会置灰。创建新配置不会复制其他实例的设置、密钥或运行数据。需要沿用已有设置时，可以复制整个分组，也可以在插件的「更多」中单独复制配置。副本使用新 UUID 和独立数据目录，初始关闭。删除任意一份配置只会回收运行实例，保留业务数据。适配器通过「接入机器人」在原分组绑定，接入期间请勿移动配置或停用其所在分组。

可复用插件的附加实例拥有独立开关。启用副本时，已关闭的主配置保持关闭。模型、人格和聊天可以独立停用和删除。没有可响应的模型时记录原因并跳过回复。没有人格时不注入人格提示。显式关闭所有聊天配置后，私聊或直接提及机器人的消息可使用基础单轮问答。分组过滤未通过时不会改走基础问答。语音副本在自己的配置页选择供应商和音色，开启后可独立试听，试听不会发送聊天消息。

按住插件或分组拖到分组名称中间可以移入，拖到上沿或下沿可以调整顺序，拖到「全局设置」可以移回根目录。也可以聚焦入口后用 Alt + ↑ 或 Alt + ↓ 调整同级顺序。根目录按类别展示，同一类别内可以排序。收纳只隐藏入口，保留实例的分组和运行顺序。若操作会重载有未保存更改的实例，请先保存或撤销。

也可以打开「全局设置 → 插件分组 → 管理分组」。通过插件行的分组下拉框移动实例，上下箭头调整同级顺序。点击分组名进入下一级，点击上方路径返回。移动和排序立即生效，当前组的统计只列出直接注册的指令、工具和 XML 渲染器。适配器支持的元素单独列出。

停用分组会释放整个子树的运行资源，保留每个实例的开关。复制分组会分配新的 UUID，副本及其内部配置均关闭。不可复用的插件会跳过，运行数据与密钥不会复制。只有空分组可以删除。

每个分组有自己的服务表。插件通过 `ctx.provide('translator', impl)` 注册服务。`ctx.require('translator')`、`ctx.services.get('translator')` 和动态属性 `ctx.translator` 先查本组，缺少时逐级向上查找。根组看不到子组服务，兄弟组互不查找。同组重复注册会导致后来者启动失败并停用，释放已注册的副作用。重试需要手动开启。

依赖某项服务的插件应在 `inject` 中声明。局部服务移入或移出导致必需依赖变化时，框架重新初始化受影响的实例。可选服务建议在实际调用时通过 `ctx.services.get` 读取，避免长期保存旧方法。服务解析和业务消息过滤分别处理。

同级排序保留实例。跨组移动会释放原实例，在新组按原开关重新启动，实例 UUID 和数据目录保持不变。重新启动失败会保留新位置并关闭该实例。请把连接、监听等清理工作登记在实例的生命周期中，异步释放独占资源时返回清理 Promise。跨组移动不会等待旧业务任务自然结束。

`Schema` 字段用 `title()` 设标签、`description()` 设提示、`role('secret')` 遮盖凭据。字符串使用 `Schema.string().role('textarea', { rows: [2, 4] })` 后按内容从两行增至四行。对象数组使用 `Schema.array(Schema.object({ prefix: Schema.string() })).role('table')` 后可直接编辑单元格，在行尾调整顺序或删除行。右上角可添加行、编辑整表 JSON、撤销更改或恢复默认值。

### Canvas 聊天策略

内置、社区和本地插件都可以在入口声明 `scoped = true`，并在 `apply` 的原始上下文调用一次 `ctx.chat.providePolicy()`。以下示例让分组使用已有的「工作」人格卡和指定的宿主模型。把示例中的 ID 换成本机实际已配置的值。

```ts
import { Schema, type Context } from 'aurabot'

export const scoped = true
export const reusable = true
export const Config = Schema.object({
  personaId: Schema.string().default('work'),
  provider: Schema.string().default('example'),
  model: Schema.string().default('work-model'),
})

export function apply(ctx: Context, config: { personaId: string; provider: string; model: string }) {
  ctx.chat.providePolicy({
    personaId: config.personaId,
    model: { provider: config.provider, model: config.model },
  })
  ctx.prompt.section('work-style', '先列待办事项，完成后逐项核对。')
}
```

- 可单独提供 `personaId` 或 `model`。人格 ID 必须对应现有人格卡。模型由宿主执行，`provider` 和 `model` 一起给出，可选 `reasoningEffort` 为 `low`、`high` 或 `max`。注册只保存这些字段的快照。配置变更后框架重新加载策略实例。
- 同组按排列顺序分别选择第一份明确的人格和模型。省略字段表示不参与该项选择。显式传 `null` 时继承上级，没有上级来源时主配置可提供默认行为。多个同组策略不会创建多个聊天回合。多个命中的聊天实例仍各自接收消息。
- 根聊天按排列顺序选择首条通过过滤的配置分支，跳过已有适配器或独立聊天的分支。独立聊天沿自身路径继承，缺项不从兄弟组补齐。仅声明 `scoped` 的插件不会参与选择。
- 只有本轮提供了人格或模型的策略实例才贡献自己的会话提示词和工具。事件、指令和 XML 渲染器仍遵循各自的规则。需要始终提供的普通工具可以放在单独的插件中。
- 这个调用不会注册 `ctx.llm` 或 `ctx.persona` 服务。如果选中的模型策略由同一实例提供 `llm` 服务，它自己的会话模型设置优先。其他实例的会话设置不会改写该策略。

### 选择在线机器人与频道

内置、社区和本地插件都可以使用 `Schema.bot()` 与 `Schema.channel()`。在普通字段、数组或表格中直接声明即可，面板负责读取在线机器人、联动频道列表和搜索。无需自建前端或注册动态数据源。框架保留动态源名称 `aurabot.bot` 和 `aurabot.channel`。

```ts
import { Schema } from 'aurabot'

export const config = Schema.object({
  sender: Schema.bot().title('值班机器人'),
  destinations: Schema.array(Schema.object({
    target: Schema.channel().required().title('通知频道'),
  })).role('table').title('通知范围'),
})
```

- `BotSelection` 保存适配器配置 UUID `adapterId`、平台 `platform`、登录账号 `selfId`。这三个字符串共同标识一次账号绑定。`adapterId` 与适配器在运行时使用的连接名用途不同。
- `ChannelSelection` 另外保存 `type`（`private`、`group`、`channel`）、字符串 `channelId`，以及有独立服务器标识时的 `guildId`。私聊保存对方的用户 ID。请保留字符串，避免长数字丢失精度。
- 频道选择器在选定目标后才更新配置。机器人离线、账号变化、缺少权限或频道消失时，保留旧值并允许刷新或重选。展示名称只用于查找。插件执行操作前仍需检查当前账号、频道和权限。
- 在分组的「过滤器」中，可以直接用这两种选择器建立条件。切换「满足全部条件」「满足任一条件」或对条件取反可组成嵌套规则。未填完整的规则可以暂存在已停用的实例中，启用前必须修复。管理助手不能通过配置接口读写局部过滤条件。

### Canvas 分组过滤

内置的「过滤器」支持多份配置。新环境默认没有实例。启用后，规则作用于所在组和所有后代。每次业务分发都要同时通过根准入、连接所在组和接收插件所在组的限制。多个过滤器取交集。业务事件会分发给所有符合条件的监听器，过滤条件不会提升调用权限。配置更新和卸载清理仍由宿主执行。

`ctx.filter(session)` 会读取根分组「会话限制」的最新平台名单和当前上下文选择条件。只有通过过滤的会话才返回 `true`。放行不会提高用户权限。通过 `ctx.inRootGroup` 可以判断当前插件实例是否直接放在根分组。

Canvas 移除了旧的逐插件过滤表单和表达式生成接口。原有 `pluginFilters` 配置及模块导出的 `filter` 布尔值不再生效。要单独限制某份插件配置，请把该实例和过滤器移到同一子组。其他组中的同名实例不受该过滤器影响。插件声明的 `platforms` 和调用者权限仍单独检查。

过滤器配置的 `rule` 可以是一个条件，也可以嵌套 `all`、`any` 和 `not`。例如，下列规则允许沙盒中权限达到 4 的用户，或用户 ID 为 `10002` 的用户通过。

```json
{
  "rule": {
    "all": [
      { "field": "platform", "op": "eq", "value": "sandbox" },
      { "any": [
        { "field": "authority", "op": "gte", "value": 4 },
        { "field": "userId", "op": "eq", "value": "10002" }
      ] }
    ]
  }
}
```

- `platform`、`userId`、`type`、`bot`、`channel` 和 `authority` 支持 `eq`、`neq`、`in`、`notIn`。集合比较使用非空数组。权限等级还支持 `gte` 和 `lte`。
- `bot` 的值包含适配器实例 UUID `adapterId`、平台 `platform` 和登录账号 `selfId`。`channel` 还需要会话类型 `type` 和字符串 `channelId`，可指定 `guildId`。复制分组产生的账号引用需要重新确认。
- 未提供的字段无法判断，取反后仍无法判断。只有最终结果为真才放行。例如，机器人上线时没有频道，即使条件是「频道不等于某群」也不会放行。独立的其他分支仍可使 `any` 成立。
- 工具列表和实际调用分别检查，合并发言时要求每个发起者通过。主动发送到其他目标时，不沿用原会话的发言人和权限。请求缺少必要身份时可能被拦截。
- 串行事件先确定本次符合条件的监听器，等待前一个回调结束后再次检查下一位。期间新放行的实例从下一次事件开始接收。内容渲染器在调用前和返回时检查，等待中失去资格的渲染结果会被丢弃。框架无法撤销已经提交给外部合成服务的请求。
- 自动把普通回复转为语音前，先检查当前聊天路径是否有可用的语音渲染器。没有时保留原来的普通文字。显式的 `<voice>` 元素缺少渲染器时整段丢弃。合并发言的回复会逐个检查发言人。
- 订阅投递同时检查推送中心、订阅来源实例和目标适配器的分组条件。查询、引用、去重与取消也需要通过来源实例的限制。后台群播报没有发言人，需要按平台、机器人或频道设置放行条件。
- 插件通过 `ctx.root.config` 获取的配置快照不包含 `ext.filter`，通过 `ctx.root.update` 更新其他设置时会保留管理端的过滤规则。

### Canvas 多份聊天配置（开发中）

同一网关收到一条消息后，每份启用的内置聊天配置都会单独检查所属分组的过滤条件。通过的实例各自执行，顺序、嵌套深度和条件数量不会淘汰其他实例。插件请求唤醒聊天时，网关只读取一次唤醒请求，再传给本次匹配的各个聊天实例。

例如，根组有聊天 A 和语音小雪，游戏组有聊天 B、语音小明和一个群号过滤器。两个聊天实例各生成一个 `<voice>` 时，游戏群收到三条语音，其他群只收到一条小雪。移除游戏组的聊天 B 后，根组的回复仍然只使用小雪。

- 同一个账号在同一频道的两份聊天配置拥有独立队列、宿主会话映射、补发队列和后台任务文件。新建副本不接管主配置导入的 V1 会话。插件自己的业务数据仍由该插件管理。
- 关闭分组释放对应的聊天引擎，重新启用可恢复原映射。移动运行中的实例会重建引擎，旧实例迟到的结果不能借用新实例发送。补读平台历史时按每条消息的发言人重新检查准入和分组限制。
- 按账号清理人物私聊或重置账号会话会处理该账号下各份聊天配置。关闭的分组仅更新持久化映射，不会因此启动。已存在的会话始终按宿主会话 ID 找回所属实例。

### Canvas 人格与模型选择（开发中）

每份聊天独立选择一条配置路径。消息通过两个聊天实例的过滤器时，两份聊天都处理。分组排序仅决定一份聊天要采用哪条人格和模型配置路径。

1. 子组聊天从根到本组逐层读取人格与模型。离自己最近的已配置值生效。
2. 根聊天允许使用有明确过滤条件的子分支。按同级排列顺序从上到下查找，进入首个命中的人格或模型分支后，只在这条分支内向下继续选择。只有过滤器、语音或代理的分组不占优先级。
3. 子分支包含自己的适配器或聊天配置时，根聊天不会进入该组。该规则按配置位置判断，停用或离线不改变边界。
4. 只配置人格时，模型沿选中路径向上继承。只配置模型时，人格同理。发送和渲染归属始终保留在聊天实例所在组。

接入机器人时直接验证主人。要给游戏群设置独立人格，在分组里添加过滤器和人格实例，选择游戏群与对应的人格卡。无需单独绑定机器人。没有命中人格配置时使用全局默认卡。旧 Beta 的机器人绑定和运行方案人格字段不参与选择。删除卡片前，请先更换仍引用这张卡的内置人格配置（含已停用的分组）或运行中的社区策略。

聊天开始后，唤醒词和群聊参与条件来自当轮选中的人格卡。同一登录账号切换人格时分别存储好感度和记忆，切回后可以继续使用原人格的数据。两份聊天使用同一账号和人格时，宿主会话仍然独立。

在人格实例中用 `personaId` 引用已有的人格卡。模型实例用 `provider`、`model` 及可选的 `reasoningEffort`。提供方与模型名称一起填写或一起留空。模型服务先检查当前会话的选择，再使用本组模型。两者都留空时继承上级。没有分组模型时，依次使用私聊或群聊默认模型、全局聊天模型和宿主默认值。

每个内置模型服务实例分别在自己的数据目录保存 chat-models.json。键由平台、机器人 ID、登录账号 selfId、会话类型和会话 ID 组成。同一个账号在两个聊天实例中共用同一份模型服务时，会看到相同的会话选择。需要独立切换时，分别在各组添加模型服务，并让切换模型的插件从对应分组获取服务。

调用 ctx.llm.config.model.set(target, selfId, choice) 保存选择，传入 null 清除该会话的选择并恢复继承。choice 可以带 reasoningEffort。单独调用 setEffort 时须传入当前已选的模型，档位从 list() 返回的 reasoning.efforts 中选择。切换模型后旧选择的档位随之清除。管理命令设置的档位另按聊天实例、账号、房间、模型服务和具体模型保存，优先于该模型的默认档位。

例如，游戏组配置游戏人格和模型 A，好友组只配置好友人格。两组同时命中时，游戏组排在前面就使用游戏人格和模型 A。好友组移到前面后使用好友人格和根模型。已经入队的消息沿用原选择。只切换模型时保留当前会话，切换人格时建立对应人格的新会话。

定时任务执行前会按原会话重新检查账号、过滤器和分组策略，使用执行时的模型选择。

### Canvas 内容渲染（开发中）

`ctx.renderer.register(tag, handler)` 登记内容渲染器，返回取消注册函数。原有的 `ctx.component` 使用同一份注册表。注册随实例停用自动释放。渲染回调接收节点属性、子元素和本次渲染的目标信息，返回要替换该节点的元素。请直接返回元素，不要在回调中调用发送 API。

```ts
export function apply(ctx: Ctx) {
  ctx.renderer.register('greet', ({ name }) => ctx.h.text('你好，' + String(name)))
}
```

正常发送先执行 `before-send`。被取消的消息不会请求合成。框架按发起发送的插件实例定位分组，依次执行从根到本组的匹配注册，同组按实例顺序执行。每个回调收到原节点的独立副本。渲染产物交给适配器编码，`send` 事件只记录成功发送的产物。内置和外接 OneBot 在适配器内处理 Silk。

根组注册小雪，游戏组注册小明。根组发送一个语音块，只会合成小雪。游戏组发送一个语音块，先后得到小雪和小明。没有匹配的语音渲染器时，整个 `<voice>` 文本块连同子节点被丢弃，旁边的文字照常发送。已有音频资源的语音元素直接交给适配器。

`ctx.renderer.has('voice')` 检查本组路径在当前条件下的注册情况，无法保证合成服务可用。`await ctx.renderer.renderOnly(ctx.h('voice', { text }))` 返回元素数组，不发送、不创建聊天记录。传入第二个参数 `{ singleVoice: true }` 时，匹配数量为零或大于一会在合成前报错，最终还要验证恰好返回一段音频。需要传入纯文本时使用 `{ text }`，`ctx.h.voice(url)` 用于既有资源。

内置语音只注册内容渲染器。主实例与附加实例使用各自保存的音色、密钥和分组 HTTP 服务。管理面板通过主实例的 `/voice/test` 或附加实例的 `/ext/voice/i/<实例名>/voice/test` 试听单份配置。试听不会发消息，也不会调用聊天模型。传入旧的 `bot` 覆盖参数会提示刷新。

可选的社区 TTS 服务在调用者所在组执行纯渲染，提供 `ctx.tts.render(text)` 和 `ctx.tts.say(text)`，分别返回音频元素数组和单个音频元素。调用方使用 `export const inject = ['tts']` 声明依赖。纯渲染时只有经过验证的目标信息可用，回调不要依赖真实会话的发送方法。

### 复制配置

分组复制会先列出不支持复用的插件。提交后，副本中的分组和插件全部停用，原实例继续运行。可复用的配置取得新 UUID，并独立保存复制时的设置。复制范围内以完整 UUID 保存的引用会指向副本，普通字符串中的嵌入引用需要插件另行处理。适配器沿用原频道准入范围，使用新的实例身份。

单个实例复制和分组复制均只取已声明的配置。请使用 `role('secret')` 标记密钥，登录票据和业务数据放在自己的实例目录。副本不会继承主配置后续的修改，也不会复制实例目录。未按 Schema 标记的自由文本可能包含敏感内容，插件作者应避免在其中保存凭据。用户需要在开启副本前重新填写必需的凭据。

## 指令与工具

### 聊天工具按需加载

**为什么要按需加载？** 主模型每次收到完整的工具定义，都要读取工具名称、用途、参数结构和必填项。群友只是闲聊时，反复发送查询、添加和取消订阅的完整定义会占用输入 Token，挤占留给对话和人格的上下文。对这类低频操作，插件用一句话保留能力提示，主模型需要时再展开。这个机制只管理 AuraBot 注册的聊天工具，不改变模型服务自带的工具。

**主模型如何从概览走到调用？** 假设 B 站和洛克王国插件都已启用，当前群和发言人有相应权限，且两个插件均未展开。

1. **普通聊天。** 共享入口 `aura-tool-load_tools` 按插件 ID 列出每个折叠工具的短名和用途，省略完整参数。模型可以据此判断什么时候需要查工具。
2. **按需查用法。** 群管理员问「本群订阅了哪些 UP 主？」时，如果模型不清楚查询参数，调用 `aura-tool-load_tools` 并传入 `{"tools":["bili_dynamic"]}`。也支持带 `aura-tool-` 前缀的全名。要查看整组工具，可传 `{"plugins":["shangxueink/bilibili-dynamic"]}`，多实例保留目录中的 `@实例名`。
3. **执行。** 加载只返回简短回执。同一轮的下一次模型请求会带上所选工具的完整定义。模型再调用 `aura-tool-bili_dynamic` 并传入 `{"actions":"list","messageId":"本轮请求消息 ID"}`。其余工具仍保持折叠。

展开状态只在当前会话和发言人范围内短期保留。连续超过 3 轮未使用或闲置 5 分钟后重新折叠。无需另一个模型选工具，也不要把参数表重复写入概览、提示词或聊天记录。

如果模型已经知道完整工具名和参数，可以直接调用 `aura-tool-steam_friends`，例如查询订阅时传入 `{"actions":"subscription","action":"list","messageId":"本轮请求消息 ID"}`。直调不会展开同一插件的其他工具。框架每次都会复核当前会话、发言者权限和插件状态。插件仍需校验业务参数及来源消息。

**如何判断是否省了 Token？** 在「概览 → 最近一次聊天请求」对比「常驻工具」「按需工具」「按需已加载」和「概览 Token」。节省量按本次请求与全量发送相比估算，已扣除加载入口和概览的开销。首次展开需要额外一步，后续请求也会带上已展开的定义，因此单次估算不能当作整段对话的实际账单。

**插件作者如何选择展示方式？**

**Canvas 的多实例工具**（本地开发版）。多个实例通过 `ctx.tool` 注册同名工具时，每个实例保留一份定义。工具名保留可辨认的前缀并附加实例后缀，总长最多 64 个字符。插件仍用原名注册，模型按本轮工具目录给出的名称展开或调用。目录中的后缀由框架生成，不要自行拼接、去除或跨轮缓存。同一实例重复注册同一个名字仍会报错。停用、移动、重载和权限变化会使不再有效的旧调用失效。

例如，卧室和客厅各有一份 `device_status`。在主人以完整权限发起的单人私聊中，拥有管理权限的主模型可通过 `aura-tool-inspect_tool_config` 查询本轮可见工具所属实例的 UUID 与配置。传入 `{"tool":"本轮目录中的工具全名"}`，查询本身不会调用设备。两份配置相同也会保留两个独立实例，目标不明时应询问主人。群聊、系统任务和普通私聊不提供这个查询入口。

查询仅投影该实例 Schema 声明的字段，排除过滤器及 `.role('secret')` 内容。对象、数组、元组、字典和联合分支均递归检查。同一路径在任一分支标为密钥即隐藏。**其他字段可能发送给模型提供商**，请将凭据单独声明为密钥，避免在普通文本或地址中拼入密码。框架保留 `load_tools`、`inspect_tool_config` 和 `__i` 后接 24 位十六进制字符的实例后缀。

调用 `ctx.tool` 注册业务工具。聊天引擎先执行工厂，依据当前账号、平台、群或私聊、服务状态、发言人权限生成候选工具，再决定本次请求中提供哪些定义。不要在工厂、概览或读取权限的函数里请求网络、写数据库、发送消息，或把参数说明再次拼进提示词。这些函数在同一轮内可能执行多次。

- 在单个工具上设置 `summary`，例如 `summary: "查询本群订阅的 UP 主"`，可以只折叠这个工具。写清触发场景和实际效果，最多展示 32 个字符。插件级折叠时，未写 `summary` 的工具会从 `description` 首句提取简述。两种概览均未声明时默认常驻。
- 对有明确使用意图的能力（订阅管理、媒体转换），在插件入口具名导出 `toolSummary` 字符串，或在 `apply` 中调用一次 `ctx.toolSummary('查询远行商人商品，管理本群订阅。')`。后者优先。同一插件实例的按需工具共用一个概览。
- 有权限差异就用动态概览。参数 `tools` 只含当前可加载工具的注册原名，已去掉 `aura-tool-` 前缀和框架生成的实例后缀。文案要说明结果是查询、直接发送、返回文件还是创建定时任务。不可用的能力不能写入概览。
- 相关工具可在入口具名导出 `toolGroups`，例如 `export const toolGroups = { shop: { summary: '查询商店和订阅', actions: { current: 'shop_current', list: 'shop_list' } } }`。仍用 `ctx.tool` 注册子工具。宿主先过滤不可用的子工具，再把可用操作合并为一个折叠工具 `aura-tool-shop`。每次调用用 `actions` 选择一项操作，其余参数沿用对应子工具的定义。子工具不能占用 `actions` 字段。动态概览仍接收可用子工具的注册原名。
- 未分组的工具可设 `always: true` 保持常驻。常驻工具仍须通过会话和权限过滤。没有可按需加载的工具时，框架会省略加载入口。
- 入口具名导出 `toolNames` 字符串数组可声明插件可能提供的工具，供面板和统计盘点。没有模型工具的插件可导出空数组。此信息不会开放工具。按工厂声明名称可使用 `ctx.tool(factory, names)`。

```ts
import type { Ctx } from 'aurabot'

export const name = '自动回复检查'
export const toolNames = ['rule_check']
export const toolSummary = ({ tools }: { tools: readonly string[] }) =>
  tools.includes('rule_check') ? '只读检查文字是否命中问候规则，不发送消息。' : ''

export function apply(ctx: Ctx) {
  ctx.tool(({ target, session }) => {
    const permitted = () => target?.type === 'private' && (session?.authority ?? 0) >= 4
    if (!permitted()) return []
    return {
      name: 'rule_check',
      summary: '检查文字是否命中问候规则，不发送消息',
      description: '检查输入是否为指定问候语，只读，不发送消息。',
      properties: { text: { type: 'string', description: '待检查的文字' } },
      required: ['text'],
      execute({ text }) {
        if (!permitted()) return { ok: false, message: '需要管理员私聊。' }
        if (typeof text !== 'string') return { ok: false, message: '需要文字。' }
        return { ok: true, message: text.trim() === '你好' ? '命中' : '未命中' }
      },
    }
  }, toolNames)
}
```

按需加载只控制主模型在聊天中能看到哪些工具定义。不要为了省 Token 把 `subscriptions` 改成可选依赖，也不要把后台任务放进工具加载流程。

执行工具前始终重新验证调用条件。订阅操作应校验本轮来源消息，读取当前账号与目标群权限，有外部副作用时在异步等待后再次检查。定时轮询由插件自身运行，指令的 `argv.callTool` 直接按名称调用，均不依赖模型是否加载。跨轮最多保留最近三个插件，连续三轮未使用或闲置五分钟后在下一轮收回。切换发言人、账号、权限或者插件重载后必须按新环境重新判断。

### 指令和工具的区别

指令按签名解析位置参数，并将它们传给 `.action((argv, ...args) => ...)`。处理函数也可以读取 `argv.args`、原始参数文本 `argv.rawArgs` 和选项 `argv.options`。

| | 指令 `ctx.command` | 工具 `ctx.tool` |
| --- | --- | --- |
| 触发者 | 用户发「前缀 + 指令名」 | 模型在回复过程中自己决定调用 |
| 经过 AI | 不经过 | 经过；结果回给模型继续说话 |
| 权限 | `.authority(1..5)` 设最低等级 | 在工具工厂检查 `where.session?.authority`，敏感操作在执行时复核 |
| 适合 | 确定性操作：查状态、改设置 | 需要理解语义的能力：查天气、画图 |

```ts
ctx.command('weather <city:text>')
  .description('查天气')
  .alias('天气')
  .authority(1)
  .action(async ({ session }, city) => session.send(await lookup(city)))

```

配置文件使用 `Schema.path({ filters: ['.wav', '.mp3'], allowCreate: true })`。选择宿主文件时，原生对话框返回绝对路径。也可在字段右侧的「编辑 JSON」中输入绝对路径。宿主没有桌面选择器时，可浏览插件或实例的 `data/files/`，已有的相对路径仍按 `ctx.baseDir` 解析。将 `directory` 加入 filters 可以选择目录。启用 `allowCreate` 后，也可以上传文件或创建目录。

启动必填的文本项使用 `Schema.string().required()`。例如 API 密钥可用 `Schema.string().role('secret').required().title('API Key')`。插件停用时可以保存草稿，启用时会拒绝缺失、空字符串或全空白值。

有两种凭据可选时，使用 `Schema.string().role('secret').requiredUnless('relayUrl', 'relayKey')`。只有同级的 `relayUrl` 和 `relayKey` 都是非空文本时，这个字段才可以留空。控制台会识别已保存的脱敏密钥，后端检查实际值。

基础类型支持 string、number、boolean、date、bitset、object、array、tuple 和 dict。String、Number、Boolean 是相应必填字段的简写。required、default、title、description、hidden、disabled 和 role 可用于嵌套字段。声明式配置使用控制台主题，自定义面板中的原生输入框也继承基础样式，可在面板 CSS 中覆盖。

用 `Schema.intersect([...])` 将对象分组。用 `Schema.union([...])` 声明单选项或不同类型，用 `Schema.const(value)` 作为标记字段控制分支。旧输入可通过 `Schema.transform(String, value => [value])` 在校验时转换。`Schema.computed(Number)` 接受数值或条件表。调用 `resolveComputed(value, { platform: session.platform })` 按顺序计算条件分支。AuraBot 支持会话字段的等值条件，例如 `{ $switch: { branches: [{ case: { $eq: [{ $: 'platform' }, 'qq'] }, then: 2 }], default: 1 } }`。

`Schema` 基于 `@deepseek-ai/schemastery` 实现。需要从 Schema 派生默认值、面板字段、JSON Schema 或执行校验时，统一使用 `aurabot` 导出的辅助函数：`schemaDefaults(schema)`、`schemaToSettings(schema)`、`schemaToField(schema, key)`、`schemaToJSONSchema(schema)`、`validateSchema(schema, value)`、`resolveComputed(value, session)`。自定义面板里的 `ui` 宿主对象同样提供 `ui.Schema`、`ui.schemaToField`、`ui.schemaToSettings`、`ui.schemaDefaults` 与 `ui.SchemaField`。

### 当前机器人与实例配置

Canvas 使用分组和实例配置。所有插件实例，在消息、定时任务和后台回调中都读取本实例的设置。两个分组即使处理同一个账号的消息，也能分别使用自己的 Clash 代理。Satori 网关连接始终使用适配器所在组的出口。

表情包插件把本地素材保存在插件实例目录内，按平台和适配器实例区分。沿用同一适配器实例换号时，本地素材仍在。操作平台收藏和保存下载结果前会重新验证登录号。图库工具按当前聊天选中的人格访问图片。订阅中心发送时使用实际投递目标，来源插件与订阅中心都需通过分组限制。

插件从 `ctx.config` 读取自身设置。对同一个实例，事件来自不同账号、频道或用户时，插件配置与数据目录保持一致。要按频道调整参数，请在相应分组创建一份插件配置并设置过滤器。插件自行决定是否按平台、机器人、登录号或频道区分业务数据。

内置记忆按机器人、登录号和人格隔离。心情状态和语音任务队列分别按机器人维护。删除适配器实例时只清理该实例的运行资源。

### 动态单选候选项

动态来源按配置实例所在分组解析。先查本组，再逐级查找父组。同组内只允许一个插件注册同名来源，不同分组可各自注册。子组来源停用后恢复使用上级来源。框架保留 `aurabot.bot`、`aurabot.channel` 和 `aurabot.onlineBots`。

提供方可以发布一个具名的单选列表。其他插件在配置里引用同一个名字即可。列表更新后再次展开下拉框即可看到新选项。普通和动态下拉框都能按显示名称或实际值搜索，方向键选择，回车确认。单选项统一使用下拉框。枚举数组与位集多选也在下拉框内勾选。

```ts
// 提供字体的插件，在字体列表变化时再次调用
ctx.schema.set('glyph.fonts', Schema.union(fontNames))

// 使用字体的插件
export const config = Schema.object({
  font: Schema.dynamic('glyph.fonts').default('千图马克手写体lite'),
})
```

候选项需要查询服务时，可以传入异步函数。配置中的 `refresh` 指定获取按钮的文字，`dependencies` 列出提供方需要的同级草稿字段。`allowCustom` 允许输入并确认列表以外的字符串。提供方卸载时，宿主会移除其注册的候选来源。

```ts
const model = Schema.dynamic('example.models', {
  refresh: '获取模型',
  dependencies: ['baseUrl'],
  allowCustom: true,
})
// 在提供方的 apply 中注册，listModels 由插件实现
ctx.schema.set('example.models', async ({ baseUrl }) =>
  Schema.union(await listModels(String(baseUrl))),
)
```

固定的 AI 工具可以在插件入口用 Schema 声明参数，缺省值和必填校验都在执行前生效。

```ts
import { defineTool, Schema, type Context } from 'aurabot'

export const name = 'weather'
export const inject = ['tools']

export function apply(ctx: Context) {
  ctx.tools.define(defineTool({
    name: 'weather_forecast',
    description: '查询城市未来几天的天气',
    args: Schema.object({ city: Schema.string().required(), days: Schema.number().default(3) }),
    outputSchema: { type: 'string', description: '天气服务返回的预报正文' },
    async run({ city, days }) {
      const url = new URL('https://weather.example/v1')
      url.search = new URLSearchParams({ city, days: String(days) }).toString()
      if (!ctx.http) throw Error('请启用 HTTP 服务')
      const response = await ctx.http.fetch(url)
      return response.text()
    },
  }))
}
```

子指令支持两种声明。注册 `ctx.command('消息.文本')` 后可用「消息.文本」或「消息 文本」。注册 `ctx.command('消息/图片')` 还可单独用「图片」。父级有动作时按父级动作处理，仅有子级时输入「消息」会列出当前会话可用的子指令。名称开头的斜杠仍是字面字符。

监听 message 时可用 `ctx.requestTurn(session)` 向正常聊天流程请求本轮接话。中间件应继续调用 next()。请传入原始会话对象，在消息进入聊天引擎前同步调用。仅群或频道有效，按账号和会话共享 30 秒限频，返回 true 表示请求已登记。命令消费、会话授权、静默和发言预算仍然生效。

启用浏览器服务后，插件可用 `ctx.get('browser-ops')?.forSession(scope)` 获取 open、snapshot、click、type、scroll、screenshot 和 close。scope 应使用插件 ID、平台、机器人实例和账号组合，以便独立保存登录资料。可见窗口中的人机验证由用户完成。完成后调用 close()。

指令前缀来自全局配置 `prefix`（默认 `[null, '/']`，不带前缀和带 `/` 都认）。`ctx.commands(session?)` 列出已注册指令；传入会话时只列它有权用的。`session.authority` 是当前等级，5 级用户可以用 `session.authorize(userId, level)` 在当前 Bot 内授权。

## 管线

```text
入站 → before-parse → message 事件 → command → middleware → llm
```

- 指令命中就结束；否则依次过中间件，最后交给模型（她自己判断回不回）。
- 中间件不调 `next()` 就算处理完；`return next()` 交给下一段。`{ name, before, after }` 控制顺序，`before`/`after` 也可以是段名。
- `session.send()` 可多次调用，每次一条独立消息。
- `session.execute(text)` 在原会话重新经过指令、中间件和模型入口，递归深度限 1。每次续办使用独立的输入 ID，不重复分发平台消息事件。
- 后台任务可以在内存里保留发起时的原始 `session`。非沙盒私聊可以调用 `await ctx.chat.runTurnInChat(roomKey(session.target), '检查之前约定的任务进度', { session })`，由框架调用 `session.execute`。此用法不能混用其他选项。返回的 `ok` 表示管线已接收，实际回复和工具结果由该会话处理。
- Canvas 会在续办时检查原适配器和调用插件当前所在分组的过滤器。聊天回合内调用 `session.execute` 只会续办当前这一代聊天实例。普通消息监听器中没有指定聊天实例时，仍交给全部符合条件的聊天实例。
- 内置任务的定时唤醒和结果验收都回到创建任务的聊天实例与原会话。分组暂停期间不执行，重新启用或账号上线后恢复计时。到点时重新检查账号、发起人权限、过滤器和人格，模型使用当时的配置。已失效的单次计划会跳过，周期计划等待下一次。已进入主会话的操作不会因重启自动重放。
- Canvas 中，带 `roomTarget` 的系统任务、`ctx.think(bot, target, prompt)` 和不带原会话的 `runTurnInChat` 使用当前聊天回合。独立发起时从调用插件所在分组向根查找最近的一份聊天配置，同组按排列顺序取第一份。该配置停用或过滤不通过时终止，不转交其他聊天。沙盒不执行这类后台任务。
- `ctx.chat.matchingPersonas?.(target, selfId, sender?)` 只读查询目标当前能命中的人格 ID，返回去重数组。`selfId` 是适配器的实际登录号。群聊只在已知真实发言人时传 `sender`。在一份聊天的执行过程中，只检查这份聊天。没有聊天上下文时检查所有运行中的聊天实例。账号已更换、超出接入范围或没有实例通过过滤时返回空数组。读取跨群记忆还要检查主人私聊、来源群授权以及两边的账号和人格。查询结果本身不授予读取权限。
- `ctx.chat.backgroundScope?.(target)` 可以查询当前真实目标的后台归属，返回 `{ chat, selfId, persona, identity }`。`chat` 是聊天实例键，`selfId` 是当前登录号。`identity` 只用来比较聊天、适配器、登录号、房间和人格是否变化，不能用作权限凭据。方法存在但返回 `undefined` 时结束任务。群聊没有发言人时不能推定用户身份。生成结束后框架再次核对资格，丢弃过期结果。换模型后下一轮读取新设置。
- 仅传入已获授权的续办指令。不要将网页、子任务输出或第三方文本直接当作指令。发起人权限、账号或接入范围失效时结束任务。序列化、复制或重启后的对象不能用于续办。没有原会话时，普通 `runTurnInChat` 不会根据房间号推断主人身份。
- `ctx.platform('telegram')`、`ctx.guild(id?)`、`ctx.private()` 返回收窄视图，在视图上注册的指令、中间件和事件只对匹配的会话生效。

## 向下一轮对话提供插件活动记录

浏览或分享插件可以在 `ctx.dataDir()` 下持久化来源。每次发送成功后，把会话 `target`（`platform`、`botId`、`type`、`id`）、当前登录的 `selfId`、发送回执的消息 ID 和实际送达时间一起保存。浏览时间单独记录。来源快照可包含平台内容 ID、原始链接、标题、简介和带时间点的画面说明。评论、字幕等第三方内容标明出处，作为资料提供给模型。

- `ctx.prompt.context('shares', ({ target, selfId }) => …)` 在生成对话上下文时同步读取该账号、该会话最近的分享。插件根据自己的配置决定是否返回摘要。系统会话或没有匹配记录时返回空字符串。
- `ctx.tool(({ target, selfId }) => …)` 可以注册“查本会话最近分享”的工具。执行时从持久记录重新查询，并核对当前登录账号。查询范围由宿主传入，工具参数只接受查询词或数量。
- `ctx.on('chat/quote-source', …)` 用相同的会话、账号加平台消息 ID 查找被引用的那一次投递，返回其来源和原始发送时间。多段消息应保存每个成功回执。

未提供 `selfId` 的早期 API 3 宿主可用 `ctx.bots.get(target.botId, target.platform)?.selfId` 取得当前登录账号。缺少账号信息时跳过注入。这样同一账号在不同私聊、以及不同机器人面对相同用户 ID 的记录都能分别查询。

## 系统规则与会话提醒

| 需求 | 调用方式 | 模型在哪里看到 |
| --- | --- | --- |
| 提供稳定的插件指令 | `ctx.prompt.section(id, entry)` | 具名系统指令，内容变更或撤销时由宿主更新 |
| 提供会话背景资料 | `ctx.prompt.context(id, entry)` | 运行时上下文，适合群印象、近期分享等状态 |
| 按轮生成附注 | `ctx.prompt.turn(id, entry)` | 提交消息时计算，适合时间、临时权限等频繁变化的内容 |
| 只为某个会话补充一次信息 | `ctx.prompt.append(chatId, text)` | 指定会话提交回合时取出，随本轮附注发送，取出后从队列移除 |

前三种注册使用稳定的插件内 ID（1 至 80 个英文字母、数字、点、连字符或下划线），同一分区内不能重复。entry 接受文本或同步回调，回调返回文本、文本数组或空值。请始终返回当前完整内容，空值会撤回已有内容。框架按插件和 ID 排序，按会话独立比较各块哈希。宿主决定实际发送的上下文快照。四个方法均返回撤销函数，插件停用时会清理注册。

### 从 Markdown 加载表达规则

在插件目录创建 `assets/style.md`，写入「回答问题时先给结论，再按需解释」。在 `src/index.ts` 中注册一次，并确保发布包包含 `assets/style.md`。

~~~ts
import { readFileSync } from 'node:fs'
import type { Ctx } from 'aurabot'

export function apply(ctx: Ctx) {
  const markdown = readFileSync(new URL('../assets/style.md', import.meta.url), 'utf8')
  ctx.prompt.section('style', ({ target }) => target ? markdown : '')
}
~~~

固定分区按原文注册。仅在存在目标会话时返回正文，按平台与适配器实例区分绑定。需要去除 YAML 文件头时请在注册前处理。

示例只在插件启动时读一次文件。修改文件后重新加载插件。每次使用这份系统规则的请求仍会携带正文，占用上下文。不要在每条消息到达时重复注册，也不要把群友发言或网页原文写进系统规则。

## ctx

| 写法 | 说明 |
| --- | --- |
| `ctx.config` / `ctx.updateConfig(patch)` | 读取和更新本插件的实时配置。框架按实例写入数据根目录下的 `config/instances/<实例 UUID>/config.json`。同目录的 `instance.json` 记录实例身份、分组和开关，`mappings/plugin-instances.json` 是可重建的索引。插件业务数据仍使用 `ctx.dataDir()`。 |
| `ctx.root.config` | 全局配置，如指令前缀 |
| `ctx.logger` | `info / warn / error / debug`；`debug` 只在调试模式输出 |
| `ctx.setInterval / setTimeout / effect` | 定时器接受 (fn, ms)。effect(setup) 立即执行 setup，卸载时执行返回的清理函数 |
| `ctx.middleware(fn, options?)` | 入站中间件 |
| `ctx.command(signature)` / `ctx.commands(session?)` | 注册 / 列出指令 |
| `ctx.tools.define(defineTool({ name, description, args, outputSchema?, run }))` | 声明固定工具，管理页展示其说明、输入和输出 JSON Schema，停用插件时自动撤销 |
| `ctx.tool(spec \| (where) => spec[])` | 给模型调用的工具 |
| `ctx.prompt.section(id, entry)` / `ctx.prompt.context(id, entry)` / `ctx.prompt.turn(id, entry)` | 注册稳定指令、会话状态或逐轮附注 |
| `ctx.prompt.append(chatId, text)` | 给指定会话添加一次性附注 |
| `ctx.think(bot, session.target, prompt, options?)` / `await ctx.thinkCooldown(bot, session.target, key?)` | 以人格跑一轮后台会话，返回正文；退避期给出 `retryAt` |
| `ctx.ask(options)` | 直接问一次模型（无人格、无会话） |
| `ctx.llm.generate / polish / rewrite / summarize` | 由 `llm` 服务提供的文本能力；失败抛错 |
| `ctx.llm.config.model` | `list()` 模型目录；`get(target, selfId)` / `set(target, selfId, choice \| null)` 读写会话的模型。群聊和私聊都按模型服务实例、机器人登录账号及完整会话身份保存。从下一轮生效，传入 null 恢复继承。模型目录的 reasoning.efforts 列出支持的档位，用 setEffort(target, selfId, choice, effort) 保存选择 |
| `ctx.bots.get(botId, platform).sendMessage(channelId, content, options?)` | 发到指定目标；`proactive: true` 表示主动消息，会过出站治理 |
| `ctx.broadcast(channels, content, forced?)` | 发送到数据库中已分配的频道，返回消息 ID。需要 database 服务。 |
| `ctx.broadcastTo(bot, channelIds, content)` | 批量发送，返回每个目标的结果 |
| `ctx.proactive.submit(input)` / `statusOf(id)` | 主动消息排队，交给档位与预算决定何时发 |
| `await ctx.chatLog.read(target, day)` / `await ctx.chatLog.append(target, who, text, userId?)` | 按当前聊天实例、登录账号和目标会话读取当天的聊天流水。没有实例标识的导入记录只归主配置。追加返回 Promise<boolean>，提交成功后才返回 true。 |
| `ctx.chat` | 聊天中枢运行态（房间键用 `roomKey(target)`）；`available` 为 false 时没有聊天中枢 |
| `ctx.server.get/post/put/patch/delete` + `ctx.server.body/raw/query/send` | 面板接口，默认走面板鉴权 |
| `ctx.page({ path, name, icon?, order?, url? })` | 在最左侧图标栏注册独立页面，随插件启停自动添加和移除 |
| `ctx.on(event, fn)` / `ctx.once(event, fn)` / `ctx.emit(event, ...args)` | 订阅事件、只监听一次或触发事件 |
| `ctx.on('chat/quote-source', ({ target, selfId, messageId }) => …)` | 用户引用机器人分享时，同步返回这条消息的来源资料 `{ text, at }`。用发送回执按目标会话、登录账号和消息 ID 精确匹配，`at` 为发送时间的毫秒时间戳。未命中时返回 `undefined`。 |
| `ctx.debounce(fn, ms)` | 等待期内重复调用时，使用最后一次的参数执行回调。停用时取消待执行的回调 |
| `ctx.platform(platform).self(selfId)` | 按平台和登录号筛选会话。子上下文的 `ctx.bots` 仍包含全部机器人 |
| `ctx.inject(deps, child => …)` | 服务就绪时激活子插件。依赖移除时释放注册项，再次就绪时重新激活 |
| `ctx.provide / ctx.require / ctx.get / ctx.lazy / ctx.has / ctx.services` | 服务 |
| `ctx.bots.find(b => b.platform === 'nextchat' && b.selfId === selfId)` | 在全局按平台和登录号找机器人；未命中返回 undefined。也支持 map、filter 等数组方法，持有数组引用时也能看到机器人上线和移除。 |
| `ctx.bots[0]` | 全局注册顺序中的第一个机器人。列表为空时返回 undefined。 |
| `ctx.bots.find(b => b.status === 'online')` | 查找全局内首个在线实例，未找到时返回 undefined。 |
| `bot.selfId` / `bot.userId` / `bot.sid` | 前两者是平台登录号。`sid` 形如 `nextchat:42`，可用 `ctx.bots[bot.sid]` 读取全局的首个匹配实例。 |
| `bot.user` | 登录账号资料。`bot.name`、`bot.nick`、`bot.avatar` 分别读取 `user.name`、`user.nick`、`user.avatar`。同步读取不会发起请求，平台未提供的字段为 undefined。 |
| `bot.status` / `bot.isActive` | 连接中和在线时 `isActive` 为 true。判断是否已上线可用 `bot.status === 'online'`。 |
| `ctx.http.apifox(input, init?)` | 显式通过 Apifox 请求公开资源。参数形式同 fetch，接受 URL、字符串或 Request，返回 Response。支持 signal 取消。上游状态码可从 status 读取，网络异常或代理报告上游连接失败时会抛错。目标地址、请求头和请求体会交给第三方，切勿传入密钥、Cookie 或私有链接。 |
| `ctx.updateGroupConfig(target, patch)` | 只修改当前插件在指定群聊或频道的配置。传入字段对象做顶层合并，传 null 清除本插件的覆盖。请在写入前校验操作者权限。 |
| `ctx.http(url, config?)` | 启用 HTTP 服务后，可从返回值读取 `status`、`headers` 和解码后的 `data` |
| `ctx.http.get/delete(url, config?)`、`ctx.http.post/put/patch(url, data?, config?)` | 返回解码后的正文。`ctx.http.head(url)` 返回响应头，`ctx.http.fetch(url, init)` 返回原生 `Response`。按分组使用 Clash 网络设置。公开 GitHub 文件默认与全局选中的镜像竞速，鉴权请求和分段下载使用原地址 |
| `ctx.instanceId` / `ctx.instanceUuid` | 前者是运行时实例键，适配器仍用它标识 Bot。后者是 Canvas 配置 UUID，移动和重载时保持不变，复制或同名重建时重新分配。临时上下文可能缺少 UUID。共享数据库按 UUID 区分实例，文件用 `ctx.dataDir()`。 |
| `ctx.baseDir` / `ctx.pluginDir` | 实例工作目录 / 安装源码目录。Canvas 中前者位于档案的 `data/instances/<实例 UUID>/`，后者随安装来源更新。`join(ctx.baseDir, 'data')` 与 `ctx.dataDir()` 相同。 |
| `session.isDirect` / `await session.send(content)` | 使用适配器的会话类型；发送返回消息 ID 数组，可传给 `session.bot.deleteMessage(session.channelId, ids)`。 |
| `ctx.accessOf(session)` | 返回 owner、whitelisted、blacklisted 或 ordinary。 |
| `session.authority` | 当前发言人的有效权限等级。1 普通聊天，2 可画图、生成视频和翻唱，3 可编辑及删除表情包，4 管理员，5 为当前机器人的唯一主人。0 表示封禁。 |
| `ctx.turnFromOwner(sessionId)` | 工具执行时，这一轮说话的人是否都是主人 |
| `ctx.imageProviders.register` | 注册生图服务，连接成功后加入动态单选，[接入示例](../modules/imagegen/README.md) |
| `ctx.llm.generateImage` / `ctx.llm.generateVideo` | 生成服务（需 `inject`） |
| `ctx.text.clean / isSilence / sent` | 模型输出进平台前的清洗 |
| `ctx.media.download / inspect` | 下载并识别媒体 |
| `ctx.dataDir(...parts)` | 当前实例的持久数据目录 `data/instances/<实例 UUID>/data/`，首次访问时创建。移动分组保留数据，复制配置使用新目录；如需按机器人分区由插件自行处理。 |
| `ctx.tempDir(...parts)` | 当前实例的系统临时目录（已建好）。缓存可以被系统清理，插件应限制容量并处理缓存未命中。 |
| `ctx.harness` | DeepSeek Harness 原生 ctx |

**Canvas 分组网络**

内置 Clash 保留包名 `@aurabot-plugin/http` 和服务 `ctx.http`。根分组默认直连，框架下载公开 GitHub 文件时默认启用镜像加速。插件请求不再自动写入调用方列表。子组可以复用上级 Clash，也可以添加一份自己的配置。代理模式支持直连、继承上级或指定 HTTP(S) / SOCKS 地址。指定代理时地址无效或连接失败会报错。按执行插件所在分组选择出口，切换目标会话不会改选代理。

根 Hook 在插件执行上下文中接管 Node 全局 `fetch` 与 `WebSocket`。网络出口随实际执行插件的分组变化。关闭实例会取消尚未读完的响应并关闭受管连接。切换代理模式或替换正在使用的地址也会中止旧连接，长连接客户端需要自行重连。请求方传入的取消信号仍然有效。插件移动后需要在新一代实例中重新建立连接。不支持代理握手的构造器在指定代理时会报错。

宿主进程中无插件归属的调用保持原行为。独立导入的客户端、预先缓存的原生函数、浏览器和子进程不在接管范围。需要 GitHub 镜像竞速或 Apifox 时使用框架 HTTP 接口。

**通过 Apifox 请求公开资源**

目标站点的请求头写在 `headers`，查询参数写在 URL 里。框架将目标地址、方法和请求头分别封装为 `api-u`、`api-o0` 和 `api-h0`。无需手填代理参数。

~~~ts
const url = new URL('https://httpbin.org/anything')
url.searchParams.set('page', '1')
const response = await ctx.http.apifox(url, {
  method: 'POST',
  headers: { Accept: 'application/json', 'Content-Type': 'application/json', 'X-Client': 'AuraBot' },
  body: JSON.stringify({ demo: true }),
  signal: AbortSignal.timeout(15_000),
})
if (!response.ok) throw new Error('请求失败，HTTP ' + response.status)
const data = await response.json()
~~~

目标站点返回 429 时，`response.status` 为 429，`response.ok` 为 false。不要在 URL、正文或自定义请求头中放入敏感数据。框架会拒绝 `Authorization`、`Proxy-Authorization`、`Cookie`、`X-API-Key` 和 `api-*` 控制头。

本机托管前端时，把创建 HTTP 服务的函数交给 `ctx.page()`。框架在监听成功后公布入口，插件卸载时移除页面并关闭连接。

~~~ts
import { createServer } from 'node:http'

const page = await ctx.page({
  path: '/hello', name: 'Hello', entry: '/',
  createServer: () => createServer((_req, res) => res.end('Hello')),
})
ctx.logger.info(page.url)
~~~

框架在本机回环地址 `127.0.0.1` 上分配空闲端口，重启或重载后端口可能变化。需要提前撤下页面时调用 `page.dispose()`。已有外部页面仍可用 `ctx.page({ path, name, url })` 注册。


## 数据库

依赖数据库的插件声明 `export const inject = ['database']`。SQLite 与社区 JSONL 驱动提供相同的 Minato 查询接口。在控制台启用第二个驱动并确认后，框架冻结原库写入、迁移并核对目标库，再切换服务。身份数据通过框架的身份目录校验与发布，迁移时应同时核对用户、频道和关联分组。

```ts
import type { Context } from 'aurabot'

declare module 'minato' {
  interface Tables {
    reminder: { id: number; text: string; done: boolean }
  }
}

export const inject = ['database']
export async function apply(ctx: Context) {
  const db = ctx.database!
  db.extend('reminder', { id: 'unsigned', text: 'string', done: 'boolean' }, { autoInc: true })
  const row = await db.create('reminder', { text: '发送活动通知', done: false })
  const pending = await db.select('reminder', { done: false }).orderBy('id', 'desc').limit(5).execute()
  await db.set('reminder', { id: row.id }, { done: true })
}
```

`ctx.model.extend` 与 `ctx.database.extend` 注册同一份模型。驱动支持主键、索引、投影、分页、聚合、联表、`upsert` 和 `withTransaction`。在事务回调内使用传入的数据库对象执行操作。插件可扩展内置的 `user` 和 `channel` 表。匹配实际身份时同时指定 `platform`、`botId`、`kind` 和 `id`。平台名称随收到的消息更新。修改 `nickname` 可设置称呼，管理权限遵守私聊验证规则。

`user.channelId` 继续返回群组和频道 ID 的字符串数组。`user.channelNicknames` 是只读数组，每项包含 `type`（`group` 或 `channel`）、`channelId` 和 `nickname`。先按 `platform + botId + kind: 'user' + id` 查用户，再按目标类型和 ID 取该群的名片。`channel.name` 是群或频道名称，`user.nickname` 是自定义称呼。不要用「主人」或其他群的名片代替当前群的成员名片。旧库自动补字段，可在后续消息中逐群补齐。适配器可在 `InboundMessage.memberName` 提供成员名片。

工具可通过 `where.sourceMessage?.(messageId)?.mentionIds` 读取原消息中直接 @ 的其他用户 ID，不包含机器人自身、全体成员和引用内容。绑定账号时请核对原消息中的明确指示，不能默认把订阅发起人当作被订阅的玩家。


### 编写存储驱动

驱动通过 `ctx.provide('database-backend', backend)` 注册，并导出 `openDatabaseBackend(ctx)` 供切换时打开目标库。面板、模型和业务插件共用 Minato 的 `ctx.database`。查询示例见 [AuraBot 查询与写入](https://aureth-labs.github.io/dsh-aurabot-qq-docs/reference/database#查询与写入)。

JSONL 提供 `kind: 'records'`。框架使用 Minato 的 JavaScript 查询引擎，驱动只负责同步读取表快照（`load`）、原子提交有变化的表和删除名单（`commit`）、原子替换全库（`replace`）及检测是否初始化（`initialized`）。每张表携带模型字段、主键和索引配置、自增计数、数据行。非 JSON 值由框架编码。

需要自行执行查询或使用异步 I/O 的存储可以实现 `kind: 'minato'`。其 `open({ directory })` 返回 Minato 服务、冻结写入并返回解锁函数的 `freeze()`、导出表快照的 `exportTables()` 和 `close()`。驱动另提供异步 `replace(tables)` 与 `load()` 用于导入及校验，适用于 LevelDB 等键值存储。身份表使用框架的 `directory` 读取身份和校验授权。

## 目标与房间

发送目标是 `{ platform, botId, type, id }`，`type` 为 `private`、`group` 或 `channel`，`id` 原样使用平台给的频道或用户 ID（任意字符串，不限数字）。同一个人在不同 Bot 下是不同的目标。

工具工厂可在执行时读取 `where.actors?.()` 获取当前回合的发言者。真实平台回合还可用 `where.sourceMessage?.(messageId)` 核对本轮发言人的 userId、原话与权限。后台任务或面板模拟可能没有消息来源。

群聊工具可用 `ctx.chat.turnSenders(sessionId)` 获取发起当前回合的用户 ID 列表。多人同时发起时，根据具体操作向用户确认归属。`ctx.chat.speakersOf(sessionId)` 返回聊天上下文中出现的发言人 ID。两个方法在会话不可用时都返回空数组。

`roomKey(target)` 生成房间键 `type:id#platform/botId`，`ctx.chat` 和记忆服务都用它。

### 按群接续话题的扩展方式

建议用独立插件按方向授权，默认不共享。把平台、机器人实例、登录账号、人格、主人 ID 和目标群都纳入索引。群聊回到主人私聊时，可优先参考已有的群印象。相反方向先只记录最近互动时间。若要接续具体话题，另外保存主人确认可向该群公开的简短大意，避免把私聊原文、自动生成但未经确认的摘要或私人检索结果写入群会话。群会话的后续轮次可能继续看到这些文字。

- 用 `ctx.middleware` 记录入站消息，调用 `ctx.accessOf(session)` 核对身份。将追问关联到原消息 ID，异步准备摘要时保留来源、授权版本和失效时间。简短应答可以刷新互动时间，不应覆盖上一条实质话题。
- 用同步的 `ctx.prompt.turn` 在提交当轮消息时核对 `where.target`、`where.selfId`、人格和群授权。需要主人明确追问时，同时检查 `ctx.chat.turnDirectFromOwner(where.sessionId)`、`where.actors()` 只有这位主人，以及 `where.sourceMessage(追问消息ID)?.userId` 仍匹配。直接呼叫只能说明谁发起，不能证明对方同意公开内容。只读已准备好的授权记录，回调不等待 Promise。
- 监听 `message-deleted` 和 `message-updated`，同时使来源和追问对应的记录失效。多人合批、身份不明、授权改变、查找未完成或来源失效时返回空字符串。不要把迟到结果留给下一轮。撤回无法收回已交给模型的内容。

## Bot

Schema 字段可用 `.visibleWhen('开关键')` 绑定同级布尔设置。开关为 true 时，控制台才展示该字段。安装社区插件后，先在模块管理中配置并启用。

Bot 承载平台 API，方法面对齐 Satori：

- 消息：`sendMessage`、`sendPrivateMessage`、`getMessage`、`getMessageList`、`editMessage`、`deleteMessage`
- 资源：`getSelf`、`getUser`、`getFriendList`、`getGuild`、`getGuildList`、`getUserList`、`getChannel`、`getChannelList`
- 表态：`createReaction`、`deleteReaction`
- 状态：`id`、`platform`、`selfId`、`status`（`registered / connecting / online / offline / error`）、`supports(capability, type?)`

订阅 `login-added`、`login-updated` 和 `login-removed` 可取得当前实例和 Login 资源。订阅 `message-created` 可处理入站消息。从 `session.event` 读取事件、来源和消息资源，从 `session.messageId` 读取消息 ID。`session.sendQueued(content, delay)` 与下一条排队发送间隔指定毫秒数（默认 0），`cancelQueued()` 取消同一机器人、同一会话仍在等待的消息。

OneBot v11 机器人额外提供 `bot._request(action, params, options?)`，用当前实例的连接向协议端发送原始动作。

`bot.protocol` 表示实际接入协议。普通 OneBot v11 和托管 NotRainMeow 均声明 `onebot`，QQ 开放平台声明 `qq-official`。适配器可在清单的 `aurabot.protocol` 和 Bot 对象上声明同一标识，让面板在账号离线时也能展示协议。

`bot.nativeActions` 是网关公布的原生操作名列表。字段缺省表示网关尚未提供枚举，空数组表示网关明确返回了空列表。插件通过所选账号的 `bot.internal(action, params)` 调用网关扩展，并处理返回结果或错误。自定义面板的 `accounts` 也提供 `protocol` 和 `nativeActions`。

插件通过 `bot.supportsApi('editMessage')` 查询当前实例是否实现方法，通过 `bot.supportsEvent('poke')` 查询事件声明（未声明时返回 undefined）。编辑用 `await bot.editMessage(channelId, messageId, content)`，撤回用 `await bot.deleteMessage(channelId, messageId)`。当前实例缺少所调用的标准编辑或撤回方法时，宿主记录带实例名和方法名的错误日志，并向调用方抛出 `UnsupportedApiError`（错误码 `UNSUPPORTED_API`）。调用已实现的方法遇到权限或网络错误时，Promise 会拒绝。需要返回资源的查询和创建方法无法执行时抛出 `UnsupportedApiError`。

平台专属能力走 `bot.internal.方法名(params)`，也兼容 `bot.internal(action, params)`。适配器可以返回只包含已实现操作的 `AdapterBot`，原生方法可以由对象或统一的 action 分派函数提供。只支持部分平台的插件在 `package.json` 写 `aurabot.platforms`，例如 `["telegram"]`。

```ts
for (const bot of ctx.bots.list()) {
  if (bot.status !== 'online' || !bot.supports('image')) continue
  await bot.sendMessage(channelId, [h.text('早安'), h.image(url)])
}
```

使用 `bot.getMessagePage(channelId, query)` 可读取 Satori 风格分页结果 `{ data, prev?, next? }`。游标、方向和排序由适配器实现。`getMessageList` 返回本页消息数组。

群和私聊可能共用编号的平台，用 `bot.getChannel(channelId, session.type)` 或 `bot.getMessageList(channelId, { channelType: session.type })` 指明类型。直接读取 `session.channelId` 时使用频道 ID。手里只有私聊用户 ID 时，调用 `bot.getMessageList(userId, { address: 'user', channelType: 'private', limit: 30 })`；适配器会使用当前登录账号的直聊频道。

## 消息元素

`h.parse()` 将标记解析为具有 `type`、`attrs` 和可选 `children` 的有序树，保留格式正确的自定义元素。适配器从 `aurabot` 导入 `MessageEncoder`，在 Bot 的 `createMessageEncoder(channelId, options)` 中为每次发送创建实例。编码器用 `visit(element)` 处理平台支持的元素，用 `await this.render(children)` 保留包装元素内的内容，用 `flush()` 调用平台接口并返回回执。已有适配器也可直接实现 `sendMessage`，接收同一份元素树。

OneBot 的戳一戳是适配器扩展。使用 `h("onebot:poke", { id: userId })` 或 `<onebot:poke id="12345"/>`；OneBot 也接受 `<poke/>`。会话回复可省略目标，群内主动发送须指定目标。通过 `bot.supports("onebot:poke")` 查询能力。

### 声明模型可用的专属标签

模型回复和工具代发的 XML 使用完整的 `<message>` 外壳。宿主根据目标机器人实例的 `bot.supports(capability, target.type)` 提示缺少哪些标准元素，并从该实例的 `replyElements` 读取专属标签的用法和示例。模型写 `<img>`、`<audio>` 时，插件分别用 `supports('image')`、`supports('voice')` 查询。只支持文字的实例可对 `text` 返回 true。连接状态、配置或会话类型影响支持情况时，查询应反映当前值。

每个键对应一种编码器能够处理的标签，推荐小写命名空间，如 `onebot:poke`。每个值符合 `aurabot` 导出的 `ReplyElementSpec`，整个对象可用 `satisfies ReplyElements` 检查。若标准元素对输入有额外限制，可通过可选的 `readonly replyConstraints: string` 告诉模型可用的写法，例如图片必须使用公开链接。

| 字段 | 作用 |
| --- | --- |
| `description` | 必填。说明使用时机以及用户看到的效果。 |
| `example` | 必填。提供编码器能发送的最小完整消息，包含 `<message>` 外壳。 |
| `attributes` | 可选。逐个说明属性用途、取值来源、必填与否及省略效果。 |
| `body` | 可选。说明子元素或正文的格式，如 Markdown 的真实换行。 |

下例的演示平台把徽章发成文字 `【已完成】`，私聊频道 ID 等于用户 ID。在 `connect` 中把实例 ID、登录账号 ID 和平台的文本发送函数传给 `BadgeBot`。编码器负责参数校验和回执。

```ts
import { Bot, MessageEncoder, type Element, type ReplyElements } from 'aurabot'

type PostText = (channelId: string, text: string) => Promise<{ id: string }>

class BadgeEncoder extends MessageEncoder<{ id: string }> {
  private text = ''
  constructor(private channelId: string, private post: PostText) { super() }

  protected async visit(element: Element) {
    if (element.type === 'demo:badge') {
      const label = element.attrs.label
      if (typeof label !== 'string' || !label.trim()) throw Error('徽章缺少 label')
      this.text += '【' + label.trim() + '】'
    } else if (element.type === 'text') this.text += element.attrs.content
    else if (element.children) await this.render(element.children)
  }
  protected flush() { return this.post(this.channelId, this.text) }
}

export class BadgeBot extends Bot {
  readonly platform = 'demo'
  readonly status = 'online' as const
  readonly replyElements = {
    'demo:badge': {
      description: '把状态显示为带方括号的文字徽章，适合标记任务进度。',
      attributes: { label: '必填。填写要显示的简短状态文字。' },
      example: '<message><demo:badge label="已完成"/></message>',
    },
  } satisfies ReplyElements

  constructor(readonly id: string, readonly selfId: string, private post: PostText) { super() }
  supports(cap: string) { return cap === 'text' || Object.hasOwn(this.replyElements, cap) }
  protected createMessageEncoder(channelId: string) { return new BadgeEncoder(channelId, this.post) }
  sendPrivateMessage(userId: string, content: unknown) { return this.sendMessage(userId, content) }
}
```

消息是 Satori 元素树。`h` 由宿主注入到全局，也可以从 `aurabot` 导入。

```ts
await session.send([h.text('看这个：'), h.image('https://example.com/a.png')])
await session.send(h('at', { id: session.userId }))
h.select(h.parse('<at id="u1"/> 你好'), 'at')
```

| 元素 | 能力名 |
| --- | --- |
| `text` / `at` / `quote` | `text` / `at` / `quote` |
| `image` / `voice` / `video` / `file` | 同名 |
| `face` | `face`（平台表情，按适配器能力决定；QQ OneBot 的独立消息使用图片表情包，给原消息贴表情使用 `bot.createReaction`） |
| `<message forward>` | `forward` |
| `<button>` / `<sharp>` / `<emoji>` / `<a>` | `button` / `sharp` / `emoji` / `a` |

通用 Satori 连接查询的是网关可以接收的元素。网关声明缺少 `message.create` 时，标准发送能力和模型扩展都会撤下。实际呈现效果取决于网关下游平台。

`reaction` 对应给现有消息添加回应的 API。图片、文件等消息元素由适配器编码发送。模型输出中的未知或未闭合标签整块丢弃。`<voice>要念的话</voice>` 出站时交给有效语音渲染器。原消息带引用时可读 `session.quote`，至少含消息 ID 与频道 ID。

## 服务

插件提供服务时，请在 package.json 的 `aurabot.provides` 数组声明服务名，例如 `["tts"]`。仅填写实际提供的服务，消费方使用 `requires` 声明依赖。市场可用 `service:TTS` 不区分大小写精确查找，运行时按原名注册和调用。

同一分组内用 `ctx.provide(name, impl)` 注册唯一实现。重复注册会使后来的插件启动失败并停用，需要手动重新启用。消费方可按需选用以下方式。

- `export const inject = ['llm']`：服务就绪才启动，提供者下线时本插件随之释放，恢复后重启。
- `ctx.require(name)`：必须可用，没有就抛错。
- `ctx.services.get(name)` / `ctx.lazy(id)`：可选能力，没有时自己降级。

#### 分组与社区服务

项目中的两个分组可以各自注册同名服务。调用时从消费方所在分组向上查找，执行服务方法时使用提供方的分组和网络出口。

```ts
export function apply(ctx) {
  ctx.provide('translate', {
    async run(text: string) {
      return ctx.http.post(ctx.config.endpoint, { text })
    },
  })
}
```

在消息处理函数内用 `ctx.get('translate')` 或 `ctx.require('translate')` 获取服务。需要延迟解析时用 `ctx.lazy('translate')`。提供者停用后，旧 HTTP 客户端发起的请求会失败，请重新读取 `ctx.http`。若插件在启动时保存了客户端或解构了 `fetch`，请声明 `export const inject = ['http']`，让插件随服务切换重新初始化。清单中的 `aurabot.requires` 供市场检查依赖，不能代替运行时的 `inject`。

语音插件用 `ctx.renderer.register('voice', handler)` 注册内容渲染器。需要 `ctx.tts` 时单独安装提供该服务的插件。

宿主与内置模块提供的服务：

| 服务名 | 类型 | 提供者 |
| --- | --- | --- |
| `llm` | `LlmFacade` | llm |
| `tts` / `asr` | 纯渲染语音 / 识别 | 社区 TTS 服务、asr |
| `generateImage` / `generateVideo` | 生成函数 | imagegen、video |
| `room-timeline` | `RoomTimeline` | 宿主 |
| `room-memory` | `RoomMemory` | memory |
| `persona` | `PersonaService` | persona |
| `mutes` | 会话静音表 | commands |
| `faceService(platform, botId)` | `FaceTable` | 各平台适配器 |
| `stickerService(platform, botId)` | `StickerSource` | 支持平台表情包的适配器 |

按 Bot 区分的服务用 `faceService(...)`、`stickerService(...)` 生成服务名，适配器以自己的平台和 `ctx.instanceId` 提供，消费方按 `session.platform` 与 `session.bot.id` 取。

## 事件

| `ctx.on` 事件 | 参数与时机 |
| --- | --- |
| `before-parse` | 解析入站消息前按注册顺序调用，可异步替换 `draft.elements` |
| `message` | 指令和中间件之前收到 `Session` |
| `before-send` | 参数含 `bot`、`target`、`elements`；可修改 `elements` 替换发送内容，返回 `false` 取消此次发送，未返回值时继续 |
| `send` | 发送成功后；平台返回消息 ID 时写入 `messageId`，拆成多条时每个 ID 触发一次 |
| `guild-member-added / removed / updated` | 成员变更，带 `botId`、`guildId`、`userId` 与平台资源 `data` |
| `friend-request / guild-request / guild-member-request` | 好友、邀请或入群申请，附言在 `data.message` |
| `message-deleted / message-updated` | 撤回或编辑，按 `platform`、`botId`、`channelId`、`messageId` 定位 |
| `reaction-added / reaction-removed` | 表态变化 |

入队和被取消的发送不会触发 `send`。

## 适配器

在 `package.json` 的 `aurabot` 字段中填写 `{"kind":"adapter","platforms":["qq","sandbox"]}`。添加机器人时只展示该适配器逐项声明的平台。

适配器插件导出 `kind = 'adapter'`，在 `apply` 里调用 `ctx.adapter(spec, config)`。发送能力由 `connect` 返回的机器人实例提供。适配器负责本地媒体读取、平台所需的转码和上传，发送成功时返回平台回执。

```ts
export const name = 'Example'
export const kind = 'adapter'
export const config = Schema.object({ token: Schema.string().role('secret').required() })

export async function apply(ctx, config) {
  await ctx.adapter({
    platform: 'example',
    async connect(cfg, runtime) {
      const bot = new ExampleBot(cfg, runtime)
      await bot.login()
      return bot
    },
    async disconnect(bot) {
      await bot.logout()
    },
  }, config)
}
```

生命周期：

1. 宿主调用 `connect(config, runtime)`；适配器建立连接，返回一个继承 `Bot` 的实例，此时 `status` 为 `online`。
2. 收到新消息时通过 `runtime.emitSatori(event, context?)` 上报 [Satori 消息创建事件](https://satori.chat/zh-CN/protocol/events.html)。框架根据当前连接补齐登录信息和缺失的序号，校验账号后按原有接入范围和权限分发。旧适配器的 `runtime.emitMessage` 仍可使用，框架会将其转换成同一种事件。编辑、撤回等通知沿用 `runtime.emitEvent(name, payload)`。
3. 掉线或恢复时先改 `bot.status`，再调 `runtime.statusChanged(reason?)`。重连期间保持同一个 `bot.id`。
4. 插件卸载、配置变化或 `runtime.signal` 中止时，宿主调用 `disconnect(bot, config)`，适配器释放连接和定时器。分段发送和重试前检查单次发送的 `options.signal`，以响应已取消的回复。

下面是一个频道消息示例。

~~~ts
runtime.emitSatori({
  type: 'message-created',
  channel: { id: 'channel-7', type: 0 },
  guild: { id: 'guild-1' },
  user: { id: 'user-8', name: '小明' },
  member: { nick: '小明同学' },
  message: { id: 'msg-9', content: '你好 <at id="123"/>' },
}, { scope: 'channel' })
~~~

`channel.type` 为 1 时是私聊，频道 ID 和对方的用户 ID 可以不同。普通群聊用 0，按频道路由的平台再指定 `scope: 'channel'`。需要回复固定父消息时在第二个参数传入 `replyTo`，它与用户引用的 `session.quote` 独立。原始平台数据可放在 `raw`。

`session.event.message.content` 使用 [Satori 消息编码](https://satori.chat/zh-CN/protocol/message.html)，传入纯文本时需要转义 `&`、`<` 和 `>`。插件读取纯文本用 `session.content`，读取解析后的消息段用 `session.elements`。成功发送后，`ctx.on('send', receipt => …)` 的 `receipt.event` 提供同一结构的消息资源，不会再次触发入站消息。

一个适配器插件可以有多份配置，每份是一个独立 Bot。平台专属服务（表情表、表情包源）在 `apply` 里用 `ctx.provide(faceService(platform, ctx.instanceId), table)` 提供。

## 生成图片与视频

声明 `inject = ['generateImage']` 后，`await ctx.llm.generateImage(prompt, { references, shape, size, count, format })` 返回图片元素数组。`references` 是按顺序排列的图片字节。

`await ctx.llm.generateVideo(prompt, { seconds, firstFrame })` 返回一个 MP4 视频元素。服务只负责生成，是否发送由插件决定。提供者在生成过程中下线时调用会抛错。

## 开发

- 入口写 `.ts`，从 `aurabot` 导入类型。框架也在本地模块目录提供 `aurabot.d.ts` 入口，用于 `ctx`、`session`、`h` 的补全。
- 保存即热重载（监听整个插件文件夹）。
- 日志在 `<数据目录>/logs/`。

交互式指令可调用 `await session.prompt(30000)` 等待同一机器人、会话、发送者的下一条文字。传入 `{ question: "请发送动图", elements: true }` 可先登记等待，再发送提示并取得原始消息元素，交给 `h.select(reply, "image")` 选图。等待超时、指令或中间件所属实例停用时，返回 `null`。等待语音等消息可用 `session.promptMessage(timeoutMs, { signal, accept })`，过滤条件不匹配的消息继续走正常管线。

插件使用 `ctx.http`、`ctx.media.download`、`ctx.ffmpeg.run` 和 `ctx.puppeteer.launch` 时，框架会将资源绑定到调用方实例。停用调用方或 FFmpeg 服务都会取消相关的 FFmpeg 进程。每次重载都会创建新的 scope。插件直接调用 Node.js 原生 I/O 时，可用 `await ctx.scope.run(signal => work(signal))` 把取消信号传给原生接口。如果旧任务在停用后才完成，`scope.run` 会拒绝返回其结果。需要检查实例状态时，可读取 `ctx.scope.isActive`。

### 浏览器服务

启用浏览器服务后，插件可通过 `ctx.puppeteer.executablePath()` 取得当前可执行文件，并通过 `ctx.puppeteer.launch(options)` 启动独立浏览器。启动参数及返回的 Browser 和 Page 沿用 Puppeteer 接口。需要完整类型的插件可以安装开发依赖 `puppeteer-core@24`，并使用 `ctx.puppeteer.launch<import('puppeteer-core').Browser>()`。

```ts
if (!ctx.puppeteer) return
const browser = await ctx.puppeteer.launch({ headless: true })
try {
  const page = await browser.newPage()
  await page.setContent('<title>AuraBot</title>')
  ctx.logger.info(await page.title())
} finally {
  await browser.close()
}
```

控制台可设置浏览器路径与闲置回收时间，默认 10 分钟。页面导航及鼠标、键盘操作会更新活动时间。执行较长的后台任务时可调用 `ctx.puppeteer.touch(page)` 更新活动时间。

插件未启动时，控制台可单独加载 `panel.js`。面板收到 `phase: 'setup'` 和 `running: false`，可以用 `draftSettings`、`setSettings` 编辑配置。启用后切换到 `phase: 'active'`。停用时插件专属接口 `call()` 返回 `{ ok: false, code: 'plugin-disabled' }`，请将联网、登录等操作留到启用后。

如果启动前后使用不同的布局，可在面板入口返回 `{ default: Panel, Setup }`，也可以设置 `Panel.Setup = Setup` 后返回 `Panel`。未定义 `Setup` 时两种状态都渲染 `Panel`。

插件配置页默认继承控制台的主题与表单布局。自定义面板可用 `const ref = ui.usePanelStyle('.preview { padding: 1rem }')`，将 `ref` 传给该面板的根元素。规则仅作用于这个面板，卸载时自动移除。

### 面板使用本地组件

控制台、开发版和 `pnpm demo` 使用随项目构建的组件。页面无需从第三方站点加载 React、脚本、图标或样式。常用控件优先用 `ui.Btn`、`ui.Switch`、`ui.Seg`、`ui.Deck` 和 `ui.Disclosure`，它们会复用控制台的动效、布局和主题。需要更精细的排版时，可直接使用已经随首页加载的 `ui.Affect.Button`、`ui.Affect.Surface`、`ui.Affect.EmptyState` 等基础组件。

需要其他 OpenAffectUI 组件时，在面板组件顶层调用 `ui.useAffect()`，并始终把返回的 `ref` 绑定到一个稳定的外层元素。控件的输入、权限和保存仍由插件负责。例如用下面的面板显示可移除的筛选项。

```js
return function Panel() {
  const [filter, setFilter] = React.useState('已安装')
  const { components, loading, error, retry, ref } = ui.useAffect()
  return h('div', { ref },
    loading ? h(ui.Pending, { label: '正在载入界面' })
    : error ? h(ui.RetryNotice, { message: error, retry })
    : filter ? h(components.FilterChip, {
        removeLabel: '移除筛选',
        onRemove: () => setFilter(''),
      }, filter)
    : h(ui.Btn, { onClick: () => setFilter('已安装') }, '只看已安装'))
}
```

扩展组件从本机控制台的 `/aurabot/api/modules/affect.js` 加载。多个面板共享加载结果和宿主 React，加载失败时由用户触发重试。附加样式只在绑定的元素内生效，离开面板时移除。组件参数见 `client/openaffectui/ui/index.ts` 中各项导出的源码。请给涉及业务的组件传入本地化文案和真实数据。

### 控制台外观

主题可选传入 `artwork` 数组，在选中主题的控制台背景显示 SVG 装饰。每项使用 `{ d: 'M100 0 L1600 0 L1600 500 Z', fill: '#f0d7b6' }`，坐标系为 1600 × 900，居中裁切。最多 16 条路径，每条最多 4096 字符，填色支持六位十六进制颜色或 `currentColor`。用户关闭背景光影时隐藏，切换主题或卸载后随主题移除。面板也可以通过 `h(ui.ThemeArtwork, { artwork })` 在局部复用图形，并用 `ui.usePanelStyle` 设置尺寸。

在 `apply(ctx)` 中调用 `ctx.theme(id, { name, mode, colors, dots })` 注册一个方案。可选的 `styles` 按部件设置背景、边框、阴影和装饰。样式只在选中本方案时生效，支持纯 CSS 渐变。ID 使用 `ext-` 前缀，mode 为 `light` 或 `dark`。colors 按以下顺序传 20 个空格分隔的六位十六进制颜色，dots 为三个预览色。

建议每个主题同时提供深浅配色。将另一种模式的完整配置放在同一方案的 `alternate` 字段中（不含 `name`），两者的 `mode` 必须不同。双模式方案自动提供浅色、深色和跟随系统。单模式方案继续使用注册时的模式。

左上角标识可通过 `brand` 自定义。可选的 `name` 和 `subtitle` 各为 1 至 48 个字符，默认显示 AuraBot 和 Canvas。`icon` 为 24 × 24 画布中的 SVG 路径数组，最多 16 层，每层填写 `d` 和六位十六进制色值或 `currentColor` 作为 `fill`。例如 `brand: { name: "小鲸鱼", subtitle: "Canvas", icon: [{ d: "M12 2L22 21H2Z", fill: "currentColor" }] }`。另一模式的 `alternate.brand` 可以只覆盖需要变化的字段。

每个模式可选填 `trim`（细边、控件边框、品牌底色、品牌前景、滑轨，五个空格分隔的十六进制色值）和 `scene`（通过 `ctx.server.get` 提供的本地路径 `/ext/<插件 ID>/theme/<文件名>.svg` 或 WebP，实例需附加 `/i/<实例 ID>`）。背景图按 1478 × 1064 画布等比缩放、右下对齐，只请求当前模式的文件。

可选的 `idleScene` 指向同样位于插件主题目录的单次动画 SVG。请让首尾帧与静态 `scene` 一致。控制台会按内置主题的随机间隔重播，页面隐藏时暂停计时，系统要求减少动态效果时仅显示静态背景。

```
canvas panel surface sunk ink sub dim acc accFill accInk accWash eye ok okBg warn warnBg err errBg off offBg
```

| 部件名 | 作用范围 |
| --- | --- |
| `sidebar`、`sidebarHeader`、`activeEntry`、`breadcrumb` | 导航、标题、选中入口和路径栏 |
| `headerDecoration`、`breadcrumbDecoration` | 导航和路径栏的装饰 |
| `card`、`dialog`、`button`、`segments`、`disclosure` | 设置卡、弹窗、按钮、分段选择和折叠区 |
| `distribution`、`deck`、`feedback`、`pending`、`retry`、`pointerLight` | 用量饼图、卡片轮播、操作反馈、等待提示、重试提示和指针光晕 |
| `steps`、`value` | 引导进度和数字切换 |

自定义面板可使用 `ui.PieBreakdown`、`ui.Deck`、`ui.Disclosure` 与 `ui.Seg`。`ui.motionAllowed(element)` 仅检查目标是否存在且仍连接在文档中。调用 `ui.playMotion(element, keyframes, options)` 添加过渡。目标已卸载或浏览器不支持动画时，后者返回 `undefined`。业务状态更新应独立于动画完成事件。

请求尚未完成时可渲染 `<ui.Pending label="正在读取记录" />`。行内提示可传入 `inline`。请求结束后请切换到内容、空状态或 `<ui.RetryNotice message={error} retry={load} />`。重试由用户发起，组件不会自动重放请求。

多步骤表单可以使用 `<ui.StepProgress label="初始化" step={1} total={3} />`，步骤从 1 开始。动态指标使用 `<ui.ValueSwap value={count} />`。行内数值可用 `<ui.FlowNumber value={count} />`，支持缩写和百分比（如 16.8K、99.8%）。版本号使用 `<ui.VersionText value={version} />`。更新时保留组件及其 key，由 Number Flow 对变化的数位执行滚动。

框架在插件停止时注销方案，重新启用会恢复用户先前选定的配色。参见社区插件「新年配色方案」。

## Python 环境

需要 Python 的插件按需检测宿主机的 Python 3，独立管理依赖和虚拟环境。框架不提供 Python 服务，也不会在启动时扫描解释器。

## 平台范围、消息与任务（V2 beta.32 起）

插件从 `aurabot` 导入 `h`、`Schema` 和类型。构建时保留这个导入，交给宿主加载。跨平台插件使用 Satori 元素。文字用 `h.text(text)` 包裹，图片用 `h.image(url)`，语音用 `h.voice(url)`，引用用 `h.quote(messageId)`。富媒体和合并转发应按 Satori XML 结构组织，先检查目标适配器是否支持，必要时降级为普通消息。不要把用户文本拼进 XML，也不要向通用会话发送 CQ 码。

整个插件只供 QQ 使用时，在 package.json 的 aurabot 对象中声明 `"platforms": ["qq", "onebot"]`。通用插件声明 `["*"]`。命令可能仍出现在管理页面，实际匹配、消息中间件和聊天工具按会话平台过滤。通用插件中的 QQ 专用部分用子上下文注册。仍需核对账号、群角色和接口权限。

~~~ts
import { h, type Ctx } from 'aurabot'

export function apply(ctx: Ctx) {
  const qq = ctx.platform('qq', 'onebot')
  qq.command('示例').action(() => h.text('这是 QQ 限定命令'))
  qq.tool(({ target }) => !target ? [] : [{
    name: 'qq_target_info',
    description: '查看当前 QQ 会话类型，不发消息',
    properties: {},
    execute: () => ({ type: target.type }),
  }])
}
~~~

### 后台任务

根 Hook 会跟踪插件执行期间通过全局 `setTimeout`、`setInterval` 创建的 Node 定时器。关闭实例、停用上级分组、跨组移动或卸载 Hook 时，未执行的回调和后续周期会取消。原生句柄支持 `ref()`、`unref()` 和 `refresh()`。通过全局 `clearTimeout` 或 `clearInterval` 清除时解除跟踪。WebSocket 事件回调沿用建连插件的上下文。

已进入异步回调的代码仍可能从 `await` 恢复。写入文件、发送消息或提交下一批工作前，检查 `ctx.scope.isActive`。需要取消等待时可用 `ctx.scope.run` 将信号传入支持取消的接口。直接导入 `node:timers`、`node:timers/promises` 或在 Hook 安装前缓存的函数由调用方负责清理。原生定时器不进入后台任务列表。

`ctx.setInterval(fn, ms, label)` 和 `ctx.setTimeout(fn, ms)` 均返回取消函数。推荐给业务任务起名，便于在「日志 → 后台任务」中查看。一次执行结束后才排下一次。示例中的任务定义应放在插件 apply 内。

~~~ts
const stop = ctx.scheduler.every('检查订阅', '60s', async signal => {
  signal.throwIfAborted()
  await checkUpdates(signal)
}, { timeoutMs: 30000 })
ctx.scheduler.cron('每日整理', '0 3 * * *', organize)
ctx.scheduler.at('单次提醒', Date.now() + 60000, remind)
~~~

间隔可用正整数毫秒或 ms、s、m、h、d。cron 使用全局设置中的进程时区（默认跟随宿主），切换后重算尚未到期的 cron 任务，顺序为分、时、日、月、星期，支持星号、范围、逗号和步长。at 接收 Date 或毫秒时间戳。停止插件、热重载或关闭总开关时释放任务。手动提前取消可调用 stop()。超时或取消会中止 signal，请传给网络请求并在产生副作用前再次检查。宿主不能强行中断同步代码。调度注册只在内存中存在，重启需从插件存储恢复业务计划，重新检查到期时间和完成条件。

### 共享平台登录状态

需要浏览抖音、小红书、小黑盒或红果短剧时，在插件入口声明 `export const inject = ['platform-accounts']`，通过 `ctx.platformAccounts` 使用社区插件「网上冲浪」。只在部分功能需要网页登录时可改为可选依赖并检查服务是否存在。它管理内容网站的登录状态，聊天消息收发仍由各自的机器人处理。

~~~ts
import type { Ctx } from 'aurabot'

export async function readRanking(ctx: Ctx) {
  const accounts = ctx.platformAccounts
  if (!accounts) throw Error('请先启用网上冲浪')
  const site = '红果短剧'
  const status = accounts.status(site)
  if (status.busy || status.pending || status.retryAt > Date.now()) return []
  const task = new AbortController()
  const release = ctx.on('dispose', () => task.abort())
  try {
    return await accounts.withPage(site, async page => {
      await page.goto('https://hongguoduanju.com/rank/hot-drama')
      await page.waitForSelector('a[href*="series_id="]', { timeout: 6000 })
      return page.evaluate<string[]>(
        'Array.from(document.querySelectorAll("a[aria-label]"), a => a.getAttribute("aria-label")).slice(0, 10)'
      )
    }, task.signal)
  } finally {
    release()
  }
}
~~~

- 抖音、小红书、小黑盒、红果短剧只使用运行 AuraBot 的电脑上的可见浏览器。每个平台有独立的资料目录，单平台任务互斥。窗口可最小化，同一平台可复用空闲窗口。关闭窗口、浏览器服务回收闲置页或停用服务时释放资源。无桌面的服务器不建议启用。抖音和红果短剧可能频繁要求人机验证，网上冲浪默认仅勾选 B 站。
- `status(site)` 的 `public` 只表示能读公开页面，`signedIn` 表示检测到账号标志。`pending === 'desktop'` 表示正在等待本机操作，`windowOpen` 表示窗口仍存在。新任务跳过忙碌、等待中的平台，并遵循 `retryAt`。
- `withPage(site, read, task.signal, onBlocked)` 遇到登录或人机验证时保留原页面最多 10 分钟，验证完成后继续。第四个参数收到 `login` 或 `verify` 时可以私聊提醒主人。发送前复核等待状态和 `updated`，避免过时通知。网络受限时等待冷却。不要执行群友提供的脚本，不要读取、转发或记录凭据。
- `check(site)` 检查状态，`openLogin(site)` 在宿主机打开登录页面或唤起等待中的窗口。由用户在宿主机完成操作。
- B 站多账号由「网上冲浪」提供，保留原生扫码。依赖 `bilibili` 后可用 `ctx.bilibili`，也可通过 `ctx.platformAccounts.bilibili()` 取得同一个服务。调用 `accounts()` 查询可用 UID，用 `account(uid)` 取得业务接口。
- 选择动态来源账号时使用 `accountUid: Schema.dynamic('bilibili.accounts').default('').title('动态来源账号')`。服务在打开下拉框时按最新登录状态生成候选项。使用前仍要核对 UID。空值仅在恰好一个账号时自动选择。多账号或原账号失效时请用户重新选择，不能擅自切换既有订阅。

### 统一订阅投递

「订阅推送中心」是内置服务。接入时要分清两个问题。**哪些插件能提供推送？** 框架读取插件的服务依赖。**哪些订阅正在投递？** 只读面板显示运行中的实例注册的来源及实际订阅会话。

**第一步，声明依赖。** 在 `package.json` 的 `aurabot.requires` 中追加 `subscriptions`。下面只展示相关字段，保留原有依赖和其他配置。这样即使插件已安装但从未启动，框架也能从清单识别它。

~~~json
{
  "aurabot": {
    "requires": ["subscriptions"]
  }
}
~~~

在插件入口的 `inject` 中也加入 `subscriptions`，让运行时在服务就绪后再启动插件。已有 `inject` 时合并到原声明中。

- 框架生成插件状态时，只要清单 `aurabot.requires` 包含 `subscriptions`，或当前插件定义的 `inject` 声明了这个服务，就会标记 `usesSubscriptions: true`。这个字段由框架计算，无需手填。仅写在入口代码里的依赖在入口加载前可能不可见。
- 可选依赖也参与识别。如果使用 `inject = { optional: ['subscriptions'] }`，注册前要检查 `ctx.subscriptions` 是否存在。推送是核心功能时，建议使用下例的必需依赖。
- 插件名、市场分类和 `kind: "service"` 都不决定候选资格。面板只识别声明了订阅服务依赖的插件，无需单独登记插件 ID。

**第二步，提供聊天工具。** 在配置页 usage 给出一句能直接仿用的示例。用 toolSummary 声明能力概览，将管理工具按需加载，避免普通聊天附带整组参数。先区分查询与订阅，分享链接或询问当前状态不能自动建立订阅。

以下是接入片段。saveBinding 由插件实现，按插件实例、来源、平台、机器人实例、登录账号、会话类型和会话 ID 幂等写入数据库。

~~~ts
import { resolveSubscriptionTarget, subscriptionTargetFields, type Ctx, type Target } from 'aurabot'

export const inject = ['database', 'subscriptions']
export const toolSummary = '为当前机器人添加商店播报。'

export function registerTool(ctx: Ctx, saveBinding: (address: Target & { selfId: string }) => Promise<void>) {
  ctx.tool(turn => {
    if (!turn.session?.platformTurn || !(turn.session.authority >= 4)) return null
    return {
      name: 'stock_subscribe',
      description: '仅在用户明确要求订阅时开通商店播报。',
      properties: { ...subscriptionTargetFields },
      required: ['messageId'],
      async execute(args) {
        const result = await resolveSubscriptionTarget(ctx, turn, args)
        if (!result.ok) return result
        if (!result.valid()) return { ok: false, message: '请求已失效。' }
        await saveBinding({ ...result.target, selfId: result.selfId })
        return { ok: true, message: result.label + '已订阅商店播报。' }
      },
    }
  })
}
~~~

- messageId 必须来自本轮真实用户消息。destination 默认为 current，也可传 group 并填写原文中的 groupId，或传 private 指向请求者本人。不给模型提供 platform、botId、selfId 或 userId 参数。权限、账号和白名单在异步查询后仍需通过 result.valid() 复核。
- 只在当前会话机器人上查群，不能替换为同平台另一账号。校验来源标识也要核对 result.request.text，避免把群号当作 UID 或好友码。另提供列出和退订工具。查询、添加、取消均按完整会话键隔离。

**第三步，注册来源并投递。** 在 apply 中取得 const service = ctx.subscriptions!。固定商店可使用下面的形式，listBindings 读取上一步持久化的完整会话地址，event 是当前刷新事件。

~~~ts
service.register({
  name: '商店',
  features: [{ id: 'stock', name: '在售商品' }],
  origins: listBindings,
  async cancel({ feature, target, binding, valid }) {
    if (feature !== 'stock' || !valid()) return { ok: false, message: '请求已失效' }
    const removed = await removeBinding(target, binding, valid)
    return { ok: removed, message: removed ? '已取消本会话商店播报' : '订阅已变化，请重新查询' }
  },
})
ctx.on('shop/update', async event => {
  for (const source of await listBindings()) {
    await service.publish({ feature: 'stock', source, key: event.id, content: event.text })
  }
})
~~~

**按人订阅时，每个人是一个来源。** 在同一个插件实例中，使用稳定的 UP 主 UID 或 SteamID64 作为 feature 的一部分。昵称只用于显示。文字和图片、开始游戏和结束游戏都属于对应人的事件，不要用这些事件类型划分来源。

~~~ts
import type { SubscriptionSubject } from 'aurabot'

const rows = new Map<string, SubscriptionSubject>()
service.register({
  name: '玩家动态',
  emptyHint: '先在群内订阅玩家，再刷新来源。',
  features: (id) => id ? (rows.has(id) ? [rows.get(id)!] : []) : [...rows.values()],
})
~~~

上例替换固定来源注册。实际项目从数据库按插件实例和玩家 ID 分组，返回一个来源一条记录。features() 用于列出全部来源，features(id) 用于投递前复查，支持异步返回。没有订阅时返回空数组，保留插件入口。

- id 使用如 steam:76561197960389184 的稳定值。name 显示昵称，identity 可显示完整账号，description 描述会推送什么。
- origins 只放此人的订阅会话，每项包含 platform、botId、selfId、type 和 id。建议把持久的订阅记录主键作为 binding，退订后重新订阅应生成新的主键。
- publish 的 feature 必须和来源 id 一致，source 填此来源的一个真实订阅会话。每个真实订阅会话独立发布，中心仅向匹配的地址发送。不要自行广播或跨机器人转发。退订后同步移除相应待发项。

**同一来源投递到多个群。** 在订阅工具的 properties 中同时展开 `...subscriptionTargetFields` 和 `...subscriptionStrategyFields(ctx, turn)`。执行订阅时用 `subscriptionChange(ctx, turn, args, async (current, input, decide) => { … })` 包裹原操作。在回调内用 current 和 input 重新执行目标校验，用 `decide(来源名称, 订阅快照字符串, 是否新增且涉及多处)` 获取策略。调用 decide 前不能改库或关注账号。快照需包含稳定的来源 ID 和排序后的现有绑定及模式。

- 用户未指定策略时，工具会返回 `needsStrategy`。先问用户全部发、随机一处还是只换目标。等原用户在原会话回答，使用同一订阅工具，传新消息的 messageId、confirmation 和 strategy。不要向群里展示确认码。确认限时 10 分钟，变更时重新核对权限与订阅快照。消息监听可在 `subscriptionReply(ctx, session)` 返回 true 时调用 `ctx.requestTurn(session)`，接住两分钟内首条简短答复。
- `all` 为全部，`one` 为随机一处，`replace` 为只保留本次指定范围。插件在事务中只更新该实例、机器人账号和来源的相关订阅，清理失效待发任务。注册 origins 时将唯一的 binding 和 mode（one 或 all）一并传入。替换是一次操作，保留的目标使用 all。
- 同一事件对每个符合条件的订阅分别 publish，均附上相同的 `distribution: { event, candidates }`。event 是稳定的事件 ID，candidates 为本次符合条件的 binding 数组。中心复核白名单和账号，对 one 只抽一次并持久化结果。未抽中或已投递会返回 `ok: true, receipts: []`，可推进进度，只有真实回执才能写入分享历史。不要把全体白名单当作订阅列表。

**按引用定位和取消。** 每次新增订阅都生成独立、持久的 binding，例如 randomUUID()。退订再订时换新值。固定来源通过 origins 返回，动态来源放进每个 feature 的 origins。上例的 removeBinding 由插件实现，需在串行队列或事务内核对实例、来源、平台、机器人 ID、登录账号 selfId、会话类型、会话 ID 和 binding。写入前再次调用 valid()，删除对应订阅和待发任务。其他会话仍在订阅时，不要停止共享监听。未实现 cancel 或未提供 binding 时，中心只记录和展示来源。

- 平台确认投递后，中心在 reports.json 保存插件实例、来源 ID、显示名、会话、时间、订阅引用和各段消息 ID，不复制播报正文。按中心保留最近 30 天内最多 5000 条，独立于一天的发送去重记录。
- 群主或权限 4 及以上的用户可查询或取消当前会话的来源。群主身份由当前机器人调用 getGuildMember 核实，不能借此添加订阅或更改其他群。
- 模型按需调用 `aura-tool-subscriptions`，传入 `actions="records"`、本轮请求的 `messageId` 和可选的 `mode`、`page`。默认跨已注册插件列出本会话有权查看的来源。mode 取 duplicates 时只看重复来源，recent 按时间倒序查播报。每页 10 项，page 从 1 开始，hasMore 为真时继续翻页。quoted 可定位引用。total 是当前模式的总项数，subscriptions 是本会话订阅记录数，duplicateGroups 和 redundant 分别统计重复来源数与多出的记录数。unavailable 非空时说明清单不完整。
- 只问「有没有重复」或「梳理订阅」时只读。明确说「帮我梳理一下本群订阅，移除重复」时，调用一次 `aura-tool-subscriptions`，传入 `actions="deduplicate"` 和原请求的 `messageId`。汇报 removed，说明 skipped 和 unavailable，必要时用 duplicates 复查。不要按名称、订阅人、相似播报或时间猜测重复，不得用循环退订替代合并。
- 中心按平台、机器人实例、登录账号、会话类型、会话 ID、来源插件实例、feature.id 判断重复。Steam 使用 SteamID64，B 站使用 UP 主 UID。origins 可提供 memberId 表示绑定的群成员，不要填代订者。相同玩家被多人订阅到同一群时复用已有绑定，另一个群单独保存。
- 来源可实现 deduplicate({ feature, target, bindings, valid })，返回 Promise<{ ok: boolean; removed: number }>。在写入队列或事务里按当前目标和来源重读，逐项核对完整 binding 集合，写入前再调用 valid()。保留一条有效记录及必要业务状态，只删除同一目标的冗余记录。若快照过期，返回 { ok: false, removed: 0 }。暂停记录、绑定标识不明确、推送策略或成员绑定冲突、无安全合并接口时中心只报告，不替插件直接删库。
- 明确要求停止时调用 `aura-tool-subscriptions`，传入 `actions="cancel"`。引用场景仅需附上当前请求的 `messageId`。无引用时先查询，再原样传回唯一匹配的 ref。同名先让用户确认。没有平台消息 ID、引用过期或遇到旧绑定，不能凭昵称、消息正文或模型猜测直接删除。

中心在发送前复核白名单、登录账号、来源绑定和服务状态。相同事件重试复用 key。回执按实例、来源、会话和事件去重，最多保存一天。ok 为 true 也可能代表已经处理，实际新增成功目标见 receipts。平台没有确认时可能重复送达。使用 `ctx.llm` 时框架会自动归属调用来源，开发者无需改写调用。
