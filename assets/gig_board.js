/**
 * gig_board.js — Vidai to Mulai · Task Board (Major gigs)
 * Open as gig_board.html?gig_id=...  (the gig page links here)
 *
 * FLOW view: one section per package (Plan, Execute, Test, Deploy, Reflect).
 *   Lead steps on the left, Doer steps on the right, shared steps across the
 *   middle, joined by a punch-card spine. A sticky bar shows "your step now"
 *   and what the partner is on.
 * MAP view: the same steps as numbered cards in five columns with lines drawn
 *   from each step to the steps that wait for it.
 * Dependencies are visible three ways: small numbered chips on every card
 *   ("after" / "unlocks"), hover tracing (red = what it needs, green = what it
 *   unlocks) and a path diagram in the drawer.
 *
 * Data: gig_tasks columns owner, package, pos, after_ids (gig_tasks_upload.sql)
 * and the optional details text (gig_tasks_details.sql). Nothing else.
 * Permissions are unchanged: Lead, Doer and admins tick; Lead, admins and the
 * creator edit. An admin who is neither Lead nor Doer picks a side with the
 * "As Lead / As Doer" switch.
 */

import { db } from './vtm_db.js'
import { fetchGigById, fetchTasksByGig, fetchUsersByIds,
         createTask, updateTask, toggleTaskDone, deleteTask, esc } from './vtm_api.js'
import { canManageTask, canToggleTask } from './gig_tasks.js'
import { initTaskUpload } from './task_upload.js'

// ── SESSION ───────────────────────────────────────────────────────────────

const session = vtmGetSession()
if (!session) { window.location.replace('login.html'); throw new Error('No session') }

// ── CONFIG ────────────────────────────────────────────────────────────────

const PKGS = [['plan', 'Plan'], ['execute', 'Execute'], ['test', 'Test'], ['deploy', 'Deploy'], ['reflect', 'Reflect']]
const PKG_KEYS = PKGS.map(p => p[0])
const OWNERS = [['doer', 'Doer'], ['lead', 'Lead'], ['both', 'Both']]
const POLL_MS = 20000

// ── STATE ─────────────────────────────────────────────────────────────────

const gigId = new URLSearchParams(window.location.search).get('gig_id')
let gig = null
let tasks = []
let names = { lead: 'Lead', doer: 'Doer' }
let view = 'flow'
let override = false
let uploader = null
let openStages = new Set()
let stagesInit = false
let drawerId = null
let viewAs = 'lead'
try { viewAs = localStorage.getItem('gb_view_as') === 'doer' ? 'doer' : 'lead' } catch (e) {}

const $top  = document.getElementById('gbTop')
const $body = document.getElementById('gbBody')
const $dr   = document.getElementById('gbDrawer')
const $dim  = document.getElementById('gbDim')

// ── HELPERS ───────────────────────────────────────────────────────────────

const first    = n => (n || '').trim().split(/\s+/)[0]
const ownerOf  = t => t.owner || (t.assigned_to && t.assigned_to === gig.pacer_id ? 'lead' : 'doer')
const pkgOf    = t => PKG_KEYS.includes(t.package) ? t.package : 'unsorted'
const num      = t => t.pos || '·'
const after    = t => t.after_ids || []
const idx      = () => new Map(tasks.map(t => [t.task_id, t]))
const unmet    = t => { const m = idx(); return after(t).map(id => m.get(id)).filter(x => x && !x.done) }
const ready    = t => !t.done && unmet(t).length === 0
const unlocksOf = t => tasks.filter(x => after(x).includes(t.task_id))
const sortTasks = list => [...list].sort((a, b) =>
  ((a.pos ?? 1e9) - (b.pos ?? 1e9)) || (new Date(a.created_at) - new Date(b.created_at)))
const isMember = () => gig.pacer_id === session.user_id || gig.rover_id === session.user_id
const me = () => gig.pacer_id === session.user_id ? 'lead' : gig.rover_id === session.user_id ? 'doer' : viewAs
const partnerOf = () => me() === 'lead' ? 'doer' : 'lead'
const shortDate = iso => iso ? new Date(iso).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' }) : 'today'
const hasWarn = t => /(^|\n)\s*WARNING:/i.test(t.details || '')

function upstream(id) {
  const m = idx(), out = new Set(), st = [id]
  while (st.length) {
    const t = m.get(st.pop())
    if (!t) continue
    after(t).forEach(a => { if (!out.has(a)) { out.add(a); st.push(a) } })
  }
  return out
}
function downstream(id) {
  const out = new Set(), st = [id]
  while (st.length) {
    const cur = st.pop()
    tasks.forEach(x => { if (after(x).includes(cur) && !out.has(x.task_id)) { out.add(x.task_id); st.push(x.task_id) } })
  }
  return out
}
const cannotPrecede = id => new Set([id, ...downstream(id)])

