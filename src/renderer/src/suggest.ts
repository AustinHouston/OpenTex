// Suggested changes in the editor, Word-style: the passage someone wants replaced is struck
// through and their new text is shown underlined right after it, in their colour, with a
// change bar in the gutter and a hover card (name, date, note, Accept / Reject). Positions are
// mapped through every edit, like comments (review.ts). The page's store (changes-store.ts)
// owns the suggestions; this field holds the ones placed in one file, with live positions.
//
// Accepting is a normal edit plus a setSuggestionStatus effect in the same transaction; the
// effect is inverted for Undo (invertedEffects), so one Undo brings back the text and the card.
// Edits that delete over a suggestion are inverted the same way, so undoing them brings the
// suggestion back to its exact place.

import type { ChangeDesc, Extension, Range, TransactionSpec } from '@codemirror/state'
import { EditorState, Facet, MapMode, RangeSet, StateEffect, StateField, Text } from '@codemirror/state'
import { closeHoverTooltips, Decoration, DecorationSet, EditorView, gutter, GutterMarker, hoverTooltip, ViewPlugin, WidgetType } from '@codemirror/view'
import { invertedEffects, isolateHistory } from '@codemirror/commands'
import type { SuggestionStatus } from '../../shared/changes'
import './suggest.css'

export type Markup = 'all' | 'simple' | 'none' | 'final'

/** One suggestion placed in this editor (from..to is the passage it replaces; from === to for an insertion). */
export interface PlacedSuggestion {
  id: string
  from: number
  to: number
  insert: string
  author: string
  color: number // author colour index (.sg-a<n>)
  agent: boolean // from an AI reviewer
  status: SuggestionStatus // only 'pending' and 'conflict' are drawn
  date: string
  note?: string
  category?: string
  severity?: 'minor' | 'major'
  /**
   * Set by the field (never needed when placing): the passage was deleted or typed over, so the
   * suggestion has nothing left to change. Not drawn; Undo of that edit clears it again.
   */
  gone?: boolean
}

const mapRange = <T extends { from: number; to: number }>(v: T, m: { mapPos: (pos: number, assoc?: number) => number }): T => {
  const from = m.mapPos(v.from, 1)
  return { ...v, from, to: Math.max(from, m.mapPos(v.to, -1)) }
}

/** Replace every placed suggestion in this editor state. */
export const setSuggestions = StateEffect.define<PlacedSuggestion[]>({
  map: (list, m) => list.map((s) => mapRange(s, m))
})

/**
 * A suggestion's status changed (accepted, rejected, back to pending...). from/to give its range
 * after the transaction (for an accepted change: the inserted text). Undo carries the inverse.
 */
export const setSuggestionStatus = StateEffect.define<{ id: string; status: SuggestionStatus; from: number; to: number }>({
  map: (v, m) => mapRange(v, m)
})

/** Select (highlight) one suggestion, e.g. the one whose card is focused; null to clear. */
export const selectSuggestion = StateEffect.define<string | null>()

/** Internal: put a suggestion back where it was before an edit deleted over it (carried by Undo). */
const restoreSuggestion = StateEffect.define<{ id: string; from: number; to: number; gone: boolean }>({
  map: (v, m) => mapRange(v, m)
})

/** Internal: the markup mode the decorations are drawn for. */
const markupEffect = StateEffect.define<Markup>()

export interface SuggestHandlers {
  accept: (id: string) => void
  reject: (id: string) => void
  /** Show its card in the Changes panel (a click on the marks or the change bar). */
  show: (id: string) => void
  /** Any transaction carried setSuggestionStatus (including Undo and Redo): update the store. */
  statusChanged: (changes: { id: string; status: SuggestionStatus }[], state: EditorState) => void
}

// ---------- Markup mode ----------

const MARKUPS: Markup[] = ['all', 'simple', 'none', 'final']
const STORE_KEY = 'opentex.suggestMarkup'

