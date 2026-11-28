/**
 * task_upload.js — Vidai to Mulai · Upload tasks (CSV) onto a gig
 *
 * CSV columns:  ref ; package ; owner ; task ; after
 *   ref      any short label you choose (1, 2, p1 ...). Blank = the row number.
 *   package  Plan / Execute / Test / Deploy / Reflect. Blank = Execute.
 *   owner    Lead / Doer / Both. Blank = Doer.
 *   task     the title (required)
 *   after    refs that must be done first, e.g. 2,5. Optional.
 * Comma, semicolon or tab separated (Swiss Excel saves with semicolons).
 *
 * "Lead" and "Doer" are the gig's own Lead and Doer, never names.
 * "Both" is assigned to the Lead and recorded as owner = both.
 * Tasks whose title and owner already exist on the gig are skipped, so
 * uploading twice never duplicates. Nothing is saved until the preview is confirmed.
 */

import { createTask, esc } from './vtm_api.js'

export const PACKAGES = ['plan', 'execute', 'test', 'deploy', 'reflect']
export const OWNERS   = ['lead', 'doer', 'both']

// ── PARSING ───────────────────────────────────────────────────────────────

function detectDelimiter(text) {
  const head = text.split(/\r?\n/)[0] || ''
  const count = ch => head.split(ch).length - 1
  const sc = count(';'), cc = count(','), tc = count('\t')
  if (tc > 0 && tc >= sc && tc >= cc) return '\t'
  return sc > cc ? ';' : ','
}

function parseCsv(text, d) {
  const rows = []
  let row = [], cell = '', q = false
  for (let i = 0; i < text.length; i++) {
    const c = text[i]
    if (q) {
      if (c === '"') { if (text[i + 1] === '"') { cell += '"'; i++ } else q = false }
      else cell += c
    } else if (c === '"') q = true
    else if (c === d) { row.push(cell); cell = '' }
    else if (c === '\n' || c === '\r') {
      if (c === '\r' && text[i + 1] === '\n') i++
      row.push(cell); rows.push(row); row = []; cell = ''
    } else cell += c
  }
  if (cell !== '' || row.length) { row.push(cell); rows.push(row) }
  return rows.filter(r => r.some(x => x.trim() !== ''))
}

/**
 * Turn CSV text into checked rows.
 * gig: { gig_id, pacer_id, rover_id }   existing: tasks already on the gig
 * Returns { rows, newCount, skipCount, errorCount }
 */
