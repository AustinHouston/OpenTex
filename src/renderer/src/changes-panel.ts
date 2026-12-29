// The Changes panel: every suggested change as a card, in reading order, grouped by review
// (a returned Word file, an AI review) with Accept all / Reject all, and the Word copies still
// waiting for a reply. A view only: changes-store.ts gives it the model and does the work.
//
// Rendering is keyed: each row (a card, a heading) is rebuilt only when its HTML changes, and rows
// are moved rather than recreated, so the scroll position, the keyboard focus and a half-written
// reply or reason survive the store re-rendering the panel after every edit.

import type { AuthorInfo, Review, Sent, Suggestion } from '../../shared/changes'
import { diffSeq } from '../../shared/history'
import { esc } from './apphost'
import { contextMenu, MenuItem } from './ui'
import './changes-panel.css'

/** How far each author's colour turns from the accent's hue, in degrees (the same table as .sg-a0 … .sg-a7 in suggest.css). */
const TURNS = [70, 240, 120, 300, 180, 40, 270, 150]
const authorTurn = (n: number): number => TURNS[((n % TURNS.length) + TURNS.length) % TURNS.length]

export interface PanelSuggestion extends Suggestion {
  color: number
  agent: boolean
  /** Found in the current text (false for unplaced ones, and for ones whose text has gone). */
  placed: boolean
  /** 1-based line in its file, when placed. */
  line?: number
  /** The section it's in (from the outline), for grouping. */
  section?: string
}

export type PanelMarkup = 'all' | 'simple' | 'none' | 'final'

export interface PanelModel {
  suggestions: PanelSuggestion[] // already in reading order (main file first, then by position)
  reviews: Review[]
  sent: Sent[]
  authors: Record<string, AuthorInfo>
  me: string // your name (Settings → Author name), for replies
  selected: string | null
  /** The editor's markup mode, so the panel's Markup button shows it (optional: the panel remembers what was picked in it). */
  markup?: PanelMarkup
}

export interface PanelFilter {
  author?: string
  review?: string
  status?: 'pending' | 'decided' | 'all'
}

export interface PanelHandlers {
  accept: (id: string) => void
  reject: (id: string, reason?: string) => void
  /** Back to pending (a decided card's Undo decision). */
  reopen: (id: string) => void
  reply: (id: string, text: string) => void
  go: (id: string) => void
  /** Accept or reject every pending suggestion the filter shows. */
  acceptAll: (f: PanelFilter) => void
  rejectAll: (f: PanelFilter) => void
  /** A conflict: take their version of the passage, or keep yours (rejects it). */
  useTheirs: (id: string) => void
  keepYours: (id: string) => void
  /** An unplaced change: copy their text; go to roughly where it was. */
  copy: (id: string) => void
  goNear: (id: string) => void
  removeReview: (reviewId: string) => void
  forgetSent: (sentId: string) => void
  sendToCoworker: () => void
  openReturned: () => void
  /** Markup mode menu (the panel's toolbar shows it too). */
  setMarkup: (mode: 'all' | 'simple' | 'none' | 'final') => void
}

export interface ChangesPanel {
  el: HTMLElement
  render: (m: PanelModel) => void
  /** Scroll to and highlight a card. */
  focus: (id: string) => void
  /** How many pending suggestions the panel is showing (for its title). */
  pending: () => number
}

// ---------- Pure helpers (tested in changes-panel.test.ts) ----------

const plural = (n: number, w: string): string => `${n.toLocaleString()} ${w}${n === 1 ? '' : 's'}`
const firstName = (name: string): string => name.trim().split(/\s+/)[0] || name || 'them'

/** Not decided yet: still waiting for Accept or Reject (conflicts and changes that couldn't be placed included). */
export const undecided = (s: Pick<Suggestion, 'status'>): boolean => s.status !== 'accepted' && s.status !== 'rejected'

/** "3 Dec" (or "3 Dec 2025" in another year), in the system's own date style. Accepts YYYY-MM-DD and ISO times. */
export function shortDate(s: string, now = new Date()): string {
  if (!s) return ''
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s)
  const d = m ? new Date(+m[1], +m[2] - 1, +m[3]) : new Date(s)
  if (isNaN(d.getTime())) return s
  const year = d.getFullYear() === now.getFullYear() ? undefined : 'numeric'
  return d.toLocaleDateString([], { day: 'numeric', month: 'short', year })
}