function loadMarkup(): Markup {
  try {
    const v = typeof localStorage !== 'undefined' ? localStorage.getItem(STORE_KEY) : null
    return MARKUPS.includes(v as Markup) ? (v as Markup) : 'all'
  } catch {
    return 'all'
  }
}

let markup: Markup = loadMarkup()
/** Suggested changes are drawn only while the Changes panel shows, like comment highlights with Comments. */
let shown = true
const views = new Set<EditorView>()

/** The mode the marks are drawn in: the chosen one, or No Markup while the Changes panel is closed. */
const drawnMode = (): Markup => (shown ? markup : 'none')

function redraw(): void {
  const mode = drawnMode()
  for (const v of views) if (v.state.field(suggestField, false) && v.state.field(suggestField).mode !== mode) v.dispatch({ effects: markupEffect.of(mode) })
}

function applyBodyClass(): void {
  if (typeof document === 'undefined' || !document.body) return
  for (const m of MARKUPS) document.body.classList.toggle(`sg-markup-${m}`, m === markup)
}

/** Word's display modes: All Markup, Simple Markup (change bars only), No Markup, With Suggestions (a preview with every pending change applied). Sets a class on <body>. */
export function setMarkup(mode: Markup): void {
  if (!MARKUPS.includes(mode)) return
  markup = mode
  try {
    if (typeof localStorage !== 'undefined') localStorage.setItem(STORE_KEY, mode)
  } catch {
    // private mode or full storage: the choice lasts until the window closes
  }
  applyBodyClass()
  redraw()
}

/** The Changes panel opened or closed: draw the suggested changes in the text, or leave the text as it is. */
export function setSuggestionsShown(on: boolean): void {
  if (on === shown) return
  shown = on
  redraw()
}

export function currentMarkup(): Markup {
  return markup
}

// ---------- The field ----------

interface FieldValue {
  list: PlacedSuggestion[]
  selected: string | null
  mode: Markup
  deco: DecorationSet
  bars: RangeSet<GutterMarker>
}

const drawn = (s: PlacedSuggestion): boolean => (s.status === 'pending' || s.status === 'conflict') && !s.gone

function classes(s: PlacedSuggestion, selected: string | null): string {
  return `sg-a${((s.color % 8) + 8) % 8}${s.agent ? ' sg-ai' : ''}${s.status === 'conflict' ? ' sg-conflict' : ''}${s.id === selected ? ' sg-sel' : ''}`
}

/** The suggested new text, shown right after the passage it replaces. */
class InsertWidget extends WidgetType {
  constructor(
    readonly id: string,
    readonly text: string,
    readonly cls: string,
    readonly plain: boolean // 'final' mode: read as if applied
  ) {
    super()
  }
  eq(o: InsertWidget): boolean {
    return o.id === this.id && o.text === this.text && o.cls === this.cls && o.plain === this.plain
  }
  toDOM(): HTMLElement {
    const s = document.createElement('span')
    s.className = `${this.plain ? 'cm-sg-final' : 'cm-sg-ins'} ${this.cls}`
    s.dataset.sid = this.id
    if (this.plain) s.textContent = this.text
    else {
      // Show suggested line breaks as a pilcrow, so a new paragraph is visible.
      const parts = this.text.split('\n')
      parts.forEach((p, i) => {
        if (i > 0) {
          const nl = document.createElement('span')
          nl.className = 'cm-sg-nl'
          nl.textContent = '¶'
          s.append(nl, '\n')
        }
        if (p) s.append(p)
      })
    }
    return s
  }
  ignoreEvent(): boolean {
    return false
  }
}

class BarMarker extends GutterMarker {
  constructor(
    readonly id: string,
    readonly cls: string
  ) {
    super()
  }
  eq(o: GutterMarker): boolean {
    return o instanceof BarMarker && o.id === this.id && o.cls === this.cls
  }
  toDOM(): Node {
    const d = document.createElement('div')
    d.className = `cm-sg-bar ${this.cls}`
    d.dataset.sid = this.id
    return d
  }
}

