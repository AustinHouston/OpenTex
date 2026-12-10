// What an AI reviewer can propose, for the MCP server (server.ts): suggested edits, comments and
// a review report. Nothing here edits a .tex file. Each call writes one small file into
// .opentex/inbox/ (an InboxItem, see shared/changes.ts); OpenTex merges it into
// changes.opentex.json and shows it in the Changes panel, where the author accepts or rejects it.
// Plain Node, so it can be tested on a temporary folder.

import { mkdirSync, readdirSync, readFileSync, renameSync, writeFileSync } from 'fs'
import { join } from 'path'
import { anchorAt } from '../shared/anchor'
import { CHANGES_FILE, INBOX_DIR, InboxItem, IncomingComment, newReviewId, newSuggestionId, parseChanges, parseInbox, Review, Suggestion } from '../shared/changes'
import { cleanPath, isPaperRoot, readText } from './paper'

export type Result = { ok: true; text: string } | { ok: false; error: string }

// ---------- One review per batch of work ----------

/** Who is reviewing, from the MCP client's name: "claude-code" or "Claude Desktop" → "Claude". */
export function reviewerName(client: string | undefined): string {
  const n = (client ?? '').trim()
  if (!n) return 'AI reviewer'
  const known: [RegExp, string][] = [
    [/claude/i, 'Claude'],
    [/codex|chatgpt|openai/i, 'ChatGPT'],
    [/gemini/i, 'Gemini'],
    [/copilot|vs ?code|visual studio code/i, 'Copilot'],
    [/cursor/i, 'Cursor'],
    [/windsurf|codeium/i, 'Windsurf'],
    [/zed/i, 'Zed']
  ]
  for (const [re, name] of known) if (re.test(n)) return name
  const word = n.replace(/[-_]+/g, ' ').replace(/\b(cli|desktop|app|ai|client|mcp)\b/gi, '').trim().split(/\s+/)[0] || n
  return word.charAt(0).toUpperCase() + word.slice(1)
}

/**
 * The review this server is adding to. It starts with the first suggestion or comment, and ends
 * when the reviewer submits its report (submit_review) or starts another review prompt; the next
 * suggestion then starts a new one.
 */
export class ReviewSession {
  private review: Review | null = null
  private writes = 0
  private made = { suggestions: 0, comments: 0 }
  private pendingTitle: string | undefined
  constructor(
    public root: string,
    private author: () => string
  ) {}

  current(): Review {
    if (!this.review) {
      this.review = { id: newReviewId(), author: this.author(), kind: 'agent', source: 'mcp', date: new Date().toISOString(), ...(this.pendingTitle ? { title: this.pendingTitle } : {}) }
      this.writes = 0
      this.made = { suggestions: 0, comments: 0 }
    }
    return this.review
  }

  /** A review prompt was opened: later writes go into a fresh review with this title (until submitted). */
  begin(title: string): void {
    if (this.review && this.writes > 0) this.review = null
    this.pendingTitle = title
    if (this.review) this.review.title = title
  }

  /** The report was submitted: the next write starts a new review. */
  end(): void {
    this.review = null
    this.writes = 0
    this.made = { suggestions: 0, comments: 0 }
    this.pendingTitle = undefined
  }

  wrote(kind: 'suggestions' | 'comments'): void {
    this.writes++
    this.made[kind]++
  }

  get count(): number {
    return this.writes
  }

  get counts(): { suggestions: number; comments: number } {
    return { ...this.made }
  }
}

// ---------- The inbox ----------

/**
 * Why nothing can be written for the paper in root, or null. OpenTex only reads the inbox in the
 * folder it opened, so .opentex/ is never made in a folder that isn't a paper's own.
 */
export function notPaperRoot(root: string): string | null {
  if (isPaperRoot(root)) return null
  return `${root} isn't a paper's own folder (it has no .tex file with \\documentclass, and OpenTex hasn't opened it), so OpenTex would never see suggestions written here. Start the AI app in the paper's folder, or pass --project <folder> to the OpenTex MCP server.`
}

let seq = 0