/** Plan check (information only; wire into gig_actions.js later if you want a lock). */
export function planCheck(list) {
  if (!list.length) return { ok: false, msg: 'No tasks yet' }
  const missing = ['plan', 'execute', 'test'].filter(p => !list.some(t => t.package === p))
  if (missing.length) return { ok: false, msg: 'Nothing in ' + missing.map(p => p[0].toUpperCase() + p.slice(1)).join(', ') + ' yet' }
  return { ok: true, msg: 'Plan complete' }
}

// what is "my" step and what is the partner on
function ctx() {
  const list = sortTasks(tasks), m = me(), p = partnerOf()
  const mine   = list.find(t => ready(t) && (ownerOf(t) === m || ownerOf(t) === 'both')) || null
  const theirs = list.find(t => ready(t) && ownerOf(t) === p) || null
  return { mine, theirs }
}
function stateOf(t, c) {
  if (t.done) return 'done'
  if (c.mine && c.mine.task_id === t.task_id) return 'now'
  if (c.theirs && c.theirs.task_id === t.task_id) return 'partner'
  return ready(t) ? 'ready' : 'waiting'
}

// details text: paragraphs, WARNING: lines, ``` code fences
function parseDetails(text) {
  const blocks = [], lines = String(text || '').replace(/\r/g, '').split('\n')
  let para = [], code = null
  const flush = () => {
    if (!para.length) return
    const s = para.join('\n').trim(); para = []
    if (!s) return
    if (/^WARNING:/i.test(s)) blocks.push({ type: 'warn', text: s.replace(/^WARNING:\s*/i, '') })
    else if (/^Plan reference:/i.test(s)) blocks.push({ type: 'ref', text: s })
    else blocks.push({ type: 'p', text: s })
  }
  for (const line of lines) {
    if (code !== null) {
      if (line.trim().startsWith('```')) { blocks.push({ type: 'code', text: code.join('\n') }); code = null } else code.push(line)
      continue
    }
    if (line.trim().startsWith('```')) { flush(); code = []; continue }
    if (line.trim() === '') { flush(); continue }
    para.push(line)
  }
  flush()
  if (code !== null) blocks.push({ type: 'code', text: code.join('\n') })
  return blocks
}

// ── LOAD ──────────────────────────────────────────────────────────────────

async function loadTasks() {
  const { data, error } = await fetchTasksByGig(db, gigId)
  if (error) { showToast('Could not load tasks: ' + error.message, 'err'); return false }
  tasks = data || []
  return true
}

async function init() {
  if (!gigId) {
    $body.innerHTML = '<div class="gb-msg">Open a task board from a gig: choose a gig in <a href="gig_index.html">Gigs</a>, edit it, then press "Open task board".</div>'
    return
  }
  const { data, error } = await fetchGigById(db, gigId)
  if (error || !data) { $body.innerHTML = '<div class="gb-msg">Could not load this gig.</div>'; return }
  gig = data

  if (!(session.role === 'admin' || isMember())) {
    $body.innerHTML = '<div class="gb-msg">The board is for this gig\'s Lead, Doer and admins.</div>'
    return
  }

  const { data: users } = await fetchUsersByIds(db, [gig.pacer_id, gig.rover_id])
  ;(users || []).forEach(u => {
    if (u.user_id === gig.pacer_id) names.lead = first(u.name)
    if (u.user_id === gig.rover_id) names.doer = first(u.name)
  })

  if (gig.scale !== 'major') {
    $body.innerHTML = `<div class="gb-msg">${esc(gig.gig_code)} is a Minor gig, so it uses the simple task list. Set its Scale to Major to use the board. <a href="create_gig.html?gig_id=${gigId}">Back to the gig</a>.</div>`
    return
  }

  if (!(await loadTasks())) return

  if (session.role === 'admin' || gig.pacer_id === session.user_id) {
    uploader = initTaskUpload({
      db, userId: session.user_id,
      getGig: () => gig, getTasks: () => tasks,
      onDone: async () => { await loadTasks(); renderAll() },
    })
  }

  buildPunchStrip()
  renderAll()
  setInterval(refresh, POLL_MS)
}

// pick up the partner's ticks without disturbing anyone typing or editing
async function refresh() {
  if (document.hidden || drawerId) return
  const a = document.activeElement
  if (a && /^(INPUT|SELECT|TEXTAREA)$/.test(a.tagName)) return
  if (await loadTasks()) renderAll()
}

// ── RENDER: TOP ───────────────────────────────────────────────────────────

function renderAll() {
  renderTop()
  renderBody()
  if (drawerId) renderDrawer()
}