function build(list: PlacedSuggestion[], selected: string | null, mode: Markup, doc: Text): FieldValue {
  const ranges: Range<Decoration>[] = []
  const lines = new Map<number, PlacedSuggestion>() // line number → the first suggestion on it
  if (mode !== 'none') {
    const shown = list.filter(drawn).sort((a, b) => a.from - b.from || a.to - b.to)
    let lastEnd = -1
    for (const s of shown) {
      const from = Math.min(s.from, doc.length)
      const to = Math.min(Math.max(s.to, from), doc.length)
      const first = doc.lineAt(from).number
      const last = doc.lineAt(to).number
      for (let l = first; l <= last && l - first < 5000; l++) if (!lines.has(l) || s.id === selected) lines.set(l, s)
      const cls = classes(s, selected)
      if (mode === 'all') {
        if (to > from) ranges.push(Decoration.mark({ class: `cm-sg-del ${cls}`, attributes: { 'data-sid': s.id }, inclusiveStart: false, inclusiveEnd: false, sid: s.id }).range(from, to))
        if (s.insert) ranges.push(Decoration.widget({ widget: new InsertWidget(s.id, s.insert, cls, false), side: 1, sid: s.id }).range(to))
      } else if (mode === 'final') {
        if (from < lastEnd) continue // overlaps a change already shown applied
        if (to > from) ranges.push(Decoration.replace({ widget: s.insert ? new InsertWidget(s.id, s.insert, cls, true) : undefined, sid: s.id }).range(from, to))
        else if (s.insert) ranges.push(Decoration.widget({ widget: new InsertWidget(s.id, s.insert, cls, true), side: 1, sid: s.id }).range(from))
        lastEnd = Math.max(lastEnd, to)
      }
    }
  }
  const bars = [...lines.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([l, s]) => new BarMarker(s.id, classes(s, selected)).range(doc.line(l).from))
  return { list, selected, mode, deco: Decoration.set(ranges, true), bars: RangeSet.of(bars) }
}

function mapOne(s: PlacedSuggestion, changes: ChangeDesc): PlacedSuggestion {
  if (s.from === s.to) {
    const kept = changes.mapPos(s.from, 1, MapMode.TrackDel)
    const at = kept ?? changes.mapPos(s.from, 1)
    if (at === s.from && kept !== null) return s
    return { ...s, from: at, to: at, gone: s.gone || (kept === null && !!s.insert) }
  }
  const from = changes.mapPos(s.from, 1)
  const to = Math.max(from, changes.mapPos(s.to, -1))
  if (from === s.from && to === s.to) return s
  return { ...s, from, to, gone: s.gone || from === to }
}

const clamp = (s: PlacedSuggestion, len: number): PlacedSuggestion => {
  const from = Math.max(0, Math.min(s.from, len))
  return { ...s, from, to: Math.max(from, Math.min(s.to, len)), gone: !!s.gone }
}

/** The suggestions placed in one editor state, with their marks and change bars. */
export const suggestField = StateField.define<FieldValue>({
  create: (state) => build([], null, drawnMode(), state.doc),
  update(v, tr) {
    let { list, selected, mode } = v
    let changed = false
    if (!tr.changes.empty && list.length) {
      list = list.map((s) => mapOne(s, tr.changes))
      changed = true
    }
    for (const e of tr.effects) {
      if (e.is(setSuggestions)) {
        list = e.value.map((s) => clamp(s, tr.newDoc.length))
        changed = true
      } else if (e.is(setSuggestionStatus)) {
        const { id, status, from, to } = e.value
        list = list.map((s) => (s.id === id ? clamp({ ...s, status, from, to, gone: false }, tr.newDoc.length) : s))
        changed = true
      } else if (e.is(restoreSuggestion)) {
        const { id, from, to, gone } = e.value
        list = list.map((s) => (s.id === id ? clamp({ ...s, from, to, gone }, tr.newDoc.length) : s))
        changed = true
      } else if (e.is(selectSuggestion)) {
        selected = e.value
        changed = true
      } else if (e.is(markupEffect)) {
        mode = e.value
        changed = true
      }
    }
    return changed ? build(list, selected, mode, tr.newDoc) : v
  },
  provide: (f) => EditorView.decorations.from(f, (v) => v.deco)
})

