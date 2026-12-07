// Track Changes inside OpenTex, Word-style, for a coworker editing a review copy of someone
// else's paper: their own edits are shown against the text as it arrived (the baseline, kept in
// .opentex/review-copy.json). What they typed is underlined in their colour, what they deleted
// stays visible at its place, struck through, and a change bar marks the line (in the same column
// as suggestions' bars, see changeBars in suggest.ts). Pointing at a change offers to undo it.
//
// The changes are always diff(baseline, current text): nothing is recorded while typing, so Undo,
// pasting, outside edits and reloading all just work. While typing, the marks are mapped through
// each edit (with what was just typed underlined at once) and the diff is redone shortly after
// typing stops.

import type { Extension, Range, TransactionSpec } from '@codemirror/state'
import { EditorState, RangeSet, StateEffect, StateField, Text, Transaction } from '@codemirror/state'
import { closeHoverTooltips, Decoration, DecorationSet, EditorView, GutterMarker, hoverTooltip, ViewPlugin, ViewUpdate, WidgetType } from '@codemirror/view'
import { isolateHistory } from '@codemirror/commands'
import { hunks } from '../../shared/hunks'
import { changeBars, currentMarkup } from './suggest'
import './tracked.css'

/** A change from the baseline: the current text from..to replaces `old` (from === to: `old` was deleted here; old === '': inserted). */
export interface TrackedChange {
  from: number
  to: number
  old: string
}

/** Start tracking this file against `base` (the text as it arrived), in this author's colour; null stops tracking. */
export const setTrackBase = StateEffect.define<{ base: string; author: string; color: number } | null>()

/** Redo the diff now (the view does it shortly after typing stops; Undo this change does it at once). */
export const refreshTracked = StateEffect.define<null>()

/** Wait this long after the last edit before redoing the diff. */
const DELAY = 200

interface TrackValue {
  base: string | null
  author: string
  color: number
  /** As of the last diff, mapped through edits since. */
  list: TrackedChange[]
  /** The text changed since the last diff. */
  stale: boolean
  deco: DecorationSet
  bars: RangeSet<GutterMarker>
}

const OFF: TrackValue = { base: null, author: '', color: 0, list: [], stale: false, deco: Decoration.none, bars: RangeSet.empty }

const colorClass = (n: number): string => `sg-a${((n % 8) + 8) % 8}`

/** The changes from base to doc, in doc's positions. Spacing-only differences are left out unless exact. */
function diff(base: string, doc: Text, exact = false): TrackedChange[] {
  return hunks(base, doc.toString(), { keepSpacing: exact }).map((h) => ({ from: h.bFrom, to: h.bTo, old: base.slice(h.aFrom, h.aTo) }))
}

/** What they deleted, struck through where it was. Not part of the text: never selected or copied. */
class DeletedWidget extends WidgetType {
  constructor(
    readonly text: string,
    readonly cls: string
  ) {
    super()
  }
  eq(o: DeletedWidget): boolean {
    return o.text === this.text && o.cls === this.cls
  }
  toDOM(): HTMLElement {
    const s = document.createElement('span')
    s.className = `cm-tr-del ${this.cls}`
    s.setAttribute('aria-label', `Deleted: ${this.text}`)
    // Show deleted line breaks as a pilcrow, so a removed paragraph break is visible.
    this.text.split('\n').forEach((p, i) => {
      if (i > 0) {
        const nl = document.createElement('span')
        nl.className = 'cm-tr-nl'
        nl.textContent = '¶'
        s.append(nl, '\n')
      }
      if (p) s.append(p)
    })
    return s
  }
  ignoreEvent(): boolean {
    return false // a click puts the cursor there, as on text
  }
}

class TrackBar extends GutterMarker {
  constructor(readonly cls: string) {
    super()
  }
  eq(o: GutterMarker): boolean {
    return o instanceof TrackBar && o.cls === this.cls
  }
  toDOM(): Node {
    const d = document.createElement('div')
    d.className = `cm-sg-bar cm-tr-bar ${this.cls}`
    return d
  }
}

const insMark = (cls: string): Decoration => Decoration.mark({ class: `cm-tr-ins ${cls}`, inclusiveStart: true, inclusiveEnd: true, trIns: true })

/** The last line a change touches (an insertion ending in a line break doesn't touch the next line). */
const lastLine = (doc: Text, c: { from: number; to: number }): number => doc.lineAt(c.to > c.from ? c.to - 1 : c.from).number

