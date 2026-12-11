---
name: model-selection
description: Choose a model or dataset from the Hugging Face Hub for a task (e.g. "which embedding model should I use", "a small model for German summarisation", "a dataset for X"). Use when the user needs to pick, compare or replace a model or dataset.
---

# Choosing a model or dataset

You have the `hf__*` tools of the Hugging Face Research plugin (in Claude Code: `mcp__loom__hf__*`).

## 1. Requirements first

Write down what decides it, using what the user said and what their project shows (read its code and config):

- task and input/output (text, image, audio; languages)
- where it runs: hardware, memory, CPU/GPU/Apple Silicon, latency, offline or API
- licence constraints (commercial use?)
- quality bar and size budget

## 2. Find candidates

- `hf__search_models` with `task` (the pipeline tag, e.g. `text-generation`, `feature-extraction`, `automatic-speech-recognition`) and words from the requirement. Sort by `downloads` for established models and by `trendingScore` for new ones.
- For a method from a paper, use `filter: "arxiv:<id>"`, or the `paper-to-code` skill.
- For data, use `hf__search_datasets`, with filters such as `task_categories:<task>` or `language:<code>`.
- Use `hf__trending_papers` / `hf__search_papers` to check whether a recent paper beats the established choice.

## 3. Compare

Make a table with 3–6 candidates: name, size (parameters, from the name or model card), licence, downloads/likes, last update, and the evidence on quality (benchmark from the card or paper, with its source). If the `hf` CLI is installed, `hf models info <repo>` gives more detail.

Don't claim a benchmark number you haven't seen in a tool result or model card.

## 4. Recommend

Give one pick and one alternative with the trade-off, plus how to load it in the user's stack (the library call or `hf download <repo>`). If the requirements conflict (e.g. "best quality" and "runs on a laptop CPU"), say so and give the best option for each.
