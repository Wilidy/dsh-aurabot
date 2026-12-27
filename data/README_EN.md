# AuraBot · 大肥鱼

![AuraBot · 大肥鱼](assets/banner.svg)

AuraBot is a cross-platform chatbot framework for DeepSeek Harness. Give your bot a personality and a voice, let it remember what your friends like, and bring it into conversations on QQ, Telegram, and other platforms.

**[Read the docs →](https://aureth-labs.github.io/dsh-aurabot-qq-docs/)** · [Features](https://aureth-labs.github.io/dsh-aurabot-qq-docs/features/) · [FAQ](https://aureth-labs.github.io/dsh-aurabot-qq-docs/guide/faq) · [简体中文](../README.md)

## Quick start

In DeepSeek Harness, open **Plugins → Add plugin**, paste the address below, then install and enable the prebuilt V2 release. The desktop app requires no separate Git installation or frontend build.

```text
https://github.com/aureth-labs/dsh-aurabot/releases/download/v2-latest/aurabot.tgz
```

Use **Backup → V2 framework version** to reinstall a release. The development channel follows both Beta and Canvas releases. Source checkouts follow the v2 branch.

The fixed URL above points to the latest V2 release across Beta and Canvas. Test Canvas in a separate profile with a backup. Install `dsh-aurabot-qq@canvas` or choose a versioned Canvas asset from GitHub Releases. Both OneBot modes now handle Silk encoding inside the QQ adapter. Unhandled voice blocks are omitted. The development channel downloads verified builds by commit. Reinstalling a numbered release restores its original build. The [source archive](https://github.com/aureth-labs/dsh-aurabot/archive/refs/heads/v2.tar.gz) remains available and builds the panel on first launch.

[Installation guide](https://aureth-labs.github.io/dsh-aurabot-qq-docs/guide/install-aurabot) · [Try the chat sandbox](https://aureth-labs.github.io/dsh-aurabot-qq-docs/guide/platforms/sandbox) · [Connect a platform](https://aureth-labs.github.io/dsh-aurabot-qq-docs/guide/platforms/)

## Testing Canvas groups in development

Group management was added after `2.0.0-canvas.1`. Development builds use `DSH_HOME/plugins-data/aurabot/canvas` by default. To move an earlier test profile, export a ZIP from the old profile and restore it into the new one. Keep a backup of the original. An explicit `AURABOT_DATA_DIR` ending in `v2` still uses that directory directly.

A group can share an existing gateway. Add a filter and choose the bot and channel, then configure chat and voice in that group. Every matching chat instance responds. A renderer only handles messages originating in its own group or a descendant. If you want a single reply, give the chat instances mutually exclusive filters.

## Development and contributions

Use the [`v2` branch of the main repository](https://github.com/aureth-labs/dsh-aurabot/tree/v2) for framework development and pull requests.

Locally, `pnpm install` checks npm's `latest` and `next` tags for the newest stable or RC version of Harness. Start with `pnpm dev`. Set `DSH_BIN` to pin an existing installation or `AURABOT_SKIP_HARNESS_UPDATE=1` to skip updates.

To update a local checkout, stop the instance, run `pnpm run upgrade` in the framework root, then restart with `pnpm dev`.

- [Write your first plugin](https://aureth-labs.github.io/dsh-aurabot-qq-docs/dev/first-plugin) or browse the [API 3 reference](../packages/sdk/API.md).
- [Set up your development environment](https://aureth-labs.github.io/dsh-aurabot-qq-docs/dev/develop-framework) to debug the framework and dashboard locally.
- Read the [contribution guide](https://aureth-labs.github.io/dsh-aurabot-qq-docs/dev/contributing) before submitting code or documentation.
