// The "Papers" pane of the Hugging Face Research plugin. It runs in Loom's
// sandbox: data comes from the plugin's own MCP server (server/hf-research.mjs)
// through window.loom, links open after Loom asks the user, and the reading
// list is kept in Loom's storage for this plugin.
'use strict'

const SERVER = 'hf'
const main = document.getElementById('main')
const input = document.getElementById('q')
const tabs = [...document.querySelectorAll('.tabs button')]

let view = { kind: 'trending' }
let saved = []
// a newer request makes older answers stale
let seq = 0

// ---------------------------------------------------------------- helpers

function el(tag, attrs = {}, ...children) {
  const node = document.createElement(tag)
  for (const [k, v] of Object.entries(attrs)) {
    if (v === undefined || v === null || v === false) continue
    if (k === 'class') node.className = v
    else if (k.startsWith('on')) node.addEventListener(k.slice(2), v)
    else node.setAttribute(k, v === true ? '' : String(v))
  }
  for (const c of children.flat()) if (c !== null && c !== undefined && c !== false) node.append(c instanceof Node ? c : String(c))
  return node
}

const show = (...nodes) => main.replaceChildren(...nodes)
const status = (text, error = false) => show(el('div', { class: error ? 'status error' : 'status' }, text))
const fmt = (n) => (n >= 1e6 ? `${(n / 1e6).toFixed(1)}M` : n >= 1e3 ? `${(n / 1e3).toFixed(1)}k` : String(n ?? 0))

async function call(tool, args) {
  const res = await loom.mcp.call(SERVER, tool, args)
  const text = res?.content?.find((c) => c.type === 'text')?.text ?? ''
  if (res?.isError) throw new Error(text || 'The tool failed.')
  return JSON.parse(text)
}

// a link, opened in the system browser once the user agreed
const link = (label, url) => el('button', { type: 'button', class: 'link', title: url, onclick: () => void loom.open(url).catch(() => {}) }, label)

function explain(e) {
  const msg = e?.message ?? String(e)
  // the server couldn't start at all
  if (/exited with code 127|command not found|node: not found/i.test(msg)) {
    return 'This plugin needs Node.js 18 or newer. Install it (e.g. brew install node), then reopen this pane.'
  }
  return msg
}

async function startAgent(prompt) {
  try {
    const r = await loom.agent.start(prompt)
    if (!r?.started) return
  } catch (e) {
    alertInline(explain(e))
  }
}

function alertInline(text) {
  main.prepend(el('div', { class: 'status error' }, text))
}

// ---------------------------------------------------------------- reading list

async function loadSaved() {
  try {
    const v = await loom.storage.get('saved')
    saved = Array.isArray(v) ? v : []
  } catch {
    saved = []
  }
}

const isSaved = (id) => saved.some((p) => p.id === id)

async function toggleSaved(paper) {
  saved = isSaved(paper.id)
    ? saved.filter((p) => p.id !== paper.id)
    : [{ id: paper.id, title: paper.title, published: paper.published, authors: paper.authors, summary: paper.summary || paper.aiSummary || '', upvotes: paper.upvotes }, ...saved].slice(0, 500)
  await loom.storage.set('saved', saved)
}

// ---------------------------------------------------------------- lists

function card(p) {
  return el(
    'button',
    { type: 'button', class: 'paper', onclick: () => openPaper(p.id) },
    el('div', { class: 'title' }, p.title),
    el(
      'div',
      { class: 'meta' },
      el('span', {}, p.published),
      p.authors?.length ? el('span', {}, p.authors.slice(0, 3).join(', ') + (p.authors.length > 3 ? ' et al.' : '')) : null,
      p.upvotes ? el('span', {}, `▲ ${p.upvotes}`) : null,
      p.github ? el('span', {}, `★ ${fmt(p.githubStars)} code`) : null,
      isSaved(p.id) ? el('span', {}, 'saved') : null
    ),
    p.summary ? el('div', { class: 'summary' }, p.summary) : null,
    p.keywords?.length ? el('div', { class: 'chips' }, p.keywords.slice(0, 5).map((k) => el('span', { class: 'chip' }, k))) : null
  )
}

function list(head, papers, empty) {
  if (!papers.length) return show(head, el('div', { class: 'status' }, empty))
  show(head, ...papers.map(card))
}

async function load(next) {
  view = next
  const mine = ++seq
  for (const t of tabs) t.setAttribute('aria-selected', String(t.dataset.tab === next.kind))
  if (next.kind === 'saved') {
    await loadSaved()
    return list(el('div', { class: 'list-head' }, `${saved.length} saved`), saved, 'Nothing saved yet. Open a paper and click Save.')
  }
  status(next.kind === 'search' ? `Searching for “${next.query}”…` : 'Loading…')
  try {
    if (next.kind === 'search') {
      const r = await call('search_papers', { query: next.query, limit: 30 })
      if (mine !== seq) return
      const head = el(
        'div',
        { class: 'list-head' },
        el('span', {}, `${r.papers.length} papers for “${next.query}”`),
        el(
          'button',
          {
            type: 'button',
            class: 'btn',
            title: 'Start an agent that searches, reads and summarises the literature on this topic',
            onclick: () =>
              startAgent(
                `Do a literature review on "${next.query.slice(0, 300)}". Use the literature-review skill (loom_skill "hf-research/literature-review") and the hf__ tools to search Hugging Face papers with several phrasings, read the most relevant ones and summarise the state of the art with arXiv citations. Write the result to research/${slug(next.query)}.md in this project.`
              )
          },
          'Literature review with agent…'
        )
      )
      return list(head, r.papers, 'No papers found. Try other words or the field’s technical term.')
    }
    const r = await call('trending_papers', { sort: next.kind === 'new' ? 'publishedAt' : 'trending', limit: 30 })
    if (mine !== seq) return
    list(el('div', { class: 'list-head' }, next.kind === 'new' ? 'Newest on Hugging Face Daily Papers' : 'Trending on Hugging Face Daily Papers'), r.papers, 'No papers right now.')
  } catch (e) {
    if (mine === seq) status(explain(e), true)
  }
}