function draw(list: TrackedChange[], doc: Text, color: number): { deco: DecorationSet; bars: RangeSet<GutterMarker> } {
  const cls = colorClass(color)
  const ranges: Range<Decoration>[] = []
  const lines = new Set<number>()
  for (const c of list) {
    const from = Math.min(c.from, doc.length)
    const to = Math.min(Math.max(c.to, from), doc.length)
    if (c.old) ranges.push(Decoration.widget({ widget: new DeletedWidget(c.old, cls), side: -1 }).range(from))
    if (to > from) ranges.push(insMark(cls).range(from, to))
    const first = doc.lineAt(from).number
    const last = lastLine(doc, { from, to })
    for (let l = first; l <= last && l - first < 5000; l++) lines.add(l)
  }
  const bar = new TrackBar(cls)
  const bars = [...lines].sort((a, b) => a - b).map((l) => bar.range(doc.line(l).from))
  return { deco: Decoration.set(ranges, true), bars: RangeSet.of(bars) }
}

function fresh(base: string, author: string, color: number, doc: Text): TrackValue {
  const list = diff(base, doc)
  return { base, author, color, list, stale: false, ...draw(list, doc, color) }
}

/** Map the marks through an edit, and underline what was just typed at once (the diff, a moment later, has the final say). */
function mapThrough(v: TrackValue, tr: Transaction): TrackValue {
  const ch = tr.changes
  const list = v.list.map((c) => {
    if (c.from === c.to) {
      const at = ch.mapPos(c.from, -1)
      return { ...c, from: at, to: at }
    }
    const from = ch.mapPos(c.from, -1)
    return { ...c, from, to: Math.max(from, ch.mapPos(c.to, 1)) }
  })
  let deco = v.deco.map(ch)
  let bars = v.bars.map(ch)
  const adds: [number, number][] = []
  ch.iterChanges((_fA, _tA, fB, tB) => {
    if (tB <= fB) return
    let from = fB
    let to = tB
    deco.between(fB, tB, (f, t, d) => {
      if (d.spec.trIns) {
        from = Math.min(from, f)
        to = Math.max(to, t)
      }
    })
    const last = adds[adds.length - 1]
    if (last && from <= last[1]) last[1] = Math.max(last[1], to)
    else adds.push([from, to])
  })
  if (adds.length) {
    const cls = colorClass(v.color)
    const doc = tr.newDoc
    deco = deco.update({
      filter: (f, t, d) => !(d.spec.trIns && adds.some(([a, b]) => f <= b && t >= a)),
      add: adds.map(([a, b]) => insMark(cls).range(a, b)),
      sort: true
    })
    const have = new Set<number>()
    for (const it = bars.iter(); it.value; it.next()) if (it.from <= doc.length) have.add(doc.lineAt(it.from).number)
    const bar = new TrackBar(cls)
    const more: Range<GutterMarker>[] = []
    for (const [a, b] of adds)
      for (let l = doc.lineAt(a).number, end = lastLine(doc, { from: a, to: b }); l <= end && more.length < 5000; l++)
        if (!have.has(l)) {
          have.add(l)
          more.push(bar.range(doc.line(l).from))
        }
    if (more.length) bars = bars.update({ add: more, sort: true })
  }
  return { ...v, list, stale: true, deco, bars }
}

/** The tracked changes of one editor state. */
export const trackedField = StateField.define<TrackValue>({
  create: () => OFF,
  update(v, tr) {
    let next = v
    if (next.base !== null && !tr.changes.empty) next = mapThrough(next, tr)
    for (const e of tr.effects) {
      if (e.is(setTrackBase)) next = e.value ? fresh(e.value.base.replace(/\r\n?/g, '\n'), e.value.author, e.value.color, tr.newDoc) : OFF
      else if (e.is(refreshTracked) && next.base !== null) next = fresh(next.base, next.author, next.color, tr.newDoc)
    }
    return next
  },
  provide: (f) => [EditorView.decorations.from(f, (v) => v.deco), changeBars.from(f, (v) => v.bars)]
})

/** The field and its marks, nothing that needs a window (for tests, and states not shown yet). */
export const trackedCore: Extension = trackedField

// ---------- Reading it ----------

/** Whether this file is tracked (a review copy's file with a baseline). */
export function isTracked(state: EditorState): boolean {
  return state.field(trackedField, false)?.base != null
}

/** The baseline this file is tracked against, or null. */
export function trackBase(state: EditorState): string | null {
  return state.field(trackedField, false)?.base ?? null
}

/** The changes from the baseline in the current text, exact even right after typing. */
export function trackedChanges(state: EditorState): TrackedChange[] {
  const v = state.field(trackedField, false)
  if (!v || v.base === null) return []
  return (v.stale ? diff(v.base, state.doc) : v.list).map((c) => ({ ...c }))
}

export function trackedCount(state: EditorState): number {
  return trackedChanges(state).length
}

/** The change at or touching pos (the smallest, when changes are nested or adjacent). */
function changeAt(list: TrackedChange[], pos: number): TrackedChange | null {
  let best: TrackedChange | null = null
  for (const c of list) if (pos >= c.from && pos <= c.to && (!best || c.to - c.from < best.to - best.from)) best = c
  return best
}