/** For Undo: a status change goes back to the old status and range; an edit that deletes over a suggestion gives it back its place. */
const invertSuggestions = invertedEffects.of((tr) => {
  const v = tr.startState.field(suggestField, false)
  if (!v || !v.list.length) return []
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const out: StateEffect<any>[] = []
  const done = new Set<string>()
  for (const e of tr.effects) {
    if (!e.is(setSuggestionStatus)) continue
    const prev = v.list.find((s) => s.id === e.value.id)
    if (!prev || done.has(prev.id)) continue
    done.add(prev.id)
    out.push(setSuggestionStatus.of({ id: prev.id, status: prev.status, from: prev.from, to: prev.to }))
    if (prev.gone) out.push(restoreSuggestion.of({ id: prev.id, from: prev.from, to: prev.to, gone: true }))
  }
  if (!tr.changes.empty) {
    const deleted: [number, number][] = []
    tr.changes.iterChangedRanges((fA, tA) => {
      if (tA > fA) deleted.push([fA, tA])
    })
    if (deleted.length)
      for (const s of v.list) {
        if (done.has(s.id)) continue
        if (deleted.some(([f, t]) => f < s.to && t > s.from)) out.push(restoreSuggestion.of({ id: s.id, from: s.from, to: s.to, gone: !!s.gone }))
      }
  }
  return out
})

/**
 * Change bars from other extensions (Track Changes in a review copy, tracked.ts), drawn in the
 * same column as the suggestions' bars: one bar per line, a suggestion's first. Feed it with
 * changeBars.from(field, (v) => v.bars); a marker anywhere on a line marks that line.
 */
export const changeBars = Facet.define<RangeSet<GutterMarker>>()

const barCache = new WeakMap<RangeSet<GutterMarker>, { extra: readonly RangeSet<GutterMarker>[]; out: RangeSet<GutterMarker> }>()

/** Every change bar for this state, one per line (suggestions first, then changeBars inputs in order). */
export function allChangeBars(state: EditorState): RangeSet<GutterMarker> {
  const own = state.field(suggestField, false)?.bars ?? RangeSet.empty
  const extra = state.facet(changeBars)
  if (!extra.length) return own
  const hit = barCache.get(own)
  if (hit && hit.extra.length === extra.length && hit.extra.every((x, i) => x === extra[i])) return hit.out
  const doc = state.doc
  const taken = new Set<number>()
  const out: Range<GutterMarker>[] = []
  for (const set of [own, ...extra])
    for (const it = set.iter(); it.value; it.next()) {
      if (it.from > doc.length) continue
      const line = doc.lineAt(it.from)
      if (taken.has(line.number)) continue
      taken.add(line.number)
      out.push(it.value.range(line.from))
    }
  const res = RangeSet.of(out, true)
  barCache.set(own, { extra, out: res })
  return res
}

/** The field with Undo support and nothing that needs a window (for tests, and states not shown yet). */
export const suggestCore: Extension = [suggestField, invertSuggestions]

// ---------- Reading it ----------

/** The placed suggestions with their current positions (all statuses). */
export function suggestionsIn(state: EditorState): PlacedSuggestion[] {
  return state.field(suggestField, false)?.list.slice() ?? []
}

