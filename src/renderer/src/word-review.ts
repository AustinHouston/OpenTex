// Sending the paper to a coworker, and bringing their copy back (the dialogs; the work is in
// src/main/review-word.ts, review-return.ts and review-package.ts).
//
// Sending: a name, how they'll open it (Word, or OpenTex if they have it), "include my comments",
// then the main process makes the file (a .docx with Track Changes already on, or an .opentex
// review copy) and opens the share menu (Mac) or a new Outlook email (Windows), or shows the file.
// Coming back: a dropped or chosen file is matched to the copy it answers, compared, and its
// changes summed up before they go to the Changes panel. A returned copy saved into the paper's
// folder gets a small "Jane's copy came back" notice in the status bar.
// Receiving someone else's .opentex review copy: it's unpacked into a folder of its own and opened
// there (review-copy.ts tracks the edits and sends them back).

import type { ExportComment } from '../../main/word-export'
import type { InboxItem, PackageInfo, Sent, SentVia } from '../../shared/changes'
import type { ProjectInfo, Settings } from '../../shared/types'
import type { OpenTexApi } from '../../preload/index'
import { esc } from './apphost'
import './word-review.css'

const api = (window as unknown as { opentex: OpenTexApi }).opentex

export interface WordReviewHost {
  project: () => ProjectInfo | null
  settings: () => Settings
  saveSettings: (patch: Partial<Settings>) => Promise<void>
  saveAll: () => Promise<void>
  ensurePandoc: () => Promise<boolean>
  withProgress: (title: string, task: () => Promise<boolean>, opts?: { closeOnSuccess?: boolean }) => Promise<boolean>
  modal: (html: string, setup?: (d: HTMLDialogElement) => void) => Promise<string>
  ask: (message: string, buttons: string[], primary?: number) => Promise<number>
  log: (line: string) => void
  /** Your open comments, ready for the Word file (word-export.ts builds them the same way). */
  exportComments: () => Promise<ExportComment[]>
  /** The text of each open .tex file as it is in the editor (unsaved edits included). */
  currentTexts: () => Record<string, string>
  /** A sent copy was recorded: add it to changes.opentex.json (the store owns that file). */
  recordSent: (s: Sent) => Promise<void>
  /** The copies sent from this project (from the store). */
  sentList: () => Sent[]
  /** Merge a returned copy's suggestions and comments, then show the Changes panel. */
  mergeReturned: (item: InboxItem) => Promise<void>
  /** The normal Word import (a new project from a .docx). */
  importWord: (path: string) => Promise<void>
  /** A short note in the status bar. */
  status: (text: string, cls?: string) => void
  /** Open a project folder: in this window when no folder is open, otherwise in a new window. */
  openFolder: (root: string) => Promise<void>
  /** Home → Open → Open Folder… (the folder picker), so "open a folder first" can offer it as a button. */
  chooseFolder?: () => void | Promise<void>
}

/** A dialog's title: a real heading that names the dialog (see named()). The inner HTML is the caller's, already escaped. */
export const titleHtml = (inner: string): string => `<h2 class="modal-title" id="modal-title">${inner}</h2>`
/** Name the dialog by its title for screen readers (the shared #modal is reused, so this is set every time one opens). */
export function named(d: HTMLDialogElement): void {
  d.removeAttribute('aria-label') // a message dialog before this one may have left its own name
  d.setAttribute('aria-labelledby', 'modal-title')
}

/** A message that asks for a folder to be open: with the Open Folder… button when the host can show the picker. */
async function needFolder(h: Pick<WordReviewHost, 'ask' | 'chooseFolder'>, message: string): Promise<void> {
  if (!h.chooseFolder) return void (await h.ask(message, ['OK']))
  if ((await h.ask(message, ['Open Folder…', 'Cancel'], 0)) === 0) await h.chooseFolder()
}

// ---------- The main process's answers (src/main/review-word.ts, src/main/review-return.ts) ----------

type SendResult = { ok: true; sent: Sent; path: string } | { ok: false; error: string; log?: string }
type ShareHow = 'share' | 'outlook' | 'folder'
interface Inspect {
  sent: Sent | null // the copy it answers, by the id inside the file
  guess: Sent | null // no id (Google Docs drops it): the closest sent copy by content
  to?: string
  title?: string
}
interface ImportCounts {
  changes: number
  comments: number
  conflicts: number
  unplaced: number
  formatting: boolean
}
type ImportResult = { ok: true; item: InboxItem; counts: ImportCounts } | { ok: false; error: string; log?: string }

const rword = <T>(op: string, ...args: unknown[]): Promise<T> => api.reviewWord(op, ...args) as Promise<T>