/** Write one inbox item atomically (a .tmp file renamed into place). Returns its file name. */
export function writeInbox(root: string, item: InboxItem): string {
  const dir = join(root, INBOX_DIR)
  mkdirSync(dir, { recursive: true })
  const name = `${Date.now()}-${String(seq++ % 10000).padStart(4, '0')}-${Math.random().toString(36).slice(2, 8)}.json`
  const tmp = join(dir, `${name}.tmp`)
  writeFileSync(tmp, JSON.stringify(item, null, 2) + '\n', 'utf8')
  renameSync(tmp, join(dir, name))
  return name
}

/** The inbox items OpenTex hasn't merged yet (it isn't open, or hasn't noticed them). */
export function readInbox(root: string): InboxItem[] {
  const dir = join(root, INBOX_DIR)
  let names: string[]
  try {
    names = readdirSync(dir).filter((n) => n.endsWith('.json')).sort()
  } catch {
    return []
  }
  const out: InboxItem[] = []
  for (const n of names) {
    try {
      const item = parseInbox(readFileSync(join(dir, n), 'utf8'))
      if (item) out.push(item)
    } catch {
      // skip
    }
  }
  return out
}

// ---------- Finding the text to change ----------

const escRe = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

/** Every place `find` occurs in text (exactly; if nowhere, then with any whitespace, as when a sentence wraps onto the next line). */
export function occurrences(text: string, find: string): { from: number; to: number }[] {
  const out: { from: number; to: number }[] = []
  for (let i = text.indexOf(find); i >= 0 && out.length < 50; i = text.indexOf(find, i + 1)) out.push({ from: i, to: i + find.length })
  if (out.length) return out
  const words = find.trim().split(/\s+/).filter(Boolean)
  if (!words.length) return out
  const re = new RegExp(words.map(escRe).join('\\s+'), 'g')
  for (let m = re.exec(text); m && out.length < 50; m = re.exec(text)) out.push({ from: m.index, to: m.index + m[0].length })
  return out
}

const lineOf = (text: string, at: number): number => text.slice(0, at).split('\n').length

/** The lines that look most like `find`, to help the reviewer quote it exactly. */
function nearest(text: string, find: string, file: string): string {
  const want = new Set(find.toLowerCase().match(/[\p{L}\p{N}]{3,}/gu) ?? [])
  if (!want.size) return ''
  const lines = text.split(/\r?\n/)
  const scored = lines
    .map((l, i) => {
      const have = new Set(l.toLowerCase().match(/[\p{L}\p{N}]{3,}/gu) ?? [])
      let n = 0
      for (const w of want) if (have.has(w)) n++
      return { i, n }
    })
    .filter((x) => x.n > 0)
    .sort((a, b) => b.n - a.n || a.i - b.i)
    .slice(0, 3)
  if (!scored.length) return ''
  return '\nThe closest lines are:\n' + scored.map((x) => `${file}:${x.i + 1}| ${lines[x.i].slice(0, 300)}`).join('\n')
}

function findOnce(text: string, find: string, file: string, what: string): { from: number; to: number } | { error: string } {
  if (!find) return { error: `Give the exact text to ${what}, copied from ${file}.` }
  const hits = occurrences(text, find)
  if (hits.length === 1) return hits[0]
  if (!hits.length) return { error: `"${find.slice(0, 200)}" isn't in ${file} (as it is saved now). Copy the text exactly from read_file or read_paper, including LaTeX commands and punctuation.${nearest(text, find, file)}` }
  const lines = [...new Set(hits.map((h) => lineOf(text, h.from)))].slice(0, 10)
  return { error: `"${find.slice(0, 200)}" occurs ${hits.length >= 50 ? '50 or more' : hits.length} times in ${file} (lines ${lines.join(', ')}). Add a few of the words around it so it matches exactly once.` }
}

const TOKEN = /\s+|[\p{L}\p{N}_]+|[^\s\p{L}\p{N}_]/gu