function renderTop() {
  const done = tasks.filter(t => t.done).length
  const pct = tasks.length ? Math.round(100 * done / tasks.length) : 0
  const check = planCheck(tasks)
  const asSwitch = isMember() ? '' : `
    <span class="gb-seg" title="Which side you are looking from">
      <button type="button" data-act="viewas" data-v="lead" class="${viewAs === 'lead' ? 'on' : ''}">As Lead</button>
      <button type="button" data-act="viewas" data-v="doer" class="${viewAs === 'doer' ? 'on' : ''}">As Doer</button>
    </span>`

  $top.innerHTML = `
    <div class="punch-card gb-head">
      <div class="punch-card-header" style="grid-template-columns: 1.1fr 2fr 1fr 1fr;">
        <div class="pc-field"><div class="pc-label">Gig</div><div class="pc-val">${esc(gig.gig_code)}</div></div>
        <div class="pc-field"><div class="pc-label">Task board</div><div class="pc-val typed">${esc(gig.title)}</div></div>
        <div class="pc-field"><div class="pc-label">Lead</div><div class="pc-val red typed">${esc(names.lead)}</div></div>
        <div class="pc-field"><div class="pc-label">Doer</div><div class="pc-val green typed">${esc(names.doer)}</div></div>
      </div>
      <div class="gb-total">
        <div class="gb-total-bar"><i style="width:${pct}%"></i></div>
        <div class="gb-total-n">${done} of ${tasks.length} done</div>
      </div>
    </div>
    <div class="gb-tools">
      <a class="gb-back" href="create_gig.html?gig_id=${gigId}">&larr; Back to the gig</a>
      <span class="gb-check ${check.ok ? 'ok' : 'gap'}" title="Information only. Nothing is locked.">${esc(check.msg)}</span>
      <span class="gb-seg" role="group" aria-label="View">
        <button type="button" data-act="view" data-v="flow" class="${view === 'flow' ? 'on' : ''}">Flow</button>
        <button type="button" data-act="view" data-v="map" class="${view === 'map' ? 'on' : ''}">Map</button>
      </span>
      ${asSwitch}
      ${uploader ? '<button type="button" class="gb-btn" data-act="upload">Upload tasks</button>' : ''}
      ${view === 'flow' ? '<button type="button" class="gb-btn" data-act="openall">Open all stages</button>' : ''}
      <label class="gb-opt"><input type="checkbox" data-act="override" ${override ? 'checked' : ''}> Allow ticking out of order</label>
    </div>`
}

// ── RENDER: BODY ──────────────────────────────────────────────────────────

function renderBody() {
  const c = ctx()
  if (!stagesInit) {
    stagesInit = true
    const k = c.mine ? pkgOf(c.mine) : (PKG_KEYS.find(p => tasks.some(t => t.package === p && !t.done)) || 'plan')
    openStages.add(k)
  }

  const nav = PKGS.map(([k, l], i) => {
    const L = tasks.filter(t => pkgOf(t) === k), d = L.filter(t => t.done).length
    const cur = c.mine && pkgOf(c.mine) === k
    return `<button type="button" class="gb-sc ${cur ? 'cur' : ''}" data-act="nav" data-k="${k}">
      <div class="l">Stage ${i + 1}</div><div class="n">${l}</div><div class="c">${d} of ${L.length} done</div>
      <div class="b"><i style="width:${L.length ? 100 * d / L.length : 0}%"></i></div></button>`
  }).join('')

  $body.innerHTML = `
    <nav class="gb-stages" aria-label="Stages">${nav}</nav>
    ${nowBarHTML(c)}
    <div class="gb-legend">
      <span><i class="gb-lg n"></i>Your step now</span>
      <span><i class="gb-lg p"></i>Partner is on it</span>
      <span><i class="gb-lg"></i>Ready</span>
      <span><i class="gb-lg w"></i>Waiting</span>
      <span><i class="gb-lg d"></i>Done</span>
    </div>
    <div class="gb-hint">${view === 'flow'
      ? 'Hover a step to trace it: <span class="u">red = what it needs</span>, <span class="dn">green = what it unlocks</span>. The small numbers on a card are those steps; click one to jump to it.'
      : 'Lines run from a step to the steps that wait for it. Solid green = already done, dashed red = still blocking. Hover a step to trace its path, click it for details.'}</div>
    ${view === 'flow' ? flowHTML(c) : mapHTML(c)}`

  if (view === 'map') requestAnimationFrame(drawEdges)
}