// ---------- OpenTex review copies (src/main/review-package.ts) ----------
interface PkgInspect {
  info: PackageInfo
  sent: Sent | null // a reply: the copy it answers, when it was sent from the open project
  files: number
}
type UnpackResult = { ok: true; root: string } | { ok: false; error: string }
const rpkg = <T>(op: string, ...args: unknown[]): Promise<T> => api.reviewPackage(op, ...args) as Promise<T>

/** An OpenTex review copy or reply (a .opentex file). */
export const isPackage = (p: string): boolean => /\.opentex$/i.test(p)

// ---------- Small helpers ----------

const plural = (n: number, word: string): string => `${n.toLocaleString()} ${word}${n === 1 ? '' : 's'}`
const fileName = (p: string): string => p.split(/[\\/]/).pop() ?? p
const possessive = (name: string): string => `${name}’s`
/** The message of an IPC error, without Electron's "Error invoking remote method…" wrapper. */
const errText = (e: unknown): string => String((e as Error)?.message ?? e).replace(/^.*Error: /, '')
const cleanName = (s: string): string => s.replace(/\s+/g, ' ').trim().slice(0, 100)
const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))
/** A path as a lookup key: the same file reached by a drop, a dialog or the folder watcher. */
const key = (p: string): string => p.replace(/\\/g, '/')
/** The same folder, however the path was written. */
const sameDir = (a: string, b: string): boolean => key(a).replace(/\/+$/, '').toLowerCase() === key(b).replace(/\/+$/, '').toLowerCase()
const folderName = (p: string): string => fileName(p.replace(/[\\/]+$/, ''))

/** "today", "yesterday", "3 Dec" (or "3 Dec 2025" in another year); '' when the date can't be read. */
function dayWord(iso: string): string {
  const t = Date.parse(iso)
  if (!Number.isFinite(t)) return ''
  const d = new Date(t)
  const now = new Date()
  const start = (x: Date): number => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime()
  const days = Math.round((start(now) - start(d)) / 86400000)
  if (days === 0) return 'today'
  if (days === 1) return 'yesterday'
  return d.toLocaleDateString([], { day: 'numeric', month: 'short', year: d.getFullYear() === now.getFullYear() ? undefined : 'numeric' })
}
/** "today", "yesterday", "on 3 Dec". */
function onDay(iso: string): string {
  const w = dayWord(iso)
  return w === 'today' || w === 'yesterday' || !w ? w : `on ${w}`
}

function absPath(root: string, rel: string): string {
  const sep = root.includes('\\') && !root.includes('/') ? '\\' : '/'
  return root.replace(/[\\/]+$/, '') + sep + rel.split('/').join(sep)
}
/** Project-relative path of an absolute one inside the project, or null. */
function relPath(root: string, abs: string): string | null {
  const norm = (s: string): string => s.replace(/\\/g, '/').replace(/\/+$/, '')
  const r = norm(root)
  const a = norm(abs)
  const win = /^[a-z]:\//i.test(r)
  const same = win ? a.toLowerCase().startsWith(r.toLowerCase() + '/') : a.startsWith(r + '/')
  return same ? a.slice(r.length + 1) : null
}

/** Show a file in Finder / Explorer: through the project when it's inside it, else the main process's reveal (best effort). */
async function reveal(h: Pick<WordReviewHost, 'project' | 'status'>, path: string): Promise<void> {
  const root = h.project()?.root
  const rel = root ? relPath(root, path) : null
  try {
    if (rel !== null) await api.reveal(rel)
    else await rword('reveal', path)
  } catch {
    h.status('Couldn’t show the file', 'warn')
  }
}

/** A modal with an error and the conversion log behind a disclosure. */
async function showError(h: WordReviewHost, title: string, error: string, log?: string): Promise<void> {
  await h.modal(
    `<div class="modal-body import word-review">${titleHtml(esc(title))}<p>${esc(error)}</p>${
      log?.trim() ? `<details class="wr-log"><summary>Details</summary><pre></pre></details>` : ''
    }</div><div class="modal-actions"><button class="primary" data-value="ok">OK</button></div>`,
    (d) => {
      named(d)
      const pre = d.querySelector('pre')
      if (pre && log) pre.textContent = log.trim()
    }
  )
}

// ---------- Sending ----------

/** Files this window just made (absolute path → when), so the folder watcher doesn't take our own copy for a reply. */
const madeHere = new Map<string, number>()

/** "Ready to send": share the file (share menu, Outlook or its folder) and say what happened and what comes next. */
const EMAIL_LIMIT = 20 * 1024 * 1024

