#!/usr/bin/env node
// Paper MCP server of the "Hugging Face Hub" Loom plugin: papers on the
// Hugging Face Hub (which took over Papers with Code), their code, models and
// datasets, and model/dataset search. Talks MCP over stdio (one JSON message
// per line) and needs nothing but Node 18 or newer.
//
// A token raises Hugging Face's rate limits: HF_TOKEN (the plugin's setting),
// else the one `hf auth login` saved. Without one, everything works
// anonymously.

import { readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { createInterface } from 'node:readline'

const HUB = (process.env.HF_ENDPOINT || 'https://huggingface.co').replace(/\/+$/, '')
const VERSION = '0.1.0'
const TIMEOUT_MS = 30_000

function token() {
  if (process.env.HF_TOKEN) return process.env.HF_TOKEN.trim()
  const home = process.env.HF_HOME || join(homedir(), '.cache', 'huggingface')
  try {
    return readFileSync(join(home, 'token'), 'utf8').trim()
  } catch {
    return ''
  }
}

class UserError extends Error {}

async function get(path, { text = false } = {}) {
  const t = token()
  let res
  try {
    res = await fetch(`${HUB}${path}`, {
      headers: { ...(t ? { authorization: `Bearer ${t}` } : {}), 'user-agent': `loom-hugging-face-hub/${VERSION}` },
      signal: AbortSignal.timeout(TIMEOUT_MS)
    })
  } catch (e) {
    throw new UserError(`Couldn’t reach Hugging Face (${e.name === 'TimeoutError' ? 'no answer within 30 s' : e.message}). Check the internet connection.`)
  }
  if (res.status === 404) return null
  if (res.status === 429) throw new UserError('Hugging Face says: too many requests. Wait a minute, or add a token in Loom under Settings → Plugins → Hugging Face Hub.')
  if (res.status === 401) throw new UserError('Hugging Face refused the token. Check it under Settings → Plugins → Hugging Face Hub, or remove it to search anonymously.')
  if (!res.ok) throw new UserError(`Hugging Face answered ${res.status} for ${path.split('?')[0]}.`)
  return text ? res.text() : res.json()
}

// ---------------------------------------------------------------- shapes

const ARXIV_RE = /^(?:arxiv:|https?:\/\/(?:arxiv\.org\/(?:abs|pdf|html)|huggingface\.co\/papers)\/)?(\d{4}\.\d{4,5})(?:v\d+)?(?:\.pdf)?\/?$/i

function arxivId(raw) {
  const m = ARXIV_RE.exec(String(raw ?? '').trim())
  if (!m) throw new UserError(`“${raw}” isn’t an arXiv id like 2410.15959 (an arXiv or Hugging Face paper link works too).`)
  return m[1]
}

const clamp = (v, lo, hi, dflt) => {
  const n = Number(v)
  return Number.isFinite(n) ? Math.min(hi, Math.max(lo, Math.round(n))) : dflt
}

const names = (authors, max = 6) => {
  const all = (authors ?? []).map((a) => a.name).filter(Boolean)
  return all.length > max ? [...all.slice(0, max), `+${all.length - max} more`] : all
}

const links = (id, p = {}) => ({
  huggingface: `${HUB}/papers/${id}`,
  arxiv: `https://arxiv.org/abs/${id}`,
  pdf: `https://arxiv.org/pdf/${id}`,
  ...(p.githubRepo ? { github: p.githubRepo } : {}),
  ...(p.projectPage ? { project: p.projectPage } : {})
})

// a paper in a list: enough to choose, short enough for many
function brief(p, extra = {}) {
  return {
    id: p.id,
    title: (p.title ?? '').replace(/\s+/g, ' ').trim(),
    published: (p.publishedAt ?? '').slice(0, 10),
    authors: names(p.authors, 4),
    upvotes: p.upvotes ?? 0,
    ...(p.githubRepo ? { github: p.githubRepo, githubStars: p.githubStars ?? 0 } : {}),
    summary: p.ai_summary || (p.summary ?? '').replace(/\s+/g, ' ').trim().slice(0, 400),
    ...(p.ai_keywords?.length ? { keywords: p.ai_keywords.slice(0, 8) } : {}),
    ...extra
  }
}

const repoBrief = (r, kind) => ({
  id: r.id,
  url: `${HUB}/${kind === 'model' ? '' : `${kind}s/`}${r.id}`,
  ...(r.downloads !== undefined ? { downloads: r.downloads } : {}),
  likes: r.likes ?? 0,
  ...(r.pipeline_tag ? { task: r.pipeline_tag } : {}),
  ...(r.cardData?.short_description ? { description: r.cardData.short_description } : {}),
  ...(r.lastModified ? { updated: r.lastModified.slice(0, 10) } : {}),
  ...(licenseOf(r) ? { license: licenseOf(r) } : {})
})

const licenseOf = (r) => (r.tags ?? []).find((t) => t.startsWith('license:'))?.slice(8) ?? r.cardData?.license ?? ''

// ---------------------------------------------------------------- tools

const TOOLS = [
  {
    name: 'search_papers',
    description:
      'Search research papers on Hugging Face (the papers index that replaced Papers with Code) by topic, method or title. Returns arXiv ids, titles, dates, upvotes and a short summary. Use several phrasings for a thorough search.',
    inputSchema: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'what to look for, e.g. "speculative decoding" or a paper title' },
        limit: { type: 'number', description: 'how many results, 1–50 (default 15)' }
      },
      required: ['query']
    },
    async run({ query, limit }) {
      const q = String(query ?? '').trim()
      if (!q) throw new UserError('Give a query.')
      const list = (await get(`/api/papers/search?q=${encodeURIComponent(q)}&limit=${clamp(limit, 1, 50, 15)}`)) ?? []
      return { query: q, papers: list.map((r) => brief({ ...r.paper, title: r.title ?? r.paper?.title, summary: r.summary ?? r.paper?.summary })) }
    }
  },
  {
    name: 'trending_papers',
    description:
      'Papers featured on Hugging Face Daily Papers: what the ML community is reading now. Sort by trending (default) or by date, optionally for a day (YYYY-MM-DD), week (YYYY-Www) or month (YYYY-MM). Includes GitHub repositories and stars where known.',
    inputSchema: {
      type: 'object',
      properties: {
        sort: { type: 'string', enum: ['trending', 'publishedAt'], description: 'default trending' },
        date: { type: 'string', description: 'a day, YYYY-MM-DD' },
        week: { type: 'string', description: 'a week, YYYY-Www' },
        month: { type: 'string', description: 'a month, YYYY-MM' },
        limit: { type: 'number', description: '1–100 (default 20)' }
      }
    },
    async run({ sort, date, week, month, limit }) {
      const params = new URLSearchParams({ limit: String(clamp(limit, 1, 100, 20)), sort: sort === 'publishedAt' ? 'publishedAt' : 'trending' })
      if (date && /^\d{4}-\d{2}-\d{2}$/.test(date)) params.set('date', date)
      if (week && /^\d{4}-W\d{2}$/.test(week)) params.set('week', week)
      if (month && /^\d{4}-\d{2}$/.test(month)) params.set('month', month)
      const list = (await get(`/api/daily_papers?${params}`)) ?? []
      return { papers: list.map((d) => brief(d.paper, d.numComments ? { comments: d.numComments } : {})) }
    }
  },
  {
    name: 'paper',
    description:
      'Everything Hugging Face knows about one paper: abstract, AI summary and keywords, authors, upvotes, its GitHub repository and project page, and how many models, datasets and Spaces use it (with the top ones).',
    inputSchema: {
      type: 'object',
      properties: { id: { type: 'string', description: 'arXiv id (e.g. 2410.15959) or an arXiv / Hugging Face paper link' } },
      required: ['id']
    },
    async run({ id: raw }) {
      const id = arxivId(raw)
      const p = await get(`/api/papers/${id}`)
      if (!p) throw new UserError(`Hugging Face has no page for arXiv ${id} yet. Papers appear there once someone submits or links them; try search_papers, or read it on https://arxiv.org/abs/${id}.`)
      const top = (list, kind) => (list ?? []).slice(0, 5).map((r) => repoBrief(r, kind))
      return {
        id,
        title: (p.title ?? '').replace(/\s+/g, ' ').trim(),
        published: (p.publishedAt ?? '').slice(0, 10),
        authors: names(p.authors, 20),
        upvotes: p.upvotes ?? 0,
        abstract: (p.summary ?? '').replace(/\s+/g, ' ').trim(),
        ...(p.ai_summary ? { aiSummary: p.ai_summary } : {}),
        ...(p.ai_keywords?.length ? { keywords: p.ai_keywords } : {}),
        ...(p.githubRepo ? { githubStars: p.githubStars ?? 0 } : {}),
        links: links(id, p),
        uses: {
          models: p.numTotalModels ?? 0,
          datasets: p.numTotalDatasets ?? 0,
          spaces: p.numTotalSpaces ?? 0,
          topModels: top(p.linkedModels, 'model'),
          topDatasets: top(p.linkedDatasets, 'dataset'),
          topSpaces: top(p.linkedSpaces, 'space')
        }
      }
    }
  },
  {
    name: 'paper_artifacts',
    description:
      'Models, datasets and Spaces on the Hugging Face Hub that cite a paper (its implementations, checkpoints, benchmarks and demos), most downloaded or liked first.',
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'string', description: 'arXiv id or paper link' },
        limit: { type: 'number', description: 'per kind, 1–50 (default 10)' }
      },
      required: ['id']
    },
    async run({ id: raw, limit }) {
      const id = arxivId(raw)
      const n = clamp(limit, 1, 50, 10)
      const r = (await get(`/api/arxiv/${id}/repos`)) ?? {}
      const rank = (list, key) => [...(list ?? [])].sort((a, b) => (b[key] ?? 0) - (a[key] ?? 0))
      return {
        id,
        models: rank(r.models, 'downloads').slice(0, n).map((m) => repoBrief(m, 'model')),
        datasets: rank(r.datasets, 'downloads').slice(0, n).map((d) => repoBrief(d, 'dataset')),
        spaces: rank(r.spaces, 'likes').slice(0, n).map((s) => repoBrief(s, 'space')),
        totals: { models: r.models?.length ?? 0, datasets: r.datasets?.length ?? 0, spaces: r.spaces?.length ?? 0 }
      }
    }
  },
  {
    name: 'read_paper',
    description:
      'The full text of a paper as Markdown (converted from arXiv), in parts. Start at offset 0; the answer says where the next part starts. Use it to read methods, results and limitations instead of relying on the abstract.',
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'string', description: 'arXiv id or paper link' },
        offset: { type: 'number', description: 'character to start at (default 0)' },
        max_chars: { type: 'number', description: '2000–60000 (default 20000)' }
      },
      required: ['id']
    },
    async run({ id: raw, offset, max_chars }) {
      const id = arxivId(raw)
      const text = await get(`/papers/${id}.md`, { text: true })
      if (text === null) throw new UserError(`No full text for arXiv ${id} on Hugging Face. Try https://arxiv.org/abs/${id}.`)
      const start = clamp(offset, 0, text.length, 0)
      const size = clamp(max_chars, 2000, 60000, 20000)
      const part = text.slice(start, start + size)
      const next = start + part.length
      return { id, totalChars: text.length, offset: start, ...(next < text.length ? { nextOffset: next } : { done: true }), text: part }
    }
  },
  {
    name: 'search_models',
    description:
      'Search models on the Hugging Face Hub, e.g. to find a checkpoint for a task or the models built on a paper. Filter by task (pipeline tag, e.g. text-generation, image-classification) or by paper ("arxiv:2410.15959").',
    inputSchema: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'words in the model name' },
        task: { type: 'string', description: 'pipeline tag, e.g. text-generation' },
        filter: { type: 'string', description: 'a Hub tag, e.g. arxiv:2410.15959, license:mit, gguf' },
        sort: { type: 'string', enum: ['downloads', 'likes', 'trendingScore', 'lastModified'], description: 'default downloads' },
        limit: { type: 'number', description: '1–50 (default 15)' }
      }
    },
    run: (args) => searchRepos('models', 'model', args)
  },
  {
    name: 'search_datasets',
    description: 'Search datasets on the Hugging Face Hub by name, task or tag (e.g. "arxiv:2410.15959" for the datasets of a paper).',
    inputSchema: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'words in the dataset name' },
        filter: { type: 'string', description: 'a Hub tag, e.g. task_categories:question-answering or arxiv:…' },
        sort: { type: 'string', enum: ['downloads', 'likes', 'trendingScore', 'lastModified'], description: 'default downloads' },
        limit: { type: 'number', description: '1–50 (default 15)' }
      }
    },
    run: (args) => searchRepos('datasets', 'dataset', args)
  }
]