const slug = (s) => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 50) || 'topic'

// ---------------------------------------------------------------- one paper

function repos(title, items, total) {
  if (!items?.length) return null
  return [
    el('h2', {}, `${title} (${fmt(total)})`),
    el(
      'div',
      { class: 'repos' },
      items.map((r) =>
        el(
          'button',
          { type: 'button', class: 'repo', title: r.url, onclick: () => void loom.open(r.url).catch(() => {}) },
          el('div', { class: 'name' }, r.id),
          el(
            'div',
            { class: 'meta' },
            r.task ? el('span', {}, r.task) : null,
            r.downloads !== undefined ? el('span', {}, `↓ ${fmt(r.downloads)}`) : null,
            el('span', {}, `♥ ${fmt(r.likes)}`),
            r.license ? el('span', {}, r.license) : null
          )
        )
      )
    )
  ]
}

async function openPaper(id) {
  const back = view
  const mine = ++seq
  status('Loading paper…')
  let p
  try {
    p = await call('paper', { id })
  } catch (e) {
    if (mine !== seq) return
    show(el('button', { type: 'button', class: 'back', onclick: () => load(back) }, '← Back'), el('div', { class: 'status error' }, explain(e)))
    return
  }
  if (mine !== seq) return
  await loadSaved()
  const saveBtn = el('button', { type: 'button', class: 'btn' }, isSaved(p.id) ? 'Saved ✓' : 'Save')
  saveBtn.addEventListener('click', async () => {
    saveBtn.disabled = true
    try {
      await toggleSaved(p)
      saveBtn.textContent = isSaved(p.id) ? 'Saved ✓' : 'Save'
    } finally {
      saveBtn.disabled = false
    }
  })
  const ref = `arXiv:${p.id} "${p.title.slice(0, 200)}"`
  show(
    el(
      'div',
      { class: 'detail' },
      el('button', { type: 'button', class: 'back', onclick: () => load(back) }, '← Back'),
      el('h1', {}, p.title),
      el(
        'div',
        { class: 'meta' },
        el('span', {}, p.published),
        el('span', {}, `arXiv:${p.id}`),
        p.upvotes ? el('span', {}, `▲ ${p.upvotes}`) : null,
        p.links.github ? el('span', {}, `★ ${fmt(p.githubStars)}`) : null
      ),
      el('div', { class: 'meta' }, p.authors.join(', ')),
      el(
        'div',
        { class: 'actions' },
        el(
          'button',
          {
            type: 'button',
            class: 'btn primary',
            title: 'Start an agent that reads the paper and explains it',
            onclick: () =>
              startAgent(
                `Read the paper ${ref} with the hf__read_paper tool and explain it for this project: the problem, the method, the key results and their limits, and whether and how it applies here. Cite sections. Then check for code with hf__paper_artifacts.`
              )
          },
          'Explain with agent…'
        ),
        el(
          'button',
          {
            type: 'button',
            class: 'btn',
            title: 'Start an agent that finds the code, weights and datasets and how to run them',
            onclick: () =>
              startAgent(
                `Find and evaluate the implementation of ${ref}: use the paper-to-code skill (loom_skill "hf-research/paper-to-code"). List the official code, checkpoints, datasets and demos, judge them, and give the exact commands to try it.`
              )
          },
          'Find code with agent…'
        ),
        saveBtn
      ),
      el(
        'div',
        { class: 'links' },
        link('Hugging Face', p.links.huggingface),
        link('arXiv', p.links.arxiv),
        link('PDF', p.links.pdf),
        p.links.github ? link('GitHub', p.links.github) : null,
        p.links.project ? link('Project page', p.links.project) : null
      ),
      p.aiSummary ? [el('h2', {}, 'In short'), el('p', {}, p.aiSummary)] : null,
      el('h2', {}, 'Abstract'),
      el('p', {}, p.abstract),
      p.keywords?.length ? el('div', { class: 'chips' }, p.keywords.map((k) => el('span', { class: 'chip' }, k))) : null,
      repos('Models', p.uses.topModels, p.uses.models),
      repos('Datasets', p.uses.topDatasets, p.uses.datasets),
      repos('Spaces', p.uses.topSpaces, p.uses.spaces),
      !p.uses.models && !p.uses.datasets && !p.uses.spaces ? el('p', { class: 'note' }, 'No models, datasets or Spaces on the Hub cite this paper yet.') : null
    )
  )
  main.scrollTop = 0
}

// ---------------------------------------------------------------- wiring

document.getElementById('search').addEventListener('submit', (e) => {
  e.preventDefault()
  const query = input.value.trim()
  if (query) void load({ kind: 'search', query })
})
for (const t of tabs) t.addEventListener('click', () => void load({ kind: t.dataset.tab }))

if (!window.loom) {
  status('This page runs inside Loom: open it from a project’s New… picker.', true)
} else {
  status('Loading…')
  loom.ready.then(() => load({ kind: 'trending' }))
}
