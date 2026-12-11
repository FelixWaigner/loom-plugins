---
name: dataset-check
description: Check a dataset before training on it (size, splits, columns, label balance, empty or duplicate examples, leakage between splits, licence). Use before training or evaluating on a dataset, or when the user asks whether a dataset is good.
---

# Checking a dataset

Use the Hugging Face Hub tools (`ml__dataset_overview`, `ml__dataset_rows`, `ml__dataset_stats`, `ml__dataset_search`); they read the Hub's dataset viewer, so nothing is downloaded. For files in the project, load them with pandas or `datasets` in a small script instead.

1. **Overview** (`dataset_overview`): configs and splits with sizes, columns and types, class names, licence, gated or not. Is there a test split? If not, plan one (and keep it fixed).
2. **Examples** (`dataset_rows`): read 10–20 rows from different offsets. Do inputs and labels make sense? Language, length, formatting, HTML or boilerplate, truncated texts?
3. **Statistics** (`dataset_stats`): label balance, missing values, text lengths (min, mean, max), outliers. Very long examples cost memory; very short ones may be noise.
4. **Leakage and duplicates**: search the training split for a few test examples (`dataset_search`) or compare hashes in a script. Duplicates between train and test inflate results.
5. **Licence and use**: say whether the licence allows what the user wants (e.g. commercial use), and whether the dataset is gated.

Report in a few lines: what it is, how big, how balanced, problems found, whether you'd use it, and what you'd fix (filter, dedupe, re-split, rebalance) before training.
