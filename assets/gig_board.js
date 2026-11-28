/**
 * gig_board.js — Vidai to Mulai · Task Board (Major gigs)
 * Open as gig_board.html?gig_id=...  (the gig page links here for Major gigs)
 *
 * One column per package (Plan, Execute, Test, Deploy, Reflect), one card per
 * gig task. A card is "blocked" until every task it comes after is done.
 * Permissions are the same as the gig's task list: the gig's Lead, Doer and
 * admins may tick; the Lead, admins and a task's creator may edit or delete.
 *
 * Needs the columns added by gig_tasks_upload.sql (owner, package, pos,
 * after_ids). Tasks without them show up in "Unsorted".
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
const OWNERS = [['doer', 'Doer'], ['lead', 'Lead'], ['both', 'Both']]
const PKG_KEYS = PKGS.map(p => p[0])
const POLL_MS = 20000

// ── STATE ─────────────────────────────────────────────────────────────────

const gigId = new URLSearchParams(window.location.search).get('gig_id')
let gig = null
let tasks = []
let names = { lead: 'Lead', doer: 'Doer' }
let openEdit = null        // task_id whose edit panel is open
let override = false       // "allow out of order"
let uploader = null        // set for the gig's Lead and admins

const $top = document.getElementById('gbTop')
const $board = document.getElementById('board')

// ── PURE HELPERS ──────────────────────────────────────────────────────────

const first  = n => (n || '').trim().split(/\s+/)[0]
const ownerOf = t => t.owner || (t.assigned_to && t.assigned_to === gig.pacer_id ? 'lead' : 'doer')
const pkgOf   = t => PKG_KEYS.includes(t.package) ? t.package : 'unsorted'
const byId    = () => new Map(tasks.map(t => [t.task_id, t]))
const unmet   = t => { const m = byId(); return (t.after_ids || []).map(id => m.get(id)).filter(x => x && !x.done) }
const unlocks = t => tasks.filter(x => !x.done && (x.after_ids || []).includes(t.task_id)).length

/** Plan check (information only; wire into gig_actions.js later if you want a lock). */
export function planCheck(list) {
  if (!list.length) return { ok: false, msg: 'No tasks yet' }
  const missing = ['plan', 'execute', 'test'].filter(p => !list.some(t => t.package === p))
  if (missing.length) return { ok: false, msg: 'Nothing in ' + missing.map(p => p[0].toUpperCase() + p.slice(1)).join(', ') + ' yet' }
  return { ok: true, msg: 'Plan complete' }
}

// A task may not come after itself or after anything that already waits on it.
function cannotPrecede(id) {
  const out = new Set([id])
  let grew = true
  while (grew) {
    grew = false
    tasks.forEach(t => {
      if (!out.has(t.task_id) && (t.after_ids || []).some(a => out.has(a))) { out.add(t.task_id); grew = true }
    })
  }
  return out
}

const sortTasks = list => [...list].sort((a, b) =>
  ((a.pos ?? 1e9) - (b.pos ?? 1e9)) || (new Date(a.created_at) - new Date(b.created_at)))

// ── LOAD ──────────────────────────────────────────────────────────────────

async function loadTasks() {
  const { data, error } = await fetchTasksByGig(db, gigId)
  if (error) { showToast('Could not load tasks: ' + error.message, 'err'); return false }
  tasks = data || []
  return true
}

async function init() {
  if (!gigId) {
    $board.innerHTML = '<div class="gb-msg">Open a task board from a Major gig: choose a gig in <a href="gig_index.html">Gigs</a>, edit it, then press "Open task board".</div>'
    return
  }

  const { data, error } = await fetchGigById(db, gigId)
  if (error || !data) { $board.innerHTML = '<div class="gb-msg">Could not load this gig.</div>'; return }
  gig = data

  const member = session.role === 'admin' || gig.pacer_id === session.user_id || gig.rover_id === session.user_id
  if (!member) { $board.innerHTML = '<div class="gb-msg">The board is for this gig\'s Lead, Doer and admins.</div>'; return }

  const { data: users } = await fetchUsersByIds(db, [gig.pacer_id, gig.rover_id])
  ;(users || []).forEach(u => {
    if (u.user_id === gig.pacer_id) names.lead = first(u.name)
    if (u.user_id === gig.rover_id) names.doer = first(u.name)
  })

  if (gig.scale !== 'major') {
    $board.innerHTML = `<div class="gb-msg">${esc(gig.gig_code)} is a Minor gig, so it uses the simple task list. <a href="create_gig.html?gig_id=${gigId}">Back to the gig</a>.</div>`
    return
  }

  if (!(await loadTasks())) return

  if (session.role === 'admin' || gig.pacer_id === session.user_id) {
    uploader = initTaskUpload({
      db, userId: session.user_id,
      getGig: () => gig, getTasks: () => tasks,
      onDone: async () => { await loadTasks(); render() },
    })
  }

  render()
  setInterval(refresh, POLL_MS)
}