function nowBarHTML(c) {
  const m = c.mine, o = c.theirs, p = partnerOf()
  const list = sortTasks(tasks)
  let np
  if (m) {
    const n = unlocksOf(m).filter(x => !x.done).length
    np = `<section class="gb-np"><div class="k">Your next step · #${num(m)}${ownerOf(m) === 'both' ? ' · with ' + esc(names[p]) : ''}</div>
      <div class="t">${esc(m.title)}</div>
      <div class="d">${n ? 'Finishing it unlocks ' + n + ' more step' + (n > 1 ? 's' : '') : 'Nothing waits on this one'}</div>
      <div class="a">${canToggleTask(m, session, gig) ? `<button type="button" class="gb-go" data-act="tick" data-id="${m.task_id}">Mark done</button>` : ''}
      <button type="button" class="gb-gh" data-act="open" data-id="${m.task_id}">${m.details ? 'Show how' : 'Details'}</button></div></section>`
  } else {
    const w = list.find(t => !t.done && (ownerOf(t) === me() || ownerOf(t) === 'both'))
    const b = w ? unmet(w)[0] : null
    np = `<section class="gb-np idle"><div class="k">Nothing for you right now</div>
      <div class="t">${w ? 'Next up for you: ' + esc(w.title) : (tasks.length ? 'Everything is done' : 'No tasks yet')}</div>
      <div class="d">${b ? 'Waiting for: ' + esc(b.title) : ''}</div></section>`
  }
  const pp = o
    ? `<section class="gb-pp"><div class="k">${esc(names[p])} is on #${num(o)}</div><div class="t">${esc(o.title)}</div>
       <div class="d">${unlocksOf(o).filter(x => !x.done).length ? 'Unlocks ' + unlocksOf(o).filter(x => !x.done).length + ' more' : 'Nothing waits on it'}</div></section>`
    : `<section class="gb-pp"><div class="k">${esc(names[p])}</div><div class="t">${m ? 'Watching your step' : 'No open step'}</div><div class="d">Updates appear here within seconds.</div></section>`
  return `<div class="gb-now">${np}${pp}</div>`
}

// ── FLOW VIEW ─────────────────────────────────────────────────────────────

function flowHTML(c) {
  const stages = PKGS.map(([k, l]) => [k, l])
  if (tasks.some(t => pkgOf(t) === 'unsorted')) stages.push(['unsorted', 'Unsorted'])

  return stages.map(([k, l], i) => {
    const L = sortTasks(tasks.filter(t => pkgOf(t) === k)), d = L.filter(t => t.done).length
    const isOpen = openStages.has(k)
    const add = k === 'unsorted' ? '' : `
      <div class="gb-addrow">
        <input id="gbai-${k}" data-k="${k}" placeholder="Add a task to ${esc(l)}" aria-label="Add a task to ${esc(l)}">
        <select id="gbao-${k}" aria-label="Owner">${OWNERS.map(([v, lb]) => `<option value="${v}">${lb}</option>`).join('')}</select>
        <button type="button" class="gb-ok" data-act="add" data-k="${k}">Add</button>
      </div>`
    return `
      <section class="gb-stage" id="gbst-${k}">
        <button type="button" class="gb-sh" data-act="stage" data-k="${k}" aria-expanded="${isOpen}">
          <span class="nm">${i + 1}. ${esc(l)}</span><span class="sm">${d} of ${L.length} done</span>
          <span class="mb"><i style="width:${L.length ? 100 * d / L.length : 0}%"></i></span>
          <span class="tg">${isOpen ? 'Hide' : 'Show'}</span>
        </button>
        ${isOpen ? `<div class="gb-sb">
          <div class="gb-lanes"><div class="gb-lh l">${esc(names.lead)} · Lead</div><div></div><div class="gb-lh r">${esc(names.doer)} · Doer</div></div>
          <div class="gb-rows"><div class="gb-spine"></div>${L.map(t => rowHTML(t, c)).join('') || '<div class="gb-empty">Nothing here yet.</div>'}</div>
          ${add}</div>` : ''}
      </section>`
  }).join('')
}

function miniState(x) { return x.done ? 'd' : (ready(x) ? '' : 'w') }

function depHTML(t) {
  const m = idx()
  const a = after(t).map(id => m.get(id)).filter(Boolean)
  const u = unlocksOf(t)
  if (!a.length && !u.length) return ''
  const chips = list => list.slice(0, 5).map(x =>
    `<button type="button" class="gb-mini ${miniState(x)}" data-act="jump" data-id="${x.task_id}" title="${esc(x.title)}">${num(x)}</button>`).join('') +
    (list.length > 5 ? `<span class="gb-more">+${list.length - 5}</span>` : '')
  return `<div class="gb-dep">${a.length ? `<span class="gb-dl">after</span>${chips(a)}` : ''}${u.length ? `<span class="gb-dl">unlocks</span>${chips(u)}` : ''}</div>`
}