/** The drawn suggestion at or touching pos, if any. */
export function suggestionAt(state: EditorState, pos: number): PlacedSuggestion | null {
  const v = state.field(suggestField, false)
  if (!v) return null
  let best: PlacedSuggestion | null = null
  for (const s of v.list) {
    if (!drawn(s) || pos < s.from || pos > s.to) continue
    if (s.id === v.selected) return s
    if (!best || s.to - s.from < best.to - best.from) best = s
  }
  return best
}

/** The next (dir 1) or previous (dir -1) drawn suggestion after/before pos, without wrapping. */
export function nextSuggestion(state: EditorState, pos: number, dir: 1 | -1): PlacedSuggestion | null {
  const list = suggestionsIn(state)
    .filter(drawn)
    .sort((a, b) => a.from - b.from || a.to - b.to || (a.id < b.id ? -1 : 1))
  if (dir === 1) return list.find((s) => s.from > pos) ?? null
  for (let i = list.length - 1; i >= 0; i--) if (list[i].from < pos) return list[i]
  return null
}

/** The id of the selected suggestion in this state. */
export function selectedSuggestion(state: EditorState): string | null {
  return state.field(suggestField, false)?.selected ?? null
}

// ---------- Deciding ----------

/**
 * The transaction that accepts a suggestion: its passage replaced by its text (or by `insert`,
 * e.g. their version of a conflict) and its status set, as one undoable step that never merges
 * with typing around it. Null if it isn't drawn here.
 */
export function acceptSpec(state: EditorState, id: string, insert?: string): TransactionSpec | null {
  const s = suggestionsIn(state).find((x) => x.id === id)
  if (!s || !drawn(s)) return null
  const text = (insert ?? s.insert).replace(/\r\n?/g, '\n')
  return {
    changes: { from: s.from, to: s.to, insert: text },
    effects: setSuggestionStatus.of({ id, status: 'accepted', from: s.from, to: s.from + text.length }),
    annotations: isolateHistory.of('full'),
    userEvent: 'review.accept'
  }
}

/** The transaction that rejects a suggestion (or sets any other status) without touching the text, undoable. */
export function statusSpec(state: EditorState, id: string, status: SuggestionStatus = 'rejected'): TransactionSpec | null {
  const s = suggestionsIn(state).find((x) => x.id === id)
  if (!s) return null
  return {
    effects: setSuggestionStatus.of({ id, status, from: s.from, to: s.to }),
    annotations: isolateHistory.of('full'),
    userEvent: status === 'rejected' ? 'review.reject' : 'review.status'
  }
}

// ---------- In the window ----------

const esc = (s: string): string => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!)

/** "3 Dec", or "3 Dec 2025" in another year. */
export function shortDate(d: string): string {
  const t = Date.parse(/^\d{4}-\d{2}-\d{2}$/.test(d) ? `${d}T12:00:00` : d)
  if (Number.isNaN(t)) return d
  const dt = new Date(t)
  return dt.toLocaleDateString(undefined, { day: 'numeric', month: 'short', ...(dt.getFullYear() !== new Date().getFullYear() ? { year: 'numeric' } : {}) })
}

const clip = (s: string, n: number): string => (s.length > n ? `${s.slice(0, n - 1)}…` : s)

