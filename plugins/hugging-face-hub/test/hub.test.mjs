// The Hugging Face Hub server against a stand-in for Hugging Face and a stand-in `hf`
// CLI: no network, no account, no cost. Run: node --test plugins/hugging-face-hub/test/*.test.mjs
import { strict as assert } from 'node:assert'
import { spawn } from 'node:child_process'
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { after, before, test } from 'node:test'

const SERVER = fileURLToPath(new URL('../server/hub.mjs', import.meta.url))
const dir = mkdtempSync(join(tmpdir(), 'hugging-face-hub-'))
const project = join(dir, 'project')
let hub
let base

const JOB = (id, stage, runningSecs) => ({
  id,
  createdAt: '2026-12-11T10:00:00Z',
  flavor: 't4-small',
  labels: { name: 'train', 'loom-hugging-face-hub': '' },
  owner: { id: 'u', name: 'alice', type: 'user' },
  status: { stage },
  ...(runningSecs !== undefined ? { durations: { runningSecs } } : {})
})

before(async () => {
  mkdirSync(join(project, 'scripts'), { recursive: true })
  writeFileSync(join(project, 'scripts', 'train.py'), 'print("hi")\n')
  writeFileSync(join(dir, 'outside.py'), 'print("no")\n')
  // the hf CLI: records its arguments, prints what `--format json` prints
  writeFileSync(
    join(dir, 'hf'),
    `#!${process.execPath}\nrequire('node:fs').writeFileSync(${JSON.stringify(join(dir, 'hf-args.json'))}, JSON.stringify({ args: process.argv.slice(2), token: process.env.HF_TOKEN }))\nconsole.error('hint: use hf jobs logs')\nconsole.log(JSON.stringify({ id: '0123456789abcdef01234567', name: 'train', url: 'https://hf.co/jobs/alice/0123456789abcdef01234567' }))\n`
  )
  chmodSync(join(dir, 'hf'), 0o755)
  hub = createServer((req, res) => {
    const url = new URL(req.url, 'http://x')
    const json = (v, status = 200) => {
      res.writeHead(status, { 'content-type': 'application/json' })
      res.end(JSON.stringify(v))
    }
    switch (url.pathname) {
      case '/api/jobs/hardware':
        return json([
          { name: 'cpu-basic', prettyName: 'CPU Basic', cpu: '2 vCPU', ram: '16 GB', accelerator: null, unitCostUSD: 0.000167, unitLabel: 'minute', availability: 'available' },
          { name: 't4-small', prettyName: 'Nvidia T4 - small', cpu: '4 vCPU', ram: '15 GB', accelerator: { model: 'T4', quantity: '1', vram: '16 GB' }, unitCostUSD: 0.01, unitLabel: 'minute', availability: 'available' }
        ])
      case '/api/whoami-v2':
        return json({ name: 'alice' })
      case '/api/jobs/alice':
        return json([JOB('0123456789abcdef01234567', 'COMPLETED', 600), JOB('aaaaaaaaaaaaaaaaaaaaaaaa', 'RUNNING')])
      case '/api/jobs/alice/0123456789abcdef01234567/logs':
        res.writeHead(200, { 'content-type': 'text/event-stream' })
        res.write('data: {"data":"===== Job started","timestamp":"t"}\n\n')
        res.write('data: {"data":"epoch 1 loss 0.5","timestamp":"t"}\n\n: keep-alive\n\n')
        return // stays open, like the real stream
      case '/api/jobs/alice/0123456789abcdef01234567/cancel':
        return json({})
      case '/splits':
        return json({ splits: [{ config: 'plain_text', split: 'train' }, { config: 'plain_text', split: 'test' }] })
      case '/info':
        return json({ dataset_info: { plain_text: { features: { text: { dtype: 'string', _type: 'Value' }, label: { names: ['neg', 'pos'], _type: 'ClassLabel' } }, splits: { train: { num_examples: 3 } }, dataset_size: 10 } } })
      case '/is-valid':
        return json({ viewer: true, search: true })
      case '/api/datasets/org/data':
        return json({ tags: ['license:mit', 'task_categories:text-classification'], downloads: 5, likes: 1, description: 'A test set.' })
      case '/rows':
        return json({ num_rows_total: 3, rows: [{ row_idx: 0, row: { text: 'x'.repeat(900), label: 1 } }] })
      default:
        return json({ error: 'not found' }, 404)
    }
  })
  await new Promise((r) => hub.listen(0, '127.0.0.1', r))
  base = `http://127.0.0.1:${hub.address().port}`
})

after(() => {
  hub.closeAllConnections?.()
  hub.close()
  rmSync(dir, { recursive: true, force: true })
})