function rowHTML(t, c) {
  const s = stateOf(t, c), own = ownerOf(t), p = partnerOf()
  const mineTask = own === me() || own === 'both'
  const bl = unmet(t)
  const label = s === 'now' ? 'Your step now' : s === 'partner' ? esc(names[p]) + ' is on this'
              : s === 'done' ? 'Done · ' + shortDate(t.updated_at) : s === 'waiting' ? 'Waiting' : 'Ready'
  const meta = (s === 'waiting' && bl.length)
    ? `<span class="w">Waiting for: ${esc(bl[0].title.slice(0, 40))}${bl.length > 1 ? ' and ' + (bl.length - 1) + ' more' : ''}</span>` : ''
  const canT = canToggleTask(t, session, gig)
  let btn = ''
  if (t.done) { if (mineTask && canT) btn = `<button type="button" class="gb-ok undo" data-act="tick" data-id="${t.task_id}">Undo</button>` }
  else if (mineTask && canT && (ready(t) || override)) btn = `<button type="button" class="gb-ok" data-act="tick" data-id="${t.task_id}">Mark done</button>`
  const ownLabel = own === 'lead' ? 'Lead' : own === 'doer' ? 'Doer' : 'Both'

  return `
    <div class="gb-row ${own} ${s}" id="gbr-${t.task_id}" data-tid="${t.task_id}">
      <div class="gb-nd">${num(t)}</div>
      <div class="gb-card">
        <div class="gb-cm">
          <div class="gb-ck"><span class="gb-own ${own}">${ownLabel}</span>${label}${hasWarn(t) && !t.done ? '<span class="gb-warn">Read first</span>' : ''}</div>
          <div class="gb-ct">${esc(t.title)}</div>
          ${meta ? `<div class="gb-cs">${meta}</div>` : ''}
          ${depHTML(t)}
        </div>
        <div class="gb-ca">${btn}<button type="button" class="gb-dt" data-act="open" data-id="${t.task_id}">${t.details ? 'Show how' : 'Details'}</button></div>
      </div>
    </div>`
}

// ── MAP VIEW ──────────────────────────────────────────────────────────────