async function searchRepos(path, kind, { query, task, filter, sort, limit }) {
  const params = new URLSearchParams({ limit: String(clamp(limit, 1, 50, 15)), sort: ['likes', 'trendingScore', 'lastModified'].includes(sort) ? sort : 'downloads', direction: '-1', full: 'true' })
  if (query) params.set('search', String(query))
  if (task) params.set('pipeline_tag', String(task))
  if (filter) params.set('filter', String(filter))
  if (!query && !task && !filter) throw new UserError('Give a query, a task or a filter.')
  const list = (await get(`/api/${path}?${params}`)) ?? []
  return { [path]: list.map((r) => repoBrief(r, kind)) }
}

// ---------------------------------------------------------------- MCP over stdio

const send = (msg) => process.stdout.write(`${JSON.stringify(msg)}\n`)

async function handle(msg) {
  const { id, method, params = {} } = msg
  const reply = (result) => send({ jsonrpc: '2.0', id, result })
  switch (method) {
    case 'initialize':
      return reply({
        protocolVersion: typeof params.protocolVersion === 'string' ? params.protocolVersion : '2025-06-18',
        capabilities: { tools: {} },
        serverInfo: { name: 'hugging-face-papers', version: VERSION },
        instructions:
          'Papers, code, models and datasets on Hugging Face. Find papers with search_papers (several phrasings) or trending_papers, read them with paper and read_paper, and find implementations with paper_artifacts, search_models and search_datasets. Cite papers by arXiv id with their links.'
      })
    case 'ping':
      return reply({})
    case 'tools/list':
      return reply({ tools: TOOLS.map(({ name, description, inputSchema }) => ({ name, description, inputSchema })) })
    case 'tools/call': {
      const tool = TOOLS.find((t) => t.name === params.name)
      if (!tool) return send({ jsonrpc: '2.0', id, error: { code: -32602, message: `unknown tool ${params.name}` } })
      try {
        const result = await tool.run(params.arguments ?? {})
        return reply({ content: [{ type: 'text', text: JSON.stringify(result, null, 1) }] })
      } catch (e) {
        const text = e instanceof UserError ? e.message : `Something went wrong: ${e.message}`
        return reply({ content: [{ type: 'text', text }], isError: true })
      }
    }
    default:
      if (id !== undefined && id !== null) send({ jsonrpc: '2.0', id, error: { code: -32601, message: `method not found: ${method}` } })
  }
}

const rl = createInterface({ input: process.stdin, crlfDelay: Infinity })
rl.on('line', (line) => {
  if (!line.trim()) return
  let msg
  try {
    msg = JSON.parse(line)
  } catch {
    return send({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'parse error' } })
  }
  void handle(msg)
})
rl.on('close', () => process.exit(0))