export function parseTasks(text, gig, existing = []) {
  text = text.replace(/^\uFEFF/, '')
  const table = parseCsv(text, detectDelimiter(text))
  if (!table.length) return { rows: [], newCount: 0, skipCount: 0, errorCount: 0 }

  const head = table[0].map(h => h.trim().toLowerCase())
  let idx = { ref: 0, package: 1, owner: 2, task: 3, after: 4 }
  if (head.includes('task')) {
    idx = {}
    ;['ref', 'package', 'owner', 'task', 'after'].forEach(k => { idx[k] = head.indexOf(k) })
    table.shift()
  }
  const get = (r, k) => (idx[k] >= 0 && r[idx[k]] != null) ? String(r[idx[k]]).trim() : ''

  // A task is "the same" when title AND owner match, so the same wording can
  // legitimately appear once for the Lead and once for the Doer.
  const ownerOf = t => t.owner || (t.assigned_to && t.assigned_to === gig.pacer_id ? 'lead' : 'doer')
  const sig = (title, owner) => String(title).trim().toLowerCase() + '|' + owner
  const existingByTitle = new Map(existing.map(t => [sig(t.title, ownerOf(t)), t.task_id]))
  const rows = []
  const byRef = new Map()
  const titlesSeen = new Set()

  table.forEach((r, i) => {
    const row = { n: i + 1, ref: get(r, 'ref') || String(i + 1), title: get(r, 'task'), notes: [], errors: [], skip: false }

    // package
    const pkgRaw = get(r, 'package').toLowerCase()
    if (!pkgRaw) { row.pkg = 'execute'; row.notes.push('package set to Execute') }
    else if (PACKAGES.includes(pkgRaw)) row.pkg = pkgRaw
    else { row.pkg = pkgRaw; row.errors.push('unknown package "' + get(r, 'package') + '"') }

    // owner
    const ownRaw = get(r, 'owner').toLowerCase()
    if (!ownRaw) { row.owner = 'doer'; row.notes.push('owner set to Doer') }
    else if (OWNERS.includes(ownRaw)) row.owner = ownRaw
    else { row.owner = ownRaw; row.errors.push('unknown owner "' + get(r, 'owner') + '"') }

    if (row.owner === 'doer' && !gig.rover_id) row.errors.push('the gig has no Doer')
    if ((row.owner === 'lead' || row.owner === 'both') && !gig.pacer_id) row.errors.push('the gig has no Lead')

    // title
    const key = sig(row.title, row.owner)
    if (!row.title) row.errors.push('task title is empty')
    else if (titlesSeen.has(key)) row.errors.push('same task and owner appear twice in the file')
    titlesSeen.add(key)

    // ref
    if (byRef.has(row.ref)) row.errors.push('ref "' + row.ref + '" is used twice')

    // already on the gig → skipped, but still usable as an "after" target
    if (row.title && existingByTitle.has(key)) { row.skip = true; row.id = existingByTitle.get(key) }
    else row.id = (crypto.randomUUID ? crypto.randomUUID() : null)

    row.afterRefs = get(r, 'after').split(/[,;|\s]+/).map(x => x.trim()).filter(Boolean)
    if (!byRef.has(row.ref)) byRef.set(row.ref, row)
    rows.push(row)
  })

  // resolve "after"
  rows.forEach(row => {
    row.afterIds = []
    if (row.skip) return
    row.afterRefs.forEach(ref => {
      const target = byRef.get(ref)
      if (!target) row.errors.push('after "' + ref + '": no such ref')
      else if (target === row) row.errors.push('a task cannot come after itself')
      else row.afterIds.push(target.id)
    })
  })

  // circular order
  const byId = new Map(rows.map(r => [r.id, r]))
  const state = new Map()
  const visit = row => {
    if (state.get(row) === 2) return false
    if (state.get(row) === 1) return true
    state.set(row, 1)
    let loop = false
    row.afterIds.forEach(id => { const n = byId.get(id); if (n && visit(n)) loop = true })
    state.set(row, 2)
    if (loop && !row.errors.some(e => e.startsWith('circular'))) row.errors.push('circular order: it waits on itself through other tasks')
    return loop
  }
  rows.forEach(r => visit(r))

  return {
    rows,
    newCount:   rows.filter(r => !r.skip && !r.errors.length).length,
    skipCount:  rows.filter(r => r.skip).length,
    errorCount: rows.filter(r => r.errors.length).length,
  }
}

// ── SAVING ────────────────────────────────────────────────────────────────

export async function saveParsed(db, parsed, gig, existing, userId) {
  const basePos = Math.max(0, ...existing.map(t => t.pos || 0))
  const payloads = parsed.rows.filter(r => !r.skip).map((r, i) => ({
    task_id:     r.id,
    gig_id:      gig.gig_id,
    title:       r.title,
    assigned_to: r.owner === 'doer' ? gig.rover_id : gig.pacer_id,
    created_by:  userId,
    done:        false,
    owner:       r.owner,
    package:     r.pkg,
    pos:         basePos + i + 1,
    after_ids:   r.afterIds,
  }))
  return createTask(db, payloads)
}

// ── TEMPLATE ──────────────────────────────────────────────────────────────

const TEMPLATE =
  'ref;package;owner;task;after\r\n' +
  '1;Plan;Lead;Write down what done looks like;\r\n' +
  '2;Plan;Doer;List what is needed to start;1\r\n' +
  '3;Execute;Both;Do the work together;1,2\r\n' +
  '4;Test;Lead;Check the result;3\r\n' +
  '5;Reflect;Both;Debrief and note what to change;4\r\n'

function downloadTemplate() {
  const blob = new Blob(['\uFEFF' + TEMPLATE], { type: 'text/csv;charset=utf-8' })
  const a = document.createElement('a')
  a.href = URL.createObjectURL(blob)
  a.download = 'gig_tasks_template.csv'
  document.body.appendChild(a); a.click(); a.remove()
}

