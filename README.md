# AuraBot · 大肥鱼

[![npm 版本](https://img.shields.io/npm/v/dsh-aurabot-qq/dive?label=&logo=npm&logoColor=white&labelColor=CB3837&color=555)](https://www.npmjs.com/package/dsh-aurabot-qq)
[![release](https://img.shields.io/github/v/release/aureth-labs/dsh-aurabot?include_prereleases&filter=v2.*&label=release&color=4a7dff)](https://github.com/aureth-labs/dsh-aurabot/releases)
[![license](https://img.shields.io/github/license/aureth-labs/dsh-aurabot?color=3fb950)](LICENSE)
[![DSH plugin](https://img.shields.io/badge/DeepSeek%20Harness-plugin-6a5acd)](https://github.com/deepseek-ai/deepseek-harness)
[![QQ](https://img.shields.io/badge/QQ-OneBot%20v11-12b7f5)](https://aureth-labs.github.io/dsh-aurabot-qq-docs/guide/platforms/qq)
[![stars](https://img.shields.io/github/stars/aureth-labs/dsh-aurabot?style=flat&color=f5b301)](https://github.com/aureth-labs/dsh-aurabot/stargazers)
[![PRs welcome](https://img.shields.io/badge/PRs-welcome-brightgreen)](#开发与贡献)

![AuraBot · 大肥鱼](data/assets/banner.svg)

AuraBot 是运行在 DeepSeek Harness 上的跨平台聊天机器人框架。你可以为机器人设定性格和声音，让它记住朋友的喜好，在 QQ、Telegram 等平台和大家聊天。

**[阅读文档](https://aureth-labs.github.io/dsh-aurabot-qq-docs/)** · [English README](data/README_EN.md)

## 快速开始

> 使用容器的开发者可参阅 [Docker 接入与回归测试](docker/README.md)。

打开 DeepSeek Harness 的「插件 → 添加插件」，粘贴以下地址，安装并启用 AuraBot V2。发行包已包含控制台，桌面端无需另装 Git 或编译前端。

```text
https://github.com/aureth-labs/dsh-aurabot/releases/download/v2-latest/aurabot.tgz
```

当前 V2 预览版为 **AuraBot Dive**。上面的固定地址始终提供最新的 V2 安装包。也可从 [GitHub Releases](https://github.com/aureth-labs/dsh-aurabot/releases) 下载带有 `dive` 的版本附件，或通过 npm 安装 `dsh-aurabot-qq@dive`。

**从 Canvas 升级**时，先在「备份 → 完整数据备份」点击「立即完成备份」，等待 ZIP 导出。Canvas.7 及更早版本请在「备份 → V2 框架版本 → 选择版本」先安装 Canvas.8，再从同一入口安装 Dive。每次安装后完全退出并重启 Harness。进入 Dive 后，在「备份 → 从 Canvas 导入」确认本机备份，或在「恢复」中选择导出的 ZIP，重启后生效。原 Canvas 目录会保留。

Canvas 首版将 Silk 编码放入 QQ 适配器。内置和外接 OneBot 自动编码本地文件、网络音频与 Base64 数据，无需安装 Silk 插件。没有匹配的语音渲染器时，`<voice>` 的正文不会作为文字发出。管理功能新增 XML 渲染器目录。

## 开发与贡献

- [写第一个插件](https://aureth-labs.github.io/dsh-aurabot-qq-docs/dev/first-plugin)
- [搭建开发环境](https://aureth-labs.github.io/dsh-aurabot-qq-docs/dev/develop-framework)
- [看看贡献指南](https://aureth-labs.github.io/dsh-aurabot-qq-docs/dev/contributing)

## 测试分组（开发版）

Dive 默认使用 `DSH_HOME/plugins-data/aurabot/dive`。指定 `AURABOT_DATA_DIR` 时，指向旧版 `canvas`、`v2` 或正式版 `harbor` 目录会使用同级的 `dive`，不会自动复制旧数据。V1 请使用「导入 V1 数据」，Beta 请先导出 ZIP 再恢复。

例如，只给游戏群增加一份语音功能，可以在「全局设置」右上角的加号菜单中选择「新建子分组」。点击侧栏的分组名称进入详情，再通过右上角的加号添加过滤器，选定机器人和频道，再加入语音和聊天配置。已有网关连接可继续使用。根聊天和子组聊天如果都匹配就都会回复，子组的语音渲染器只处理本组及下级插件发起的消息。只想听到一份回复时，请用过滤器让两份聊天配置的范围错开。

详见 [配置和作用域说明](packages/sdk/API.md#canvas-更新与换机)。

## V2 离线维护

在框架源码目录使用以下命令。先核对输出的配置目录，使用自定义档案时请设置相应的 `DSH_HOME` 或 `AURABOT_DATA_DIR`。

- `pnpm run doctor` 只读检查分组结构和配置 JSON，列出包、分组路径、开关、实例 UUID 与文件位置。结果反映磁盘上的配置，不代表插件运行状态。
- 先关闭 AuraBot 并备份档案，再用 `pnpm run disable <实例UUID>` 停用出错的实例。也可以在停机后将对应 `config/instances/<实例UUID>/instance.json` 中的 `enabled` 改为 `false`。不要修改 UUID 或索引。
- `pnpm demo save` 以安全模式启动本地控制台。本次运行跳过社区插件和本地插件，保留配置和开关，下次运行 `pnpm dev` 时恢复。开发模式也可以使用 `pnpm dev --safe`。
- `pnpm run safe` 打开离线维护终端。使用 `check` 复查，`disable <实例UUID>` 停用，`exit` 退出。此模式不运行 DSH、插件、沙盒或定时任务。损坏的 JSON 仍需手工修复或从备份恢复，停用只改变开关。

安装包内可用 Node 24 运行 `node scripts/maintenance.mjs doctor`、`node scripts/maintenance.mjs disable <实例UUID>` 和 `node scripts/maintenance.mjs safe`。
