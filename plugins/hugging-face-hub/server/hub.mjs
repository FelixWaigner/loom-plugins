#!/usr/bin/env node
// MCP server of the "Hugging Face Hub" Loom plugin: look at datasets on the Hugging
// Face Hub without downloading them, and run training or evaluation scripts
// as Hugging Face Jobs (cloud CPUs and GPUs) within a daily budget the user
// set. Talks MCP over stdio (one JSON message per line) and needs Node 18 or
// newer; running jobs also needs the `hf` CLI.
//
// Jobs cost money, so they are off until the user sets a daily budget
// (DAILY_BUDGET_USD, the plugin's setting). Every job needs a timeout, and
// its worst case (price × timeout) is counted against the budget until it
// ends; then what it really ran counts.

import { execFile } from 'node:child_process'
import { mkdirSync, readFileSync, realpathSync, statSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { createInterface } from 'node:readline'

const HUB = (process.env.HF_ENDPOINT || 'https://huggingface.co').replace(/\/+$/, '')
const VIEWER = (process.env.LOOM_HF_HUB_VIEWER || 'https://datasets-server.huggingface.co').replace(/\/+$/, '')
const HF_CLI = process.env.LOOM_HF_HUB_HF_CLI || 'hf'
const VERSION = '0.1.0'
const TIMEOUT_MS = 30_000
const MAX_JOB_SECONDS = 48 * 3600
const JOB_LABEL = 'loom-hugging-face-hub'
const SETTINGS_HINT = 'Settings → Plugins → Hugging Face Hub'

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

async function request(url, { method = 'GET', auth = true, text = false, timeout = TIMEOUT_MS } = {}) {
  const t = auth ? token() : ''
  let res
  try {
    res = await fetch(url, {
      method,
      headers: { ...(t ? { authorization: `Bearer ${t}` } : {}), 'user-agent': `loom-hugging-face-hub/${VERSION}` },
      signal: AbortSignal.timeout(timeout)
    })
  } catch (e) {
    if (e.name === 'TimeoutError' && text) return ''
    throw new UserError(`Couldn’t reach Hugging Face (${e.name === 'TimeoutError' ? 'no answer in time' : e.message}). Check the internet connection.`)
  }
  if (res.status === 401) throw new UserError(`Hugging Face needs a valid token for this. Log in with \`hf auth login\`, or add a token under ${SETTINGS_HINT}.`)
  if (res.status === 429) throw new UserError('Hugging Face says: too many requests. Wait a minute and try again.')
  if (!res.ok) {
    let detail = ''
    try {
      const body = await res.json()
      detail = body.error || body.message || ''
    } catch {
      // no JSON
    }
    if (res.status === 404) return { notFound: true, detail }
    throw new UserError(`Hugging Face answered ${res.status}${detail ? `: ${detail}` : ''}.`)
  }
  if (text) {
    // a log stream stays open: read what is there, then stop
    return readSome(res, timeout)
  }
  return res.json()
}

async function readSome(res, ms) {
  const reader = res.body.getReader()
  const decoder = new TextDecoder()
  let out = ''
  const deadline = Date.now() + ms
  try {
    for (;;) {
      const left = deadline - Date.now()
      if (left <= 0) break
      let chunk
      try {
        chunk = await Promise.race([reader.read(), new Promise((r) => setTimeout(() => r({ timeout: true }), left))])
      } catch {
        // the request's own time limit ended the stream: keep what came
        break
      }
      if (chunk.timeout || chunk.done) break
      out += decoder.decode(chunk.value, { stream: true })
    }
  } finally {
    reader.cancel().catch(() => {})
  }
  return out
}

const clamp = (v, lo, hi, dflt) => {
  const n = Number(v)
  return Number.isFinite(n) ? Math.min(hi, Math.max(lo, Math.round(n))) : dflt
}

const cut = (v, n = 500) => {
  if (typeof v === 'string') return v.length > n ? `${v.slice(0, n)}… (${v.length} chars)` : v
  if (Array.isArray(v)) return v.length > 20 ? [...v.slice(0, 20).map((x) => cut(x, n)), `… ${v.length} items`] : v.map((x) => cut(x, n))
  if (v && typeof v === 'object') {
    // images and audio come as URLs to temporary assets
    if (typeof v.src === 'string') return { src: v.src }
    return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, cut(x, n)]))
  }
  return v
}