export async function shareAndTell(h: Pick<WordReviewHost, 'project' | 'modal' | 'status'>, path: string, o: { to: string; file: string; title: string; after: string }): Promise<void> {
  let how: ShareHow | 'big' = 'folder'
  // Email stops at 20 MB (Outlook) or 25 MB (Gmail); a thesis with its figures is often bigger.
  const size = await rpkg<number>('size', path).catch(() => 0)
  if (size > EMAIL_LIMIT) how = 'big'
  else {
    try {
      how = await rword<ShareHow>('share', path)
    } catch {
      await reveal(h, path)
    }
  }
  const file = esc(o.file || fileName(path))
  const name = esc(o.to)
  const what =
    how === 'big'
      ? `<b>${file}</b> is ${Math.round(size / 1024 / 1024)} MB, too big for most email (Outlook stops at 20 MB, Gmail at 25 MB). Save a copy, put it in OneDrive, Google Drive, Box or your university’s file sharing, and send ${name} the link.`
      : how === 'share'
      ? `Pick Mail, Outlook or Messages in the menu to send <b>${file}</b> to ${name}. If the menu closed, Show File finds it so you can attach it to an email yourself.`
      : how === 'outlook'
        ? `Outlook opened a new email with <b>${file}</b> attached. Add ${possessive(name)} address and send it.`
        : `The file is in the folder that just opened: attach <b>${file}</b> to an email to ${name}.`
  const done = await h.modal(
    `<div class="modal-body import word-review">${titleHtml(esc(o.title))}<p>${what}</p><p class="hint">${esc(o.after)}</p><p class="hint" data-copied hidden></p></div>
     <div class="modal-actions"><button data-copy title="Save the file somewhere easy to find, such as the Desktop, to attach it yourself">Save a Copy…</button>${how === 'folder' || how === 'big' ? '' : '<button data-value="show">Show File</button>'}<button class="primary" data-value="ok">Done</button></div>`,
    (d) => {
      named(d)
      // The file itself is in the paper's hidden .opentex folder; a copy can go anywhere (the dialog stays open).
      const btn = d.querySelector<HTMLButtonElement>('[data-copy]')!
      const note = d.querySelector<HTMLElement>('[data-copied]')!
      btn.onclick = async () => {
        btn.disabled = true
        try {
          const out = await rpkg<string | null>('saveCopy', path)
          if (out) {
            note.textContent = `Saved a copy as ${out}.`
            note.hidden = false
          }
        } catch (e) {
          note.textContent = `Couldn’t save a copy (${errText(e)}).`
          note.hidden = false
        } finally {
          btn.disabled = false
        }
      }
    }
  )
  if (done === 'show') await reveal(h, path)
}

