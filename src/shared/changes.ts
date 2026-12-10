// Suggested changes, Word-style: someone else's revisions (a coworker's returned Word file, an AI
// reviewer through the MCP server) that you accept or reject one by one. Your .tex files don't
// change until you accept. Types and helpers shared by the page, the main process and the MCP
// server, so this file imports only other shared modules.
//
// Storage, all in the project folder so it travels with it:
//   changes.opentex.json     the suggestions, reviews, sent Word files and authors (written by the app only)
//   .opentex/inbox/*.json    new suggestions dropped in by the MCP server; the app merges and deletes them
//   .opentex/sent/<id>.json  what was sent to a coworker (SentRecord), with <id>.docx, the file itself
//                            (or, sent as an OpenTex review copy, <id>/<name>.opentex)
//
// Two ways to send: a Word file (for coworkers who use Word), or an OpenTex review copy, one
// .opentex file (a zip: review.json + files/…) for coworkers who have OpenTex. They open it as a
// project of its own, where their edits are tracked against the text as it arrived
// (.opentex/review-copy.json), and Send Back makes a reply .opentex file the same way.

import type { Anchor } from './anchor'

export const CHANGES_FILE = 'changes.opentex.json'
export const INBOX_DIR = '.opentex/inbox'
export const SENT_DIR = '.opentex/sent'
/** In a coworker's review copy: what arrived, to track their edits against and send back to. */
export const REVIEW_COPY_FILE = '.opentex/review-copy.json'
/** The extension of OpenTex review copies and replies (registered with the system, so a double-click opens OpenTex). */
export const PACKAGE_EXT = 'opentex'
export type SentVia = 'word' | 'opentex'

export type SuggestionStatus = 'pending' | 'accepted' | 'rejected' | 'conflict' | 'outdated' | 'unplaced'

export interface Reply {
  author: string
  date: string // YYYY-MM-DD or ISO
  text: string
}

/**
 * One suggested change to a .tex file: replace the anchored passage (quote; '' for a pure insertion)
 * with `insert` ('' for a deletion).
 */
export interface Suggestion extends Anchor {
  id: string
  review: string // Review.id
  file: string // project-relative .tex file
  insert: string
  author: string
  date: string
  note?: string // why (an AI reviewer's reason, a coworker's comment on the change)
  category?: string // e.g. grammar, clarity, concision, consistency, substance, citation
  severity?: 'minor' | 'major'
  status: SuggestionStatus
  /** For a conflict or an unplaced change: their version of the passage, to compare or copy. */
  theirs?: string
  /** For an unplaced change: the passage as they saw it (plain text from the Word file). */
  was?: string
  decided?: { by: string; date: string; reason?: string }
  replies?: Reply[]
}

/** One batch of suggestions: a returned Word file, or one AI review. */
export interface Review {
  id: string
  author: string // the coworker, or the AI client's name (e.g. "Claude")
  kind: 'person' | 'agent'
  source: 'word' | 'mcp' | 'copy'
  date: string // ISO
  title?: string
  summary?: string // markdown, e.g. a referee report
  file?: string // the returned file's name
  sent?: string // Sent.id it answers
}

/** A Word file sent to a coworker, waiting for (or answered by) a reply. */
export interface Sent {
  id: string
  to: string
  date: string // ISO
  file: string // the file's name, e.g. "Timing paper – for Jane.docx" (or .opentex)
  via?: SentVia // missing = 'word'
  returned?: string[] // Review ids
}

export interface AuthorInfo {
  color: number // index into the author colours (suggest.css: .sg-a0 … .sg-a7)
  kind: 'person' | 'agent'
}

export interface ChangesFile {
  version: 1
  suggestions: Suggestion[]
  reviews: Review[]
  sent: Sent[]
  authors: Record<string, AuthorInfo>
}

/** A comment that arrives with a review (a Word comment, an AI reviewer's comment). Becomes a comments.opentex.json thread. */
export interface IncomingComment extends Anchor {
  file: string
  author: string
  date: string
  text: string
  replies?: Reply[]
  /** Replies to one of your own comments rather than a new comment: the id of your thread, whose replies these add to (text is then the first new reply). */
  thread?: string
  /** They resolved it: a new comment arrives resolved, and a thread of yours is marked resolved. */
  resolved?: boolean
}