const DATASET_RE = /^[\w.-]+(\/[\w.-]+)?$/

function datasetId(raw) {
  const id = String(raw ?? '')
    .trim()
    .replace(/^https?:\/\/(?:www\.)?huggingface\.co\/datasets\//, '')
    .replace(/\/+$/, '')
  if (!DATASET_RE.test(id)) throw new UserError(`“${raw}” isn’t a dataset id like stanfordnlp/imdb.`)
  return id
}

// ---------------------------------------------------------------- datasets

async function firstSplit(dataset, config, split) {
  if (config && split) return { config, split }
  const r = await request(`${VIEWER}/splits?dataset=${encodeURIComponent(dataset)}`)
  if (r.notFound) throw new UserError(`No dataset ${dataset} on the Hub, or the dataset viewer can’t read it.${r.detail ? ` (${r.detail})` : ''}`)
  const splits = (r.splits ?? []).filter((s) => !config || s.config === config)
  const pick = splits.find((s) => s.split === (split || 'train')) ?? splits[0]
  if (!pick) throw new UserError(`The dataset viewer lists no splits for ${dataset}${config ? ` (config ${config})` : ''}.`)
  return { config: pick.config, split: pick.split }
}

const datasetTools = [
  {
    name: 'dataset_overview',
    description:
      'What a dataset on the Hugging Face Hub contains, without downloading it: configs and splits with their sizes, the columns and their types (including class labels), licence, description and what the dataset viewer supports.',
    inputSchema: {
      type: 'object',
      properties: { dataset: { type: 'string', description: 'dataset id, e.g. stanfordnlp/imdb' } },
      required: ['dataset']
    },
    async run({ dataset: raw }) {
      const dataset = datasetId(raw)
      const [info, valid, card] = await Promise.all([
        request(`${VIEWER}/info?dataset=${encodeURIComponent(dataset)}`),
        request(`${VIEWER}/is-valid?dataset=${encodeURIComponent(dataset)}`),
        request(`${HUB}/api/datasets/${dataset}`)
      ])
      if (card.notFound && info.notFound) throw new UserError(`No dataset ${dataset} on the Hub (or it is private or gated and your token can’t read it).`)
      const configs = Object.entries(info.dataset_info ?? {}).map(([name, c]) => ({
        config: name,
        splits: Object.fromEntries(Object.entries(c.splits ?? {}).map(([s, v]) => [s, v.num_examples])),
        columns: Object.fromEntries(
          Object.entries(c.features ?? {}).map(([col, f]) => [col, f._type === 'ClassLabel' ? { classes: f.names } : f._type === 'Value' ? f.dtype : f._type ?? 'nested'])
        ),
        downloadBytes: c.download_size,
        sizeBytes: c.dataset_size
      }))
      const tags = card.tags ?? []
      return {
        dataset,
        url: `${HUB}/datasets/${dataset}`,
        ...(card.gated ? { gated: card.gated } : {}),
        license: tags.find((t) => t.startsWith('license:'))?.slice(8) ?? '',
        tasks: tags.filter((t) => t.startsWith('task_categories:')).map((t) => t.slice(16)),
        languages: tags.filter((t) => t.startsWith('language:')).map((t) => t.slice(9)),
        downloads: card.downloads,
        likes: card.likes,
        description: cut(((card.cardData?.pretty_name ? `${card.cardData.pretty_name}. ` : '') + (card.description ?? '')).replace(/\s+/g, ' ').trim(), 800),
        configs,
        viewer: valid.notFound ? {} : valid,
        ...(configs.length ? {} : { note: 'The dataset viewer has no details for this dataset (it may need a loading script or be too new). Read its card or load a sample with the datasets library.' })
      }
    }
  },
  {
    name: 'dataset_rows',
    description: 'Rows of a dataset split, read through the Hub’s dataset viewer (long texts are shortened). Use it to see what examples really look like before training on them.',
    inputSchema: {
      type: 'object',
      properties: {
        dataset: { type: 'string', description: 'dataset id' },
        config: { type: 'string', description: 'config (default: the first)' },
        split: { type: 'string', description: 'split (default: train, else the first)' },
        offset: { type: 'number', description: 'first row (default 0)' },
        length: { type: 'number', description: 'rows, 1–50 (default 10)' }
      },
      required: ['dataset']
    },
    async run({ dataset: raw, config, split, offset, length }) {
      const dataset = datasetId(raw)
      const s = await firstSplit(dataset, config, split)
      const q = new URLSearchParams({ dataset, config: s.config, split: s.split, offset: String(clamp(offset, 0, 1e9, 0)), length: String(clamp(length, 1, 50, 10)) })
      const r = await request(`${VIEWER}/rows?${q}`)
      if (r.notFound) throw new UserError(`The dataset viewer can’t show rows of ${dataset} (${s.config}/${s.split}).${r.detail ? ` ${r.detail}` : ''}`)
      return { dataset, ...s, totalRows: r.num_rows_total, rows: (r.rows ?? []).map((x) => ({ row: x.row_idx, ...cut(x.row) })) }
    }
  },
  {
    name: 'dataset_stats',
    description:
      'Column statistics of a dataset split from the Hub’s dataset viewer: class balance, missing values, text lengths, numeric ranges. Use it to spot imbalance, empty fields and outliers.',
    inputSchema: {
      type: 'object',
      properties: {
        dataset: { type: 'string', description: 'dataset id' },
        config: { type: 'string' },
        split: { type: 'string', description: 'default train' }
      },
      required: ['dataset']
    },
    async run({ dataset: raw, config, split }) {
      const dataset = datasetId(raw)
      const s = await firstSplit(dataset, config, split)
      const r = await request(`${VIEWER}/statistics?${new URLSearchParams({ dataset, config: s.config, split: s.split })}`)
      if (r.notFound) throw new UserError(`No statistics for ${dataset} (${s.config}/${s.split}). The viewer computes them only for some datasets.`)
      return {
        dataset,
        ...s,
        rows: r.num_examples,
        ...(r.partial ? { partial: 'computed on the first part of the split only' } : {}),
        columns: (r.statistics ?? []).map((c) => {
          const st = { ...c.column_statistics }
          if (st.histogram) delete st.histogram
          if (st.frequencies && Object.keys(st.frequencies).length > 30) st.frequencies = `${Object.keys(st.frequencies).length} values`
          return { column: c.column_name, type: c.column_type, ...st }
        })
      }
    }
  },
  {
    name: 'dataset_search',
    description: 'Full-text search in one split of a dataset (where the dataset viewer supports it), e.g. to find examples of a class or check for leaked test items.',
    inputSchema: {
      type: 'object',
      properties: {
        dataset: { type: 'string' },
        query: { type: 'string' },
        config: { type: 'string' },
        split: { type: 'string' },
        length: { type: 'number', description: '1–50 (default 10)' }
      },
      required: ['dataset', 'query']
    },
    async run({ dataset: raw, query, config, split, length }) {
      const dataset = datasetId(raw)
      if (!String(query ?? '').trim()) throw new UserError('Give a query.')
      const s = await firstSplit(dataset, config, split)
      const r = await request(`${VIEWER}/search?${new URLSearchParams({ dataset, config: s.config, split: s.split, query: String(query), offset: '0', length: String(clamp(length, 1, 50, 10)) })}`)
      if (r.notFound) throw new UserError(`Search isn’t available for ${dataset} (${s.config}/${s.split}).`)
      return { dataset, ...s, matches: r.num_rows_total, rows: (r.rows ?? []).map((x) => ({ row: x.row_idx, ...cut(x.row) })) }
    }
  }
]

// ---------------------------------------------------------------- budget

const STATE_FILE = join(process.env.LOOM_HF_HUB_STATE_DIR || join(homedir(), '.cache', 'loom-hugging-face-hub'), 'spend.json')

function readLedger() {
  try {
    const v = JSON.parse(readFileSync(STATE_FILE, 'utf8'))
    return Array.isArray(v.jobs) ? v : { jobs: [] }
  } catch {
    return { jobs: [] }
  }
}

function writeLedger(ledger) {
  mkdirSync(dirname(STATE_FILE), { recursive: true })
  // a month is enough to answer "today"
  const keep = Date.now() - 31 * 86400_000
  writeFileSync(STATE_FILE, JSON.stringify({ jobs: ledger.jobs.filter((j) => j.at > keep) }, null, 1))
}

const today = () => new Date().toLocaleDateString('sv-SE')

function budget() {
  const raw = (process.env.DAILY_BUDGET_USD ?? '').trim().replace(',', '.')
  const limit = raw ? Number(raw) : 0
  const ledger = readLedger()
  const mine = ledger.jobs.filter((j) => new Date(j.at).toLocaleDateString('sv-SE') === today())
  const spent = mine.reduce((sum, j) => sum + (j.actualUsd ?? j.maxUsd), 0)
  return {
    dailyBudgetUsd: Number.isFinite(limit) && limit > 0 ? limit : 0,
    countedTodayUsd: round(spent),
    leftTodayUsd: Number.isFinite(limit) && limit > 0 ? round(Math.max(0, limit - spent)) : 0,
    jobsToday: mine.length
  }
}

const round = (n) => Math.round(n * 100) / 100

// a job's real cost once it ended (running time × price), replacing its worst case
function settle(ledger, job) {
  const entry = ledger.jobs.find((j) => j.id === job.id)
  if (!entry || entry.actualUsd !== undefined) return false
  const stage = job.status?.stage
  if (!['COMPLETED', 'CANCELED', 'ERROR', 'DELETED'].includes(stage)) return false
  const secs = job.durations?.runningSecs ?? job.durations?.totalSecs
  if (typeof secs !== 'number') return false
  entry.actualUsd = round((secs / 60) * entry.usdPerMinute)
  return true
}

// ---------------------------------------------------------------- jobs

let hardwareCache = null

async function hardware() {
  if (hardwareCache && Date.now() - hardwareCache.at < 3600_000) return hardwareCache.list
  const list = await request(`${HUB}/api/jobs/hardware`, { auth: false })
  if (!Array.isArray(list)) throw new UserError('Hugging Face didn’t list its job hardware.')
  hardwareCache = { at: Date.now(), list }
  return list
}

function parseDuration(v) {
  const m = /^(\d+(?:\.\d+)?)\s*([smhd]?)$/.exec(String(v ?? '').trim())
  if (!m) return null
  return Math.round(Number(m[1]) * { '': 1, s: 1, m: 60, h: 3600, d: 86400 }[m[2]])
}

let whoami = null

async function namespace() {
  if (process.env.LOOM_HF_HUB_NAMESPACE?.trim()) return process.env.LOOM_HF_HUB_NAMESPACE.trim()
  if (whoami) return whoami
  if (!token()) throw new UserError(`Jobs need a Hugging Face account: log in with \`hf auth login\`, or add a token under ${SETTINGS_HINT}.`)
  const me = await request(`${HUB}/api/whoami-v2`)
  if (!me?.name) throw new UserError('Couldn’t tell which Hugging Face account the token belongs to.')
  whoami = me.name
  return whoami
}

function jobBrief(j, ledger) {
  const entry = ledger.jobs.find((x) => x.id === j.id)
  return {
    id: j.id,
    name: j.labels?.name ?? '',
    stage: j.status?.stage,
    ...(j.status?.message ? { message: j.status.message } : {}),
    flavor: j.flavor,
    created: j.createdAt,
    ...(j.durations?.runningSecs !== undefined ? { runningSecs: j.durations.runningSecs } : {}),
    url: `${HUB}/jobs/${j.owner?.name}/${j.id}`,
    fromLoom: !!(j.labels && JOB_LABEL in j.labels) || !!entry,
    ...(entry ? { costUsd: entry.actualUsd ?? undefined, maxCostUsd: entry.maxUsd } : {})
  }
}

// inside the project: the folder the agent works in
function projectFile(p) {
  const root = realpathSync(process.cwd())
  const abs = isAbsolute(p) ? p : resolve(root, p)
  let real
  try {
    real = realpathSync(abs)
  } catch {
    throw new UserError(`There is no file ${p} in this project.`)
  }
  if (real !== root && !real.startsWith(root + sep)) throw new UserError(`${p} is outside this project; jobs only run scripts from the project.`)
  if (!statSync(real).isFile()) throw new UserError(`${p} isn’t a file.`)
  return relative(root, real)
}

function runHf(args, env) {
  return new Promise((resolveRun) => {
    execFile(HF_CLI, args, { cwd: process.cwd(), env, timeout: 180_000, maxBuffer: 4 * 1024 * 1024 }, (err, stdout, stderr) =>
      resolveRun({ err, stdout: String(stdout), stderr: String(stderr) })
    )
  })
}

const jobTools = [
  {
    name: 'job_hardware',
    description:
      'Hardware for Hugging Face Jobs with its price per hour, and how much of today’s budget is left. Look here before choosing a flavor for run_job.',
    inputSchema: { type: 'object', properties: { gpu_only: { type: 'boolean', description: 'only machines with GPUs' } } },
    async run({ gpu_only }) {
      const list = await hardware()
      return {
        budget: budget(),
        hardware: list
          .filter((h) => !gpu_only || h.accelerator)
          .map((h) => ({
            flavor: h.name,
            name: h.prettyName,
            ...(h.accelerator ? { gpu: `${h.accelerator.quantity ?? 1}× ${h.accelerator.model ?? ''} ${h.accelerator.vram ?? ''}`.trim() } : {}),
            cpu: h.cpu,
            ram: h.ram,
            usdPerHour: round(h.unitCostUSD * (h.unitLabel === 'minute' ? 60 : 1)),
            available: h.availability === 'available'
          }))
          .sort((a, b) => a.usdPerHour - b.usdPerHour)
      }
    }
  },
  {
    name: 'run_job',
    description:
      'Run a Python script of this project as a Hugging Face Job on cloud hardware (CPU or GPU). The script should be a uv script: dependencies in a PEP 723 header (# /// script … dependencies = [...] … # ///). The container is thrown away afterwards, so the script must push what it produces (model, metrics) to the Hub. Costs money: needs a flavor and a timeout, and the worst case (price × timeout) must fit the daily budget the user set. Set dry_run to see the cost first.',
    inputSchema: {
      type: 'object',
      properties: {
        script: { type: 'string', description: 'path of the .py script in this project' },
        args: { type: 'array', items: { type: 'string' }, description: 'arguments for the script' },
        flavor: { type: 'string', description: 'hardware, e.g. cpu-basic, t4-small, a10g-small, a100-large (see job_hardware)' },
        timeout: { type: 'string', description: 'longest it may run: e.g. 30m, 2h (at most 48h); it is stopped then' },
        name: { type: 'string', description: 'a short name for the job' },
        dependencies: { type: 'array', items: { type: 'string' }, description: 'extra packages, if the script has no PEP 723 header' },
        env: { type: 'object', additionalProperties: { type: 'string' }, description: 'environment variables (not secrets)' },
        hf_token: { type: 'boolean', description: 'pass the user’s Hugging Face token as the secret HF_TOKEN, to push results to the Hub (default true)' },
        dry_run: { type: 'boolean', description: 'only check and price it, don’t start it' }
      },
      required: ['script', 'flavor', 'timeout']
    },
    async run({ script, args, flavor, timeout, name, dependencies, env, hf_token, dry_run }) {
      const file = projectFile(String(script ?? ''))
      if (!/\.py$/i.test(file)) throw new UserError('run_job runs Python scripts (.py).')
      const seconds = parseDuration(timeout)
      if (!seconds || seconds < 60) throw new UserError('Give a timeout of at least a minute, like "30m" or "2h".')
      if (seconds > MAX_JOB_SECONDS) throw new UserError('A job can run at most 48 hours from here.')
      const hw = (await hardware()).find((h) => h.name === flavor)
      if (!hw) throw new UserError(`There is no flavor “${flavor}”. See job_hardware for the list.`)
      if (hw.availability && hw.availability !== 'available') throw new UserError(`${hw.prettyName} isn’t available right now. Pick another flavor.`)
      const usdPerMinute = hw.unitCostUSD * (hw.unitLabel === 'minute' ? 1 : 1 / 60)
      const maxUsd = round((seconds / 60) * usdPerMinute)
      const b = budget()
      const plan = { script: file, flavor, timeout: `${seconds}s`, usdPerHour: round(usdPerMinute * 60), maxCostUsd: maxUsd, budget: b }
      if (!b.dailyBudgetUsd) {
        throw new UserError(
          `Jobs are off: they cost money, and no daily budget is set. Ask the user to set one under ${SETTINGS_HINT} (e.g. 5 for $5 a day). This job would cost at most $${maxUsd} (${hw.prettyName}, $${plan.usdPerHour}/h for ${seconds / 60} min).`
        )
      }
      if (maxUsd > b.leftTodayUsd) {
        throw new UserError(
          `This job could cost up to $${maxUsd} (${hw.prettyName} for ${seconds / 60} min), but only $${b.leftTodayUsd} of today’s $${b.dailyBudgetUsd} budget is left. Use a shorter timeout or cheaper hardware, or ask the user to raise the budget under ${SETTINGS_HINT}.`
        )
      }
      if (dry_run) return { dryRun: true, ...plan }
      const t = token()
      if (!t) throw new UserError(`Jobs need a Hugging Face account: log in with \`hf auth login\`, or add a token under ${SETTINGS_HINT}.`)
      const jobName = String(name || file.replace(/\.py$/i, '').split(/[\\/]/).pop())
        .replace(/[^\w.-]+/g, '-')
        .slice(0, 60)
      const cli = ['jobs', 'uv', 'run', '--detach', '--format', 'json', '--flavor', flavor, '--timeout', `${seconds}s`, '--name', jobName, '--label', JOB_LABEL]
      if (process.env.LOOM_HF_HUB_NAMESPACE?.trim()) cli.push('--namespace', process.env.LOOM_HF_HUB_NAMESPACE.trim())
      for (const d of Array.isArray(dependencies) ? dependencies : []) cli.push('--with', String(d))
      for (const [k, v] of Object.entries(env && typeof env === 'object' ? env : {})) {
        if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(k) || k === 'HF_TOKEN') continue
        cli.push('-e', `${k}=${v}`)
      }
      if (hf_token !== false) cli.push('--secrets', 'HF_TOKEN')
      cli.push(file, ...(Array.isArray(args) ? args.map(String) : []))
      const run = await runHf(cli, { ...process.env, HF_TOKEN: t })
      if (run.err) {
        if (run.err.code === 'ENOENT') throw new UserError('Running jobs needs the Hugging Face CLI: install it with `brew install hf` (or `pip install -U huggingface_hub`), then try again.')
        const msg = (run.stderr || run.stdout || run.err.message).trim().split('\n').slice(-4).join(' ')
        if (/no such option|unrecognized|unexpected extra argument/i.test(msg)) throw new UserError(`Your Hugging Face CLI is too old for this: update it (\`brew upgrade hf\` or \`pip install -U huggingface_hub\`). It said: ${msg}`)
        if (/payment|billing|credit|subscription|pro\b/i.test(msg)) throw new UserError(`Hugging Face refused the job: ${msg} Jobs need a Pro account or an organisation with billing set up.`)
        throw new UserError(`The job didn’t start: ${msg}`)
      }
      let started = null
      for (const line of run.stdout.split('\n').reverse()) {
        try {
          const v = JSON.parse(line)
          if (v && typeof v.id === 'string') {
            started = v
            break
          }
        } catch {
          // a hint line
        }
      }
      const id = started?.id ?? /\b([0-9a-f]{24})\b/.exec(run.stdout)?.[1]
      if (!id) throw new UserError(`The job may have started, but its id wasn’t in the CLI’s answer: ${run.stdout.trim().slice(0, 300)}. Check list_jobs.`)
      const ledger = readLedger()
      ledger.jobs.push({ id, at: Date.now(), flavor, usdPerMinute, maxUsd, script: file, project: process.cwd() })
      writeLedger(ledger)
      return { started: true, id, name: started?.name ?? jobName, url: started?.url ?? '', ...plan, budget: budget(), next: 'Follow it with job_status and job_logs; it stops at the timeout at the latest.' }
    }
  },
  {
    name: 'list_jobs',
    description: 'The user’s recent Hugging Face Jobs, newest first, with status, hardware and (for jobs started from Loom) their cost.',
    inputSchema: {
      type: 'object',
      properties: {
        limit: { type: 'number', description: '1–50 (default 15)' },
        from_loom_only: { type: 'boolean', description: 'only jobs started through this plugin' }
      }
    },
    async run({ limit, from_loom_only }) {
      const ns = await namespace()
      const list = await request(`${HUB}/api/jobs/${encodeURIComponent(ns)}`)
      if (list.notFound) return { jobs: [], budget: budget() }
      const ledger = readLedger()
      let changed = false
      for (const j of list) changed = settle(ledger, j) || changed
      if (changed) writeLedger(ledger)
      const jobs = [...list]
        .sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)))
        .map((j) => jobBrief(j, ledger))
        .filter((j) => !from_loom_only || j.fromLoom)
        .slice(0, clamp(limit, 1, 50, 15))
      return { namespace: ns, jobs, budget: budget() }
    }
  },
  {
    name: 'job_status',
    description: 'Status of one Hugging Face Job: stage (SCHEDULING, RUNNING, COMPLETED, ERROR, CANCELED), message, hardware, how long it ran and what it cost.',
    inputSchema: { type: 'object', properties: { id: { type: 'string', description: 'job id' } }, required: ['id'] },
    async run({ id }) {
      const ns = await namespace()
      const j = await request(`${HUB}/api/jobs/${encodeURIComponent(ns)}/${encodeURIComponent(String(id))}`)
      if (j.notFound) throw new UserError(`No job ${id} in ${ns}.`)
      const ledger = readLedger()
      if (settle(ledger, j)) writeLedger(ledger)
      return { ...jobBrief(j, ledger), budget: budget() }
    }
  },
  {
    name: 'job_logs',
    description: 'The latest log lines of a Hugging Face Job (training progress, errors). Doesn’t wait for new lines; call again to follow a running job.',
    inputSchema: {
      type: 'object',
      properties: { id: { type: 'string' }, tail: { type: 'number', description: 'last lines, 10–1000 (default 100)' } },
      required: ['id']
    },
    async run({ id, tail }) {
      const ns = await namespace()
      const n = clamp(tail, 10, 1000, 100)
      const raw = await request(`${HUB}/api/jobs/${encodeURIComponent(ns)}/${encodeURIComponent(String(id))}/logs?tail=${n}`, { text: true, timeout: 6000 })
      if (raw && raw.notFound) throw new UserError(`No job ${id} in ${ns}.`)
      const lines = []
      for (const line of String(raw).split('\n')) {
        if (!line.startsWith('data: ')) continue
        try {
          const ev = JSON.parse(line.slice(6))
          if (typeof ev.data === 'string' && !ev.data.startsWith('===== Job started')) lines.push(ev.data)
        } catch {
          // keep-alive
        }
      }
      return { id, lines: lines.slice(-n), ...(lines.length ? {} : { note: 'No log lines yet: a job that is still scheduling has none.' }) }
    }
  },
  {
    name: 'cancel_job',
    description: 'Stop a Hugging Face Job. What it ran until then is still billed.',
    inputSchema: { type: 'object', properties: { id: { type: 'string' } }, required: ['id'] },
    async run({ id }) {
      const ns = await namespace()
      const r = await request(`${HUB}/api/jobs/${encodeURIComponent(ns)}/${encodeURIComponent(String(id))}/cancel`, { method: 'POST' })
      if (r && r.notFound) throw new UserError(`No job ${id} in ${ns}.`)
      return { id, canceled: true }
    }
  }
]

const TOOLS = [...datasetTools, ...jobTools]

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
        serverInfo: { name: 'hugging-face-hub', version: VERSION },
        instructions:
          'Datasets on the Hugging Face Hub (dataset_overview, dataset_rows, dataset_stats, dataset_search) and Hugging Face Jobs for training on cloud GPUs (job_hardware, run_job, list_jobs, job_status, job_logs, cancel_job). Jobs cost the user money and are limited by the daily budget they set; price a job with run_job dry_run first.'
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