/** Review → Send to Coworker… */
export async function sendToCoworker(h: WordReviewHost): Promise<void> {
  const project = h.project()
  if (!project) {
    await needFolder(h, 'Open your paper’s folder first (Home → Open → Open Folder…), then send it to a coworker.')
    return
  }
  const mainFile = project.mainFile
  if (!mainFile) {
    await h.ask('OpenTex couldn’t tell which .tex file is the main one. Open it and choose it under “Main file” in the status bar, then try again.', ['OK'])
    return
  }
  await h.saveAll() // send what's on screen, and bring the comments file up to date

  const [comments, pandoc] = await Promise.all([h.exportComments().catch(() => [] as ExportComment[]), api.findPandoc().catch(() => 'unknown')])
  // The first Word copy needs Pandoc, which ensurePandoc offers to download: say so before they pick it.
  const pandocNote = pandoc ? '' : ' The first time, OpenTex downloads Pandoc, a free converter (about 35 MB, once).'
  const known = (h.settings().coworkers ?? []).filter((n) => typeof n === 'string' && n.trim())
  const apps: Record<string, SentVia> = { ...(h.settings().coworkerApps ?? {}) }
  /** How this person got it last time (names match whatever their capitals). */
  const appOf = (name: string): SentVia | null => {
    const k = Object.keys(apps).find((n) => n.toLowerCase() === name.toLowerCase())
    return k && (apps[k] === 'opentex' || apps[k] === 'word') ? apps[k] : null
  }
  const commentLabel = (v: SentVia): string => `Include my ${plural(comments.length, 'comment')}${v === 'word' ? ' as Word comments' : ''}`
  const HINT: Record<SentVia, string> = {
    word: 'When they send it back, drop it on this window to review their changes one by one.',
    opentex: 'They need OpenTex too (it’s free). When they send it back, drop it on this window to review their changes one by one.'
  }
  let to = ''
  let via: SentVia = 'word'
  let withComments = comments.length > 0
  const go = await h.modal(
    `<div class="modal-body import word-review">${titleHtml('Send to Coworker')}
     <label class="wr-field"><span>Their name</span><input type="text" data-to list="wr-coworkers" autocomplete="off" spellcheck="false" placeholder="For example, Jane Smith" autofocus /></label>
     <datalist id="wr-coworkers"></datalist>
     <div class="wr-field"><span id="wr-via-label">They’ll open it in</span>
       <div class="wr-via" role="radiogroup" aria-labelledby="wr-via-label">
         <label class="wr-choice"><input type="radio" name="wr-via" value="word" checked /><span><b>Word</b><br><span class="wr-muted">They get a Word file with Track Changes on.${pandocNote}</span></span></label>
         <label class="wr-choice"><input type="radio" name="wr-via" value="opentex" /><span><b>OpenTex</b><br><span class="wr-muted">They get an OpenTex file with the paper’s LaTeX and figures. Their edits are tracked, and they send it back with one click.</span></span></label>
       </div></div>
     ${comments.length ? `<p><label class="wr-check"><input type="checkbox" data-comments checked /> <span data-comments-label></span></label></p>` : ''}
     <p class="hint" data-hint></p></div>
     <div class="modal-actions"><button data-value="">Cancel</button><button class="primary" data-value="go" data-go disabled>Send…</button></div>`,
    (d) => {
      named(d)
      const list = d.querySelector('datalist')!
      for (const n of known) {
        const o = document.createElement('option')
        o.value = n
        list.append(o)
      }
      const input = d.querySelector<HTMLInputElement>('[data-to]')!
      const goBtn = d.querySelector<HTMLButtonElement>('[data-go]')!
      const radios = d.querySelectorAll<HTMLInputElement>('input[name="wr-via"]')
      const label = d.querySelector('[data-comments-label]')
      const hint = d.querySelector('[data-hint]')!
      const setVia = (v: SentVia): void => {
        via = v
        radios.forEach((r) => (r.checked = r.value === v))
        if (label) label.textContent = commentLabel(v)
        hint.textContent = HINT[v]
      }
      radios.forEach((r) => (r.onchange = () => r.checked && setVia(r.value === 'opentex' ? 'opentex' : 'word')))
      input.oninput = () => {
        to = cleanName(input.value)
        goBtn.disabled = !to
        const before = appOf(to)
        if (before) setVia(before) // someone you've sent to before: the way they got it last time
      }
      input.onkeydown = (e) => {
        if (e.key === 'Enter' && !e.isComposing && to) {
          e.preventDefault()
          goBtn.click()
        }
      }
      const cb = d.querySelector<HTMLInputElement>('[data-comments]')
      if (cb) cb.onchange = () => (withComments = cb.checked)
      setVia('word')
    }
  )
  if (go !== 'go' || !to) return
  if (via === 'word' && !(await h.ensurePandoc())) return

  const kind = via === 'word' ? 'Word' : 'OpenTex'
  let res: SendResult | null = null
  const ok = await h.withProgress(`Making ${via === 'word' ? 'a Word' : 'an OpenTex'} file for ${to}`, async () => {
    try {
      res =
        via === 'word'
          ? await rword<SendResult>('send', { to, mainFile, comments: withComments ? comments : [] })
          : await rpkg<SendResult>('send', { to, mainFile, comments: withComments })
    } catch (e) {
      h.log(errText(e))
      return false
    }
    if (!res.ok) {
      h.log(res.error || `The ${kind} file wasn’t made.`)
      if (res.log) h.log(`\n${res.log}`)
      return false
    }
    h.log(`Saved ${res.sent.file || fileName(res.path)}`)
    return true
  }, { closeOnSuccess: true })
  const r = res as SendResult | null
  if (!ok || !r?.ok) return

  madeHere.set(key(r.path), Date.now())
  await h.recordSent({ ...r.sent, via })
  const names = [to, ...known.filter((n) => n.toLowerCase() !== to.toLowerCase())].slice(0, 20)
  for (const n of Object.keys(apps)) if (n.toLowerCase() === to.toLowerCase() || !names.some((x) => x.toLowerCase() === n.toLowerCase())) delete apps[n]
  apps[to] = via
  await h.saveSettings({ coworkers: names, coworkerApps: apps }).catch(() => {})

  await shareAndTell(h, r.path, {
    to,
    file: r.sent.file || fileName(r.path),
    title: `Ready to send to ${to}`,
    after: `When ${to} sends it back, drag the file onto this window (or choose Review → Open Returned File). Each change shows up in the Suggestions panel, ready to accept or reject.`
  })
  h.status(`${kind} copy for ${to} saved`)
}

// ---------- Coming back ----------

/** Paths already reviewed or dismissed this session: no notice for them again. */
const dismissed = new Set<string>()

async function inspect(path: string): Promise<Inspect | null> {
  try {
    const r = await rword<Inspect | null>('inspect', path)
    return r && typeof r === 'object' ? { sent: r.sent ?? null, guess: r.guess ?? null, to: r.to, title: r.title } : null
  } catch {
    return null
  }
}

