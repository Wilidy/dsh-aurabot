# AuraBot · 大肥鱼

[![npm version](https://img.shields.io/npm/v/dsh-aurabot-qq/dive?label=&logo=npm&logoColor=white&labelColor=CB3837&color=555)](https://www.npmjs.com/package/dsh-aurabot-qq)
[![release](https://img.shields.io/github/v/release/aureth-labs/dsh-aurabot?include_prereleases&filter=v2.*&label=release&color=4a7dff)](https://github.com/aureth-labs/dsh-aurabot/releases)
[![license](https://img.shields.io/github/license/aureth-labs/dsh-aurabot?color=3fb950)](../LICENSE)
[![DSH plugin](https://img.shields.io/badge/DeepSeek%20Harness-plugin-6a5acd)](https://github.com/deepseek-ai/deepseek-harness)
[![QQ](https://img.shields.io/badge/QQ-OneBot%20v11-12b7f5)](https://aureth-labs.github.io/dsh-aurabot-qq-docs/guide/platforms/qq)
[![stars](https://img.shields.io/github/stars/aureth-labs/dsh-aurabot?style=flat&color=f5b301)](https://github.com/aureth-labs/dsh-aurabot/stargazers)
[![PRs welcome](https://img.shields.io/badge/PRs-welcome-brightgreen)](#development-and-contributions)

![AuraBot · 大肥鱼](assets/banner.svg)

AuraBot is a cross-platform chatbot framework for DeepSeek Harness. Give your bot a personality and a voice, let it remember what your friends like, and bring it into conversations on QQ, Telegram, and other platforms.

**[Read the docs →](https://aureth-labs.github.io/dsh-aurabot-qq-docs/)** · [Features](https://aureth-labs.github.io/dsh-aurabot-qq-docs/features/) · [FAQ](https://aureth-labs.github.io/dsh-aurabot-qq-docs/guide/faq) · [简体中文](../README.md)

## Quick start

In DeepSeek Harness, open **Plugins → Add plugin**, paste the address below, then install and enable the prebuilt V2 release. The desktop app requires no separate Git installation or frontend build.

```text
https://github.com/aureth-labs/dsh-aurabot/releases/download/v2-latest/aurabot.tgz
```

**AuraBot Dive** is the current V2 preview. The fixed URL above always serves the newest V2 package. You can also install `dsh-aurabot-qq@dive` from npm or download a Dive package from [GitHub Releases](https://github.com/aureth-labs/dsh-aurabot/releases).

**Upgrading from Canvas**? Create a full backup and wait for the ZIP export. In **Backup → V2 framework version**, install Canvas.8 first if you use Canvas.7 or earlier. Then select Dive. Quit and restart Harness after each installation. In Dive, choose **Backup → Import from Canvas** or restore the ZIP manually, then restart Harness. Your Canvas profile stays intact.

Both OneBot modes now handle Silk encoding inside the QQ adapter. Unhandled voice blocks are omitted. The development channel downloads verified builds by commit. Reinstalling a numbered release restores its original build. The [source archive](https://github.com/aureth-labs/dsh-aurabot/archive/refs/heads/v2.tar.gz) remains available and builds the panel on first launch.

[Installation guide](https://aureth-labs.github.io/dsh-aurabot-qq-docs/guide/install-aurabot) · [Try the chat sandbox](https://aureth-labs.github.io/dsh-aurabot-qq-docs/guide/platforms/sandbox) · [Connect a platform](https://aureth-labs.github.io/dsh-aurabot-qq-docs/guide/platforms/)

## Testing groups in development

Dive uses `DSH_HOME/plugins-data/aurabot/dive`. Setting `AURABOT_DATA_DIR` to a `canvas`, `v2` or `harbor` folder selects the sibling `dive` directory. Use the V1 import tool or restore an exported Beta ZIP to migrate data.

A group can share an existing gateway. Add a filter and choose the bot and channel, then configure chat and voice in that group. Every matching chat instance responds. A renderer only handles messages originating in its own group or a descendant. If you want a single reply, give the chat instances mutually exclusive filters.

## Development and contributions

Use the [`v2` branch of the main repository](https://github.com/aureth-labs/dsh-aurabot/tree/v2) for framework development and pull requests.

Locally, `pnpm install` checks npm's `latest` and `next` tags for the newest stable or RC version of Harness. Start with `pnpm dev`. Set `DSH_BIN` to pin an existing installation or `AURABOT_SKIP_HARNESS_UPDATE=1` to skip updates.

To update a local checkout, stop the instance, run `pnpm run upgrade` in the framework root, then restart with `pnpm dev`.

- [Write your first plugin](https://aureth-labs.github.io/dsh-aurabot-qq-docs/dev/first-plugin) or browse the [API 3 reference](../packages/sdk/API.md).
- [Set up your development environment](https://aureth-labs.github.io/dsh-aurabot-qq-docs/dev/develop-framework) to debug the framework and dashboard locally.
- Read the [contribution guide](https://aureth-labs.github.io/dsh-aurabot-qq-docs/dev/contributing) before submitting code or documentation.
