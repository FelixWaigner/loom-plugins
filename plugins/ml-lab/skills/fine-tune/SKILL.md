---
name: fine-tune
description: Recipes for fine-tuning language models with TRL (SFT, LoRA/QLoRA) and classifiers with transformers, sized for Hugging Face Jobs. Use when the user wants to adapt a pretrained model to their data.
---

# Fine-tuning recipes

Pick the smallest model that can reach the target; try LoRA before a full fine-tune.

## Chat / instruction models: TRL SFT with LoRA

```python
# /// script
# dependencies = ["trl>=0.12", "peft", "transformers>=4.46", "datasets", "accelerate", "torch"]
# ///
import argparse
from datasets import load_dataset
from peft import LoraConfig
from trl import SFTConfig, SFTTrainer

p = argparse.ArgumentParser()
p.add_argument("--model", default="Qwen/Qwen2.5-0.5B-Instruct")
p.add_argument("--dataset", required=True)
p.add_argument("--output-repo", required=True)
p.add_argument("--max-samples", type=int, default=0)
p.add_argument("--epochs", type=float, default=1)
p.add_argument("--max-steps", type=int, default=-1)
a = p.parse_args()

ds = load_dataset(a.dataset, split="train")
if a.max_samples:
    ds = ds.select(range(min(a.max_samples, len(ds))))
split = ds.train_test_split(test_size=0.05, seed=0)

trainer = SFTTrainer(
    model=a.model,
    train_dataset=split["train"],
    eval_dataset=split["test"],
    peft_config=LoraConfig(r=16, lora_alpha=32, lora_dropout=0.05, target_modules="all-linear", task_type="CAUSAL_LM"),
    args=SFTConfig(
        output_dir="out",
        num_train_epochs=a.epochs,
        max_steps=a.max_steps,
        per_device_train_batch_size=4,
        gradient_accumulation_steps=4,
        learning_rate=2e-4,
        bf16=True,
        logging_steps=10,
        eval_strategy="steps",
        eval_steps=200,
        save_steps=200,
        push_to_hub=True,
        hub_model_id=a.output_repo,
        hub_private_repo=True,
        hub_strategy="every_save",
    ),
)
trainer.train()
trainer.push_to_hub()
```

- The dataset needs a `messages` column (list of `{role, content}`) or `prompt`/`completion`, or `text`. Convert other formats with `ds.map` first.
- `bf16=True` needs an Ampere GPU (L4, A10G, A100, H100/H200); on a T4 use `fp16=True`.
- Memory: LoRA on a 7–8B model in bf16 needs ~24 GB with batch 1–2 and gradient checkpointing (`gradient_checkpointing=True`); QLoRA (4-bit, `bitsandbytes`) fits it on 16 GB.
- Locally on a Mac (no CUDA): smoke test with a tiny model (e.g. `Qwen/Qwen2.5-0.5B-Instruct`), `--max-steps 5`, and without `bf16`.

## Classifiers: transformers Trainer

- `AutoModelForSequenceClassification.from_pretrained(model, num_labels=..., id2label=..., label2id=...)`, tokenize with truncation, `Trainer` with `compute_metrics` (accuracy, macro F1 via `evaluate` or sklearn).
- Good starting models: `answerdotai/ModernBERT-base` (English), `deepset/gbert-base` (German), `FacebookAI/xlm-roberta-base` (many languages).
- Report per-class F1 when classes are imbalanced.

## Evaluation
Always evaluate the base model (or baseline) with the same code and split, and report both. For generative models, look at sample outputs as well as the loss.