/** Shrink a replacement to the words that actually change, as Word marks them: "the cat sat" → "the dog sat" becomes "cat" → "dog". Whitespace differences alone don't count. */
export function tighten(text: string, from: number, to: number, replace: string): { from: number; to: number; insert: string } {
  const a = text.slice(from, to).match(TOKEN) ?? []
  const b = replace.match(TOKEN) ?? []
  // Any whitespace matches any whitespace, so a passage that wraps onto the next line in the
  // source but was quoted on one line keeps its line break.
  const same = (x: string, y: string): boolean => x === y || (/^\s/.test(x) && /^\s/.test(y))
  let p = 0
  while (p < a.length && p < b.length && same(a[p], b[p])) p++
  let s = 0
  while (s < a.length - p && s < b.length - p && same(a[a.length - 1 - s], b[b.length - 1 - s])) s++
  const len = (t: string[]): number => t.reduce((n, x) => n + x.length, 0)
  const start = from + len(a.slice(0, p))
  const end = to - len(a.slice(a.length - s))
  return { from: start, to: end, insert: b.slice(p, b.length - s).join('') }
}

function editableFile(root: string, file: string): { rel: string; text: string } | { error: string } {
  const p = cleanPath(root, file)
  if ('error' in p) return p
  if (!/\.(tex|bib)$/i.test(p.rel)) return { error: `Suggestions and comments can only go in the paper's .tex and .bib files, not ${p.rel}.` }
  if (p.rel.startsWith('.opentex/')) return { error: 'That is one of OpenTex’s own files.' }
  const text = readText(root, p.rel)
  if (text === null) return { error: `There's no file ${p.rel} in the paper's folder. paper_overview lists the files.` }
  return { rel: p.rel, text }
}

// ---------- The tools ----------

export interface EditArgs {
  file: string
  find: string
  replace: string
  note?: string
  category?: string
  severity?: 'minor' | 'major'
}

export function suggestEdit(s: ReviewSession, a: EditArgs): Result {
  const bad = notPaperRoot(s.root)
  if (bad) return { ok: false, error: bad }
  const f = editableFile(s.root, a.file)
  if ('error' in f) return { ok: false, error: f.error }
  const at = findOnce(f.text, a.find, f.rel, 'change')
  if ('error' in at) return { ok: false, error: at.error }
  const replace = String(a.replace ?? '')
  const t = tighten(f.text, at.from, at.to, replace)
  if (t.from === t.to && !t.insert) return { ok: false, error: 'The replacement is the same as the text it replaces, so there is nothing to suggest.' }
  const review = s.current()
  const sug: Suggestion = {
    id: newSuggestionId(),
    review: review.id,
    file: f.rel,
    ...anchorAt(f.text, t.from, t.to),
    insert: t.insert,
    author: review.author,
    date: new Date().toISOString(),
    status: 'pending',
    ...(a.note?.trim() ? { note: a.note.trim() } : {}),
    ...(a.category?.trim() ? { category: a.category.trim().toLowerCase() } : {}),
    ...(a.severity === 'major' || a.severity === 'minor' ? { severity: a.severity } : {})
  }
  writeInbox(s.root, { version: 1, review, suggestions: [sug] })
  s.wrote('suggestions')
  return { ok: true, text: `Suggested in ${f.rel}:${lineOf(f.text, t.from)} (${s.counts.suggestions} in this review so far). The author will accept or reject it in OpenTex.` }
}

export interface CommentArgs {
  file: string
  quote?: string
  text: string
  line?: number
}

export function addComment(s: ReviewSession, a: CommentArgs): Result {
  const bad = notPaperRoot(s.root)
  if (bad) return { ok: false, error: bad }
  const f = editableFile(s.root, a.file)
  if ('error' in f) return { ok: false, error: f.error }
  const body = String(a.text ?? '').trim()
  if (!body) return { ok: false, error: 'Write the comment in `text`.' }
  let from: number
  let to: number
  if (a.quote) {
    const at = findOnce(f.text, a.quote, f.rel, 'comment on')
    if ('error' in at) return { ok: false, error: at.error }
    ;({ from, to } = at)
  } else {
    const lines = f.text.split('\n')
    const n = Math.floor(Number(a.line))
    if (!n || n < 1 || n > lines.length) return { ok: false, error: `Give the exact text to comment on in \`quote\`, or a \`line\` between 1 and ${lines.length} for a comment at the start of that line.` }
    from = to = lines.slice(0, n - 1).reduce((x, l) => x + l.length + 1, 0)
  }
  const review = s.current()
  const c: IncomingComment = { file: f.rel, ...anchorAt(f.text, from, to), author: review.author, date: new Date().toISOString().slice(0, 10), text: body }
  writeInbox(s.root, { version: 1, review, comments: [c] })
  s.wrote('comments')
  return { ok: true, text: `Comment added at ${f.rel}:${lineOf(f.text, from)}.` }
}

