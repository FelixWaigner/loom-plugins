---
name: paper-to-code
description: Find and evaluate the implementation of a paper (official code, checkpoints, datasets, demos) and get it running. Use when the user names a paper or method and wants code, weights, a reproduction, or to use it in their project.
---

# From paper to code

You have the `hf__*` tools of the Hugging Face Research plugin (in Claude Code: `mcp__loom__hf__*`).

## 1. Identify the paper

If you got a title or a method name, find its arXiv id with `hf__search_papers`. Confirm it is the right paper (title, authors, year) before going on. If several fit, say which one you picked and why.

## 2. Collect what exists

- `hf__paper`: its GitHub repository and stars, project page, and the counts of models, datasets and Spaces.
- `hf__paper_artifacts`: the checkpoints (models), datasets and demos (Spaces) that cite it. Prefer those from the authors' organisation.
- If there's no GitHub repository listed, search for one. With the GitHub CLI: `gh search repos "<title or method>" --sort stars --limit 10`. Check the README mentions the paper.
- `hf__search_models` with `filter: "arxiv:<id>"` finds more checkpoints, including quantised ones (add `gguf` to the query for those).

## 3. Judge it

For each candidate give: official or third-party, the licence, the last update, the stars or downloads, and whether it has weights or only code. Flag:

- code without weights (you would need to train)
- a non-commercial licence when the user's use may be commercial
- a repository untouched for years, or one with open issues saying results don't reproduce

## 4. Make it run (when asked)

- Read the repository's README and requirements before running anything.
- Prefer the smallest checkpoint for a first run. Check the hardware it needs (GPU memory, CUDA, Apple Silicon support) against what the user has.
- Download models with `hf download <repo>` (if the `hf` CLI is installed) or the library's `from_pretrained`.
- Put new code in the project in a way the user can review. Don't install system-wide packages without asking.

## 5. Report

A short table of what exists (official code, weights, datasets, demo), your recommendation, and the exact commands to try it. Cite the paper as `arXiv:ID` with its Hugging Face link.