/** What the MCP server drops into .opentex/inbox/, and what a returned Word file turns into. */
export interface InboxItem {
  version: 1
  review: Review // merged by id: a later item with the same id adds to it (and may set its summary)
  suggestions?: Suggestion[]
  comments?: IncomingComment[]
}

/** Written next to each sent Word file, in .opentex/sent/<id>.json. */
export interface SentRecord {
  id: string
  to: string
  date: string // ISO
  file: string // the Word file's name
  mainFile: string
  /** The text of every .tex file of the paper when it was sent, so a reply can be compared on any computer. */
  files: Record<string, string>
  /** Line marker n (XQOTXL<n>QX, a hidden Word bookmark _ot<n>) → where it was put in files[file] (offset before any marker was inserted). */
  lines: Record<string, { file: string; at: number }>
  comments: boolean // whether your comments were included in the Word file
  via?: SentVia // missing = 'word'; an OpenTex review copy has no line markers (lines is {})
}

/** review.json, at the top of a .opentex file (a zip whose files/ folder holds the paper's files, project-relative). */
export interface PackageInfo {
  format: 'opentex-review'
  version: 1
  /** review: your paper, sent to a coworker. reply: their copy, sent back. */
  kind: 'review' | 'reply'
  id: string // the Sent id; a reply carries the id of the copy it answers
  from: string // who made this file
  to: string // who it is for
  date: string // ISO
  title: string // the paper's title (or folder name)
  mainFile: string
  app: string // the OpenTex version that made it
  /** In a reply: the ids of the comments that came with the review copy (so the owner can tell new ones from old). */
  baseComments?: string[]
  /** In a reply: a short note from the reviewer. */
  note?: string
}

/** .opentex/review-copy.json in a coworker's copy of someone else's paper. */
export interface ReviewCopy {
  version: 1
  id: string // the Sent id it came with
  owner: string // whose paper it is (Send Back goes to them)
  reviewer: string // who it was sent to (you)
  date: string // when it was sent (ISO)
  title: string
  mainFile: string
  /** Every text file as it arrived: your edits are tracked against these. */
  base: Record<string, string>
  /** Ids of the comments that came with it. */
  baseComments: string[]
  /** When you last sent it back (ISO). */
  sentBack?: string
}

export function parseReviewCopy(text: string): ReviewCopy | null {
  try {
    const d = JSON.parse(text.replace(/^\uFEFF/, ''))
    if (!d || typeof d !== 'object' || typeof d.id !== 'string' || !d.base || typeof d.base !== 'object') return null
    const base: Record<string, string> = {}
    for (const [k, v] of Object.entries(d.base as Record<string, unknown>)) if (typeof v === 'string' && !/(^|\/)\.\.(\/|$)/.test(k) && !k.startsWith('/')) base[k] = v
    return {
      version: 1,
      id: str(d.id, 80),
      owner: str(d.owner, 200) || 'the author',
      reviewer: str(d.reviewer, 200),
      date: str(d.date, 40),
      title: str(d.title, 300),
      mainFile: str(d.mainFile, 1000),
      base,
      baseComments: Array.isArray(d.baseComments) ? d.baseComments.filter((x: unknown) => typeof x === 'string') : [],
      ...(typeof d.sentBack === 'string' ? { sentBack: d.sentBack } : {})
    }
  } catch {
    return null
  }
}

// ---------- Markers ----------
// Plain-text markers that survive Pandoc. In the Word file a line marker is a hidden, empty
// bookmark named _ot<n> (Pandoc's writer adds the underscore to a Span id "ot<n>"); reading a
// returned file, OpenTex turns those bookmarks back into XQOTXL<n>QX text before Pandoc sees it.
//   L<n>  a line marker (the start of a source line)
//   I<k>  start / J<k> end of text a reviewer inserted with Track Changes; k indexes the change's author and date
//   D<k>  a reviewer's tracked deletion was here
//   K<k>  a Word comment starts here; k indexes the comments list
export const lineMark = (n: number): string => `XQOTXL${n}QX`
export const MARK_RE = /XQOTX([LIJDK])(\d+)QX/g
export const BOOKMARK_RE = /^_+ot(\d+)$/i

