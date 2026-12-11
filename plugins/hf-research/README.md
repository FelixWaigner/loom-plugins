# Hugging Face Research

A Loom plugin for research with papers. Hugging Face's paper index took over Papers with Code in 2025, and it links papers to their code, models, datasets and demos.

## What you get

- **Tools for every agent** (Claude Code, Codex, Antigravity, …), from a small MCP server named `hf`:
  - `hf__search_papers`: papers by topic, method or title
  - `hf__trending_papers`: Hugging Face Daily Papers, trending or newest, by day, week or month
  - `hf__paper`: abstract, AI summary, keywords, GitHub repository and stars, and the models, datasets and Spaces that use the paper
  - `hf__paper_artifacts`: all models, datasets and Spaces that cite a paper
  - `hf__read_paper`: the full text as Markdown, in parts
  - `hf__search_models`, `hf__search_datasets`: search the Hub by name, task or tag
- **Skills** the agents load when a task fits: `literature-review`, `paper-to-code` and `model-selection`.
- **A "Papers" pane** (New… → Papers in a project) for trending and new papers, search, paper details with links, code, models and datasets, and a reading list. From a paper or a search, one click asks an agent to explain the paper, find its code, or write a literature review into `research/<topic>.md`. Loom asks you before it starts the agent.

## Requirements

- Node.js 18 or newer (`brew install node`).
- Internet access to huggingface.co.
- Optional: a Hugging Face read token, under Settings → Plugins → Hugging Face Research. It only raises the rate limits. If you're logged in with `hf auth login`, that token is used.

The pane and the tools only read public data from Hugging Face. Nothing is uploaded.