function session(env = {}) {
  const child = spawn(process.execPath, [SERVER], {
    cwd: project,
    env: { ...process.env, HF_ENDPOINT: base, LOOM_HF_HUB_VIEWER: base, LOOM_HF_HUB_HF_CLI: join(dir, 'hf'), LOOM_HF_HUB_STATE_DIR: join(dir, 'state'), HF_TOKEN: 'hf_test', HF_HOME: join(dir, 'nohome'), ...env }
  })
  const waiting = new Map()
  let buf = ''
  child.stdout.on('data', (d) => {
    buf += d
    for (let i = buf.indexOf('\n'); i >= 0; i = buf.indexOf('\n')) {
      const msg = JSON.parse(buf.slice(0, i))
      buf = buf.slice(i + 1)
      waiting.get(msg.id)?.(msg)
    }
  })
  let n = 0
  const call = (name, args = {}) =>
    new Promise((resolve) => {
      const id = ++n
      waiting.set(id, (msg) => resolve({ error: !!msg.result.isError, text: msg.result.content[0].text }))
      child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method: 'tools/call', params: { name, arguments: args } }) + '\n')
    })
  return { call, end: () => child.stdin.end() }
}

const data = (r) => {
  assert.equal(r.error, false, r.text)
  return JSON.parse(r.text)
}

test('datasets: overview and rows, long texts shortened', async () => {
  const s = session()
  try {
    const o = data(await s.call('dataset_overview', { dataset: 'https://huggingface.co/datasets/org/data' }))
    assert.equal(o.license, 'mit')
    assert.deepEqual(o.configs[0].columns, { text: 'string', label: { classes: ['neg', 'pos'] } })
    const rows = data(await s.call('dataset_rows', { dataset: 'org/data' }))
    assert.equal(rows.split, 'train')
    assert.match(rows.rows[0].text, /… \(900 chars\)$/)
    assert.equal((await s.call('dataset_rows', { dataset: 'bad id!' })).error, true)
  } finally {
    s.end()
  }
})

test('jobs are off without a budget, and a job must fit what is left', async () => {
  let s = session({ DAILY_BUDGET_USD: '' })
  try {
    const off = await s.call('run_job', { script: 'scripts/train.py', flavor: 't4-small', timeout: '1h' })
    assert.equal(off.error, true)
    assert.match(off.text, /no daily budget is set.*\$0\.6/s)
  } finally {
    s.end()
  }
  s = session({ DAILY_BUDGET_USD: '1' })
  try {
    const big = await s.call('run_job', { script: 'scripts/train.py', flavor: 't4-small', timeout: '2h' })
    assert.match(big.text, /up to \$1\.2.*only \$1 of today/s)
    const dry = data(await s.call('run_job', { script: 'scripts/train.py', flavor: 't4-small', timeout: '30m', dry_run: true }))
    assert.equal(dry.maxCostUsd, 0.3)
    assert.match((await s.call('run_job', { script: '../outside.py', flavor: 'cpu-basic', timeout: '5m' })).text, /outside this project/)
    assert.match((await s.call('run_job', { script: 'scripts/train.py', flavor: 'h100x99', timeout: '5m' })).text, /no flavor/)
    assert.match((await s.call('run_job', { script: 'scripts/train.py', flavor: 'cpu-basic', timeout: 'soon' })).text, /timeout/)
  } finally {
    s.end()
  }
})

test('a job starts through the hf CLI, counts against the budget, then costs what it ran', async () => {
  const s = session({ DAILY_BUDGET_USD: '1' })
  try {
    const started = data(
      await s.call('run_job', { script: 'scripts/train.py', args: ['--epochs', '1'], flavor: 't4-small', timeout: '30m', env: { SEED: '1', HF_TOKEN: 'nope' } })
    )
    assert.equal(started.id, '0123456789abcdef01234567')
    assert.equal(started.budget.leftTodayUsd, 0.7)
    const { args, token } = JSON.parse(readFileSync(join(dir, 'hf-args.json'), 'utf8'))
    assert.equal(token, 'hf_test')
    assert.deepEqual(args.slice(0, 5), ['jobs', 'uv', 'run', '--detach', '--format'])
    assert.ok(args.includes('--secrets') && args.includes('SEED=1') && !args.includes('HF_TOKEN=nope'))
    assert.deepEqual(args.slice(-3), ['scripts/train.py', '--epochs', '1'])
    // the hub says it ran 10 minutes: $0.10 instead of the $0.30 worst case
    const list = data(await s.call('list_jobs', {}))
    assert.equal(list.jobs[0].costUsd, 0.1)
    assert.equal(list.budget.leftTodayUsd, 0.9)
    const logs = data(await s.call('job_logs', { id: '0123456789abcdef01234567' }))
    assert.deepEqual(logs.lines, ['epoch 1 loss 0.5'])
    assert.equal(data(await s.call('cancel_job', { id: '0123456789abcdef01234567' })).canceled, true)
  } finally {
    s.end()
  }
})
