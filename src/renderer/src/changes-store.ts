// Suggested changes, the page's side: the owner of changes.opentex.json. It loads and saves the
// file (like comments: never over a file it can't read), merges what AI reviewers drop into
// .opentex/inbox/ and what a returned Word file brings, places each suggestion in the open
// editors (suggest.ts draws them), and does what the Changes panel and the editor ask:
// accept, reject, reply, go there. main.ts creates one ChangesStore and calls it.

import { Transaction } from '@codemirror/state'
import type { EditorState, TransactionSpec } from '@codemirror/state'
import { EditorView } from '@codemirror/view'
import { isolateHistory } from '@codemirror/commands'
import type { OpenTexApi } from '../../preload/index'
import { anchorAt, locate } from '../../shared/anchor'
import { authorColor, CHANGES_FILE, ChangesFile, emptyChanges, InboxItem, IncomingComment, parseChanges, Sent, serializeChanges, Suggestion, SuggestionStatus } from '../../shared/changes'
import type { ProjectInfo, Settings } from '../../shared/types'
import type { VersionSource } from '../../shared/history'
import type { Layout } from './layout'
import { allFiles } from './filetree'
import { scanPaper } from './outline'
import { today } from './review'
import { acceptSpec, currentMarkup, Markup, PlacedSuggestion, selectSuggestion, setMarkup, setSuggestions, setSuggestionStatus, statusSpec, SuggestHandlers, suggestionAt, suggestionsIn } from './suggest'
import { ChangesPanel, createChangesPanel, PanelFilter, PanelModel, PanelSuggestion } from './changes-panel'
import type { MenuItem } from './ui'

export interface ChangesHost {
  api: OpenTexApi
  project: () => ProjectInfo | null
  settings: () => Settings
  layout: () => Layout
  /** The focused editor and its text file. */
  view: () => EditorView
  active: () => string | null
  /** Open text files (in a tab, shown or not). */
  openPaths: () => string[]
  stateOf: (path: string) => EditorState | null
  viewOf: (path: string) => EditorView | null
  /** Apply a transaction made from stateOf(path) to that file, in its editor if it is showing. */
  dispatchTo: (path: string, tr: ReturnType<EditorState['update']>) => void
  markDirty: (path: string) => void
  /** Save an open file (main.ts's save, without compiling), so accepted changes don't sit unsaved. */
  saveFile?: (path: string) => Promise<void>
  openFile: (path: string) => Promise<void>
  versions: { before: (path: string, text: string | null, src: VersionSource) => Promise<unknown> }
  /** Add comments that came with a review to comments.opentex.json; returns how many were new. */
  addComments: (list: IncomingComment[]) => Promise<number>
  ask: (message: string, buttons: string[], primary?: number) => Promise<number>
  status: (text: string, cls?: string) => void
  sendToCoworker: () => void
  openReturned: () => void
  /** The Changes panel was shown or hidden (ribbon button state). */
  panelToggled: () => void
}

const DRAWN = new Set<SuggestionStatus>(['pending', 'conflict'])
const OPEN = new Set<SuggestionStatus>(['pending', 'conflict', 'unplaced', 'outdated'])
/** Accept All takes only plain pending changes: a conflict needs a look (Use theirs / Keep yours). */
const ACCEPTABLE = new Set<SuggestionStatus>(['pending'])
const plural = (n: number, w: string): string => `${n.toLocaleString()} ${w}${n === 1 ? '' : 's'}`
/** Placing and selecting suggestions isn't an edit: Undo skips it. */
const noHistory = Transaction.addToHistory.of(false)

export class ChangesStore {
  private data: ChangesFile = emptyChanges()
  private lastText = '' // last contents read or written, to tell our own writes from someone else's
  private unreadable = false
  private warnedUnreadable = false
  private writing: Promise<void> = Promise.resolve()
  private merging: Promise<void> = Promise.resolve()
  private panel: ChangesPanel | null = null
  private selected: string | null = null
  private focusAfterRender: string | null = null
  /** Status before the last decision this session, so Reopen can go back to conflict or unplaced. */
  private prev = new Map<string, SuggestionStatus>()
  private reasons = new Map<string, string>()
  /** Text of files that aren't open, for finding where their suggestions are. */
  private disk = new Map<string, string | null>()
  private scan: { order: string[]; headings: Map<string, { line: number; title: string }[]> } | null = null
  private renderTimer = 0
  private rendering = false
  private renderAgain = false

  constructor(private h: ChangesHost) {}

  // ---------- The editor's handlers (suggestExtension) ----------
  readonly handlers: SuggestHandlers = {
    accept: (id) => void this.accept(id),
    reject: (id) => void this.reject(id),
    show: (id) => this.show(id),
    statusChanged: (list) => this.statusChanged(list)
  }

