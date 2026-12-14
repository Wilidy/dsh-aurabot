# AuraBot · 大肥鱼

![AuraBot · 大肥鱼](data/assets/banner.svg)

AuraBot 是运行在 DeepSeek Harness 上的跨平台聊天机器人框架。你可以为机器人设定性格和声音，让它记住朋友的喜好，在 QQ、Telegram 等平台和大家聊天。

**[阅读文档 →](https://aureth-labs.github.io/dsh-aurabot-qq-docs/)** · [功能一览](https://aureth-labs.github.io/dsh-aurabot-qq-docs/features/) · [常见问题](https://aureth-labs.github.io/dsh-aurabot-qq-docs/guide/faq) · [English](data/README_EN.md)

## 快速开始

打开 DeepSeek Harness 的「插件 → 添加插件」，粘贴以下地址，安装并启用 AuraBot V2 开发版。桌面端无需另装 Git。

```text
https://github.com/aureth-labs/dsh-aurabot/archive/refs/heads/v2.tar.gz
```

默认按提交检查更新。版本号没变也可在「概览」更新，在「全局设置 → V2 框架版本」回退到历史发行包。

[图文安装指南](https://aureth-labs.github.io/dsh-aurabot-qq-docs/guide/install-aurabot) · [在沙盒试聊](https://aureth-labs.github.io/dsh-aurabot-qq-docs/guide/platforms/sandbox) · [接入聊天平台](https://aureth-labs.github.io/dsh-aurabot-qq-docs/guide/platforms/)

## 开发与贡献

框架开发和 PR 请选 [主仓 v2 分支](https://github.com/aureth-labs/dsh-aurabot/tree/v2)。

本地执行 `pnpm install` 会从 npm 的 `latest` 和 `next` 中选取较新的 Harness 正式版或 RC 版。用 `pnpm dev` 启动。指定 `DSH_BIN` 可固定入口，设置 `AURABOT_SKIP_HARNESS_UPDATE=1` 可跳过更新。

- [写第一个插件](https://aureth-labs.github.io/dsh-aurabot-qq-docs/dev/first-plugin)，或查阅 [API 3 手册](packages/sdk/API.md)。
- [搭建开发环境](https://aureth-labs.github.io/dsh-aurabot-qq-docs/dev/develop-framework)，在本地调试主框架和控制台。
- 提交代码或文档前，看看[贡献指南](https://aureth-labs.github.io/dsh-aurabot-qq-docs/dev/contributing)。
