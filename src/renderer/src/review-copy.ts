// A review copy: someone else's paper, sent to you as an OpenTex file (word-review.ts unpacks it
// into a folder of its own, with .opentex/review-copy.json). While it's open:
//   - a slim bar above the workspace says whose paper it is, with Send Back;
//   - your edits are tracked against the text as it arrived (tracked.ts draws them, Word-style);
//   - the status bar counts them ("12 changes by you"; a click goes to the next one);
//   - Send Back packs your copy into a reply .opentex file (src/main/review-package.ts) and opens
//     the share menu or an email, like Send to Coworker.

import { EditorState, Transaction } from '@codemirror/state'
import type { Extension } from '@codemirror/state'
import { EditorView } from '@codemirror/view'
import { parseReviewCopy, REVIEW_COPY_FILE, ReviewCopy } from '../../shared/changes'
import type { ProjectInfo, Settings } from '../../shared/types'
import type { OpenTexApi } from '../../preload/index'
import type { Thread } from './review'
import type { Markup } from './suggest'
import { revertAllSpec, setTrackBase, trackBase, trackedChanges, trackedCore, trackedCount, trackedExtension } from './tracked'
import { contextMenu, MenuItem } from './ui'
import { esc } from './apphost'
import { named, shareAndTell, titleHtml, WordReviewHost } from './word-review'
import './review-copy.css'

export interface ReviewCopyHost {
  api: OpenTexApi
  project: () => ProjectInfo | null
  settings: () => Settings
  stateOf: (path: string) => EditorState | null
  viewOf: (path: string) => EditorView | null
  dispatchTo: (path: string, tr: Transaction) => void
  openPaths: () => string[]
  active: () => string | null
  openFile: (path: string) => Promise<void>
  threads: () => Thread[]
  saveAll: () => Promise<void>
  modal: WordReviewHost['modal']
  ask: WordReviewHost['ask']
  withProgress: WordReviewHost['withProgress']
  log: (line: string) => void
  status: (text: string, cls?: string) => void
  setMarkup: (m: Markup) => void
  currentMarkup: () => Markup
}

type SendBackResult = { ok: true; path: string; changed: number } | { ok: false; error: string }

const plural = (n: number, w: string): string => `${n.toLocaleString()} ${w}${n === 1 ? '' : 's'}`
const possessive = (name: string): string => `${name}’s`
const fileName = (p: string): string => p.split(/[\\/]/).pop() ?? p
const errText = (e: unknown): string => String((e as Error)?.message ?? e).replace(/^.*Error: /, '')
const MORE = '<svg viewBox="0 0 20 20" width="16" height="16" fill="currentColor" aria-hidden="true"><circle cx="5" cy="10" r="1.4"/><circle cx="10" cy="10" r="1.4"/><circle cx="15" cy="10" r="1.4"/></svg>'

export class ReviewCopyMode {
  /** The review copy open in this window, or null (an ordinary project, or none). */
  copy: ReviewCopy | null = null
  /** Changes in files of the copy that aren't open (counted from their text on disk). */
  private diskCounts = new Map<string, number>()
  private bar: HTMLElement | null = null
  private countTimer = 0
  private loading = 0

  constructor(private h: ReviewCopyHost) {
    const st = document.getElementById('st-tracked')
    if (st) st.onclick = () => void this.goNext()
  }

  /** The tracked-changes field and marks, for the editor's extensions (always there; it only draws in a review copy). */
  extension(): Extension {
    return trackedExtension({ changed: () => this.countSoon() })
  }

  /** Your name on the tracked changes. */
  private me(): string {
    return this.h.settings().authorName?.trim() || this.copy?.reviewer?.trim() || 'You'
  }

  private owner(): string {
    return this.copy?.owner?.trim() || 'the author'
  }

  /** A folder was opened: is it a review copy? Track its open files, show the bar and the count. */
  async load(): Promise<void> {
    const ticket = ++this.loading
    let copy: ReviewCopy | null = null
    if (this.h.project()) {
      const text = await this.h.api.readFile(REVIEW_COPY_FILE).catch(() => null)
      copy = text === null ? null : parseReviewCopy(text)
    }
    if (ticket !== this.loading) return // another folder opened meanwhile
    this.copy = copy
    document.body.classList.toggle('review-copy', !!copy)
    this.diskCounts.clear()
    for (const p of this.h.openPaths()) this.placeIn(p)
    this.renderBar()
    await this.countDisk()
    this.renderCount()
  }

  /** The folder closed (the welcome page). */
  clear(): void {
    this.loading++
    this.copy = null
    this.diskCounts.clear()
    document.body.classList.remove('review-copy')
    this.renderBar()
    this.renderCount()
  }

  /** A file was opened or reloaded: track it against the text it arrived with (files you added aren't tracked). */
  placeIn(path: string): void {
    const state = this.h.stateOf(path)
    if (!state) return
    const base = this.copy?.base[path]
    const now = trackBase(state)
    if (base === undefined) {
      if (now !== null) this.h.dispatchTo(path, state.update({ effects: setTrackBase.of(null), annotations: Transaction.addToHistory.of(false) }))
      return
    }
    if (now === base) return
    this.h.dispatchTo(path, state.update({ effects: setTrackBase.of({ base, author: this.me(), color: 0 }), annotations: Transaction.addToHistory.of(false) }))
    this.diskCounts.delete(path)
    this.countSoon()
  }