  // ---------- Panel ----------
  mount(layout: Layout): void {
    this.panel = createChangesPanel({
      accept: (id) => void this.accept(id),
      reject: (id, reason) => void this.reject(id, reason),
      reopen: (id) => void this.reopen(id),
      reply: (id, text) => this.reply(id, text),
      go: (id) => void this.go(id),
      acceptAll: (f) => void this.decideAll('accepted', f),
      rejectAll: (f) => void this.decideAll('rejected', f),
      useTheirs: (id) => void this.useTheirs(id),
      keepYours: (id) => void this.reject(id),
      copy: (id) => this.copy(id),
      goNear: (id) => void this.goNear(id),
      removeReview: (id) => void this.removeReview(id),
      forgetSent: (id) => this.forgetSent(id),
      sendToCoworker: () => this.h.sendToCoworker(),
      openReturned: () => this.h.openReturned(),
      setMarkup: (m) => this.setMarkup(m)
    })
    layout.add({ id: 'changes', title: 'Changes', body: this.panel.el, defaultZone: 'side', startHidden: true, onVisible: () => this.refresh(0) })
  }

  get visible(): boolean {
    return this.h.layout().isVisible('changes')
  }

  showPanel(): void {
    if (!this.visible) this.h.layout().show('changes')
    this.refresh(0)
    this.h.panelToggled()
  }

  togglePanel(): void {
    if (this.visible) this.h.layout().hide('changes')
    else this.showPanel()
    this.h.panelToggled()
  }

  /** reveal: chosen from the ribbon or a menu, so the Changes panel opens (the marks show only while it does). */
  setMarkup(m: Markup, reveal = false): void {
    setMarkup(m)
    if (reveal && !this.visible) this.showPanel()
    this.refresh(0) // the panel's Markup button shows the mode
    const names: Record<Markup, string> = { all: 'All Markup', simple: 'Simple Markup', none: 'No Markup', final: 'With Suggestions' }
    this.h.status(`Showing ${names[m]}`)
  }

  markupMenu(): MenuItem[] {
    const cur = currentMarkup()
    const item = (m: Markup, label: string): MenuItem => [`${cur === m ? '✓' : ' '}  ${label}`, () => this.setMarkup(m, true)]
    return [item('all', 'All Markup'), item('simple', 'Simple Markup (change bars only)'), item('none', 'No Markup'), item('final', 'With Suggestions (preview)')]
  }

  /** Ribbon Accept ▾ / Reject ▾. */
  decideMenu(status: 'accepted' | 'rejected'): MenuItem[] {
    const verb = status === 'accepted' ? 'Accept' : 'Reject'
    const cur = this.current()
    const items: MenuItem[] = [[`${verb} This Change`, () => void this.decideCurrent(status)]]
    items.push([`${verb} All Changes`, () => void this.decideAll(status, {})])
    if (cur) items.push([`${verb} All from ${cur.author || 'Someone'}`, () => void this.decideAll(status, { author: cur.author })])
    return items
  }

  // ---------- Loading and saving ----------
  async load(): Promise<void> {
    this.data = emptyChanges()
    this.unreadable = false
    this.lastText = ''
    this.disk.clear()
    this.scan = null
    this.selected = null
    if (this.h.project()) {
      this.lastText = await this.h.api.readFile(CHANGES_FILE).catch(() => '')
      const parsed = parseChanges(this.lastText)
      if (parsed) this.data = parsed
      else {
        this.unreadable = true
        this.h.status(`${CHANGES_FILE} could not be read, so suggested changes are not shown`, 'warn')
      }
    }
    this.placeAll()
    this.refresh(0)
  }

  /** Write the file now (queued after any write already going). False when it can't be written. */
  save(): Promise<boolean> {
    if (!this.h.project()) return Promise.resolve(false)
    if (this.unreadable) {
      // Saving now would replace everything in it with only what came since. Leave the file alone.
      if (!this.warnedUnreadable) {
        this.warnedUnreadable = true
        void this.h.ask(
          `${CHANGES_FILE} can't be read, so OpenTex won't change it: saving now would lose the suggested changes in it. It may have a sync or merge conflict. Fix or replace the file (an earlier copy from Dropbox, OneDrive or git), and the suggestions will come back.`,
          ['OK']
        )
      }
      return Promise.resolve(false)
    }
    const empty = !this.data.suggestions.length && !this.data.reviews.length && !this.data.sent.length
    if (empty && !this.lastText) return Promise.resolve(true) // nothing to save and no file yet
    const text = serializeChanges(this.data)
    if (text === this.lastText) return Promise.resolve(true)
    this.lastText = text
    const run = this.writing.then(() => this.h.api.writeFile(CHANGES_FILE, text)).then(
      () => true,
      (e) => {
        this.h.status(`Could not save ${CHANGES_FILE}: ${(e as Error).message.replace(/^.*Error: /, '')}`, 'err')
        return false
      }
    )
    this.writing = run.then(() => {})
    return run
  }