function mapHTML(c) {
  const cols = PKGS.map(([k, l]) => [k, l])
  if (tasks.some(t => pkgOf(t) === 'unsorted')) cols.push(['unsorted', 'Unsorted'])
  const body = cols.map(([k, l], ci) => {
    const L = sortTasks(tasks.filter(t => pkgOf(t) === k)), d = L.filter(t => t.done).length
    return `<div class="gb-mcol"><h3>${esc(l)}<span>${d} / ${L.length}</span></h3><div class="gb-mlist">${
      L.map(t => `<button type="button" class="gb-mnode ${ownerOf(t)} ${stateOf(t, c)}" data-act="open" data-id="${t.task_id}" data-tid="${t.task_id}" data-col="${ci}" title="${esc(t.title)}"><span class="no">#${num(t)}</span><span class="t">${esc(t.title)}</span></button>`).join('') || '<div class="gb-empty">Nothing here yet.</div>'
    }</div></div>`
  }).join('')
  return `<div class="gb-map"><div class="gb-mgrid" id="gbMgrid" style="grid-template-columns:repeat(${cols.length},minmax(172px,1fr))"><svg class="gb-svg" id="gbSvg"></svg>${body}</div></div>`
}

function drawEdges() {
  const grid = document.getElementById('gbMgrid'), svg = document.getElementById('gbSvg')
  if (!grid || !svg) return
  const gr = grid.getBoundingClientRect()
  svg.setAttribute('width', grid.scrollWidth); svg.setAttribute('height', grid.scrollHeight)
  const pos = new Map()
  grid.querySelectorAll('.gb-mnode').forEach(n => {
    const r = n.getBoundingClientRect()
    pos.set(n.dataset.tid, { l: r.left - gr.left, r: r.right - gr.left, y: r.top - gr.top + r.height / 2, col: +n.dataset.col })
  })
  const m = idx()
  let out = `<defs>
    <marker id="gbaO" viewBox="0 0 8 8" refX="7" refY="4" markerWidth="7" markerHeight="7" orient="auto"><path d="M0 0L8 4L0 8z" fill="#1e4d2b"/></marker>
    <marker id="gbaB" viewBox="0 0 8 8" refX="7" refY="4" markerWidth="7" markerHeight="7" orient="auto"><path d="M0 0L8 4L0 8z" fill="#b5201a"/></marker></defs>`
  tasks.forEach(t => after(t).forEach(a => {
    const s = pos.get(a), e = pos.get(t.task_id), src = m.get(a)
    if (!s || !e || !src) return
    let d
    if (s.col < e.col) { const dx = Math.max(30, (e.l - s.r) / 2); d = `M${s.r} ${s.y} C${s.r + dx} ${s.y} ${e.l - dx} ${e.y} ${e.l} ${e.y}` }
    else if (s.col === e.col) { d = `M${s.r} ${s.y} C${s.r + 26} ${s.y} ${e.r + 26} ${e.y} ${e.r} ${e.y}` }
    else { d = `M${s.l} ${s.y} C${s.l - 60} ${s.y} ${e.r + 60} ${e.y} ${e.r} ${e.y}` }
    out += `<path class="gb-edge ${src.done ? 'ok' : 'blk'}" data-from="${a}" data-to="${t.task_id}" marker-end="url(#${src.done ? 'gbaO' : 'gbaB'})" d="${d}"/>`
  }))
  svg.innerHTML = out
}

// ── TRACE (hover) ─────────────────────────────────────────────────────────

function setTrace(id) {
  const root = document.getElementById('gbBody')
  if (!root) return
  if (!id) {
    root.classList.remove('gb-tracing')
    root.querySelectorAll('.t-self,.t-up,.t-down').forEach(el => el.classList.remove('t-self', 't-up', 't-down'))
    root.querySelectorAll('.gb-edge.hi').forEach(el => el.classList.remove('hi'))
    return
  }
  const up = upstream(id), down = downstream(id)
  root.classList.add('gb-tracing')
  root.querySelectorAll('[data-tid]').forEach(el => {
    const x = el.dataset.tid
    el.classList.toggle('t-self', x === id)
    el.classList.toggle('t-up', up.has(x))
    el.classList.toggle('t-down', down.has(x))
  })
  root.querySelectorAll('.gb-edge').forEach(el => {
    const f = el.dataset.from, t = el.dataset.to
    const inUp = (f === id || up.has(f)) && (t === id || up.has(t))
    const inDown = (f === id || down.has(f)) && (t === id || down.has(t))
    el.classList.toggle('hi', inUp || inDown)
  })
}

document.addEventListener('mouseover', e => {
  const el = e.target.closest ? e.target.closest('#gbBody [data-tid]') : null
  setTrace(el ? el.dataset.tid : null)
})
document.addEventListener('mouseleave', () => setTrace(null))

// ── DRAWER ────────────────────────────────────────────────────────────────

function openDrawer(id) { drawerId = id; renderDrawer(); $dr.classList.add('o'); $dim.classList.add('o') }
function closeDrawer() { drawerId = null; $dr.classList.remove('o'); $dim.classList.remove('o') }

function pill(x, cls) {
  return `<button type="button" class="gb-pill ${cls}" data-act="open" data-id="${x.task_id}" title="${esc(x.title)}"><b>#${num(x)}</b>${esc(x.title.slice(0, 44))}</button>`
}

function renderDrawer() {
  const t = tasks.find(x => x.task_id === drawerId)
  if (!t) { closeDrawer(); return }
  const c = ctx(), s = stateOf(t, c), m = idx()
  const own = ownerOf(t), canT = canToggleTask(t, session, gig), canM = canManageTask(t, session, gig)
  const needs = after(t).map(id => m.get(id)).filter(Boolean)
  const unl = unlocksOf(t)
  const list = sortTasks(tasks), i = list.findIndex(x => x.task_id === t.task_id)

  const stateTxt = t.done ? 'Done · ' + shortDate(t.updated_at)
    : s === 'waiting' ? 'Waiting for ' + unmet(t).length + ' earlier step' + (unmet(t).length > 1 ? 's' : '') : 'Ready to start'
  let tickBtn = ''
  if (canT) {
    if (t.done) tickBtn = `<button type="button" class="gb-ok undo" data-act="tick" data-id="${t.task_id}">Undo</button>`
    else if (ready(t) || override) tickBtn = `<button type="button" class="gb-ok" data-act="tick" data-id="${t.task_id}">Mark done</button>`
  }

  const path = `
    <div class="gb-path">
      <div class="gb-pcol">${needs.length ? needs.map(x => pill(x, x.done ? 'd' : 'w')).join('') : '<div class="gb-mut">Starts any time</div>'}</div>
      <div class="gb-arrow">&rarr;</div>
      <div class="gb-pthis">#${num(t)} ${esc(t.title)}</div>
      <div class="gb-arrow">&rarr;</div>
      <div class="gb-pcol">${unl.length ? unl.map(x => pill(x, x.done ? 'd' : (ready(x) ? '' : 'w'))).join('') : '<div class="gb-mut">Nothing waits on it</div>'}</div>
    </div>`

  const how = t.details ? `<div><label class="l">How</label><div class="gb-how">${parseDetails(t.details).map(b =>
      b.type === 'code' ? `<div class="gb-code"><button type="button" class="gb-copy" data-act="copy">Copy</button><pre>${esc(b.text)}</pre></div>`
    : b.type === 'warn' ? `<div class="gb-wbox">${esc(b.text)}</div>`
    : b.type === 'ref' ? `<div class="ref">${esc(b.text)}</div>`
    : `<p>${esc(b.text)}</p>`).join('')}
      <div class="gb-foot">Replace every &lt;angle bracket value&gt; before pressing Enter. Run commands one at a time unless the text says otherwise.</div></div></div>` : ''

  const chips = needs.map(a => `<span class="gb-chip">#${num(a)} ${esc(a.title.slice(0, 34))}<button type="button" data-act="rmafter" data-id="${t.task_id}" data-dep="${a.task_id}" aria-label="Remove">&times;</button></span>`).join('')
  const blocked = cannotPrecede(t.task_id)
  const opts = sortTasks(tasks).filter(x => !blocked.has(x.task_id) && !after(t).includes(x.task_id))
    .map(x => `<option value="${x.task_id}">#${num(x)} ${esc(x.title.slice(0, 50))}</option>`).join('')

  const edit = canM ? `
    <div class="gb-two">
      <div><label class="l">Stage</label><select data-act="pkg" data-id="${t.task_id}">${PKGS.map(([k, l]) => `<option value="${k}" ${pkgOf(t) === k ? 'selected' : ''}>${l}</option>`).join('')}</select></div>
      <div><label class="l">Owner</label><select data-act="owner" data-id="${t.task_id}">${OWNERS.map(([k, l]) => `<option value="${k}" ${own === k ? 'selected' : ''}>${l}</option>`).join('')}</select></div>
    </div>
    <div><label class="l">Comes after</label>${chips ? `<div class="gb-chips">${chips}</div>` : '<div class="gb-mut">Nothing. It can start any time.</div>'}
      <select data-act="addafter" data-id="${t.task_id}"><option value="">Add a task it waits for&hellip;</option>${opts}</select></div>
    <button type="button" class="gb-del" data-act="del" data-id="${t.task_id}">Delete task</button>` : ''

  $dr.innerHTML = `
    <div class="gb-dh"><div><div class="k">#${num(t)} · ${esc((PKGS.find(p => p[0] === pkgOf(t)) || [0, 'Unsorted'])[1])} · ${own === 'both' ? 'Both' : esc(names[own])}</div><div class="t">${esc(t.title)}</div></div>
      <button type="button" data-act="close">Close</button></div>
    <div class="gb-db">
      <div class="gb-state"><span>${esc(stateTxt)}</span>${tickBtn}</div>
      <div><label class="l">Path</label>${path}</div>
      ${how}
      ${edit}
    </div>
    <div class="gb-df"><button type="button" data-act="open" data-id="${list[Math.max(0, i - 1)].task_id}">Previous task</button>
      <button type="button" data-act="open" data-id="${list[Math.min(list.length - 1, i + 1)].task_id}">Next task</button></div>`
}

// ── ACTIONS ───────────────────────────────────────────────────────────────

async function save(t, patch, label) {
  const before = { ...t }
  Object.assign(t, patch)
  renderAll()
  const { error } = await updateTask(db, t.task_id, patch)
  if (error) { Object.assign(t, before); renderAll(); showToast((label || 'Could not save') + ': ' + error.message, 'err') }
}

async function tick(id) {
  const t = tasks.find(x => x.task_id === id)
  if (!t) return
  const prev = t.done, done = !prev
  t.done = done
  renderAll()
  const { error } = await toggleTaskDone(db, id, done)
  if (error) { t.done = prev; renderAll(); showToast('Could not update task', 'err') }
}

function jumpTo(id) {
  const t = tasks.find(x => x.task_id === id)
  if (!t) return
  if (view === 'map') { openDrawer(id); return }
  openStages.add(pkgOf(t))
  renderAll()
  const row = document.getElementById('gbr-' + id)
  if (row) {
    row.scrollIntoView({ behavior: 'smooth', block: 'center' })
    row.classList.add('gb-flash')
    setTimeout(() => row.classList.remove('gb-flash'), 1300)
  }
}

async function addTask(k) {
  const input = document.getElementById('gbai-' + k)
  const title = input ? input.value.trim() : ''
  if (!title) { showToast('Enter a task title', 'err'); return }
  const owner = document.getElementById('gbao-' + k).value
  if (owner === 'doer' && !gig.rover_id) { showToast('This gig has no Doer yet', 'err'); return }
  const pos = Math.max(0, ...tasks.map(x => x.pos || 0)) + 1
  const { data, error } = await createTask(db, {
    gig_id: gig.gig_id, title,
    assigned_to: owner === 'doer' ? gig.rover_id : gig.pacer_id,
    created_by: session.user_id, done: false,
    owner, package: k, pos, after_ids: [],
  })
  if (error) { showToast('Could not add: ' + error.message, 'err'); return }
  tasks.push(Array.isArray(data) ? data[0] : data)
  openStages.add(k)
  renderAll()
}

document.addEventListener('click', async e => {
  const el = e.target.closest ? e.target.closest('[data-act]') : null
  if (!el || el.tagName === 'SELECT' || el.tagName === 'INPUT') return
  const act = el.dataset.act, id = el.dataset.id

  if (act === 'tick') await tick(id)
  else if (act === 'open') openDrawer(id)
  else if (act === 'close') closeDrawer()
  else if (act === 'jump') jumpTo(id)
  else if (act === 'stage') { const k = el.dataset.k; openStages.has(k) ? openStages.delete(k) : openStages.add(k); renderBody() }
  else if (act === 'nav') {
    const k = el.dataset.k
    if (view === 'map') return
    openStages.add(k); renderBody()
    const s = document.getElementById('gbst-' + k); if (s) s.scrollIntoView({ behavior: 'smooth', block: 'start' })
  }
  else if (act === 'view') { view = el.dataset.v; setTrace(null); renderAll() }
  else if (act === 'viewas') { viewAs = el.dataset.v; try { localStorage.setItem('gb_view_as', viewAs) } catch (x) {} stagesInit = false; renderAll() }
  else if (act === 'openall') { PKG_KEYS.forEach(k => openStages.add(k)); renderBody() }
  else if (act === 'upload' && uploader) uploader.open()
  else if (act === 'add') await addTask(el.dataset.k)
  else if (act === 'copy') {
    const pre = el.parentElement.querySelector('pre')
    const text = pre ? pre.textContent : ''
    try { await navigator.clipboard.writeText(text); el.textContent = 'Copied'; setTimeout(() => { el.textContent = 'Copy' }, 1600) }
    catch (x) { const r = document.createRange(); r.selectNodeContents(pre); const s = window.getSelection(); s.removeAllRanges(); s.addRange(r); el.textContent = 'Select and copy' }
  }
  else if (act === 'rmafter') {
    const t = tasks.find(x => x.task_id === id)
    if (t) await save(t, { after_ids: after(t).filter(d => d !== el.dataset.dep) })
  }
  else if (act === 'del') {
    const t = tasks.find(x => x.task_id === id)
    if (!t || !confirm('Delete "' + t.title + '"?')) return
    const { error } = await deleteTask(db, id)
    if (error) { showToast('Could not delete: ' + error.message, 'err'); return }
    tasks = tasks.filter(x => x.task_id !== id)
    closeDrawer(); renderAll()
  }
})

document.addEventListener('change', async e => {
  const el = e.target
  if (!el.dataset || !el.dataset.act) return
  const act = el.dataset.act
  if (act === 'override') { override = el.checked; renderAll(); return }
  const t = tasks.find(x => x.task_id === el.dataset.id)
  if (!t) return
  if (act === 'pkg') {
    const pos = Math.max(0, ...tasks.map(x => x.pos || 0)) + 1
    openStages.add(el.value)
    await save(t, { package: el.value, pos })
  }
  else if (act === 'owner') await save(t, { owner: el.value, assigned_to: el.value === 'doer' ? gig.rover_id : gig.pacer_id })
  else if (act === 'addafter' && el.value) await save(t, { after_ids: [...after(t), el.value] })
})

document.addEventListener('keydown', e => {
  if (e.key === 'Escape' && drawerId) closeDrawer()
  if (e.key === 'Enter' && e.target.matches && e.target.matches('.gb-addrow input')) { e.preventDefault(); addTask(e.target.dataset.k) }
})
$dim.addEventListener('click', closeDrawer)
window.addEventListener('resize', () => { if (view === 'map') drawEdges() })

// ── DECORATIVE PUNCH STRIP (same as the other pages) ──────────────────────

function buildPunchStrip() {
  const strip = document.getElementById('topPunchStrip')
  if (!strip || strip.children.length) return
  const pattern = [1,0,0,1,0,1,1,0,1,0,0,1,1,0,0,1,0,1,0,1,1,0,2,0,1,0,0,1,0,1]
  for (let s = 0; s < 2; s++) {
    const div = document.createElement('div')
    div.className = 'punch-holes' + (s === 1 ? ' punch-holes-2' : '')
    for (let r = 0; r < 6; r++) pattern.forEach(p => {
      const h = document.createElement('div')
      h.className = 'hole' + (p === 1 ? ' punched' : p === 2 ? ' punched red' : '')
      div.appendChild(h)
    })
    strip.appendChild(div)
  }
}

init()