  /** Files changed on disk: recount the ones that aren't open. */
  async diskChanged(paths: string[]): Promise<void> {
    if (!this.copy) return
    const mine = paths.filter((p) => this.copy!.base[p] !== undefined && !this.h.stateOf(p))
    if (!mine.length) return
    await this.countDisk(mine)
    this.renderCount()
  }

  // ---------- Counting ----------

  /** Count the changes in files that aren't open, the same way the editor does (tracked.ts on a background state). */
  private async countDisk(paths?: string[]): Promise<void> {
    const copy = this.copy
    if (!copy) return
    for (const p of paths ?? Object.keys(copy.base)) {
      const base = copy.base[p]
      if (base === undefined || this.h.stateOf(p)) continue
      const text = await this.h.api.readFile(p).catch(() => null)
      if (this.copy !== copy) return
      if (text === null) this.diskCounts.set(p, base ? 1 : 0) // you deleted the file
      else if (text === base) this.diskCounts.set(p, 0)
      else {
        const s = EditorState.create({ doc: text, extensions: trackedCore }).update({ effects: setTrackBase.of({ base, author: '', color: 0 }) }).state
        this.diskCounts.set(p, trackedCount(s))
      }
    }
  }

  /** Every change you've made, across the copy's files. */
  total(): number {
    if (!this.copy) return 0
    let n = 0
    for (const p of Object.keys(this.copy.base)) {
      const s = this.h.stateOf(p)
      n += s ? trackedCount(s) : (this.diskCounts.get(p) ?? 0)
    }
    return n
  }

  /** Comments you've added (the ones that came with the copy don't count). */
  private newComments(): number {
    const came = new Set(this.copy?.baseComments ?? [])
    return this.h.threads().filter((t) => !came.has(t.id)).length
  }

  private countSoon(): void {
    clearTimeout(this.countTimer)
    this.countTimer = window.setTimeout(() => this.renderCount(), 150)
  }

  private renderCount(): void {
    const el = document.getElementById('st-tracked')
    if (!el) return
    const n = this.copy ? this.total() : 0
    el.classList.toggle('hidden', !this.copy)
    el.textContent = n ? `${plural(n, 'change')} by you` : 'No changes by you yet'
    el.title = n ? 'Your edits, marked against the text as it arrived. Click to go to the next one.' : `Edit the text: your changes are marked so ${this.owner()} can see them.`
  }

  /** The status bar count was clicked: the next change after the cursor, in this file and then the copy's other files. */
  private async goNext(): Promise<void> {
    if (!this.copy) return
    const files = Object.keys(this.copy.base).sort((a, b) => (a === this.copy!.mainFile ? -1 : b === this.copy!.mainFile ? 1 : a.localeCompare(b)))
    const cur = this.h.active()
    const i0 = cur ? files.indexOf(cur) : -1
    // From the cursor to the end of this file, then the other files, then this file from the top.
    const seq: { p: string; after: number }[] =
      i0 < 0
        ? files.map((p) => ({ p, after: -1 }))
        : [{ p: cur!, after: this.h.stateOf(cur!)?.selection.main.head ?? -1 }, ...files.slice(i0 + 1).concat(files.slice(0, i0)).map((p) => ({ p, after: -1 })), { p: cur!, after: -1 }]
    for (const { p, after } of seq) {
      const s = this.h.stateOf(p)
      if (!s && !(this.diskCounts.get(p) ?? 0)) continue
      const next = s ? trackedChanges(s).find((c) => c.from > after) : undefined
      if (s && !next) continue
      if (!this.h.viewOf(p)) await this.h.openFile(p)
      this.placeIn(p)
      const v = this.h.viewOf(p)
      const at = next ?? (v ? trackedChanges(v.state)[0] : undefined)
      if (!v || !at) continue
      v.dispatch({ selection: { anchor: at.from }, effects: EditorView.scrollIntoView(at.from, { y: 'center' }) })
      v.focus()
      return
    }
    this.h.status('No changes by you yet')
  }

  // ---------- The bar ----------