  /** Files changed on disk: the changes file itself, the inbox, or .tex files (whose text we cache). */
  async diskChanged(paths: string[]): Promise<void> {
    for (const p of paths) this.disk.delete(p)
    if (paths.some((p) => p.endsWith('.tex'))) this.scan = null
    if (paths.includes(CHANGES_FILE)) {
      const now = await this.h.api.readFile(CHANGES_FILE).catch(() => '')
      if (now !== this.lastText) await this.load() // someone else's copy arrived (Dropbox, git)
    }
    if (paths.some((p) => p.startsWith('.opentex/inbox/'))) await this.mergeInbox()
    else if (paths.some((p) => p.endsWith('.tex'))) this.refresh()
  }

  // ---------- Merging new suggestions ----------
  /** Take in everything AI reviewers left in .opentex/inbox/ (one merge at a time). */
  mergeInbox(): Promise<void> {
    this.merging = this.merging.catch(() => {}).then(async () => {
      if (!this.h.project() || this.unreadable) return
      let list: { name: string; item: InboxItem }[] = []
      try {
        list = ((await this.h.api.changes('inboxList')) as { name: string; item: InboxItem }[]) ?? []
      } catch {
        return
      }
      if (!list.length) return
      let added = 0
      for (const { item } of list) added += (await this.merge(item)).suggestions
      if (!(await this.save())) return // keep the inbox files until they're safely in the changes file
      await this.h.api.changes('inboxRemove', list.map((x) => x.name)).catch(() => {})
      this.placeAll()
      this.refresh(0)
      const who = [...new Set(list.map((x) => x.item.review.author))].join(', ')
      if (added) this.h.status(`${plural(added, 'suggested change')} from ${who}`, 'ok')
    })
    return this.merging
  }

  /** A returned Word file: merge it, save, and show the Changes panel at its first card. */
  async mergeReturned(item: InboxItem): Promise<void> {
    const isNew = !this.data.reviews.some((x) => x.id === item.review.id)
    const r = await this.merge(item)
    if (isNew && !r.suggestions && !r.comments && (item.suggestions?.length || item.comments?.length)) {
      // The same file opened again: everything in it is here already. Don't add an empty review.
      this.data.reviews = this.data.reviews.filter((x) => x.id !== item.review.id)
      for (const s of this.data.sent) if (s.returned) s.returned = s.returned.filter((id) => id !== item.review.id)
      this.showPanel()
      this.refresh(0)
      this.h.status(`Nothing new from ${item.review.author}: every change and comment in this file is already in the Changes panel`, 'ok')
      return
    }
    await this.save()
    this.placeAll()
    const first = this.ordered().find((s) => s.review === item.review.id && OPEN.has(s.status))
    this.showPanel()
    if (first) {
      this.selected = first.id
      this.focusAfterRender = first.id
    }
    this.refresh(0)
    const got = [r.suggestions || !r.comments ? plural(r.suggestions, 'suggested change') : '', r.comments ? plural(r.comments, 'comment') : ''].filter(Boolean).join(' and ')
    this.h.status(`${got} from ${item.review.author}`, 'ok')
  }

  /** Merge one batch: the review by id (a later one may set its title or report), new suggestions by id, comments into the comments file. */
  private async merge(item: InboxItem): Promise<{ suggestions: number; comments: number }> {
    const rv = item.review
    const known = this.data.reviews.find((r) => r.id === rv.id)
    if (known) {
      for (const k of ['title', 'summary', 'file', 'sent'] as const) if (rv[k]) known[k] = rv[k]
    } else this.data.reviews.push({ ...rv })
    authorColor(this.data, rv.author, rv.kind)
    const ids = new Set(this.data.suggestions.map((s) => s.id))
    let added = 0
    for (const s of item.suggestions ?? []) {
      if (ids.has(s.id)) continue
      ids.add(s.id)
      const author = s.author || rv.author
      authorColor(this.data, author, rv.kind)
      this.data.suggestions.push({ ...s, review: rv.id, author })
      added++
    }
    if (rv.sent) {
      const sent = this.data.sent.find((s) => s.id === rv.sent)
      if (sent && !sent.returned?.includes(rv.id)) sent.returned = [...(sent.returned ?? []), rv.id]
    }
    const comments = item.comments?.length ? await this.h.addComments(item.comments) : 0
    return { suggestions: added, comments }
  }

  // ---------- Sent copies (Send to Coworker) ----------
  sentList(): Sent[] {
    return this.data.sent.slice()
  }

  async recordSent(s: Sent): Promise<void> {
    const i = this.data.sent.findIndex((x) => x.id === s.id)
    if (i >= 0) this.data.sent[i] = s
    else this.data.sent.push(s)
    await this.save()
    this.refresh()
  }