// ---------- Undoing a change ----------

/** Undo the one change at or around pos: put the baseline's text back, as an ordinary undoable edit. Null if there is none there. */
export function revertSpec(state: EditorState, at: number): TransactionSpec | null {
  const c = changeAt(trackedChanges(state), at)
  if (!c) return null
  return { changes: { from: c.from, to: c.to, insert: c.old }, effects: refreshTracked.of(null), annotations: isolateHistory.of('full'), userEvent: 'review.revert', scrollIntoView: true }
}

/** Undo every change: the text becomes exactly the baseline again (spacing too), as one undoable edit. */
export function revertAllSpec(state: EditorState): TransactionSpec | null {
  const v = state.field(trackedField, false)
  if (!v || v.base === null) return null
  const list = diff(v.base, state.doc, true)
  if (!list.length) return null
  return { changes: list.map((c) => ({ from: c.from, to: c.to, insert: c.old })), effects: refreshTracked.of(null), annotations: isolateHistory.of('full'), userEvent: 'review.revert' }
}

// ---------- In the window ----------

const esc = (s: string): string => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!)
const clip = (s: string, n: number): string => (s.length > n ? `${s.slice(0, n - 1)}…` : s)
const shown = (s: string): string => esc(clip(s, 200)).replace(/\n/g, '¶ ')

function card(view: EditorView, c: TrackedChange, v: TrackValue): HTMLElement {
  const now = view.state.sliceDoc(c.from, c.to)
  const what = !c.old ? 'You added' : !now ? 'You deleted' : 'You replaced'
  const dom = document.createElement('div')
  dom.className = `ot-hv sg-card tr-card ${colorClass(v.color)}`
  dom.innerHTML = `
    <div class="ot-hv-head"><span class="sg-who"><span class="sg-dot"></span><b>Your change</b></span>${v.author ? `<span class="ot-hv-muted ot-hv-small">${esc(v.author)}</span>` : ''}</div>
    <div class="sg-what ot-hv-small"><span class="ot-hv-muted">${what}</span></div>
    <div class="sg-diff">${c.old ? `<del>${shown(c.old)}</del>` : ''}${c.old && now ? ' ' : ''}${now ? `<ins>${shown(now)}</ins>` : ''}</div>
    <div class="sg-actions"><button data-act="revert" title="Put back the text as it arrived">Undo this change</button></div>`
  dom.addEventListener('mousedown', (e) => e.preventDefault()) // keep the editor's focus and selection
  dom.addEventListener('click', (e) => {
    if (!(e.target as HTMLElement).closest('[data-act="revert"]')) return
    view.dispatch({ effects: closeHoverTooltips })
    const spec = revertSpec(view.state, c.from)
    if (spec) view.dispatch(spec)
    view.focus()
  })
  return dom
}

export interface TrackedHandlers {
  /** The number of changes after each diff (and when tracking starts or stops), e.g. for a count in the status bar. */
  changed?: (count: number, state: EditorState) => void
}

/** The field, marks, change bars (in suggest.ts's gutter, so suggestExtension must be there too), the hover card, and the diff after typing. */
export function trackedExtension(h: TrackedHandlers = {}): Extension {
  const scheduler = ViewPlugin.fromClass(
    class {
      timer: ReturnType<typeof setTimeout> | undefined
      constructor(readonly view: EditorView) {}
      update(u: ViewUpdate): void {
        const v = u.state.field(trackedField, false)
        const prev = u.startState.field(trackedField, false)
        if (v && v.base !== null && v.stale && u.docChanged) this.schedule()
        if (h.changed && v && prev) {
          const toggled = (v.base === null) !== (prev.base === null)
          const rediffed = !v.stale && v.list !== prev.list
          if (toggled || rediffed) h.changed(v.base === null ? 0 : v.list.length, u.state)
        }
      }
      schedule(): void {
        clearTimeout(this.timer)
        this.timer = setTimeout(() => this.run(), DELAY)
      }
      run(): void {
        if (this.view.composing) return this.schedule()
        const v = this.view.state.field(trackedField, false)
        if (v && v.base !== null && v.stale) this.view.dispatch({ effects: refreshTracked.of(null), annotations: Transaction.addToHistory.of(false) })
      }
      destroy(): void {
        clearTimeout(this.timer)
      }
    }
  )
  return [
    trackedCore,
    scheduler,
    hoverTooltip(
      (view, pos) => {
        if (currentMarkup() !== 'all' || document.body.classList.contains('focus')) return null
        const v = view.state.field(trackedField, false)
        if (!v || v.base === null) return null
        const c = changeAt(v.list, pos)
        if (!c) return null
        return { pos: c.from, end: Math.max(c.from, c.to), above: true, create: () => ({ dom: card(view, c, v) }) }
      },
      { hoverTime: 350, hideOnChange: true }
    )
  ]
}