  private renderBar(): void {
    if (!this.copy) {
      this.bar?.classList.add('hidden')
      return
    }
    if (!this.bar?.isConnected) {
      this.bar = document.createElement('div')
      this.bar.id = 'review-bar'
      this.bar.className = 'review-bar'
      this.bar.setAttribute('role', 'region')
      this.bar.setAttribute('aria-label', 'Review copy')
      this.bar.innerHTML = `<span class="rvb-text"></span><span class="rvb-spacer"></span><button class="rvb-send" data-rvb="send"></button><button class="icon small rvb-more" data-rvb="more" aria-label="More for this review copy" aria-haspopup="menu" aria-expanded="false">${MORE}</button>`
      document.getElementById('workspace')?.before(this.bar)
      this.bar.querySelector<HTMLButtonElement>('[data-rvb=send]')!.onclick = () => void this.sendBack()
      const more = this.bar.querySelector<HTMLButtonElement>('[data-rvb=more]')!
      more.onclick = (e) => {
        e.stopPropagation()
        const r = more.getBoundingClientRect()
        contextMenu(r.left, r.bottom + 4, this.menu(), { opener: more })
      }
    }
    this.bar.classList.remove('hidden')
    const owner = this.owner()
    const back = this.copy.sentBack ? ` · sent back ${new Date(this.copy.sentBack).toLocaleDateString([], { day: 'numeric', month: 'short' })}` : ''
    this.bar.querySelector('.rvb-text')!.innerHTML = `Reviewing <b>${esc(possessive(owner))}</b> paper · your edits are tracked${esc(back)}`
    const send = this.bar.querySelector<HTMLButtonElement>('[data-rvb=send]')!
    send.textContent = `Send Back to ${owner}…`
    send.title = `Send your changes and comments back to ${owner} as an OpenTex file`
  }

  private menu(): MenuItem[] {
    const owner = this.owner()
    const hidden = this.h.currentMarkup() === 'none'
    return [
      ['Undo All My Changes in This File', () => this.revertActive()],
      [hidden ? 'Show My Changes' : 'Hide the Markup', () => this.h.setMarkup(hidden ? 'all' : 'none')],
      null,
      [`Send Back to ${owner}…`, () => void this.sendBack()]
    ]
  }

  /** Put the open file back exactly as it arrived, as one edit (Undo brings your changes back). */
  private revertActive(): void {
    const p = this.h.active()
    const v = p ? this.h.viewOf(p) : null
    if (!p || !v || this.copy?.base[p] === undefined) {
      this.h.status('Open one of the paper’s files first', 'warn')
      return
    }
    const n = trackedCount(v.state)
    const spec = revertAllSpec(v.state)
    if (!spec || !n) {
      this.h.status('No changes by you in this file')
      return
    }
    v.dispatch(spec)
    this.h.status(`Undid ${plural(n, 'change')} in ${fileName(p)}. Edit → Undo brings them back.`, 'ok')
  }

  // ---------- Send Back ----------

  /** Review → Send Back…: pack your copy (changes and comments) into a reply file and send it to the paper's owner. */
  async sendBack(): Promise<void> {
    if (!this.copy) {
      await this.h.ask('Send Back is for review copies: papers someone sent you as an OpenTex file. To send your own paper to someone, use Send to Coworker.', ['OK'])
      return
    }
    const owner = this.owner()
    await this.h.saveAll()
    await this.countDisk()
    const changes = this.total()
    const comments = this.newComments()
    this.renderCount()
    if (!changes && !comments) {
      const c = await this.h.ask(`You haven’t changed anything or added comments yet. Send it back to ${owner} anyway?`, ['Send Back Anyway', 'Cancel'], 1)
      if (c !== 0) return
    }
    const what = [changes ? plural(changes, 'change') : '', comments ? plural(comments, 'new comment') : ''].filter(Boolean).join(' and ')
    let note = ''
    const go = await this.h.modal(
      `<div class="modal-body import word-review">${titleHtml(`Send Back to ${esc(owner)}`)}
       <p>${what ? `Your ${esc(what)} go${changes + comments === 1 ? 'es' : ''} back to ${esc(owner)}, who can accept or reject each change.` : `Your copy goes back to ${esc(owner)} unchanged.`}</p>
       <label class="wr-field"><span>A note for ${esc(owner)} (optional)</span><textarea rows="3" data-note placeholder="For example: I tightened the introduction and checked the references."></textarea></label></div>
       <div class="modal-actions"><button data-value="">Cancel</button><button class="primary" data-value="go">Send Back…</button></div>`,
      (d) => {
        named(d)
        const ta = d.querySelector<HTMLTextAreaElement>('[data-note]')!
        ta.oninput = () => (note = ta.value)
      }
    )
    if (go !== 'go') return
    let res: SendBackResult | null = null
    const ok = await this.h.withProgress(`Packing your changes for ${owner}`, async () => {
      try {
        res = (await this.h.api.reviewPackage('sendBack', { note: note.trim() || undefined })) as SendBackResult
      } catch (e) {
        this.h.log(errText(e))
        return false
      }
      if (!res.ok) {
        this.h.log(res.error || 'The reply file wasn’t made.')
        return false
      }
      this.h.log(`Saved ${fileName(res.path)}`)
      return true
    }, { closeOnSuccess: true })
    const r = res as SendBackResult | null
    if (!ok || !r?.ok) return
    await shareAndTell(this.h, r.path, {
      to: owner,
      file: fileName(r.path),
      title: `Ready to send back to ${owner}`,
      after: `${owner} drops it on their OpenTex window to see your changes, ready to accept or reject. You can keep editing and send it back again later.`
    })
    this.h.status(`Reply for ${owner} saved`, 'ok')
    await this.load() // picks up "sent back"
  }
}