  private forgetSent(id: string): void {
    this.data.sent = this.data.sent.filter((s) => s.id !== id)
    void this.save()
    this.refresh(0)
  }

  // ---------- Placing suggestions in the editors ----------
  private byId(id: string): Suggestion | undefined {
    return this.data.suggestions.find((s) => s.id === id)
  }

  private placed(s: Suggestion, from: number, to: number, status = s.status): PlacedSuggestion {
    const a = this.data.authors[s.author]
    const agent = a?.kind === 'agent' || this.data.reviews.find((r) => r.id === s.review)?.kind === 'agent'
    return { id: s.id, from, to, insert: s.insert, author: s.author, color: a?.color ?? 0, agent, status, date: s.date, note: s.note, category: s.category, severity: s.severity }
  }

  /**
   * Match a file's suggestions to its current text and show them in its editor. Ones the editor
   * already tracks keep their live positions; decided ones it tracks stay too, so Undo can bring them back.
   */
  placeIn(path: string): void {
    const state = this.h.stateOf(path)
    if (!state) return
    const text = state.doc.toString()
    const live = new Map(suggestionsIn(state).map((p) => [p.id, p]))
    const out: PlacedSuggestion[] = []
    for (const s of this.data.suggestions) {
      if (s.file !== path) continue
      const l = live.get(s.id)
      if (l) out.push({ ...this.placed(s, l.from, l.to), ...(l.gone ? { gone: true } : {}) })
      else if (DRAWN.has(s.status)) {
        const r = locate(text, s)
        if (r) out.push(this.placed(s, r.from, r.to))
      }
    }
    const spec = { effects: setSuggestions.of(out), annotations: noHistory }
    const v = this.h.viewOf(path)
    if (v) v.dispatch(spec)
    else this.h.dispatchTo(path, state.update(spec))
  }

  placeAll(): void {
    for (const p of this.h.openPaths()) this.placeIn(p)
  }

  /** On save: record where each suggestion is now, if its text is still the same (moved, not edited). */
  syncAnchors(path: string, state: EditorState): void {
    const mine = this.data.suggestions.filter((s) => s.file === path && DRAWN.has(s.status))
    if (!mine.length) return
    const text = state.doc.toString()
    const live = new Map(suggestionsIn(state).map((p) => [p.id, p]))
    let changed = false
    for (const s of mine) {
      const p = live.get(s.id)
      if (p?.gone) {
        // Its passage was deleted or typed over, and that's now saved: nothing left for it to change.
        this.setStatus(s, 'outdated')
        changed = true
        continue
      }
      if (!p || text.slice(p.from, p.to) !== s.quote) continue
      const a = anchorAt(text, p.from, p.to)
      if (a.pos !== s.pos || a.prefix !== s.prefix || a.suffix !== s.suffix) {
        Object.assign(s, a)
        changed = true
      }
    }
    this.disk.set(path, text)
    if (changed) void this.save()
    this.refresh()
  }

  /** Where a suggestion is in its file now: live in the editor, or found in the text. */
  private rangeOf(s: Suggestion): { from: number; to: number } | null {
    const state = this.h.stateOf(s.file)
    if (!state) return null
    const p = suggestionsIn(state).find((x) => x.id === s.id)
    if (p && !p.gone) return { from: p.from, to: p.to }
    return p ? null : locate(state.doc.toString(), s)
  }

  // ---------- Deciding ----------
  private me(): string {
    return this.h.settings().authorName || 'You'
  }

  private setStatus(s: Suggestion, status: SuggestionStatus): void {
    if (s.status === status) return
    this.prev.set(s.id, s.status)
    s.status = status
    if (status === 'accepted' || status === 'rejected') {
      const reason = this.reasons.get(s.id)
      this.reasons.delete(s.id)
      s.decided = { by: this.me(), date: today(), ...(reason ? { reason } : {}) }
    } else delete s.decided
  }

  /** setSuggestionStatus went through an editor (a decision, or Undo / Redo of one). Idempotent. */
  private statusChanged(list: { id: string; status: SuggestionStatus }[]): void {
    let changed = false
    for (const { id, status } of list) {
      const s = this.byId(id)
      if (!s || s.status === status) continue
      this.setStatus(s, status)
      changed = true
    }
    if (!changed) return
    void this.save()
    this.refresh()
  }

  /** Run a transaction on an open file; the store follows its status effects even if the editor isn't showing. */
  private apply(path: string, spec: TransactionSpec): void {
    const state = this.h.stateOf(path)
    if (!state) return
    const tr = state.update(spec)
    this.h.dispatchTo(path, tr)
    const list = tr.effects.filter((e) => e.is(setSuggestionStatus)).map((e) => e.value as { id: string; status: SuggestionStatus })
    if (!this.h.viewOf(path) && tr.docChanged) this.h.markDirty(path)
    this.statusChanged(list)
  }