/** A small, safe Markdown subset for AI reports: headings, lists, bold, italics, code and paragraphs. Everything is escaped first; links show their text only. */
export function renderMarkdown(src: string): string {
  const out: string[] = []
  const lists: { type: 'ul' | 'ol'; indent: number }[] = []
  let para: string[] = []
  let code: string[] | null = null
  let blank = false
  const flush = (): void => {
    if (para.length) out.push(`<p>${inline(para.join(' '))}</p>`)
    para = []
  }
  const closeLists = (above = -1): void => {
    while (lists.length && lists[lists.length - 1].indent > above) out.push(`</li></${lists.pop()!.type}>`)
  }
  for (const raw of src.replace(/\r\n?/g, '\n').split('\n')) {
    if (code) {
      if (/^\s*```/.test(raw)) {
        out.push(`<pre>${esc(code.join('\n'))}</pre>`)
        code = null
      } else code.push(raw)
      continue
    }
    if (/^\s*```/.test(raw)) {
      flush()
      closeLists()
      code = []
      continue
    }
    const line = raw.replace(/\t/g, '    ')
    if (!line.trim()) {
      flush()
      blank = true
      continue
    }
    const h = /^\s{0,3}(#{1,6})\s+(.*?)\s*#*\s*$/.exec(line)
    const item = /^(\s*)([-*+]|\d{1,3}[.)])\s+(.*)$/.exec(line)
    if (h) {
      flush()
      closeLists()
      const level = Math.min(6, 3 + h[1].length)
      out.push(`<h${level}>${inline(h[2])}</h${level}>`)
    } else if (/^\s{0,3}([-*_])(\s*\1){2,}\s*$/.test(line)) {
      flush()
      closeLists()
      out.push('<hr>')
    } else if (item) {
      flush()
      const indent = item[1].length
      const type = /\d/.test(item[2]) ? 'ol' : 'ul'
      closeLists(indent)
      const top = lists[lists.length - 1]
      if (top && top.indent === indent && top.type === type) out.push('</li><li>')
      else {
        if (top && top.indent === indent) out.push(`</li></${lists.pop()!.type}>`)
        out.push(`<${type}><li>`)
        lists.push({ type, indent })
      }
      out.push(inline(item[3]))
    } else if (lists.length && (!blank || /^\s{2,}/.test(line))) {
      out.push(' ' + inline(line.trim())) // more of the list item above
    } else {
      closeLists()
      para.push(line.trim().replace(/^>\s?/, ''))
    }
    blank = false
  }
  if (code) out.push(`<pre>${esc(code.join('\n'))}</pre>`)
  flush()
  closeLists()
  return out.join('')
}

function inline(s: string): string {
  return s
    .split(/(`[^`]+`)/)
    .map((part, i) =>
      i % 2
        ? `<code>${esc(part.slice(1, -1))}</code>`
        : esc(part)
            .replace(/\[([^\]]+)\]\([^)\s]*\)/g, '$1')
            .replace(/\*\*(?=\S)(.+?)\*\*/g, '<b>$1</b>')
            .replace(/(^|[^\w])__(?=\S)(.+?)__(?!\w)/g, '$1<b>$2</b>')
            .replace(/(^|[^\w*])\*(?=[^\s*])([^*]+?)\*(?![\w*])/g, '$1<i>$2</i>')
            .replace(/(^|[^\w])_(?=\S)([^_]+?)_(?!\w)/g, '$1<i>$2</i>')
    )
    .join('')
}

export interface Seg {
  k: 'eq' | 'del' | 'ins'
  t: string
}

const TOKEN = /\s+|[\p{L}\p{N}_]+|[^\s\p{L}\p{N}_]/gu

/**
 * Word-level diff of a passage and its replacement, tidied the way the Review PDF marks changes:
 * inside each changed stretch, one struck phrase followed by one new phrase (spaces between two
 * changed words belong to the change).
 */
export function wordDiff(a: string, b: string): Seg[] {
  if (a.length + b.length > 6000) return [...(a ? [{ k: 'del' as const, t: a }] : []), ...(b ? [{ k: 'ins' as const, t: b }] : [])]
  const ta = a.match(TOKEN) ?? []
  const tb = b.match(TOKEN) ?? []
  const ids = new Map<string, number>()
  const id = (s: string): number => {
    let v = ids.get(s)
    if (v === undefined) ids.set(s, (v = ids.size))
    return v
  }
  const raw: Seg[] = []
  for (const r of diffSeq(Int32Array.from(ta, id), Int32Array.from(tb, id), 300)) {
    if (!r.n) continue
    if (r.kind === 'ins') raw.push({ k: 'ins', t: tb.slice(r.b, r.b + r.n).join('') })
    else raw.push({ k: r.kind, t: ta.slice(r.a, r.a + r.n).join('') })
  }
  // Spaces (and lone punctuation-free gaps) between two changes join them into one change.
  const folded: Seg[] = []
  raw.forEach((x, i) => {
    if (x.k === 'eq' && i > 0 && i < raw.length - 1 && raw[i - 1].k !== 'eq' && raw[i + 1].k !== 'eq' && !x.t.trim()) folded.push({ k: 'del', t: x.t }, { k: 'ins', t: x.t })
    else folded.push(x)
  })
  const out: Seg[] = []
  let del = ''
  let ins = ''
  const flush = (): void => {
    if (del) out.push({ k: 'del', t: del })
    if (ins) out.push({ k: 'ins', t: ins })
    del = ins = ''
  }
  for (const x of folded) {
    if (x.k === 'eq') {
      flush()
      const last = out[out.length - 1]
      if (last?.k === 'eq') last.t += x.t
      else out.push({ ...x })
    } else if (x.k === 'del') del += x.t
    else ins += x.t
  }
  flush()
  return out
}

const CTX = 40

/** The last ~n characters of s, starting at a word. */
function tail(s: string, n: number): string {
  if (s.length <= n) return s
  const t = s.slice(-n)
  const j = t.search(/\s/)
  return '…' + (j >= 0 && j < t.length - 1 ? t.slice(j + 1) : t)
}
/** The first ~n characters of s, ending at a word. */
function head(s: string, n: number): string {
  if (s.length <= n) return s
  const t = s.slice(0, n)
  const j = t.search(/\s\S*$/)
  return (j > 0 ? t.slice(0, j) : t) + '…'
}

/** Changed text: spaces and line breaks drawn when they are all that changed, so the change can be seen. */
function changed(t: string): string {
  if (t.trim()) return esc(t)
  return `<span class="chp-ws">${esc(t.replace(/\n/g, '¶').replace(/[ \t]/g, '·'))}</span>`
}

/** Struck and underlined HTML for diff segments, with long unchanged stretches shortened. */
export function segHtml(segs: Seg[]): string {
  return segs
    .map((x, i) => {
      if (x.k !== 'eq') return `<${x.k}>${changed(x.t)}</${x.k}>`
      const first = i === 0
      const last = i === segs.length - 1
      let t = x.t
      if (first && !last) t = tail(t, CTX)
      else if (last && !first) t = head(t, CTX)
      else if (!first && !last && t.length > CTX * 2 + 10) t = `${head(t, CTX)} ${tail(t, CTX).replace(/^…/, '')}`
      return `<span class="chp-eq">${esc(t)}</span>`
    })
    .join('')
}

/** How a suggestion reads: the old passage struck, the new one underlined, with a little context when there's none. */
export function changeHtml(s: Pick<Suggestion, 'quote' | 'insert' | 'prefix' | 'suffix'>): string {
  const ctx = (mid: string, n = 28): string => `<span class="chp-eq">${esc(tail(s.prefix.replace(/\s+/g, ' '), n))}</span>${mid}<span class="chp-eq">${esc(head(s.suffix.replace(/\s+/g, ' '), n))}</span>`
  if (s.quote && s.insert) {
    const segs = wordDiff(s.quote, s.insert)
    const html = segHtml(segs)
    return segs.some((x) => x.k === 'eq') || s.quote.length > 80 ? html : ctx(html, 22)
  }
  if (s.insert) return ctx(`<ins>${changed(s.insert)}</ins>`)
  if (s.quote) return ctx(`<del>${changed(s.quote)}</del>`)
  return ''
}

// ---------- Icons (1.5px line drawings) ----------

const ICON = {
  // Send to Coworker and Open Returned File: the same drawings as their tiles on the Review ribbon (ribbon.ts ICON.send, ICON.returned).
  send: '<svg viewBox="0 0 20 20" aria-hidden="true"><path d="M2.5 9.5l14.5-6-5 14-2.5-6z"/><path d="M9.5 11.5L17 3.5"/></svg>',
  returned: '<svg viewBox="0 0 20 20" aria-hidden="true"><path d="M11.5 2.5H5a.5.5 0 0 0-.5.5v14a.5.5 0 0 0 .5.5h10a.5.5 0 0 0 .5-.5V6.5z"/><path d="M12.5 13.5h-5V9M7.5 13.5l4.5-4.5"/></svg>',
  caret: '<svg class="chp-caret" viewBox="0 0 8 8" aria-hidden="true"><path d="M1.75 3l2.25 2.25L6.25 3"/></svg>',
  right: '<svg class="chp-caret" viewBox="0 0 8 8" aria-hidden="true"><path d="M3 1.75 5.25 4 3 6.25"/></svg>',
  more: '<svg viewBox="0 0 20 20" aria-hidden="true"><path d="M5 10h.01M10 10h.01M15 10h.01" stroke-width="2.4"/></svg>',
  conflict: '<svg viewBox="0 0 20 20" aria-hidden="true"><path d="M10 3.5 17.5 16.5h-15L10 3.5zM10 8.5v3.5M10 14.2v.01"/></svg>',
  lost: '<svg viewBox="0 0 20 20" aria-hidden="true"><circle cx="9" cy="9" r="5"/><path d="M12.7 12.7 16.5 16.5M7.2 7.2l3.6 3.6M10.8 7.2l-3.6 3.6"/></svg>'
}

const MARKUP: [PanelMarkup, string, string][] = [
  ['all', 'All Markup', 'Show every change in the text, struck through and underlined in each person’s colour'],
  ['simple', 'Simple Markup', 'Show only a bar in the margin beside changed lines'],
  ['none', 'No Markup', 'Show your text as it is, without the suggested changes'],
  ['final', 'With Suggestions', 'Preview your text with every pending change applied (nothing changes until you accept)']
]

const SOURCE: Record<Review['source'], string> = { word: 'Word file', mcp: 'AI review', copy: 'OpenTex reply' }

// ---------- The panel ----------

interface Row {
  key: string
  html: string
}

export function createChangesPanel(h: PanelHandlers): ChangesPanel {
  const el = document.createElement('div')
  el.className = 'changes-panel'
  el.innerHTML = `
    <div class="chp-bar">
      <div class="chp-row">
        <span class="chp-count" aria-live="polite"></span>
        <button class="icon small" data-act="send" title="Send to Coworker… — a Word or OpenTex copy they edit and send back" aria-label="Send to Coworker">${ICON.send}</button>
        <button class="icon small" data-act="open-returned" title="Open Returned File… — a Word or OpenTex file a coworker sent back" aria-label="Open Returned File">${ICON.returned}</button>
        <button class="chp-markup" data-act="markup" aria-haspopup="menu" aria-expanded="false" title="How suggested changes show in the editor"><span>All Markup</span>${ICON.caret}</button>
      </div>
      <div class="chp-row chp-filters">
        <select data-f="author" aria-label="Show changes from"></select>
        <select data-f="review" aria-label="Show changes in"></select>
        <select data-f="status" aria-label="Show which changes"></select>
      </div>
      <div class="chp-row chp-bulk">
        <button data-act="accept-shown" title="Accept every pending change listed below">Accept all shown</button>
        <button data-act="reject-shown" title="Reject every pending change listed below">Reject all shown</button>
      </div>
    </div>
    <div class="chp-list" tabindex="0" aria-label="Suggested changes"></div>`
  const $ = <T extends HTMLElement>(sel: string): T => el.querySelector<T>(sel)!
  const list = $<HTMLElement>('.chp-list')
  const count = $<HTMLElement>('.chp-count')
  const markupBtn = $<HTMLButtonElement>('.chp-markup')
  const sel = {
    author: $<HTMLSelectElement>('[data-f="author"]'),
    review: $<HTMLSelectElement>('[data-f="review"]'),
    status: $<HTMLSelectElement>('[data-f="status"]')
  }

  let model: PanelModel | null = null
  let markup: PanelMarkup = 'all'
  const filter: { author?: string; review?: string; status: 'pending' | 'decided' | 'all' } = { status: 'pending' }
  // What the user has open, kept across renders.
  const replying = new Set<string>()
  const rejecting = new Set<string>()
  const drafts = new Map<string, string>() // reply text by suggestion id
  const reasons = new Map<string, string>()
  const expanded = new Set<string>() // long changes shown in full
  const reports = new Set<string>() // reviews whose report is open
  let cache = new Map<string, { html: string; el: HTMLElement }>()
  let focusAfter: string | null = null // the card to focus once the one acted on goes away
  const diffs = new Map<string, string>() // changeHtml by its inputs: the store re-renders often

  function diffHtml(s: PanelSuggestion): string {
    const key = `${s.quote}\u0000${s.insert}\u0000${s.prefix.slice(-40)}\u0000${s.suffix.slice(0, 40)}`
    let html = diffs.get(key)
    if (html === undefined) {
      if (diffs.size > 3000) diffs.clear()
      diffs.set(key, (html = changeHtml(s)))
    }
    return html
  }

  const byId = (id: string): PanelSuggestion | undefined => model?.suggestions.find((s) => s.id === id)
  const reviewOf = (id: string): Review | undefined => model?.reviews.find((r) => r.id === id)
  const shown = (s: PanelSuggestion): boolean =>
    (!filter.author || s.author === filter.author) &&
    (!filter.review || s.review === filter.review) &&
    (filter.status === 'all' || (filter.status === 'pending') === undecided(s))
  const lost = (s: PanelSuggestion): boolean => s.status === 'unplaced' || s.status === 'outdated' || (!s.placed && s.status !== 'accepted' && s.status !== 'rejected')
  const acceptable = (s: PanelSuggestion): boolean => s.status === 'pending' && s.placed
  const scope = (): PanelFilter => ({ author: filter.author, review: filter.review, status: 'pending' })

  // ---- Toolbar ----

  function setOptions(s: HTMLSelectElement, opts: [string, string][], value: string): void {
    const sig = JSON.stringify(opts)
    if (s.dataset.sig !== sig) {
      s.dataset.sig = sig
      s.replaceChildren(...opts.map(([v, label]) => Object.assign(document.createElement('option'), { value: v, textContent: label })))
    }
    s.value = value
  }

  function renderBar(m: PanelModel): void {
    const open = m.suggestions.filter(undecided)
    const conflicts = open.filter((s) => s.status === 'conflict').length
    count.textContent = open.length ? `${open.length.toLocaleString()} pending${conflicts ? ` · ${plural(conflicts, 'conflict')}` : ''}` : m.suggestions.length ? 'All decided' : ''
    markupBtn.querySelector('span')!.textContent = MARKUP.find(([k]) => k === markup)![1]
    const any = m.suggestions.length > 0
    el.classList.toggle('chp-none', !any)
    const authors = [...new Set([...Object.keys(m.authors), ...m.suggestions.map((s) => s.author)])].filter((a) => m.suggestions.some((s) => s.author === a)).sort((a, b) => a.localeCompare(b))
    setOptions(sel.author, [['', 'Everyone'], ...authors.map((a): [string, string] => [a, a])], filter.author ?? '')
    sel.author.hidden = authors.length < 2 && !filter.author
    const reviews = sortedReviews(m).filter((r) => m.suggestions.some((s) => s.review === r.id))
    setOptions(sel.review, [['', 'All reviews'], ...reviews.map((r): [string, string] => [r.id, `${r.author} · ${r.title ?? r.file ?? SOURCE[r.source]} · ${shortDate(r.date)}`])], filter.review ?? '')
    sel.review.hidden = reviews.length < 2 && !filter.review
    const decided = m.suggestions.length - open.length
    setOptions(sel.status, [['pending', 'Pending'], ['decided', decided ? `Decided (${decided.toLocaleString()})` : 'Decided'], ['all', 'All']], filter.status)
    const canAccept = m.suggestions.filter((s) => shown(s) && acceptable(s)).length
    const canReject = m.suggestions.filter((s) => shown(s) && undecided(s)).length
    const narrowed = !!(filter.author || filter.review)
    for (const [act, verb, n] of [['accept-shown', 'Accept', canAccept], ['reject-shown', 'Reject', canReject]] as const) {
      const b = $<HTMLButtonElement>(`[data-act="${act}"]`)
      b.disabled = n === 0
      b.textContent = narrowed ? `${verb} all shown` : `${verb} all`
      b.title = n ? `${verb} ${n === 1 ? 'the pending change' : `all ${n} pending changes`} listed below` : 'No pending changes to decide here'
    }
  }

  const sortedReviews = (m: PanelModel): Review[] => [...m.reviews].sort((a, b) => b.date.localeCompare(a.date))

  // ---- Rows ----

  function meta(author: string, agent: boolean, date: string, extra = ''): string {
    return `<div class="chp-meta"><b>${esc(author || 'Someone')}</b>${agent ? '<span class="chp-ai" title="Suggested by an AI reviewer">AI</span>' : ''}<span>${esc(shortDate(date))}</span>${extra}</div>`
  }

  function waitingRows(m: PanelModel): Row[] {
    const waiting = m.sent.filter((s) => !s.returned?.length)
    if (!waiting.length) return []
    return [
      { key: 'h:waiting', html: '<div class="chp-head">Waiting for a reply</div>' },
      ...waiting.map((s) => ({
        key: `sent:${s.id}`,
        html: `<div class="chp-sent" data-sent="${esc(s.id)}" title="${esc(s.file)}"><span>Sent to <b>${esc(s.to || 'a coworker')}</b> via ${s.via === 'opentex' ? 'OpenTex' : 'Word'} · ${esc(shortDate(s.date))} · no reply yet</span><button class="link" data-act="forget-sent" title="Stop waiting for this copy. A reply can still be opened later.">Forget</button></div>`
      }))
    ]
  }

  function reviewRow(m: PanelModel, r: Review): Row {
    const mine = m.suggestions.filter((s) => s.review === r.id)
    const open = mine.filter(undecided).length
    const acc = mine.filter((s) => s.status === 'accepted').length
    const rej = mine.filter((s) => s.status === 'rejected').length
    const canAccept = mine.some(acceptable)
    const counts = [open && `${open.toLocaleString()} pending`, acc && `${acc.toLocaleString()} accepted`, rej && `${rej.toLocaleString()} rejected`].filter(Boolean).join(' · ') || 'No changes'
    const color = m.authors[r.author]?.color ?? mine[0]?.color ?? 0
    const who = firstName(r.author)
    // A Word review's title is its file's name, so don't repeat the name after it.
    const source = r.source === 'word' ? (r.file && r.title !== r.file.replace(/\.docx$/i, '') ? r.file : 'Word file') : SOURCE[r.source]
    const report = r.summary
      ? `<details class="chp-report"${reports.has(r.id) ? ' open' : ''}><summary>${ICON.right}${r.kind === 'agent' ? 'Report' : 'Summary'}</summary><div class="chp-md">${renderMarkdown(r.summary)}</div></details>`
      : ''
    const on = filter.review === r.id
    return {
      key: `review:${r.id}`,
      html: `<div class="chp-review${on ? ' on' : ''}" data-review="${esc(r.id)}" style="--chp-turn:${authorTurn(color)}" title="${on ? 'Showing only this review. Click to show all.' : 'Click to show only this review'}">
        ${meta(r.author, r.kind === 'agent', r.date, `<button class="icon small chp-more" data-act="review-menu" aria-label="More for this review" aria-haspopup="menu" aria-expanded="false">${ICON.more}</button>`)}
        <div class="chp-src">${r.title ? `<b>${esc(r.title)}</b> · ` : ''}${esc(source)}</div>
        <div class="chp-counts">${counts}</div>
        ${report}
        ${open ? `<div class="chp-actions">${canAccept ? `<button data-act="accept-review" title="Accept every pending change in this review">Accept all from ${esc(who)}</button>` : ''}<button data-act="reject-review" title="Reject every undecided change in this review">Reject all from ${esc(who)}</button></div>` : ''}
      </div>`
    }
  }

  function block(label: string, text: string, cls = ''): string {
    return `<div class="chp-block ${cls}"><div class="chp-label">${esc(label)}</div><div class="chp-text">${text ? esc(text) : '<span class="chp-ws">(nothing)</span>'}</div></div>`
  }

  function cardRow(m: PanelModel, s: PanelSuggestion): Row {
    const decided = !undecided(s)
    const missing = lost(s)
    const conflict = s.status === 'conflict' && !missing
    const cls = ['chp-card', `sg-a${s.color}`]
    if (decided) cls.push('decided', s.status)
    if (conflict) cls.push('conflict')
    if (missing) cls.push('lost')
    if (m.selected === s.id) cls.push('selected')
    const where = `<span class="chp-where" title="${esc(s.file)}${s.line ? `, line ${s.line}` : ''}">${esc(s.file.split('/').pop() ?? s.file)}${s.line ? `:${s.line}` : ''}</span>`
    let body: string
    if (conflict) {
      body = `<div class="chp-banner warn">${ICON.conflict}<span>You changed this passage after you sent it.</span></div>${block('Their version', s.theirs ?? s.insert)}${block('Yours now', s.quote)}`
    } else if (missing) {
      const why =
        s.status === 'unplaced'
          ? 'Couldn’t place this change in your text.'
          : s.status === 'outdated'
            ? 'The passage this change was for has changed since.'
            : 'The passage this change was for can’t be found any more.'
      body = `<div class="chp-banner lost">${ICON.lost}<span>${why}</span></div>${block('Their text', s.theirs ?? s.insert)}${s.was ? block('In the passage', s.was, 'was') : s.quote ? block('In the passage', s.quote, 'was') : ''}`
    } else {
      const html = diffHtml(s)
      const long = s.quote.length + s.insert.length > 360
      body = `<div class="chp-diff${long && !expanded.has(s.id) ? ' clamp' : ''}">${html}</div>${long ? `<button class="link chp-expand" data-act="expand">${expanded.has(s.id) ? 'Show less' : 'Show all'}</button>` : ''}`
    }
    const note = s.note ? `<div class="chp-note">${esc(s.note)}</div>` : ''
    const chips = [s.category && `<span class="chp-chip">${esc(s.category)}</span>`, s.severity === 'major' && '<span class="chp-chip major">Major</span>']
      .filter(Boolean)
      .join('')
    const decision = decided
      ? `<div class="chp-decided">${s.status === 'accepted' ? 'Accepted' : 'Rejected'}${s.decided?.by ? ` by ${esc(s.decided.by)}` : ''}${s.decided?.date ? ` · ${esc(shortDate(s.decided.date))}` : ''}${s.decided?.reason ? ` · “${esc(s.decided.reason)}”` : ''}</div>`
      : ''
    const replies = (s.replies ?? []).map((r) => `<div class="chp-reply">${meta(r.author, false, r.date)}<div class="chp-reply-text">${esc(r.text)}</div></div>`).join('')
    const replyForm = replying.has(s.id)
      ? `<div class="chp-form"><textarea class="chp-input chp-draft" rows="2" placeholder="Reply${m.me ? ` as ${esc(m.me)}` : ''}" aria-label="Reply"></textarea><div class="chp-form-actions"><button class="secondary" data-act="reply-cancel">Cancel</button><button class="primary" data-act="reply-send">Reply</button></div></div>`
      : ''
    const reasonForm =
      rejecting.has(s.id) && !decided
        ? `<div class="chp-form"><input type="text" class="chp-input chp-reason" placeholder="Reason (optional)" aria-label="Reason for rejecting (optional)" /><div class="chp-form-actions"><button class="secondary" data-act="reason-cancel">Cancel</button><button class="primary" data-act="reject-reason">Reject</button></div></div>`
        : ''
    const b = (act: string, label: string, title = ''): string => `<button data-act="${act}"${title ? ` title="${esc(title)}"` : ''}>${label}</button>`
    const rejectSplit = `<span class="chp-split">${b('reject', 'Reject', 'Reject this change (R)')}<button class="chp-why" data-act="reason" title="Reject with a reason… (Shift+R)" aria-label="Reject with a reason">${ICON.right}</button></span>`
    const acts: string[] = []
    if (decided) acts.push(b('reopen', 'Reopen', 'Undo this decision: the change goes back to pending'))
    else if (conflict) acts.push(b('use-theirs', 'Use theirs', 'Replace your current passage with their version'), b('keep-yours', 'Keep yours', 'Keep your passage as it is (rejects their change)'))
    else if (missing) acts.push(b('copy', 'Copy', 'Copy their text, to paste it yourself'), b('go-near', 'Go near it', 'Go to roughly where this change was'), rejectSplit)
    else acts.push(b('accept', 'Accept', 'Accept this change (A)'), rejectSplit)
    acts.push(b('reply', 'Reply'))
    if (s.placed && !missing) acts.push(b('go', 'Go there', 'Show it in the editor (Enter)'))
    const kind = !s.quote ? 'Insertion' : !s.insert ? 'Deletion' : 'Change'
    return {
      key: `s:${s.id}`,
      html: `<div class="${cls.join(' ')}" data-id="${esc(s.id)}" style="--chp-turn:${authorTurn(s.color)}" tabindex="-1" role="article" aria-label="${esc(`${kind} by ${s.author || 'someone'}${s.line ? `, line ${s.line}` : ''}`)}">
        ${meta(s.author, s.agent, s.date, where)}${body}${note}${chips ? `<div class="chp-chips">${chips}</div>` : ''}${decision}${replies}${replyForm}${reasonForm}<div class="chp-actions">${acts.join('')}</div>
      </div>`
    }
  }

  function emptyRow(m: PanelModel): Row {
    // With no changes the toolbar is hidden (changes-panel.css .chp-none), so Send and Open Returned File appear once, here, with their names.
    const actions = `<div class="chp-empty-actions"><button class="secondary" data-act="send">${ICON.send}Send to Coworker…</button><button class="secondary" data-act="open-returned">${ICON.returned}Open Returned File…</button></div>`
    if (!m.suggestions.length && m.reviews.length) return { key: 'empty:none', html: `<div class="chp-empty"><p>No suggested changes in the text.</p>${actions}</div>` }
    if (!m.suggestions.length) {
      return {
        key: 'empty',
        html: `<div class="chp-empty"><p>No suggested changes yet. Send your paper to a coworker (as a Word file, or an OpenTex file if they have OpenTex) and open it here when they send it back, or ask an AI reviewer to read it (see Settings → AI reviewers).</p><p>Nothing in your .tex files changes until you accept.</p>${actions}</div>`
      }
    }
    const inScope = m.suggestions.filter((s) => (!filter.author || s.author === filter.author) && (!filter.review || s.review === filter.review))
    if (filter.status === 'pending' && inScope.length && !inScope.some(undecided)) {
      return { key: 'empty:done', html: `<div class="chp-empty"><p>No changes left to decide. ${inScope.length === 1 ? 'It has' : `All ${inScope.length.toLocaleString()} have`} been accepted or rejected.</p><button class="link" data-act="show-decided">Show decided changes</button></div>` }
    }
    return { key: 'empty:filter', html: '<div class="chp-empty"><p>No changes match these filters.</p><button class="link" data-act="show-all">Show all changes</button></div>' }
  }

  function rows(m: PanelModel): Row[] {
    const out = waitingRows(m)
    const reviews = sortedReviews(m).filter((r) => (!filter.review || r.id === filter.review) && (!filter.author || r.author === filter.author) && (m.suggestions.some((s) => s.review === r.id) || r.summary))
    const cards = m.suggestions.filter(shown)
    if (reviews.length) out.push({ key: 'h:reviews', html: `<div class="chp-head">${reviews.length === 1 ? 'Review' : 'Reviews'}</div>` }, ...reviews.map((r) => reviewRow(m, r)))
    if (!cards.length) return [...out, emptyRow(m)]
    if (reviews.length) out.push({ key: 'h:changes', html: '<div class="chp-head">Changes</div>' })
    const files = new Set(cards.map((s) => s.file)).size
    let last: string | null = null
    const seen = new Map<string, number>()
    for (const s of cards) {
      // Under its section; a change outside any section gets its file's name, unless it comes first in a one-file paper.
      const name: string = s.section || (files > 1 || last !== null ? s.file : '')
      const group: string = `${s.file}\u0000${name}`
      if (group !== last && name) {
        const n = (seen.get(group) ?? 0) + 1
        seen.set(group, n)
        out.push({ key: `sec:${group}:${n}`, html: `<div class="chp-sec" title="${esc(s.file)}">${esc(name)}</div>` })
      }
      last = group
      out.push(cardRow(m, s))
    }
    return out
  }

  /** Put the rows in the list, reusing every row whose HTML hasn't changed. */
  function reconcile(next: Row[]): void {
    const fresh = new Map<string, { html: string; el: HTMLElement }>()
    const nodes = next.map(({ key, html }) => {
      const old = cache.get(key)
      let node = old && old.html === html ? old.el : null
      if (!node) {
        const t = document.createElement('template')
        t.innerHTML = html.trim()
        node = t.content.firstElementChild as HTMLElement
        hydrate(node)
      }
      fresh.set(key, { html, el: node })
      return node
    })
    const keep = new Set(nodes)
    for (const child of [...list.children]) if (!keep.has(child as HTMLElement)) child.remove()
    let ref = list.firstElementChild
    for (const node of nodes) {
      if (node === ref) ref = ref.nextElementSibling
      else list.insertBefore(node, ref)
    }
    cache = fresh
  }

  /** Fill a new card's open fields with what was typed before it was rebuilt. */
  function hydrate(node: HTMLElement): void {
    const id = node.dataset.id
    if (!id) return
    const draft = node.querySelector<HTMLTextAreaElement>('.chp-draft')
    if (draft) draft.value = drafts.get(id) ?? ''
    const reason = node.querySelector<HTMLInputElement>('.chp-reason')
    if (reason) reason.value = reasons.get(id) ?? ''
  }

  function render(m: PanelModel): void {
    model = m
    if (m.markup) markup = m.markup
    // Filters that point at something that has gone (a removed review) are dropped.
    if (filter.author && !m.suggestions.some((s) => s.author === filter.author)) filter.author = undefined
    if (filter.review && !m.reviews.some((r) => r.id === filter.review)) filter.review = undefined
    for (const set of [replying, rejecting, expanded]) for (const id of set) if (!byId(id)) set.delete(id)
    // Remember the focus (a card, or a field in one) and the scroll, in case rows are rebuilt.
    const active = document.activeElement as HTMLElement | null
    const inside = !!active && list.contains(active)
    const card = inside ? active!.closest<HTMLElement>('[data-id]') : null
    const field = inside && active!.matches('textarea, input') ? (active as HTMLInputElement) : null
    const focus = card ? { id: card.dataset.id!, field: field ? (field.classList.contains('chp-draft') ? '.chp-draft' : '.chp-reason') : null, start: field?.selectionStart ?? 0, end: field?.selectionEnd ?? 0 } : null
    const scroll = list.scrollTop
    renderBar(m)
    reconcile(rows(m))
    if (list.scrollTop !== scroll) list.scrollTop = scroll
    if (focus && !list.contains(document.activeElement)) {
      const again = cardEl(focus.id)
      const f = again && focus.field ? again.querySelector<HTMLInputElement>(focus.field) : null
      if (f) {
        f.focus()
        f.setSelectionRange(focus.start, focus.end)
      } else if (again) again.focus()
      else if (focusAfter) cardEl(focusAfter)?.focus()
      else list.focus()
    }
    focusAfter = null
  }

  const cardEl = (id: string): HTMLElement | null => list.querySelector<HTMLElement>(`.chp-card[data-id="${CSS.escape(id)}"]`)
  const cards = (): HTMLElement[] => [...list.querySelectorAll<HTMLElement>('.chp-card')]
  const rerender = (): void => {
    if (model) render(model)
  }

  /** The card after (or else before) this one, to move the keyboard to once it is decided. */
  function neighbour(id: string): string | null {
    const all = cards()
    const i = all.findIndex((c) => c.dataset.id === id)
    return (all[i + 1] ?? all[i - 1])?.dataset.id ?? null
  }

  // ---- Actions ----

  function act(name: string, target: HTMLElement): void {
    const card = target.closest<HTMLElement>('[data-id]')
    const id = card?.dataset.id ?? ''
    const rid = target.closest<HTMLElement>('[data-review]')?.dataset.review ?? ''
    const decide = (fn: () => void): void => {
      if (card && list.contains(document.activeElement)) focusAfter = neighbour(id)
      replying.delete(id)
      rejecting.delete(id)
      drafts.delete(id)
      reasons.delete(id)
      fn()
    }
    switch (name) {
      case 'send':
        return h.sendToCoworker()
      case 'open-returned':
        return h.openReturned()
      case 'markup': {
        const r = target.getBoundingClientRect()
        const items: MenuItem[] = MARKUP.map(([k, label, tip]) => ({
          label,
          checked: k === markup,
          radio: true,
          tip,
          run: () => {
            markup = k
            markupBtn.querySelector('span')!.textContent = label
            h.setMarkup(k)
          }
        }))
        return contextMenu(r.left, r.bottom + 4, items, { opener: target })
      }
      case 'accept-shown':
        return h.acceptAll(scope())
      case 'reject-shown':
        return h.rejectAll(scope())
      case 'forget-sent': {
        const sid = target.closest<HTMLElement>('[data-sent]')?.dataset.sent
        if (sid) h.forgetSent(sid)
        return
      }
      case 'accept-review':
        return h.acceptAll({ review: rid, status: 'pending' })
      case 'reject-review':
        return h.rejectAll({ review: rid, status: 'pending' })
      case 'review-menu': {
        const r = target.getBoundingClientRect()
        const on = filter.review === rid
        const items: MenuItem[] = [
          [on ? 'Show All Reviews' : 'Show Only This Review', () => toggleReview(rid)],
          null,
          ['Remove Review…', () => h.removeReview(rid), 'Take this review and its undecided changes out of the panel. Your text is not changed.']
        ]
        return contextMenu(r.right - 180, r.bottom + 4, items, { opener: target })
      }
      case 'show-decided':
        filter.status = 'decided'
        return rerender()
      case 'show-all':
        filter.author = filter.review = undefined
        filter.status = 'all'
        return rerender()
      case 'accept':
        return decide(() => h.accept(id))
      case 'reject':
        return decide(() => h.reject(id))
      case 'reason':
        rejecting.add(id)
        replying.delete(id)
        rerender()
        cardEl(id)?.querySelector<HTMLInputElement>('.chp-reason')?.focus()
        return
      case 'reject-reason': {
        const reason = (card?.querySelector<HTMLInputElement>('.chp-reason')?.value ?? reasons.get(id) ?? '').trim()
        return decide(() => h.reject(id, reason || undefined))
      }
      case 'reason-cancel':
        rejecting.delete(id)
        reasons.delete(id)
        rerender()
        cardEl(id)?.focus()
        return
      case 'reopen':
        return h.reopen(id)
      case 'use-theirs':
        return decide(() => h.useTheirs(id))
      case 'keep-yours':
        return decide(() => h.keepYours(id))
      case 'copy':
        return h.copy(id)
      case 'go-near':
        return h.goNear(id)
      case 'go':
        return h.go(id)
      case 'reply':
        replying.add(id)
        rejecting.delete(id)
        rerender()
        cardEl(id)?.querySelector<HTMLTextAreaElement>('.chp-draft')?.focus()
        return
      case 'reply-send': {
        const text = (card?.querySelector<HTMLTextAreaElement>('.chp-draft')?.value ?? drafts.get(id) ?? '').trim()
        if (!text) return
        replying.delete(id)
        drafts.delete(id)
        h.reply(id, text)
        rerender() // the store re-renders with the reply too; this closes the form even if it doesn't
        cardEl(id)?.focus()
        return
      }
      case 'reply-cancel':
        replying.delete(id)
        drafts.delete(id)
        rerender()
        cardEl(id)?.focus()
        return
      case 'expand':
        expanded.has(id) ? expanded.delete(id) : expanded.add(id)
        return rerender()
    }
  }

  function toggleReview(rid: string): void {
    filter.review = filter.review === rid ? undefined : rid
    rerender()
  }

  el.addEventListener('click', (e) => {
    const t = e.target as HTMLElement
    const btn = t.closest<HTMLElement>('[data-act]')
    if (btn && el.contains(btn)) {
      if (!(btn as HTMLButtonElement).disabled) act(btn.dataset.act!, btn)
      return
    }
    if (t.closest('input, textarea, select, summary, a, .chp-md, .chp-form')) return
    if (window.getSelection()?.toString()) return // selecting text to copy it, not going there
    const card = t.closest<HTMLElement>('.chp-card')
    if (card) {
      const s = byId(card.dataset.id!)
      if (!s) return
      if (s.placed && !lost(s)) h.go(s.id)
      else h.goNear(s.id)
      return
    }
    const review = t.closest<HTMLElement>('.chp-review')
    if (review) toggleReview(review.dataset.review!)
  })

  // Drafts are kept as they're typed, so a re-render doesn't lose them.
  el.addEventListener('input', (e) => {
    const t = e.target as HTMLInputElement
    const id = t.closest<HTMLElement>('[data-id]')?.dataset.id
    if (!id) return
    if (t.classList.contains('chp-draft')) drafts.set(id, t.value)
    else if (t.classList.contains('chp-reason')) reasons.set(id, t.value)
  })

  // An AI report opened or closed ('toggle' doesn't bubble, so listen on the way down).
  el.addEventListener(
    'toggle',
    (e) => {
      const d = e.target as HTMLDetailsElement
      const rid = d.closest<HTMLElement>('[data-review]')?.dataset.review
      if (!rid || !d.matches('.chp-report')) return
      d.open ? reports.add(rid) : reports.delete(rid)
      // Keep the cached HTML in step with the row as it now is, so the next render reuses it.
      const c = cache.get(`review:${rid}`)
      const r = reviewOf(rid)
      if (c && r && model) c.html = reviewRow(model, r).html
    },
    true
  )

  for (const [name, s] of Object.entries(sel) as [keyof typeof sel, HTMLSelectElement][]) {
    s.addEventListener('change', () => {
      if (name === 'status') filter.status = s.value as typeof filter.status
      else filter[name] = s.value || undefined
      rerender()
    })
  }

  el.addEventListener('keydown', (e) => {
    const t = e.target as HTMLElement
    // In a reply or reason field: Cmd/Ctrl+Enter (or Enter, for the one-line reason) sends, Escape cancels.
    if (t.matches('textarea.chp-draft, input.chp-reason')) {
      const isReason = t.classList.contains('chp-reason')
      if (e.key === 'Escape') {
        e.preventDefault()
        act(isReason ? 'reason-cancel' : 'reply-cancel', t)
      } else if (e.key === 'Enter' && (isReason || e.metaKey || e.ctrlKey)) {
        e.preventDefault()
        act(isReason ? 'reject-reason' : 'reply-send', t)
      }
      return
    }
    if (!list.contains(t) || t.closest('button, select, input, textarea, summary, a')) return
    if (e.metaKey || e.ctrlKey || e.altKey) return
    const all = cards()
    const card = t.closest<HTMLElement>('.chp-card')
    const move = (c: HTMLElement | undefined): void => {
      if (!c) return
      e.preventDefault()
      c.focus()
      c.scrollIntoView({ block: 'nearest' })
    }
    const i = card ? all.indexOf(card) : -1
    if (e.key === 'ArrowDown') move(all[i + 1] ?? (i < 0 ? all[0] : undefined))
    else if (e.key === 'ArrowUp') move(i < 0 ? all[all.length - 1] : all[i - 1])
    else if (e.key === 'Home') move(all[0])
    else if (e.key === 'End') move(all[all.length - 1])
    if (!card || e.defaultPrevented) return
    const s = byId(card.dataset.id!)
    if (!s) return
    const key = e.key.toLowerCase()
    if (e.key === 'Enter') {
      e.preventDefault()
      act(s.placed && !lost(s) ? 'go' : 'go-near', card)
    } else if (key === 'a' && acceptable(s)) {
      e.preventDefault()
      act('accept', card)
    } else if (key === 'r' && undecided(s) && s.status !== 'conflict') {
      e.preventDefault()
      act(e.shiftKey ? 'reason' : 'reject', card)
    }
  })

  // Tabbing into the list lands on the selected card, or the first one.
  list.addEventListener('focus', () => {
    const c = (model?.selected && cardEl(model.selected)) || cards()[0]
    c?.focus()
  })

  return {
    el,
    render,
    focus(id: string): void {
      const s = byId(id)
      if (!s || !model) return
      if (!shown(s)) {
        // Show it, loosening only the filters that hide it.
        if (filter.author && s.author !== filter.author) filter.author = undefined
        if (filter.review && s.review !== filter.review) filter.review = undefined
        if (!shown(s)) filter.status = 'all'
        render(model)
      }
      const c = cardEl(id)
      if (!c) return
      c.scrollIntoView({ block: 'nearest', behavior: 'smooth' })
      c.classList.remove('flash')
      void c.offsetWidth
      c.classList.add('flash')
    },
    pending: () => model?.suggestions.filter(undecided).length ?? 0
  }
}