// ---------- Helpers ----------
export function newSuggestionId(): string {
  return `s${Date.now().toString(36)}${Math.random().toString(36).slice(2, 7)}`
}
export function newReviewId(): string {
  return `r${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`
}

export function emptyChanges(): ChangesFile {
  return { version: 1, suggestions: [], reviews: [], sent: [], authors: {} }
}

const STATUSES = new Set<SuggestionStatus>(['pending', 'accepted', 'rejected', 'conflict', 'outdated', 'unplaced'])
const str = (v: unknown, max = 100_000): string => (typeof v === 'string' ? v.slice(0, max) : '')
const num = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? Math.floor(v) : 0)
const opt = (v: unknown, max = 20_000): string | undefined => (typeof v === 'string' && v ? v.slice(0, max) : undefined)

function cleanReplies(v: unknown): Reply[] | undefined {
  if (!Array.isArray(v)) return undefined
  return v.slice(0, 200).filter((r) => r && typeof r === 'object').map((r) => ({ author: str(r.author, 200), date: str(r.date, 40), text: str(r.text, 20_000) }))
}

/** A suggestion read from a file someone else wrote: keep the known fields, with sane sizes. Null if unusable. */
export function cleanSuggestion(v: unknown, review: string): Suggestion | null {
  if (!v || typeof v !== 'object') return null
  const s = v as Record<string, unknown>
  const file = str(s.file, 1000)
  if (!file || /(^|\/)\.\.(\/|$)/.test(file) || file.startsWith('/')) return null
  const status = STATUSES.has(s.status as SuggestionStatus) ? (s.status as SuggestionStatus) : 'pending'
  const out: Suggestion = {
    id: str(s.id, 80) || newSuggestionId(),
    review: str(s.review, 80) || review,
    file,
    quote: str(s.quote),
    prefix: str(s.prefix, 200),
    suffix: str(s.suffix, 200),
    pos: num(s.pos),
    insert: str(s.insert),
    author: str(s.author, 200),
    date: str(s.date, 40),
    status
  }
  if (!out.quote && !out.insert && status !== 'unplaced') return null // changes nothing
  const note = opt(s.note)
  if (note) out.note = note
  const category = opt(s.category, 40)
  if (category) out.category = category
  if (s.severity === 'minor' || s.severity === 'major') out.severity = s.severity
  const theirs = opt(s.theirs, 100_000)
  if (theirs !== undefined) out.theirs = theirs
  const was = opt(s.was, 100_000)
  if (was !== undefined) out.was = was
  if (s.decided && typeof s.decided === 'object') {
    const d = s.decided as Record<string, unknown>
    out.decided = { by: str(d.by, 200), date: str(d.date, 40), ...(opt(d.reason) ? { reason: opt(d.reason) } : {}) }
  }
  const replies = cleanReplies(s.replies)
  if (replies?.length) out.replies = replies
  return out
}

export function cleanReview(v: unknown): Review | null {
  if (!v || typeof v !== 'object') return null
  const r = v as Record<string, unknown>
  const id = str(r.id, 80)
  if (!id) return null
  const out: Review = {
    id,
    author: str(r.author, 200) || 'Someone',
    kind: r.kind === 'agent' ? 'agent' : 'person',
    source: r.source === 'mcp' || r.source === 'copy' ? r.source : 'word',
    date: str(r.date, 40) || new Date().toISOString()
  }
  const title = opt(r.title, 300)
  if (title) out.title = title
  const summary = opt(r.summary, 200_000)
  if (summary) out.summary = summary
  const file = opt(r.file, 500)
  if (file) out.file = file
  const sent = opt(r.sent, 80)
  if (sent) out.sent = sent
  return out
}