  /** Accepted text is saved straight away, like the decision itself (Version History keeps the text from before). */
  private async saveAccepted(paths: Iterable<string>): Promise<void> {
    if (!this.h.saveFile) return
    for (const p of paths) {
      try {
        await this.h.saveFile(p)
      } catch (e) {
        this.h.status(`Could not save ${p}: ${(e as Error).message.replace(/^.*Error: /, '')}`, 'err')
      }
    }
  }

  /** Open the file a suggestion is in (accepting edits it, like History's restore); `show` brings its tab to the front. */
  private async ensureOpen(path: string, show = false): Promise<boolean> {
    if (show || !this.h.stateOf(path)) await this.h.openFile(path)
    if (!this.h.stateOf(path)) return false
    this.placeIn(path)
    return true
  }

  async accept(id: string, replacement?: string): Promise<boolean> {
    const s = this.byId(id)
    if (!s || !DRAWN.has(s.status)) return false
    if (!(await this.ensureOpen(s.file))) return false
    const state = this.h.stateOf(s.file)!
    const r = this.rangeOf(s)
    if (r && state.sliceDoc(r.from, r.to) !== s.quote) {
      // Edited since the suggestion was made.
      const go = await this.h.ask(`The text this change was for has been edited since ${s.author || 'they'} suggested it. Apply the suggestion anyway? It replaces the passage as it is now.`, ['Apply anyway', 'Cancel'], 1)
      if (go !== 0) return false
    }
    const spec = acceptSpec(this.h.stateOf(s.file)!, id, replacement)
    if (!spec) {
      this.h.status('The text this change was for isn’t in the file any more.', 'warn')
      this.refresh()
      return false
    }
    this.apply(s.file, spec)
    await this.saveAccepted([s.file])
    return true
  }

  async reject(id: string, reason?: string): Promise<boolean> {
    const s = this.byId(id)
    if (!s || !OPEN.has(s.status)) return false
    if (reason) this.reasons.set(id, reason)
    const state = this.h.stateOf(s.file)
    const spec = state && DRAWN.has(s.status) ? statusSpec(state, id, 'rejected') : null
    if (spec) this.apply(s.file, spec)
    else this.statusChanged([{ id, status: 'rejected' }]) // not open, or not found: nothing to draw
    return true
  }

  /** Back to undecided. An accepted change is taken out of the text again when it's still there. */
  private async reopen(id: string): Promise<void> {
    const s = this.byId(id)
    if (!s || OPEN.has(s.status)) return
    const back: SuggestionStatus = this.prev.get(id) ?? (s.was !== undefined ? 'unplaced' : s.theirs !== undefined ? 'conflict' : 'pending')
    const restore = back === 'unplaced' ? 'unplaced' : back === 'conflict' ? 'conflict' : 'pending'
    if (s.status === 'accepted' && (await this.ensureOpen(s.file))) {
      const state = this.h.stateOf(s.file)!
      const p = suggestionsIn(state).find((x) => x.id === id)
      if (p && state.sliceDoc(p.from, p.to) === s.insert) {
        this.apply(s.file, {
          changes: { from: p.from, to: p.to, insert: s.quote },
          effects: setSuggestionStatus.of({ id, status: restore, from: p.from, to: p.from + s.quote.length }),
          annotations: isolateHistory.of('full'),
          userEvent: 'review.status'
        })
        return
      }
    }
    const state = this.h.stateOf(s.file)
    const inField = state && suggestionsIn(state).some((x) => x.id === id)
    const spec = state && inField ? statusSpec(state, id, restore) : null
    if (spec) this.apply(s.file, spec)
    else this.statusChanged([{ id, status: restore }])
    this.placeIn(s.file)
  }

  /** A conflict: their version of the passage replaces yours. */
  private async useTheirs(id: string): Promise<void> {
    const s = this.byId(id)
    if (!s) return
    await this.accept(id, s.theirs ?? s.insert)
  }

  private reply(id: string, text: string): void {
    const s = this.byId(id)
    if (!s || !text.trim()) return
    s.replies = [...(s.replies ?? []), { author: this.me(), date: today(), text: text.trim() }]
    void this.save()
    this.refresh(0)
  }

  private matches(s: Suggestion, f: PanelFilter): boolean {
    return (!f.author || s.author === f.author) && (!f.review || s.review === f.review)
  }

