// Offline checks of the MCP server: the handshake, the tool list, and input
// it must refuse without asking Hugging Face. Run: node --test plugins/hugging-face-hub/test/*.test.mjs
import { strict as assert } from 'node:assert'
import { spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { test } from 'node:test'

const SERVER = fileURLToPath(new URL('../server/papers.mjs', import.meta.url))

function session() {
  const child = spawn(process.execPath, [SERVER], { env: { ...process.env, HF_ENDPOINT: 'http://127.0.0.1:9' } })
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
  let id = 0
  const ask = (method, params = {}) =>
    new Promise((resolve) => {
      const n = ++id
      waiting.set(n, resolve)
      child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: n, method, params }) + '\n')
    })
  return { ask, end: () => child.stdin.end() }
}

test('handshake and tools', async () => {
  const s = session()
  try {
    const init = await s.ask('initialize', { protocolVersion: '2025-06-18' })
    assert.equal(init.result.serverInfo.name, 'hugging-face-papers')
    const list = await s.ask('tools/list')
    assert.deepEqual(
      list.result.tools.map((t) => t.name),
      ['search_papers', 'trending_papers', 'paper', 'paper_artifacts', 'read_paper', 'search_models', 'search_datasets']
    )
  } finally {
    s.end()
  }
})

test('bad input is refused with a helpful message', async () => {
  const s = session()
  try {
    const bad = await s.ask('tools/call', { name: 'paper', arguments: { id: 'not-a-paper' } })
    assert.equal(bad.result.isError, true)
    assert.match(bad.result.content[0].text, /arXiv id/)
    const empty = await s.ask('tools/call', { name: 'search_papers', arguments: { query: ' ' } })
    assert.equal(empty.result.isError, true)
    // no network here: said in words
    const offline = await s.ask('tools/call', { name: 'paper', arguments: { id: 'https://arxiv.org/abs/1706.03762v7' } })
    assert.match(offline.result.content[0].text, /Couldn’t reach Hugging Face/)
    const unknown = await s.ask('tools/call', { name: 'nope' })
    assert.equal(unknown.error.code, -32602)
  } finally {
    s.end()
  }
})