async function inspectPackage(path: string): Promise<PkgInspect | null> {
  try {
    const r = await rpkg<PkgInspect | null>('inspect', path)
    return r && typeof r === 'object' && r.info && typeof r.info === 'object' ? { info: r.info, sent: r.sent ?? null, files: r.files ?? 0 } : null
  } catch {
    return null
  }
}

/** Which sent copy a file answers, when it doesn't say: a list to pick from. 'import' = none of these. */
async function pickSent(h: WordReviewHost, file: string, list: Sent[]): Promise<Sent | 'import' | null> {
  const sorted = [...list].sort((a, b) => (Date.parse(b.date) || 0) - (Date.parse(a.date) || 0))
  let chosen = sorted[0]?.id ?? 'import'
  const rows = sorted
    .map(
      (s, i) =>
        `<label class="wr-choice"><input type="radio" name="wr-sent" value="${esc(s.id)}" ${i === 0 ? 'checked' : ''} /><span><b>${esc(s.to || 'Someone')}</b> <span class="wr-muted">· sent ${esc(dayWord(s.date))}</span><br><span class="wr-muted">${esc(s.file)}</span></span></label>`
    )
    .join('')
  const go = await h.modal(
    `<div class="modal-body import word-review">${titleHtml('Which copy is this?')}
     <p><b>${esc(fileName(file))}</b> doesn’t say which Word file it came from (Google Docs and some other apps leave that out). Pick the copy it answers:</p>
     <div class="wr-choices">${rows}<label class="wr-choice"><input type="radio" name="wr-sent" value="import" /><span>None of these: import it as a new project</span></label></div></div>
     <div class="modal-actions"><button data-value="">Cancel</button><button class="primary" data-value="go">Continue</button></div>`,
    (d) => {
      named(d)
      d.querySelectorAll<HTMLInputElement>('input[name="wr-sent"]').forEach((r) => (r.onchange = () => r.checked && (chosen = r.value)))
    }
  )
  if (go !== 'go') return null
  if (chosen === 'import') return 'import'
  return sorted.find((s) => s.id === chosen) ?? null
}

/** Read a returned file's changes in the main process (Word: rword:import; OpenTex: rpkg:import), with the progress dialog. */
async function readChanges(h: WordReviewHost, who: string, call: () => Promise<ImportResult>): Promise<(ImportResult & { ok: true }) | null> {
  let res: ImportResult | null = null
  const ok = await h.withProgress(`Reading ${possessive(who)} changes`, async () => {
    try {
      res = await call()
    } catch (e) {
      h.log(errText(e))
      return false
    }
    if (!res.ok) {
      h.log(res.error || 'The file couldn’t be read.')
      if (res.log) h.log(`\n${res.log}`)
      return false
    }
    h.log(`Found ${plural(res.counts.changes, 'change')} and ${plural(res.counts.comments, 'comment')}.`)
    return true
  }, { closeOnSuccess: true })
  const r = res as ImportResult | null
  return ok && r?.ok ? r : null
}

/** What came back, before it goes to the Changes panel: counts, overlaps, what couldn't be placed. Then merge it. `head` is the dialog's title (titleHtml). */
async function summarize(h: WordReviewHost, r: ImportResult & { ok: true }, head: string, extra = ''): Promise<void> {
  const n = r.counts
  const formatting = n.formatting ? `<p class="hint">Word-only formatting (fonts, colors) isn’t brought over.</p>` : ''
  if (!n.changes && !n.comments) {
    await h.modal(
      `<div class="modal-body import word-review">${head}${extra}<p>There are no changes or comments in it: the text is the same as the copy you sent.</p>${formatting}</div>
       <div class="modal-actions"><button class="primary" data-value="ok">OK</button></div>`,
      named
    )
    return
  }
  const found = [n.changes ? plural(n.changes, 'change') : '', n.comments ? plural(n.comments, 'comment') : ''].filter(Boolean).join(' and ')
  const notes: string[] = []
  if (n.conflicts)
    notes.push(`<li class="wr-warn">${n.conflicts === 1 ? '1 change overlaps an edit' : `${plural(n.conflicts, 'change')} overlap edits`} you’ve made since you sent it. ${n.conflicts === 1 ? 'Its card shows' : 'Their cards show'} both versions.</li>`)
  if (n.unplaced)
    notes.push(`<li>${n.unplaced === 1 ? '1 change couldn’t be placed in your text. It’s' : `${plural(n.unplaced, 'change')} couldn’t be placed in your text. They’re`} at the end of the list, ready to copy.</li>`)
  const go = await h.modal(
    `<div class="modal-body import word-review">${head}${extra}<p>${esc(found)}.</p>${notes.length ? `<ul class="wr-notes">${notes.join('')}</ul>` : ''}${formatting}
     <p class="hint">Your .tex files don’t change until you accept a change.</p></div>
     <div class="modal-actions"><button data-value="">Cancel</button><button class="primary" data-value="go">Review Changes</button></div>`,
    named
  )
  if (go !== 'go') return
  await h.mergeReturned(r.item)
}