// Pick up the partner's ticks without disturbing anyone who is typing or editing.
async function refresh() {
  if (document.hidden || openEdit) return
  const a = document.activeElement
  if (a && /^(INPUT|SELECT|TEXTAREA)$/.test(a.tagName)) return
  if (await loadTasks()) render()
}

// ── RENDER ────────────────────────────────────────────────────────────────

function render() {
  const done = tasks.filter(t => t.done).length
  const pct = tasks.length ? Math.round(100 * done / tasks.length) : 0
  const check = planCheck(tasks)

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
      ${uploader ? '<button type="button" class="tu-open" id="gbUpload">Upload tasks</button>' : ''}
      <label class="gb-opt"><input type="checkbox" id="gbOverride" ${override ? 'checked' : ''}> Allow ticking out of order</label>
    </div>`

  const cols = PKGS.map(([k, label]) => [k, label])
  if (tasks.some(t => pkgOf(t) === 'unsorted')) cols.push(['unsorted', 'Unsorted'])

  $board.innerHTML = `<div class="gb-cols">${cols.map(([k, label]) => columnHTML(k, label)).join('')}</div>`
  document.getElementById('gbOverride').onchange = e => { override = e.target.checked; render() }
  const up = document.getElementById('gbUpload')
  if (up) up.onclick = () => uploader.open()
}

function columnHTML(key, label) {
  const list = sortTasks(tasks.filter(t => pkgOf(t) === key))
  const done = list.filter(t => t.done).length
  const pct = list.length ? 100 * done / list.length : 0
  const body = list.length ? list.map(cardHTML).join('') : '<div class="gb-empty">Nothing here yet.</div>'
  const add = key === 'unsorted' ? '' : `
    <div class="gb-add" data-pkg="${key}">
      <input type="text" placeholder="Add a task to ${esc(label)}" aria-label="Add a task to ${esc(label)}">
      <select aria-label="Owner">${OWNERS.map(([v, l]) => `<option value="${v}">${l}</option>`).join('')}</select>
      <button type="button" data-act="add">Add</button>
    </div>`
  return `
    <section class="gb-col">
      <div class="gb-col-head">
        <div class="gb-col-top"><span class="gb-col-name">${esc(label)}</span><span class="gb-col-n">${done} / ${list.length}</span></div>
        <div class="gb-col-bar"><i style="width:${pct}%"></i></div>
      </div>
      <div class="gb-col-body">${body}</div>
      ${add}
    </section>`
}

function cardHTML(t) {
  const blockers = unmet(t)
  const blocked = blockers.length > 0 && !t.done && !override
  const waiting = blockers.length > 0 && !t.done
  const manage = canManageTask(t, session, gig)
  const toggle = canToggleTask(t, session, gig)
  const own = ownerOf(t)
  const ownLabel = own === 'lead' ? 'Lead' : own === 'doer' ? 'Doer' : 'Both'
  const cls = t.done ? 'done' : (blocked ? 'blocked' : '')
  const n = unlocks(t)

  let wait = ''
  if (waiting) {
    const more = blockers.length > 1 ? ` and ${blockers.length - 1} more` : ''
    wait = `<span class="gb-wait">Waiting for: ${esc(blockers[0].title.slice(0, 38))}${more}</span>`
  }

  return `
    <article class="gb-card ${cls}" data-id="${t.task_id}">
      <div class="gb-row">
        <input type="checkbox" class="gb-tick" data-act="tick" ${t.done ? 'checked' : ''} ${(toggle && !blocked) ? '' : 'disabled'} aria-label="Mark done: ${esc(t.title)}">
        <div class="gb-title">${t.pos ? `<span class="gb-num">#${t.pos}</span>` : ''}${esc(t.title)}</div>
      </div>
      <div class="gb-meta">
        <span class="gb-own ${own}">${ownLabel}</span>
        ${wait}
        ${(!t.done && n) ? `<span class="gb-unlock">Unlocks ${n}</span>` : ''}
        ${manage ? `<button type="button" class="gb-edit-btn ${openEdit === t.task_id ? 'on' : ''}" data-act="edit">${openEdit === t.task_id ? 'Close' : 'Edit'}</button>` : ''}
      </div>
      ${openEdit === t.task_id && manage ? panelHTML(t) : ''}
    </article>`
}

function panelHTML(t) {
  const m = byId()
  const chips = (t.after_ids || []).map(id => m.get(id)).filter(Boolean)
    .map(a => `<span class="gb-chip">${esc(a.title.slice(0, 40))}<button type="button" data-act="rmafter" data-dep="${a.task_id}" aria-label="Remove">&times;</button></span>`).join('')
  const blocked = cannotPrecede(t.task_id)
  const options = sortTasks(tasks)
    .filter(x => !blocked.has(x.task_id) && !(t.after_ids || []).includes(x.task_id))
    .map(x => `<option value="${x.task_id}">${x.pos ? '#' + x.pos + ' ' : ''}${esc(x.title.slice(0, 60))}</option>`).join('')

  return `
    <div class="gb-panel">
      <div class="gb-two">
        <div><label>Package</label><select data-act="pkg">${PKGS.map(([v, l]) => `<option value="${v}" ${pkgOf(t) === v ? 'selected' : ''}>${l}</option>`).join('')}</select></div>
        <div><label>Owner</label><select data-act="owner">${OWNERS.map(([v, l]) => `<option value="${v}" ${ownerOf(t) === v ? 'selected' : ''}>${l}</option>`).join('')}</select></div>
      </div>
      <div>
        <label>Comes after</label>
        ${chips ? `<div class="gb-chips">${chips}</div>` : '<div class="gb-empty" style="padding:0 0 6px">Nothing. It can start any time.</div>'}
        <select data-act="addafter"><option value="">Add a task it waits for&hellip;</option>${options}</select>
      </div>
      <button type="button" class="gb-del" data-act="del">Delete task</button>
    </div>`
}

// ── ACTIONS ───────────────────────────────────────────────────────────────

const taskOf = el => tasks.find(t => t.task_id === el.closest('.gb-card')?.dataset.id)

async function save(t, patch, label) {
  const before = { ...t }
  Object.assign(t, patch)
  render()
  const { error } = await updateTask(db, t.task_id, patch)
  if (error) {
    Object.assign(t, before)
    render()
    showToast((label || 'Could not save') + ': ' + error.message, 'err')
  }
}

$board.addEventListener('click', async e => {
  const el = e.target.closest('[data-act]')
  if (!el || el.tagName === 'SELECT' || el.tagName === 'INPUT') return
  const act = el.dataset.act

  if (act === 'add') { await addTask(el.closest('.gb-add')); return }

  const t = taskOf(el)
  if (!t) return

  if (act === 'edit') { openEdit = openEdit === t.task_id ? null : t.task_id; render() }
  else if (act === 'rmafter') {
    await save(t, { after_ids: (t.after_ids || []).filter(id => id !== el.dataset.dep) })
  }
  else if (act === 'del') {
    if (!confirm('Delete "' + t.title + '"?')) return
    const { error } = await deleteTask(db, t.task_id)
    if (error) { showToast('Could not delete: ' + error.message, 'err'); return }
    tasks = tasks.filter(x => x.task_id !== t.task_id)
    openEdit = null
    render()
  }
})

$board.addEventListener('change', async e => {
  const el = e.target.closest('[data-act]')
  if (!el) return
  const act = el.dataset.act
  const t = taskOf(el)
  if (!t) return

  if (act === 'tick') {
    const done = el.checked
    const prev = t.done
    t.done = done
    render()
    const { error } = await toggleTaskDone(db, t.task_id, done)
    if (error) { t.done = prev; render(); showToast('Could not update task', 'err') }
  }
  else if (act === 'pkg') {
    const pos = Math.max(0, ...tasks.map(x => x.pos || 0)) + 1
    await save(t, { package: el.value, pos })
  }
  else if (act === 'owner') {
    const owner = el.value
    await save(t, { owner, assigned_to: owner === 'doer' ? gig.rover_id : gig.pacer_id })
  }
  else if (act === 'addafter' && el.value) {
    await save(t, { after_ids: [...(t.after_ids || []), el.value] })
  }
})

$board.addEventListener('keydown', e => {
  if (e.key === 'Enter' && e.target.matches('.gb-add input')) {
    e.preventDefault()
    addTask(e.target.closest('.gb-add'))
  }
})

async function addTask(box) {
  const input = box.querySelector('input')
  const title = input.value.trim()
  if (!title) { showToast('Enter a task title', 'err'); return }
  const owner = box.querySelector('select').value
  if (owner === 'doer' && !gig.rover_id) { showToast('This gig has no Doer yet', 'err'); return }

  const pos = Math.max(0, ...tasks.map(x => x.pos || 0)) + 1
  const { data, error } = await createTask(db, {
    gig_id: gig.gig_id, title,
    assigned_to: owner === 'doer' ? gig.rover_id : gig.pacer_id,
    created_by: session.user_id, done: false,
    owner, package: box.dataset.pkg, pos, after_ids: [],
  })
  if (error) { showToast('Could not add: ' + error.message, 'err'); return }
  tasks.push(Array.isArray(data) ? data[0] : data)
  render()
}

// ── DECORATIVE PUNCH STRIP (same as the other pages) ──────────────────────

;(function () {
  const strip = document.getElementById('topPunchStrip')
  if (!strip) return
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
})()

init()
