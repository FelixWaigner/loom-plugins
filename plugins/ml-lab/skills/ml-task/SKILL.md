---
name: ml-task
description: The whole workflow for a machine learning task in this project (train, fine-tune or evaluate a model) from goal to result, with local smoke tests and paid cloud jobs only after the user agreed. Use when the user wants a model trained, fine-tuned, compared or evaluated.
---

# An ML task, end to end

Tools: the `ml__*` tools of the Hugging Face Hub plugin (in Claude Code `mcp__loom__ml__*`), and its `hf__*` tools for papers, models and datasets (`mcp__loom__hf__*`).

## 1. Pin down the goal
- Task (e.g. text classification, instruction tuning, ASR), input and output, language.
- Data: a Hub dataset, files in the project, or to be found.
- Metric and target: what number counts as success, measured on which split.
- Limits: budget (see `job_hardware` for what is left today), time, where the model may be published.
Ask one short question when one of these is open and matters; otherwise write your assumptions down and go on.

## 2. Find out what exists
- Papers and strong baselines for the task (`hf__search_papers`, `hf__paper`), models already fine-tuned for it (`hf__search_models`), datasets (`hf__search_datasets`).
- Prefer a fine-tune of an existing, well-used model over training from scratch. Prefer small models that reach the target.

## 3. Check the data
Load the `dataset-check` skill. Never train on data you haven't looked at.

## 4. Baseline
A simple baseline first (majority class, zero-shot with an existing model, or the pretrained model without tuning), evaluated with the same script and metric. It tells you whether training helped.

## 5. Script, then a local smoke test
- One script per experiment, a uv script with a PEP 723 header (see `hf-jobs`), with `argparse` options for model, dataset, epochs, sample limit and output repo.
- Run it locally with a tiny subset (`--max-samples 200 --max-steps 10` or similar): `uv run train.py ...`. Fix everything that breaks here; it's free.

## 6. The cloud run (costs money)
- `run_job` with `dry_run: true` gives the worst-case cost. Tell the user: hardware, timeout, worst case, what the job will produce, where it will be pushed.
- Start it only after the user said yes. Then `job_status` / `job_logs` until it ends; report progress in a line or two.
- Cancel (`cancel_job`) when the loss is NaN, it's clearly stuck, or it will obviously miss the target.

## 7. Evaluate and report
- The metric on the held-out split, next to the baseline. Look at some errors, not just the number.
- Write the run to `EXPERIMENTS.md`: date, script and settings, hardware, real cost (`job_status`), result, Hub link.
- Suggest the next step only if it is likely to help.

## Rules
- Never start a paid job without the user's yes. Never raise their budget.
- Push to the Hub as private unless the user wants it public; never overwrite a repository you didn't create in this task without asking.
- The same failure three times: stop and explain.
