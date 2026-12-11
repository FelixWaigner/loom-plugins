# Hugging Face Hub

A Loom plugin with a machine learning chat that does the work. Tell it what you want to train or evaluate. It looks at the data on the Hugging Face Hub, writes the training and evaluation scripts into your project, tries them on your Mac on a tiny subset, and runs them on cloud GPUs as [Hugging Face Jobs](https://huggingface.co/docs/huggingface_hub/guides/jobs), within a daily budget you set.

## What you get

- **A Hugging Face Hub chat**: in a project, New… → Hugging Face Hub chat. Loom starts your own agent (Claude Code, Codex, Antigravity, …) in the project folder and shows it as a chat that works like an ML engineer: goal, data check, baseline, local smoke test, cloud run, evaluation, and a log in `EXPERIMENTS.md`.
- **Tools for every agent**, from a small MCP server named `ml`:
  - `ml__dataset_overview`, `ml__dataset_rows`, `ml__dataset_stats`, `ml__dataset_search`: look at a Hub dataset without downloading it
  - `ml__job_hardware`: cloud hardware with prices, and how much of today's budget is left
  - `ml__run_job`: run a script of the project as a Hugging Face Job (`dry_run` prices it first)
  - `ml__list_jobs`, `ml__job_status`, `ml__job_logs`, `ml__cancel_job`
- **Skills**: `ml-task` (the whole workflow), `dataset-check`, `fine-tune` (TRL SFT/LoRA, classifiers) and `hf-jobs` (scripts, hardware, timeouts).

It works well together with the Hugging Face Research plugin, which adds papers and model search.

## Cloud jobs cost money

Hugging Face Jobs are billed to your Hugging Face account by the minute (a T4 GPU is about $0.40 an hour, an A100 about $2.50). The plugin keeps that under your control:

- **Off until you set a daily budget** under Settings → Plugins → Hugging Face Hub.
- Every job needs a timeout, and its worst case (price × timeout) must fit what's left of today's budget. When a job ends, its real cost counts instead.
- The chat tells you hardware, timeout and worst-case cost and waits for your yes before it starts a job.

The budget is counted on this Mac (in `~/.cache/loom-ml-lab/spend.json`), for jobs started through this plugin. Jobs you start elsewhere don't count against it, and Hugging Face's own billing is what you actually pay.

## Requirements

- Node.js 18 or newer (`brew install node`).
- For cloud jobs: the Hugging Face CLI (`brew install hf`), a Hugging Face account with billing set up (Jobs need a Pro account or an organisation with credits), and a login (`hf auth login`) or a token with write access under Settings → Plugins → Hugging Face Hub.
- For local smoke tests: [uv](https://docs.astral.sh/uv/) (`brew install uv`).

Looking at datasets needs none of these and no account.

The Hugging Face name and logo are trademarks of Hugging Face, Inc. This plugin is not made or endorsed by Hugging Face.