  /** Accept or reject every undecided suggestion the filter shows, one transaction per file (one Undo each). */
  async decideAll(status: 'accepted' | 'rejected', f: PanelFilter): Promise<void> {
    const want = status === 'accepted' ? ACCEPTABLE : OPEN
    const list = this.ordered().filter((s) => want.has(s.status) && this.matches(s, f))
    if (!list.length) {
      this.h.status('No suggested changes to ' + (status === 'accepted' ? 'accept' : 'reject'))
      return
    }
    const byFile = new Map<string, Suggestion[]>()
    for (const s of list) byFile.set(s.file, [...(byFile.get(s.file) ?? []), s])
    let done = 0
    let missing = 0
    const edited: string[] = []
    for (const [file, items] of byFile) {
      if (status === 'rejected' && !this.h.stateOf(file)) {
        // Rejecting changes nothing in the text: no need to open the file.
        this.statusChanged(items.map((s) => ({ id: s.id, status: 'rejected' as const })))
        done += items.length
        continue
      }
      if (!(await this.ensureOpen(file))) {
        missing += items.length
        continue
      }
      const state = this.h.stateOf(file)!
      if (status === 'accepted') await this.h.versions.before(file, state.doc.toString(), 'review')
      // Each change in the document's own coordinates; overlapping ones (two people on one sentence) wait for a second pass.
      const chosen: { s: Suggestion; from: number; to: number }[] = []
      for (const s of items) {
        const r = this.rangeOf(s)
        if (!r || (status === 'accepted' && state.sliceDoc(r.from, r.to) !== s.quote)) {
          if (status === 'rejected') {
            this.statusChanged([{ id: s.id, status: 'rejected' }])
            done++
          } else missing++
          continue
        }
        // Two changes on the same words (or an insertion at the edge of another change) can't both go in at once.
        const clash = chosen.some((c) => (r.from < c.to && c.from < r.to) || (status === 'accepted' && (r.from === r.to || c.from === c.to) && c.from <= r.to && r.from <= c.to))
        if (clash) {
          missing++
          continue
        }
        chosen.push({ s, ...r })
      }
      if (!chosen.length) continue
      if (status === 'rejected') {
        this.apply(file, { effects: chosen.map((c) => setSuggestionStatus.of({ id: c.s.id, status: 'rejected', from: c.from, to: c.to })), annotations: isolateHistory.of('full'), userEvent: 'review.reject' })
      } else {
        const changes = state.changes(chosen.map((c) => ({ from: c.from, to: c.to, insert: c.s.insert })))
        const effects = chosen.map((c) => {
          const from = changes.mapPos(c.from, -1)
          return setSuggestionStatus.of({ id: c.s.id, status: 'accepted', from, to: from + c.s.insert.length })
        })
        this.apply(file, { changes, effects, annotations: isolateHistory.of('full'), userEvent: 'review.accept' })
        edited.push(file)
      }
      done += chosen.length
    }
    await this.saveAccepted(edited)
    const verb = status === 'accepted' ? 'Accepted' : 'Rejected'
    let msg = `${verb} ${plural(done, 'change')}`
    if (missing) msg += `; ${plural(missing, 'change')} could not be applied (the text changed, or they overlap): see the Changes panel`
    else if (status === 'accepted' && done) msg += `${this.h.saveFile ? ' and saved' : ''}. Version History keeps the text from before.`
    this.h.status(msg, missing ? 'warn' : 'ok')
    this.refresh(0)
  }

  /** The suggestion you're on: the one selected, or the one at the cursor. */
  private current(): Suggestion | null {
    const sel = this.selected ? this.byId(this.selected) : undefined
    const active = this.h.active()
    if (sel && OPEN.has(sel.status) && (!active || sel.file === active)) return sel
    if (!active) return sel && OPEN.has(sel.status) ? sel : null
    const state = this.h.stateOf(active)
    if (!state) return null
    const at = suggestionAt(state, state.selection.main.head)
    return (at && this.byId(at.id)) || null
  }

  async decideCurrent(status: 'accepted' | 'rejected'): Promise<void> {
    const s = this.current()
    if (!s) {
      this.h.status('Put the cursor in a suggested change first (or choose one in the Changes panel)')
      return
    }
    const ok = status === 'accepted' ? await this.accept(s.id) : await this.reject(s.id)
    if (ok) await this.next(1, s.id)
  }

  // ---------- Moving around ----------
  /** Every suggestion in reading order: main file first (then as the paper includes them), then by position. */
  private ordered(): Suggestion[] {
    const order = this.scan?.order ?? []
    const main = this.h.project()?.mainFile
    const rank = (f: string): number => {
      const i = order.indexOf(f)
      return i >= 0 ? i : f === main ? -1 : order.length
    }
    const where = new Map<string, number>()
    const liveByFile = new Map<string, Map<string, PlacedSuggestion>>()
    for (const s of this.data.suggestions) {
      let live = liveByFile.get(s.file)
      if (!live) {
        const st = this.h.stateOf(s.file)
        live = new Map(st ? suggestionsIn(st).map((p) => [p.id, p]) : [])
        liveByFile.set(s.file, live)
      }
      where.set(s.id, live.get(s.id)?.from ?? s.pos)
    }
    return this.data.suggestions.slice().sort((a, b) => rank(a.file) - rank(b.file) || a.file.localeCompare(b.file) || where.get(a.id)! - where.get(b.id)!)
  }