/** Match a returned Word file to its sent copy (asking when unsure), convert it, sum it up, and merge it. */
async function review(h: WordReviewHost, file: string, info: Inspect): Promise<void> {
  let sent = info.sent
  if (!sent && info.guess) {
    const g = info.guess
    const c = await h.ask(`Is this ${possessive(g.to || 'your coworker')} copy of the paper you sent ${onDay(g.date)}?`, ['Yes, Review the Changes', 'No, Import as a New Project', 'Cancel'], 0)
    if (c === 1) return h.importWord(file)
    if (c !== 0) return
    sent = g
  }
  if (!sent) {
    const list = h.sentList().filter((s) => s.via !== 'opentex')
    if (!list.length) {
      const c = await h.ask(`${fileName(file)} isn’t a copy you sent from this paper. Import it as a new project instead?`, ['Import as New Project', 'Cancel'], 0)
      if (c === 0) await h.importWord(file)
      return
    }
    const pick = await pickSent(h, file, list)
    if (pick === 'import') return h.importWord(file)
    if (!pick) return
    sent = pick
  }

  if (!(await h.ensurePandoc())) return
  const who = sent.to || info.to || 'Your coworker'
  const id = sent.id
  const r = await readChanges(h, who, () => rword<ImportResult>('import', { path: file, sent: id, current: h.currentTexts() }))
  if (!r) return
  dismissed.add(key(file))
  const title = info.title?.trim() || h.project()?.name || 'the paper'
  const when = dayWord(sent.date)
  await summarize(h, r, titleHtml(`${esc(possessive(who))} copy of <i>${esc(title)}</i>${when ? ` <span class="wr-muted">(sent ${esc(when)})</span>` : ''}`))
}

/** Review → Open a Returned File… (path given when a file was dropped on the window): a Word file or an OpenTex reply. */
export async function openReturned(h: WordReviewHost, path?: string): Promise<void> {
  const file = path ?? (await rpkg<string | null>('choose').catch(() => rword<string | null>('choose').catch(() => null)))
  if (!file) return
  if (isPackage(file)) return openPackage(h, file)
  if (!h.project()) {
    await needFolder(h, 'Open your paper’s folder first (Home → Open → Open Folder…), then open the Word file your coworker sent back.')
    return
  }
  const info = await inspect(file)
  if (!info) {
    await showError(h, 'Couldn’t open the file', `OpenTex couldn’t read ${fileName(file)}. Check that it’s a Word file (.docx), not an older .doc or a PDF. In Word, File → Save As… → Word Document (.docx) makes one.`)
    return
  }
  hideNoticeFor(file)
  await review(h, file, info)
}

/** A .docx was dropped on the window: a returned copy opens the review flow, anything else the normal Word import. */
export async function droppedDocx(h: WordReviewHost, path: string): Promise<void> {
  const info = h.project() ? await inspect(path) : null
  if (info && (info.sent || info.guess)) {
    hideNoticeFor(path)
    await review(h, path, info)
    return
  }
  await h.importWord(path)
}

// ---------- OpenTex files: someone's review copy for you, or a coworker's reply to yours ----------

/** A .opentex file was dropped, double-clicked or chosen: open someone's review copy, or review a coworker's reply. Works with no folder open. */
export async function openPackage(h: WordReviewHost, path: string): Promise<void> {
  const p = await inspectPackage(path)
  if (!p) {
    await showError(h, 'Couldn’t open the file', `${fileName(path)} isn’t an OpenTex review copy OpenTex can read. It may not have finished downloading, or it was made by a newer version of OpenTex.`)
    return
  }
  hideNoticeFor(path)
  if (p.info.kind === 'reply') return openReply(h, path, p)
  return openReviewCopy(h, path, p.info)
}