// ── UI ────────────────────────────────────────────────────────────────────
// A tidy pop-up, opened from the board's "Upload tasks" button.
// initTaskUpload({ db, userId, getGig, getTasks, onDone }) → { open }

export function initTaskUpload({ db, userId, getGig, getTasks, onDone }) {
  if (!document.getElementById('tu-style')) {
    const st = document.createElement('style'); st.id = 'tu-style'
    st.textContent = `
      .tu-open { background: var(--white); border: 1px solid var(--charcoal); color: var(--charcoal); padding: 5px 14px; font: 500 11px var(--font-mono); letter-spacing: .06em; cursor: pointer; }
      .tu-open:hover { background: var(--charcoal); color: var(--white); }
      .tu-overlay { display: none; position: fixed; inset: 0; background: rgba(26,20,16,.55); z-index: 1000; align-items: center; justify-content: center; padding: 20px; }
      .tu-overlay.open { display: flex; }
      .tu-modal { background: var(--white); border: 2px solid var(--black); width: 100%; max-width: 780px; max-height: 90vh; display: flex; flex-direction: column; }
      .tu-mhead { background: var(--black); color: var(--white); padding: 12px 22px; display: flex; justify-content: space-between; align-items: center; }
      .tu-mhead b { font: 400 1.4rem var(--font-display); letter-spacing: .05em; font-weight: 400; }
      .tu-x { background: none; border: none; color: rgba(240,234,216,.7); font-size: 22px; cursor: pointer; line-height: 1; }
      .tu-x:hover { color: var(--white); }
      .tu-mbody { padding: 18px 22px; overflow: auto; }
      .tu-steps { display: grid; grid-template-columns: 1fr 1fr; gap: 14px; }
      .tu-step { border: 1px solid var(--hole); padding: 12px 14px; background: var(--light); }
      .tu-step .n { font: 700 10px var(--font-mono); color: var(--red); letter-spacing: .1em; }
      .tu-step p { font-size: 12.5px; margin: 4px 0 10px; color: var(--charcoal); }
      .tu-btn { background: var(--white); border: 1px solid var(--charcoal); color: var(--charcoal); padding: 6px 14px; font: 500 11px var(--font-mono); cursor: pointer; }
      .tu-btn:hover { background: var(--charcoal); color: var(--white); }
      .tu-step input[type=file] { font-size: 12px; max-width: 100%; }
      .tu-cols { margin: 12px 0 0; font: 400 10.5px var(--font-mono); color: var(--stone); line-height: 1.7; }
      .tu-sum { margin: 16px 0 8px; font: 500 12px var(--font-mono); }
      .tu-sum.bad { color: var(--red); } .tu-sum.ok { color: var(--green); }
      .tu-scroll { max-height: 300px; overflow: auto; border: 1px solid var(--hole); }
      table.tu-tbl { width: 100%; border-collapse: collapse; font-size: 12px; }
      .tu-tbl th { background: var(--charcoal); color: var(--white); font: 500 9px var(--font-mono); letter-spacing: .1em; text-transform: uppercase; padding: 7px 9px; text-align: left; position: sticky; top: 0; }
      .tu-tbl td { padding: 6px 9px; border-bottom: 1px solid var(--light); vertical-align: top; }
      .tu-tbl tr.err td { background: #fceee8; } .tu-tbl tr.skip td { color: var(--stone); }
      .tu-msg { font: 400 10.5px var(--font-mono); } .tu-msg.e { color: var(--red); font-weight: 700; }
      .tu-foot { padding: 12px 22px; border-top: 1px solid var(--light); display: flex; justify-content: flex-end; gap: 10px; }
      .tu-go { background: var(--red); color: var(--white); border: none; padding: 9px 22px; font: 500 11px var(--font-mono); letter-spacing: .08em; text-transform: uppercase; cursor: pointer; }
      .tu-go:hover:not(:disabled) { background: var(--red-dark); } .tu-go:disabled { opacity: .45; cursor: not-allowed; }
      @media (max-width: 640px) { .tu-steps { grid-template-columns: 1fr; } }
    `
    document.head.appendChild(st)
  }

  const overlay = document.createElement('div')
  overlay.className = 'tu-overlay'
  overlay.innerHTML = `
    <div class="tu-modal" role="dialog" aria-modal="true" aria-label="Upload tasks">
      <div class="tu-mhead"><b>Upload tasks</b><button type="button" class="tu-x" aria-label="Close">&times;</button></div>
      <div class="tu-mbody">
        <div class="tu-steps">
          <div class="tu-step"><span class="n">1</span><p>Get the template, fill it in Excel or Sheets, save as CSV.</p><button type="button" class="tu-btn" data-tu="template">Download template</button></div>
          <div class="tu-step"><span class="n">2</span><p>Choose your CSV file. You will see a preview before anything is saved.</p><input type="file" accept=".csv,.txt,text/csv" data-tu="file"></div>
        </div>
        <div class="tu-cols">Columns: ref, package (Plan, Execute, Test, Deploy, Reflect), owner (Lead, Doer, Both; blank = Doer), task, after (refs that must finish first, e.g. 2,5).</div>
        <div data-tu="preview"></div>
      </div>
      <div class="tu-foot"><button type="button" class="tu-btn" data-tu="cancel">Close</button><button type="button" class="tu-go" data-tu="go" hidden></button></div>
    </div>`
  document.body.appendChild(overlay)

  const q = k => overlay.querySelector(`[data-tu="${k}"]`)
  let parsed = null

  const close = () => { overlay.classList.remove('open'); reset() }
  const reset = () => { parsed = null; q('file').value = ''; q('preview').innerHTML = ''; q('go').hidden = true }

  overlay.querySelector('.tu-x').onclick = close
  q('cancel').onclick = close
  overlay.addEventListener('click', e => { if (e.target === overlay) close() })
  q('template').onclick = downloadTemplate

  q('file').onchange = async e => {
    const file = e.target.files && e.target.files[0]
    if (!file) return
    parsed = parseTasks(await file.text(), getGig(), getTasks())
    renderPreview()
  }

  function renderPreview() {
    const go = q('go'), box = q('preview')
    if (!parsed.rows.length) { box.innerHTML = '<div class="tu-sum bad">No rows found in that file.</div>'; go.hidden = true; return }
    const { rows, newCount, skipCount, errorCount } = parsed
    const sum = errorCount
      ? `${errorCount} row${errorCount !== 1 ? 's' : ''} with problems. Fix the file and choose it again.`
      : `${newCount} new task${newCount !== 1 ? 's' : ''} ready` + (skipCount ? `, ${skipCount} already on the gig (skipped)` : '')

    box.innerHTML = `
      <div class="tu-sum ${errorCount ? 'bad' : 'ok'}">${esc(sum)}</div>
      <div class="tu-scroll"><table class="tu-tbl">
        <thead><tr><th>Ref</th><th>Package</th><th>Owner</th><th>Task</th><th>After</th><th>Check</th></tr></thead>
        <tbody>${rows.map(r => {
          const status = r.errors.length ? r.errors.map(m => `<div class="tu-msg e">${esc(m)}</div>`).join('')
            : r.skip ? '<div class="tu-msg">already on the gig, skipped</div>'
            : r.notes.map(m => `<div class="tu-msg">${esc(m)}</div>`).join('') || '<div class="tu-msg">ok</div>'
          return `<tr class="${r.errors.length ? 'err' : r.skip ? 'skip' : ''}"><td>${esc(r.ref)}</td><td>${esc(r.pkg)}</td><td>${esc(r.owner)}</td><td>${esc(r.title)}</td><td>${esc(r.afterRefs.join(', '))}</td><td>${status}</td></tr>`
        }).join('')}</tbody></table></div>`

    go.hidden = false
    go.disabled = !!errorCount || !newCount
    go.textContent = `Add ${newCount} task${newCount !== 1 ? 's' : ''}`
    go.onclick = async () => {
      go.disabled = true; go.textContent = 'Saving…'
      const { error } = await saveParsed(db, parsed, getGig(), getTasks(), userId)
      if (error) { showToast('Upload failed: ' + error.message, 'err'); go.disabled = false; go.textContent = `Add ${newCount} tasks`; return }
      showToast(`Added ${newCount} task${newCount !== 1 ? 's' : ''}`, 'ok')
      close()
      if (onDone) await onDone()
    }
  }

  return { open: () => { reset(); overlay.classList.add('open') } }
}
