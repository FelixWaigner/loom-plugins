---
name: hf-jobs
description: How to write a script that runs as a Hugging Face Job (uv script, PEP 723 dependencies, secrets, saving results to the Hub) and how to choose hardware and timeout. Use before calling run_job.
---

# Scripts for Hugging Face Jobs

`run_job` runs a Python script of this project with `hf jobs uv run` on Hugging Face's machines. The machine starts empty and is thrown away when the script ends.

## The script
Put the dependencies in a PEP 723 header so the same file runs locally (`uv run train.py`) and in the job:

```python
# /// script
# requires-python = ">=3.10"
# dependencies = [
#   "torch",
#   "transformers>=4.46",
#   "datasets",
#   "accelerate",
#   "trackio",
# ]
# ///
import argparse, os
```

- Read options with `argparse`; never hardcode the user's names, paths or tokens.
- `HF_TOKEN` is passed as a secret (`run_job` does that by default): `huggingface_hub`, `datasets` and `transformers` pick it up from the environment.
- **Save everything that matters to the Hub before the script ends**: the model (`trainer.push_to_hub()` or `model.push_to_hub(repo, private=True)`), and the metrics (in the model card or a `results.json` uploaded with `huggingface_hub.upload_file`). Files left on the machine are lost.
- Push checkpoints during long runs (`hub_strategy="every_save"`) so a timeout doesn't lose everything.
- Print progress (loss, steps, eval results) to stdout: that is what `job_logs` shows.
- Fail fast: check the dataset columns and the GPU (`torch.cuda.is_available()`) at the start.

## Hardware
`job_hardware` lists every flavor with its price per hour. Rough guide:
- `cpu-basic` / `cpu-upgrade`: data preparation, evaluation of small models, sklearn.
- `t4-small` (16 GB): small models (≤ 1B) and LoRA on small models, cheap.
- `l4x1` (24 GB) or `a10g-small` / `a10g-large` (24 GB): LoRA on 1–8B models in bf16/4-bit, full fine-tunes up to ~1B.
- `a100-large` (80 GB), `h200`: bigger models or full fine-tunes of several billion parameters. Expensive: only when the smaller ones can't do it.
- Multi-GPU flavors need code that uses them (`accelerate launch`, FSDP); don't pick them for a single-GPU script.

## Timeout
The timeout is the most the job can cost. Estimate the run time from the smoke test (seconds per step × steps), add 30–50 % for model download and evaluation, and use that. A job stopped by the timeout is billed in full and keeps only what it already pushed.

## Calling run_job
- `script`: path in the project; `args`: the script's options; `flavor`, `timeout` (like `"45m"`, `"2h"`).
- `dry_run: true` first, tell the user the worst-case cost, start only after they agree.
- `env` for plain settings, never for secrets.