/** Someone sent you their paper: keep it as a folder of its own and open it there. */
async function openReviewCopy(h: WordReviewHost, path: string, info: PackageInfo): Promise<void> {
  const owner = info.from?.trim() || 'Someone'
  const title = info.title?.trim() || 'a paper'
  const mine = h.sentList().find((s) => s.id === info.id)
  if (mine) {
    const c = await h.ask(`This is the OpenTex copy you sent to ${mine.to || info.to || 'a coworker'}: it’s for them to open. Open it as a review copy anyway, to see what they see?`, ['Open Anyway', 'Cancel'], 1)
    if (c !== 0) return
  }
  let parent = await api.defaultProjectParent().catch(() => '')
  const when = dayWord(info.date)
  const go = await h.modal(
    `<div class="modal-body import word-review">${titleHtml(`${esc(owner)} sent you <i>${esc(title)}</i> to review${when ? ` <span class="wr-muted">(${esc(when)})</span>` : ''}`)}
     ${info.note?.trim() ? `<blockquote class="wr-note"></blockquote>` : ''}
     <p>OpenTex keeps it as a folder of its own. Edit it as you like: your changes are tracked, and <b>Send Back</b> returns them to ${esc(owner)} with one click.</p>
     <p class="wr-where"><span class="wr-muted">Saved in</span> <span data-where></span> <button class="link" data-change>Change…</button></p></div>
     <div class="modal-actions"><button data-value="">Cancel</button><button class="primary" data-value="go">Open Review Copy</button></div>`,
    (d) => {
      named(d)
      const note = d.querySelector('.wr-note')
      if (note) note.textContent = info.note!.trim()
      const where = d.querySelector<HTMLElement>('[data-where]')!
      where.textContent = parent || 'your Documents folder'
      where.title = parent
      d.querySelector<HTMLButtonElement>('[data-change]')!.onclick = async () => {
        const f = (await api.chooseFolder('Where to keep the review copy', parent || undefined).catch(() => null)) as string | null
        if (f) {
          parent = f
          where.textContent = f
          where.title = f
        }
      }
    }
  )
  if (go !== 'go') return
  let res: UnpackResult
  try {
    res = await rpkg<UnpackResult>('unpack', { path, ...(parent ? { parent } : {}) })
  } catch (e) {
    res = { ok: false, error: errText(e) }
  }
  if (!res.ok) {
    await showError(h, 'Couldn’t open the review copy', res.error || 'The file couldn’t be unpacked.')
    return
  }
  await h.openFolder(res.root)
}

/** A reply to be opened in another window (or this one, once its folder is open): [path, folder, when]. */
const PENDING_REPLY = 'opentex.pendingReply'

/** A coworker's reply to a review copy you sent. */
async function openReply(h: WordReviewHost, path: string, p: PkgInspect): Promise<void> {
  const info = p.info
  const who = info.from?.trim() || p.sent?.to || 'Your coworker'
  const title = info.title?.trim() || 'your paper'
  if (p.sent && h.project()) return reviewReply(h, path, p.sent, info)
  // Sent from another folder (or none is open): find it, open it there, and carry on in that window.
  const root = await rpkg<string | null>('findProject', info.id).catch(() => null)
  const here = h.project()
  if (!root || (here && sameDir(root, here.root))) {
    await needFolder(h, `This is ${possessive(who)} reply to “${title}”, but OpenTex can’t tell which folder you sent it from. Open that folder (Home → Open → Open Folder…), then drop this file on the window again.`)
    return
  }
  const c = await h.ask(
    here
      ? `This is ${possessive(who)} reply to “${title}”, which you sent from another folder (${folderName(root)}). Open that folder to review the changes?`
      : `This is ${possessive(who)} reply to “${title}”. Open the paper’s folder (${folderName(root)}) to review the changes?`,
    ['Open Folder', 'Cancel'],
    0
  )
  if (c !== 0) return
  localStorage.setItem(PENDING_REPLY, JSON.stringify({ path, root, t: Date.now() }))
  await h.openFolder(root)
}

/** A folder just opened (or another window handed over a reply): review the reply waiting for this folder, if any. */
export function takePendingReply(h: WordReviewHost): void {
  const root = h.project()?.root
  if (!root) return
  let p: { path?: unknown; root?: unknown; t?: unknown } | null = null
  try {
    p = JSON.parse(localStorage.getItem(PENDING_REPLY) ?? 'null')
  } catch {
    localStorage.removeItem(PENDING_REPLY)
    return
  }
  if (!p || typeof p.path !== 'string' || typeof p.root !== 'string' || !sameDir(p.root, root)) return
  localStorage.removeItem(PENDING_REPLY)
  if (Date.now() - Number(p.t) > 10 * 60000) return // left over from long ago
  void openPackage(h, p.path)
}
/** The localStorage key other windows watch (main.ts listens for its storage event). */
export const PENDING_REPLY_KEY = PENDING_REPLY