function card(view: EditorView, s: PlacedSuggestion, h: SuggestHandlers): HTMLElement {
  const quote = view.state.sliceDoc(s.from, s.to)
  const what = !quote ? 'Insert' : !s.insert ? 'Delete' : 'Replace'
  const conflict = s.status === 'conflict'
  const dom = document.createElement('div')
  dom.className = `ot-hv sg-card ${classes(s, null)}`
  const tags = [s.category, s.severity === 'major' ? 'major' : ''].filter(Boolean).map((t) => `<span class="sg-tag${t === 'major' ? ' major' : ''}">${esc(t!)}</span>`)
  dom.innerHTML = `
    <div class="ot-hv-head"><span class="sg-who"><span class="sg-dot"></span><b>${esc(s.author || 'Someone')}</b>${s.agent ? '<span class="sg-badge" title="Suggested by an AI reviewer">AI</span>' : ''}</span><span class="ot-hv-muted ot-hv-small">${esc(shortDate(s.date))}</span></div>
    ${conflict ? '<div class="sg-conflict-note">You changed this passage too since you sent it.</div>' : ''}
    <div class="sg-what ot-hv-small"><span class="ot-hv-muted">${what}</span>${tags.length ? ` ${tags.join(' ')}` : ''}</div>
    ${quote && s.insert ? `<div class="sg-diff"><del>${esc(clip(quote, 160))}</del> <ins>${esc(clip(s.insert, 240))}</ins></div>` : ''}
    ${s.note ? `<div class="sg-note">${esc(clip(s.note, 600))}</div>` : ''}
    <div class="sg-actions"><button class="primary" data-act="accept">${conflict ? 'Use theirs' : 'Accept'}</button><button data-act="reject">${conflict ? 'Keep yours' : 'Reject'}</button><button class="sg-link" data-act="show">Show card</button></div>`
  dom.addEventListener('mousedown', (e) => e.preventDefault()) // keep the editor's focus and selection
  dom.addEventListener('click', (e) => {
    const act = (e.target as HTMLElement).closest<HTMLElement>('[data-act]')?.dataset.act
    if (!act) return
    view.dispatch({ effects: closeHoverTooltips })
    if (act === 'accept') h.accept(s.id)
    else if (act === 'reject') h.reject(s.id)
    else h.show(s.id)
  })
  return dom
}

/** Keeps every editor's marks drawn for the current markup mode (a state can be made before a mode change and shown after). */
const markupSync = ViewPlugin.define((view) => {
  views.add(view)
  if (view.state.field(suggestField, false) && view.state.field(suggestField).mode !== drawnMode())
    queueMicrotask(() => {
      if (views.has(view) && view.state.field(suggestField).mode !== drawnMode()) view.dispatch({ effects: markupEffect.of(drawnMode()) })
    })
  return { destroy: () => void views.delete(view) }
})

/** The field, marks, change bars, hover card and clicks. Add once to the editor's extensions. */
export function suggestExtension(h: SuggestHandlers): Extension {
  applyBodyClass()
  return [
    suggestCore,
    markupSync,
    gutter({
      class: 'cm-sg-gutter',
      markers: (v) => allChangeBars(v.state),
      domEventHandlers: {
        mousedown(view, line) {
          const v = view.state.field(suggestField)
          if (v.mode === 'none') return false // no bars drawn: a click in the gutter is just a click
          const s = v.list.find((x) => drawn(x) && x.id === v.selected && x.to >= line.from && x.from <= line.to) ?? v.list.find((x) => drawn(x) && x.to >= line.from && x.from <= line.to)
          if (!s) return false
          setTimeout(() => h.show(s.id), 0)
          return true
        }
      }
    }),
    hoverTooltip(
      (view, pos) => {
        const mode = view.state.field(suggestField).mode
        if (mode !== 'all' && mode !== 'final') return null
        const s = suggestionAt(view.state, pos)
        if (!s) return null
        return { pos: s.from, end: s.to, above: true, create: () => ({ dom: card(view, s, h) }) }
      },
      { hoverTime: 350, hideOnChange: true }
    ),
    EditorView.domEventHandlers({
      mousedown(e) {
        const el = (e.target as HTMLElement).closest<HTMLElement>('[data-sid]')
        if (el && e.detail === 1 && !el.classList.contains('cm-sg-bar')) setTimeout(() => h.show(el.dataset.sid!), 0)
        return false
      }
    }),
    EditorView.updateListener.of((u) => {
      const out: { id: string; status: SuggestionStatus }[] = []
      for (const tr of u.transactions) for (const e of tr.effects) if (e.is(setSuggestionStatus)) out.push({ id: e.value.id, status: e.value.status })
      if (out.length) h.statusChanged(out, u.state)
    })
  ]
}