function cleanComment(v: unknown): IncomingComment | null {
  if (!v || typeof v !== 'object') return null
  const c = v as Record<string, unknown>
  const file = str(c.file, 1000)
  const text = str(c.text, 20_000)
  const resolved = c.resolved === true
  // A thread of yours they only resolved carries no text of its own.
  if (!file || (!text && !(resolved && opt(c.thread, 80))) || /(^|\/)\.\.(\/|$)/.test(file) || file.startsWith('/')) return null
  return { file, quote: str(c.quote), prefix: str(c.prefix, 200), suffix: str(c.suffix, 200), pos: num(c.pos), author: str(c.author, 200), date: str(c.date, 40), text, ...(cleanReplies(c.replies)?.length ? { replies: cleanReplies(c.replies) } : {}), ...(opt(c.thread, 80) ? { thread: opt(c.thread, 80) } : {}), ...(resolved ? { resolved } : {}) }
}

/** Read changes.opentex.json. Null means it is there but can't be read (never write over it then). */
export function parseChanges(text: string): ChangesFile | null {
  if (!text.trim()) return emptyChanges()
  let d: Record<string, unknown>
  try {
    d = JSON.parse(text.replace(/^﻿/, ''))
  } catch {
    return null
  }
  if (!d || typeof d !== 'object') return null
  const out = emptyChanges()
  if (Array.isArray(d.reviews)) for (const r of d.reviews) {
    const c = cleanReview(r)
    if (c) out.reviews.push(c)
  }
  if (Array.isArray(d.suggestions)) for (const s of d.suggestions) {
    const c = cleanSuggestion(s, '')
    if (c) out.suggestions.push(c)
  }
  if (Array.isArray(d.sent)) for (const s of d.sent) {
    if (!s || typeof s !== 'object' || !str(s.id, 80)) continue
    out.sent.push({ id: str(s.id, 80), to: str(s.to, 200), date: str(s.date, 40), file: str(s.file, 500), ...(s.via === 'opentex' ? { via: 'opentex' as const } : {}), ...(Array.isArray(s.returned) ? { returned: s.returned.filter((x: unknown) => typeof x === 'string').slice(0, 100) } : {}) })
  }
  if (d.authors && typeof d.authors === 'object') {
    for (const [name, a] of Object.entries(d.authors as Record<string, unknown>)) {
      if (!a || typeof a !== 'object') continue
      const info = a as Record<string, unknown>
      out.authors[name.slice(0, 200)] = { color: num(info.color) % 64, kind: info.kind === 'agent' ? 'agent' : 'person' }
    }
  }
  return out
}

export function serializeChanges(c: ChangesFile): string {
  return JSON.stringify(c, null, 2) + '\n'
}

/** Read one inbox file. Null if it isn't a usable item. At most 2000 suggestions and 500 comments. */
export function parseInbox(text: string): InboxItem | null {
  let d: Record<string, unknown>
  try {
    d = JSON.parse(text.replace(/^﻿/, ''))
  } catch {
    return null
  }
  if (!d || typeof d !== 'object') return null
  const review = cleanReview(d.review)
  if (!review) return null
  const item: InboxItem = { version: 1, review }
  if (Array.isArray(d.suggestions)) {
    item.suggestions = d.suggestions
      .slice(0, 2000)
      .map((s) => cleanSuggestion(s, review.id))
      .filter((s): s is Suggestion => !!s)
      .map((s) => ({ ...s, review: review.id, author: s.author || review.author }))
  }
  if (Array.isArray(d.comments)) {
    item.comments = d.comments
      .slice(0, 500)
      .map(cleanComment)
      .filter((c): c is IncomingComment => !!c)
      .map((c) => ({ ...c, author: c.author || review.author }))
  }
  return item
}

/** The next free author colour (0-based), keeping each person's colour once given. */
export function authorColor(c: ChangesFile, name: string, kind: 'person' | 'agent'): number {
  const known = c.authors[name]
  if (known) return known.color
  const used = new Set(Object.values(c.authors).map((a) => a.color))
  let color = 0
  while (used.has(color)) color++
  c.authors[name] = { color, kind }
  return color
}