async function reviewReply(h: WordReviewHost, path: string, sent: Sent, info: PackageInfo): Promise<void> {
  const who = info.from?.trim() || sent.to || 'Your coworker'
  const r = await readChanges(h, who, () => rpkg<ImportResult>('import', { path, sent: sent.id, current: h.currentTexts() }))
  if (!r) return
  dismissed.add(key(path))
  const title = info.title?.trim() || h.project()?.name || 'the paper'
  const when = dayWord(sent.date)
  const note = info.note?.trim() ? `<blockquote class="wr-note">${esc(info.note.trim())}</blockquote>` : ''
  await summarize(h, r, titleHtml(`${esc(possessive(who))} reply to <i>${esc(title)}</i>${when ? ` <span class="wr-muted">(sent ${esc(when)})</span>` : ''}`), note)
}

// ---------- "Jane's copy came back" (a returned copy saved into the paper's folder) ----------

interface Notice {
  path: string
  who: string
  open: () => Promise<void>
}
const queue: Notice[] = []
const checking = new Set<string>()
let shown: Notice | null = null
let bar: HTMLElement | null = null

function noticeBar(h: WordReviewHost): HTMLElement {
  if (bar?.isConnected) return bar
  bar = document.createElement('span')
  bar.id = 'st-returned'
  bar.className = 'hidden'
  bar.innerHTML = `<span class="wr-n-text"></span> — <button class="link" data-wr="review">Review changes</button><button class="link wr-n-x" data-wr="close" title="Hide this notice" aria-label="Hide this notice"><svg viewBox="0 0 12 12" aria-hidden="true"><path d="M3 3l6 6M9 3l-6 6"/></svg></button>`
  const sb = document.querySelector('.statusbar')
  const spacer = sb?.querySelector('.spacer')
  if (spacer) spacer.after(bar)
  else sb?.append(bar)
  bar.querySelectorAll<HTMLButtonElement>('[data-wr]').forEach(
    (b) =>
      (b.onclick = () => {
        const n = shown
        if (!n) return
        dismissed.add(key(n.path))
        showNext(h)
        if (b.dataset.wr === 'review') void n.open()
      })
  )
  return bar
}

function renderNotice(): void {
  if (!bar) return
  bar.classList.toggle('hidden', !shown)
  if (!shown) return
  bar.querySelector('.wr-n-text')!.textContent = `${possessive(shown.who)} copy came back`
  bar.title = `${fileName(shown.path)} was saved in the paper’s folder. Review changes shows what ${shown.who} changed, to accept or reject one by one.`
}

function showNext(h: WordReviewHost): void {
  noticeBar(h)
  shown = queue.shift() ?? null
  renderNotice()
}

/** The file is being reviewed another way (dropped, chosen): take its notice away. */
function hideNoticeFor(path: string): void {
  dismissed.add(key(path))
  const i = queue.findIndex((n) => key(n.path) === key(path))
  if (i >= 0) queue.splice(i, 1)
  if (shown && key(shown.path) === key(path)) {
    shown = queue.shift() ?? null
    renderNotice()
  }
}

/** A .docx or .opentex file appeared in the project folder (the watcher): if it's a returned copy of ours, offer to review it. */
export async function noticeDocx(h: WordReviewHost, rel: string): Promise<void> {
  const name = fileName(rel)
  // Word's lock files (~$name.docx) appear while a file is open; OpenTex's own folder holds the sent copies.
  if (!/\.(docx|opentex)$/i.test(name) || name.startsWith('~$') || rel.startsWith('.opentex/')) return
  const root = h.project()?.root
  if (!root) return
  const path = absPath(root, rel)
  const k = key(path)
  if (dismissed.has(k) || checking.has(k) || (shown && key(shown.path) === k) || queue.some((n) => key(n.path) === k)) return
  const made = madeHere.get(k)
  if (made && Date.now() - made < 120000) return // the copy we just made for sending
  checking.add(k)
  try {
    let notice: Notice | null = null
    for (let attempt = 0; attempt < 2 && !notice && !dismissed.has(k); attempt++) {
      if (attempt) await sleep(1500) // it may still be being written (a download, a save from Mail)
      if (isPackage(path)) {
        const p = await inspectPackage(path)
        // Only a reply to a copy sent from this folder: someone else's review copy isn't news here.
        if (p?.info.kind === 'reply' && p.sent) notice = { path, who: p.info.from || p.sent.to || 'Your coworker', open: () => reviewReply(h, path, p.sent!, p.info) }
        else if (p) break
      } else {
        const info = await inspect(path)
        // Only a copy that says which one it answers: a guess isn't enough to interrupt for.
        if (info?.sent) notice = { path, who: info.sent.to || info.to || 'Your coworker', open: () => review(h, path, info) }
        else if (info) break
      }
    }
    if (!notice || dismissed.has(k)) return
    queue.push(notice)
    if (!shown) showNext(h)
  } finally {
    checking.delete(k)
  }
}