  /** Next (1) or previous (-1) undecided suggestion across files, from the cursor or the selected one. */
  async next(dir: 1 | -1, after?: string): Promise<void> {
    const list = this.ordered().filter((s) => OPEN.has(s.status) || s.id === after)
    const from = after ?? this.selected
    let i = from ? list.findIndex((s) => s.id === from) : -1
    let target: Suggestion | undefined
    if (i >= 0) {
      for (i += dir; i >= 0 && i < list.length; i += dir) if (OPEN.has(list[i].status)) break
      target = list[i]
    } else {
      const active = this.h.active()
      const files = [...new Set(this.ordered().map((s) => s.file))]
      const fileRank = (f: string): number => files.indexOf(f)
      const head = active ? (this.h.stateOf(active)?.selection.main.head ?? 0) : 0
      const cur = active ? fileRank(active) : -1
      const key = (s: Suggestion): [number, number] => [fileRank(s.file), this.rangeOf(s)?.from ?? s.pos]
      const open = list.filter((s) => OPEN.has(s.status))
      target =
        dir === 1
          ? open.find((s) => {
              const [f, p] = key(s)
              return f > cur || (f === cur && p > head)
            })
          : [...open].reverse().find((s) => {
              const [f, p] = key(s)
              return f < cur || (f === cur && p < head)
            })
    }
    if (!target) {
      this.h.status(dir === 1 ? 'No more suggested changes after this one' : 'No suggested changes before this one')
      return
    }
    await this.go(target.id)
  }

  /** Select a suggestion: its text in the editor, its card in the panel. */
  async go(id: string): Promise<void> {
    const s = this.byId(id)
    if (!s) return
    this.selected = id
    if (s.status === 'unplaced') return this.goNear(id)
    if (!(await this.ensureOpen(s.file, true))) return
    const v = this.h.viewOf(s.file)
    if (!v) return
    const r = this.rangeOf(s)
    if (r && v.state.doc.length >= r.to) {
      v.dispatch({ selection: { anchor: r.from }, effects: [selectSuggestion.of(id), EditorView.scrollIntoView(r.from, { y: 'center' })], annotations: noHistory }) // the cursor, not a selection: the change's own highlight shows which one
      v.focus()
    } else if (!r) this.h.status('This change’s text isn’t in the file any more', 'warn')
    if (this.visible) {
      this.focusAfterRender = id
      this.refresh(0)
    }
  }

  /** Clicking a suggestion's marks or change bar: show its card. */
  private show(id: string): void {
    if (!this.byId(id)) return
    this.selected = id
    for (const p of this.h.openPaths()) {
      const v = this.h.viewOf(p)
      if (v) v.dispatch({ effects: selectSuggestion.of(id), annotations: noHistory })
    }
    this.focusAfterRender = id
    this.showPanel()
  }

  /** An unplaced change: roughly where it was. */
  private async goNear(id: string): Promise<void> {
    const s = this.byId(id)
    if (!s) return
    this.selected = id
    await this.h.openFile(s.file)
    const v = this.h.viewOf(s.file)
    if (!v) return
    const at = Math.min(s.pos, v.state.doc.length)
    const line = v.state.doc.lineAt(at)
    v.dispatch({ selection: { anchor: line.from, head: line.to }, effects: EditorView.scrollIntoView(line.from, { y: 'center' }) })
    v.focus()
    if (this.visible) {
      this.focusAfterRender = id
      this.refresh(0)
    }
  }

  private copy(id: string): void {
    const s = this.byId(id)
    if (!s) return
    void navigator.clipboard.writeText(s.theirs ?? s.insert).then(
      () => this.h.status('Copied their text', 'ok'),
      () => this.h.status('Could not copy to the clipboard', 'warn')
    )
  }

  private async removeReview(reviewId: string): Promise<void> {
    const rv = this.data.reviews.find((r) => r.id === reviewId)
    if (!rv) return
    const open = this.data.suggestions.filter((s) => s.review === reviewId && OPEN.has(s.status)).length
    if (open) {
      const r = await this.h.ask(`Remove the review from ${rv.author}? Its ${plural(open, 'undecided change')} will be gone (changes you already accepted stay in your text).`, ['Remove', 'Cancel'], 1)
      if (r !== 0) return
    }
    const files = new Set(this.data.suggestions.filter((s) => s.review === reviewId).map((s) => s.file))
    this.data.suggestions = this.data.suggestions.filter((s) => s.review !== reviewId)
    this.data.reviews = this.data.reviews.filter((r) => r.id !== reviewId)
    for (const s of this.data.sent) if (s.returned) s.returned = s.returned.filter((x) => x !== reviewId)
    await this.save()
    for (const f of files) {
      const state = this.h.stateOf(f)
      if (state) {
        // Drop them from the editor too (placeIn keeps what the editor tracks).
        const keep = suggestionsIn(state).filter((p) => this.byId(p.id))
        const v = this.h.viewOf(f)
        const spec = { effects: setSuggestions.of(keep), annotations: noHistory }
        if (v) v.dispatch(spec)
        else this.h.dispatchTo(f, state.update(spec))
      }
    }
    this.refresh(0)
  }

