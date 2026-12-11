# Loom plugins

Plugins for [Loom](https://github.com/FelixWaigner/loom): chats with your own agent for a special job, and MCP servers and skills for every agent Loom starts.

- **Hugging Face Research** (`plugins/hf-research`): a research chat for machine learning papers, with their code, models and datasets.
- **Hugging Face Hub** (`plugins/ml-lab`): a machine learning chat that checks data, writes training scripts and runs them on cloud GPUs (Hugging Face Jobs) within a daily budget you set.

## Install

In Loom, open **Settings → Plugins**. This marketplace is listed there when your copy of Loom was built with it. Otherwise click **Add marketplace** and enter `FelixWaigner/loom-plugins`. Pick a plugin and click **Install**. Loom shows what the plugin runs and connects to before anything is installed.

## Layout

- `loom-marketplace.json` lists the plugins. Each entry's `source` points to a folder under `plugins/`.
- `plugins/<id>/` holds one plugin, with its `loom-plugin.json`, its MCP server, `skills/` and the instructions of its chats.

How to write a plugin is described in Loom's `docs/plugins.md`.

## Developing a plugin

Use **Settings → Plugins → Install from folder…** in Loom and pick `plugins/<id>`. Loom uses the folder in place, so your changes apply to new chats and agent sessions.

When you release a new version, raise `version` both in the plugin's `loom-plugin.json` and in its entry in `loom-marketplace.json`. Loom offers the update when the two differ from what the user has installed.