export function submitReview(s: ReviewSession, a: { title: string; summary: string }): Result {
  const bad = notPaperRoot(s.root)
  if (bad) return { ok: false, error: bad }
  const title = String(a.title ?? '').trim()
  const summary = String(a.summary ?? '').trim()
  if (!summary) return { ok: false, error: 'Write the report in `summary` (Markdown).' }
  const review = { ...s.current(), ...(title ? { title } : {}), summary }
  writeInbox(s.root, { version: 1, review })
  const { suggestions: n, comments: c } = s.counts
  s.end()
  const what = `${n} suggestion${n === 1 ? '' : 's'} and ${c} comment${c === 1 ? '' : 's'}`
  return { ok: true, text: `Review "${review.title ?? 'Review'}" submitted with ${what}. The author sees your report at the top of it in OpenTex's Changes panel. Anything you suggest from now on starts a new review.` }
}

// ---------- What the author decided ----------

const STATUS: Record<string, string> = {
  pending: 'waiting',
  accepted: 'ACCEPTED',
  rejected: 'REJECTED',
  conflict: 'conflict (the author changed this text too)',
  outdated: 'outdated (the text has changed since)',
  unplaced: 'not placed'
}

const clip = (s: string, n = 160): string => {
  const one = s.replace(/\s+/g, ' ').trim()
  return one.length > n ? one.slice(0, n - 1) + '…' : one
}

interface ThreadLike {
  file?: string
  quote?: string
  author?: string
  text?: string
  resolved?: boolean
  replies?: { author?: string; text?: string }[]
}

/**
 * What the author did with earlier suggestions: accepted, rejected (and why), still waiting, and
 * the replies to them and to the reviewer's comments. `review`: a review id, 'all' for every
 * review by this reviewer, or omitted for the latest one by this reviewer.
 */
