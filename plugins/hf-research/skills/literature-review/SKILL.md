---
name: literature-review
description: Research what is known about a topic from papers on Hugging Face (prior work, state of the art, related work, "what are the best methods for X"). Use when the user asks for literature, a survey, related work, or how others solved a problem.
---

# Literature review

You have the `hf__*` tools of the Hugging Face Research plugin (in Claude Code they are named `mcp__loom__hf__*`). Hugging Face's paper index took over Papers with Code: it links papers to their code, models and datasets.

## 1. Pin down the question

Restate the topic in one sentence. Note what would change the answer: the time range, the setting (e.g. "on-device", "low-resource languages"), and whether the user wants an overview or a recommendation. Ask only if the request is too broad to search, otherwise state your reading and go.

## 2. Search wide, then narrow

- Run `hf__search_papers` with **3–5 phrasings**: the user's words, the field's technical term, the names of known methods, and a broader term. One query misses most of the field.
- For recent work, also run `hf__trending_papers` with `sort: "publishedAt"` for the last month (`month: "YYYY-MM"`), or `sort: "trending"`.
- Merge the results by arXiv id. Keep a short list of 8–15 papers. Rank them by relevance first, then by recency and community attention (upvotes, GitHub stars). Don't rank by upvotes alone, because older foundational papers have few.

## 3. Read the important ones

- Call `hf__paper` for each paper on the short list. It returns the abstract, the AI summary, keywords, the GitHub repository and how many models and datasets use the paper.
- For the 3–5 most relevant papers, call `hf__read_paper` and read the method, the results tables and the limitations. Page through with `offset` / `nextOffset`. Don't summarise a paper you have only seen the abstract of as if you had read it.
- Note each paper's main idea, what it is evaluated on, its key number(s) and its stated limits.

## 4. Write it up

Structure:

1. **Answer first**: two or three sentences on the state of the art and what you would recommend.
2. **Approaches**: group the papers by approach, not by paper. For each group give the idea, the representative papers and the trade-offs.
3. **Comparison table**: paper, year, approach, benchmark result(s), code (yes/no, stars).
4. **Open problems and gaps**.
5. **Sources**: every paper as `Title (arXiv:ID), https://huggingface.co/papers/ID`.

Rules:

- Cite every claim with an arXiv id. Never invent a paper, an author or a number: if a tool didn't return it, don't state it.
- Say how you searched (queries, date) and that the index covers papers submitted to Hugging Face, not all of arXiv.
- Mark numbers taken from different benchmarks or setups as not directly comparable.

If the user wants to keep the review, write it to a Markdown file in the project (e.g. `research/<topic>.md`) and say where.