  // ---------- The panel's model ----------
  /** Undecided suggestions: the count in the panel's title and the status bar. */
  pendingCount(): number {
    return this.data.suggestions.filter((s) => OPEN.has(s.status)).length
  }

  /** Redraw the panel (when it shows) and the counts, soon. */
  refresh(delay = 120): void {
    clearTimeout(this.renderTimer)
    this.renderTimer = window.setTimeout(() => void this.render(), delay)
  }

  private async rescan(): Promise<void> {
    const p = this.h.project()
    if (!p?.mainFile) {
      this.scan = { order: [], headings: new Map() }
      return
    }
    const texFiles = new Set(allFiles(p.tree, (f) => f.endsWith('.tex')))
    const sc = await scanPaper(p.mainFile, texFiles, async (f) => this.textOf(f))
    const headings = new Map<string, { line: number; title: string }[]>()
    for (const it of sc.items) {
      if (it.kind !== 'heading') continue
      headings.set(it.file, [...(headings.get(it.file) ?? []), { line: it.line, title: it.title }])
    }
    this.scan = { order: [...sc.marks.keys()], headings }
  }

  private async textOf(f: string): Promise<string | null> {
    const st = this.h.stateOf(f)
    if (st) return st.doc.toString()
    if (!this.disk.has(f)) this.disk.set(f, await this.h.api.readFile(f).catch(() => null))
    return this.disk.get(f) ?? null
  }

  private async render(): Promise<void> {
    if (this.rendering) {
      this.renderAgain = true
      return
    }
    this.rendering = true
    try {
      const n = this.pendingCount()
      this.h.layout().setTitle('changes', n ? `Changes (${n})` : 'Changes')
      const st = document.getElementById('st-changes')
      if (st) {
        st.textContent = n ? plural(n, 'suggested change') : ''
        st.classList.toggle('hidden', !n)
      }
      if (!this.panel || !this.visible) return
      if (!this.scan) await this.rescan()
      this.panel.render(await this.model())
      if (this.focusAfterRender) {
        this.panel.focus(this.focusAfterRender)
        this.focusAfterRender = null
      }
    } finally {
      this.rendering = false
      if (this.renderAgain) {
        this.renderAgain = false
        this.refresh(0)
      }
    }
  }

  private async model(): Promise<PanelModel> {
    let recolored = false
    const out: PanelSuggestion[] = []
    for (const s of this.ordered()) {
      let a = this.data.authors[s.author]
      if (!a) {
        const kind = this.data.reviews.find((r) => r.id === s.review)?.kind ?? 'person'
        authorColor(this.data, s.author, kind)
        a = this.data.authors[s.author]
        recolored = true
      }
      const agent = a.kind === 'agent' || this.data.reviews.find((r) => r.id === s.review)?.kind === 'agent'
      let placed = false
      let line: number | undefined
      const state = this.h.stateOf(s.file)
      if (s.status !== 'unplaced') {
        if (state) {
          const p = suggestionsIn(state).find((x) => x.id === s.id)
          if (p) {
            placed = DRAWN.has(s.status) && !p.gone
            line = state.doc.lineAt(Math.min(p.from, state.doc.length)).number
          }
        } else if (DRAWN.has(s.status)) {
          const text = await this.textOf(s.file)
          const r = text != null ? locate(text, s) : null
          if (r && text != null) {
            placed = true
            line = text.slice(0, r.from).split('\n').length
          }
        }
      }
      const heads = this.scan?.headings.get(s.file) ?? []
      const at = line ?? (state ? state.doc.lineAt(Math.min(s.pos, state.doc.length)).number : undefined)
      let section: string | undefined
      if (at !== undefined) for (const hd of heads) if (hd.line <= at) section = hd.title
      out.push({ ...s, color: a.color, agent, placed, ...(line !== undefined ? { line } : {}), ...(section ? { section } : {}) })
    }
    if (recolored) void this.save()
    return { suggestions: out, reviews: this.data.reviews.slice(), sent: this.data.sent.slice(), authors: { ...this.data.authors }, me: this.me(), selected: this.selected, markup: currentMarkup() }
  }
}