export function getDecisions(root: string, author: string, review?: string): Result {
  let raw = ''
  try {
    raw = readFileSync(join(root, CHANGES_FILE), 'utf8')
  } catch {
    // none yet
  }
  const changes = parseChanges(raw)
  if (!changes) return { ok: false, error: `${CHANGES_FILE} couldn't be read.` }
  // Items in .opentex/inbox/ are waiting for OpenTex to merge them (it does while the paper is open).
  const inbox = readInbox(root)
  const waiting = inbox.reduce((n, i) => n + (i.suggestions?.length ?? 0), 0)
  const unseen = waiting
    ? `\n${waiting} suggestion${waiting === 1 ? ' is' : 's are'} waiting for OpenTex to pick ${waiting === 1 ? 'it' : 'them'} up (it does when the paper is open in OpenTex), so the author hasn't seen ${waiting === 1 ? 'it' : 'them'} yet.`
    : ''
  const queued = new Map<string, { review: Review; suggestions: number; comments: number }>()
  for (const i of inbox) {
    const q = queued.get(i.review.id) ?? { review: i.review, suggestions: 0, comments: 0 }
    q.suggestions += i.suggestions?.length ?? 0
    q.comments += i.comments?.length ?? 0
    if (i.review.title) q.review = { ...q.review, title: i.review.title }
    queued.set(i.review.id, q)
  }
  const queuedNote = (id: string): string => {
    const q = queued.get(id)
    if (!q || !(q.suggestions + q.comments)) return ''
    return `, plus ${q.suggestions} suggestion${q.suggestions === 1 ? '' : 's'} and ${q.comments} comment${q.comments === 1 ? '' : 's'} OpenTex hasn't picked up yet`
  }
  // Reviews of this reviewer's that are still only in the inbox (OpenTex hasn't merged any of them yet).
  const onlyQueued = [...queued.values()].filter((q) => q.review.kind === 'agent' && q.review.author === author && !changes.reviews.some((r) => r.id === q.review.id))

  const mine = changes.reviews.filter((r) => r.kind === 'agent' && r.author === author).sort((a, b) => a.date.localeCompare(b.date))
  let reviews: Review[]
  if (review === 'all') reviews = mine
  else if (review) reviews = changes.reviews.filter((r) => r.id === review)
  else {
    const decided = mine.filter((r) => changes.suggestions.some((s) => s.review === r.id && s.status !== 'pending'))
    reviews = decided.length ? [decided[decided.length - 1]] : mine.slice(-1)
  }
  const queuedHeads = (list: typeof onlyQueued): string[] =>
    list.map((q) => `## ${q.review.title ?? 'Review'} (${q.review.id}, ${q.review.date.slice(0, 10)}): ${q.suggestions} suggestion${q.suggestions === 1 ? '' : 's'} and ${q.comments} comment${q.comments === 1 ? '' : 's'}, all waiting for OpenTex to pick them up, so the author hasn't seen them yet`)
  if (review && review !== 'all' && !reviews.length) {
    const q = queued.get(review) // not merged yet
    if (q) return { ok: true, text: queuedHeads([q]).join('\n') }
    return { ok: false, error: `There's no review "${review}". Call get_decisions with review "all" to see every review by ${author}.` }
  }
  if (!reviews.length) {
    if (review === 'all' && onlyQueued.length) return { ok: true, text: queuedHeads(onlyQueued).join('\n') + unseen }
    const others = changes.reviews.filter((r) => r.kind === 'agent').map((r) => `${r.id} by ${r.author}${r.title ? ` ("${r.title}")` : ''}`)
    return { ok: true, text: `The author hasn't decided on any review by ${author} yet.${others.length ? `\nOther AI reviews: ${others.join('; ')}.` : ''}${unseen}` }
  }

  const parts: string[] = []
  for (const r of reviews) {
    const list = changes.suggestions.filter((s) => s.review === r.id)
    const count = (st: string): number => list.filter((s) => s.status === st).length
    parts.push(`## ${r.title ?? 'Review'} (${r.id}, ${r.date.slice(0, 10)}): ${list.length} suggestions, ${count('accepted')} accepted, ${count('rejected')} rejected, ${count('pending')} waiting${queuedNote(r.id)}`)
    for (const s of list) {
      const what = s.quote ? (s.insert ? `"${clip(s.quote, 100)}" → "${clip(s.insert, 100)}"` : `delete "${clip(s.quote, 100)}"`) : `insert "${clip(s.insert, 100)}"`
      const lines = [`- ${STATUS[s.status] ?? s.status}: ${s.file}: ${what}${s.note ? ` (your reason: ${clip(s.note, 120)})` : ''}`]
      if (s.decided?.reason) lines.push(`  author's reason: ${clip(s.decided.reason, 300)}`)
      for (const rep of s.replies ?? []) lines.push(`  reply from ${rep.author}: ${clip(rep.text, 300)}`)
      parts.push(lines.join('\n'))
    }
  }

  if (review === 'all') parts.push(...queuedHeads(onlyQueued))

  // Replies to the reviewer's comments (OpenTex keeps comments in comments.opentex.json).
  try {
    const store = JSON.parse(readFileSync(join(root, 'comments.opentex.json'), 'utf8')) as { threads?: ThreadLike[] }
    const threads = (store.threads ?? []).filter((t) => t.author === author && (t.resolved || t.replies?.length))
    if (threads.length) {
      parts.push('## Your comments that got an answer')
      for (const t of threads) {
        const lines = [`- ${t.resolved ? 'resolved' : 'open'}: ${t.file}${t.quote ? ` on "${clip(t.quote, 80)}"` : ''}: ${clip(t.text ?? '', 160)}`]
        for (const rep of t.replies ?? []) lines.push(`  reply from ${rep.author}: ${clip(rep.text ?? '', 300)}`)
        parts.push(lines.join('\n'))
      }
    }
  } catch {
    // no comments
  }
  const hint = '\nDon’t suggest rejected changes again, and follow the author’s reasons in the rest of your review.'
  return { ok: true, text: parts.join('\n') + unseen + hint }
}

