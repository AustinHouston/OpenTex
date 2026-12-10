// OpenTex review copies, the work itself (no Electron: tested in package-core.test.ts).
//
// A .opentex file is a zip:
//   review.json          a PackageInfo (who it's from and for, the Sent id, the paper's title)
//   files/<path>         the paper's files, project-relative ('/'-separated)
//
// Sending (makeReview): every file the paper needs to compile goes in; what was sent is kept in
// .opentex/sent/<id>.json (a SentRecord, via 'opentex') and the file to share in
// .opentex/sent/<id>/<Title> – for <Name>.opentex.
// The coworker opens it (unpackReview) as a folder of its own, a "review copy", with what arrived
// in .opentex/review-copy.json (their edits are tracked against it) and the files' hashes in
// .opentex/review-files.json (so Send Back includes only the pictures they added or changed).
// Send Back (makeReply) packs their text files, new pictures and comments into a reply.
// Reading the reply (readReply): their edits are the differences between the text as sent and
// theirs, on the LaTeX source itself; each is placed in your current text three-way (your own edits
// since sending are mapped around it, and an edit of the same words becomes a conflict).

import { createHash } from 'crypto'
import { existsSync, promises as fs } from 'fs'
import { basename, join, resolve, sep } from 'path'
import { strFromU8, strToU8, unzipSync, zipSync, Zippable } from 'fflate'
import { anchorAt, locate } from '../shared/anchor'
import { hunks, Hunk } from '../shared/hunks'
import {
  IncomingComment,
  InboxItem,
  newReviewId,
  PackageInfo,
  parseReviewCopy,
  Reply,
  REVIEW_COPY_FILE,
  ReviewCopy,
  Review,
  SENT_DIR,
  SentRecord,
  Suggestion
} from '../shared/changes'
import type { ReturnCounts } from './word-return'
import { friendlyName, newSentId, paperTitle, safeName } from './send-word'

export const REVIEW_FILES = '.opentex/review-files.json'
export const REPLIES_DIR = '.opentex/replies'
export const RECEIVED_DIR = '.opentex/received'
const COMMENTS = 'comments.opentex.json'
const CHANGES = 'changes.opentex.json'

const MAX_TOTAL = 300 * 1024 * 1024 // a paper with its figures; beyond this, email won't take it anyway
const MAX_FILES = 5000
const MAX_TEXT = 5 * 1024 * 1024

const SKIP_DIRS = new Set(['.git', 'node_modules', '.svn', '.hg', '__pycache__', '.opentex', '.idea', '.vscode'])
const BUILD_EXT = /\.(aux|log|fls|fdb_latexmk|synctex\.gz|synctex|out|toc|lof|lot|bbl|blg|bcf|run\.xml|xdv|nav|snm|vrb|idx|ind|ilg|glo|gls|glg|ist|dvi)$/i
const JUNK = /^(\.DS_Store|Thumbs\.db|desktop\.ini|~\$.*|.*\.opentex|.*\.tmp|.*\.swp)$/i
const TEXT_EXT = /(\.(tex|ltx|bib|sty|cls|bst|bbx|cbx|lbx|dbx|def|cfg|clo|dtx|ins|txt|md|markdown|csv|tsv|dat|tikz|pgf)|(^|\/)\.?latexmkrc)$/i
/** Pictures and other files that are already compressed: stored, not deflated again. */
const STORED = /\.(png|jpe?g|gif|pdf|zip|gz|docx|xlsx|pptx|mp4|mov|webp|heic)$/i

export type PackageResult<T> = ({ ok: true } & T) | { ok: false; error: string }
export type ReplyResult = { ok: true; item: InboxItem; counts: ReturnCounts } | { ok: false; error: string; log?: string }

interface Thread {
  id: string
  file: string
  quote: string
  prefix: string
  suffix: string
  pos: number
  author: string
  date: string
  text: string
  replies: Reply[]
  resolved: boolean
}

const sha1 = (b: Uint8Array | string): string => createHash('sha1').update(b).digest('hex')
const isText = (rel: string, data: Uint8Array): boolean => TEXT_EXT.test(rel) && data.length <= MAX_TEXT && !data.subarray(0, 8192).includes(0)
const textOf = (data: Uint8Array): string => strFromU8(data).replace(/^﻿/, '')

/** A zip entry name we're willing to write: relative, '/'-separated, no '..', no drive letters. */
export function safeEntry(rel: string): boolean {
  if (!rel || rel.length > 1000 || rel.includes('\\') || rel.includes('\0') || rel.startsWith('/') || /^[A-Za-z]:/.test(rel)) return false
  return rel.split('/').every((p) => p !== '' && p !== '.' && p !== '..')
}

/** Every file of the project folder that belongs in a review copy, '/'-separated and sorted. */
export async function paperFiles(root: string, opts: { comments: boolean; mainFile?: string }): Promise<string[]> {
  const out: string[] = []
  const mainPdf = opts.mainFile ? opts.mainFile.replace(/\.tex$/i, '.pdf') : null
  const walk = async (dir: string, rel: string, depth: number): Promise<void> => {
    if (depth > 12 || out.length >= MAX_FILES) return
    let entries
    try {
      entries = await fs.readdir(dir, { withFileTypes: true })
    } catch {
      return
    }
    for (const e of entries) {
      const r = rel ? `${rel}/${e.name}` : e.name
      if (e.isDirectory()) {
        if (!SKIP_DIRS.has(e.name)) await walk(join(dir, e.name), r, depth + 1)
      } else if (e.isFile()) {
        if (BUILD_EXT.test(e.name) || JUNK.test(e.name) || r === CHANGES || r === mainPdf) continue
        if (r === COMMENTS && !opts.comments) continue
        out.push(r)
      }
    }
  }
  await walk(root, '', 0)
  if (existsSync(join(root, '.opentex', 'project.json'))) out.push('.opentex/project.json')
  return out.sort()
}

/** Read files into zip entries under files/, with the text of the text files. */
async function collect(root: string, rels: string[], keep: (rel: string, data: Uint8Array, text: boolean) => boolean = () => true): Promise<{ zip: Zippable; texts: Record<string, string>; bytes: number }> {
  const zip: Zippable = {}
  const texts: Record<string, string> = {}
  let bytes = 0
  for (const rel of rels) {
    let data: Uint8Array
    try {
      data = new Uint8Array(await fs.readFile(join(root, ...rel.split('/'))))
    } catch {
      continue
    }
    const text = isText(rel, data)
    if (text) texts[rel] = textOf(data)
    if (!keep(rel, data, text)) continue
    bytes += data.length
    if (bytes > MAX_TOTAL) throw new Error(`The paper’s files come to more than ${MAX_TOTAL / 1024 / 1024} MB, too much to send by email.`)
    zip[`files/${rel}`] = [data, { level: STORED.test(rel) ? 0 : 6 }]
  }
  return { zip, texts, bytes }
}

function pack(info: PackageInfo, files: Zippable): Uint8Array {
  // review.json first, so it can be read without unpacking the rest.
  return zipSync({ 'review.json': [strToU8(JSON.stringify(info, null, 2) + '\n'), { level: 6 }], ...files })
}

export function parsePackageInfo(text: string): PackageInfo | null {
  try {
    const d = JSON.parse(text.replace(/^﻿/, ''))
    if (!d || typeof d !== 'object' || d.format !== 'opentex-review' || d.version !== 1) return null
    if (d.kind !== 'review' && d.kind !== 'reply') return null
    if (typeof d.id !== 'string' || !/^[A-Za-z0-9_-]{1,80}$/.test(d.id)) return null
    const s = (v: unknown, max = 300): string => (typeof v === 'string' ? v.slice(0, max) : '')
    return {
      format: 'opentex-review',
      version: 1,
      kind: d.kind,
      id: d.id,
      from: s(d.from, 200),
      to: s(d.to, 200),
      date: s(d.date, 40),
      title: s(d.title),
      mainFile: s(d.mainFile, 1000),
      app: s(d.app, 40),
      ...(Array.isArray(d.baseComments) ? { baseComments: d.baseComments.filter((x: unknown) => typeof x === 'string').slice(0, 5000) } : {}),
      ...(typeof d.note === 'string' && d.note.trim() ? { note: d.note.slice(0, 20000) } : {})
    }
  } catch {
    return null
  }
}

/** review.json of a .opentex file (without unpacking the rest), and how many files it holds. Null if it isn't one. */
export function readPackageInfo(data: Uint8Array): { info: PackageInfo; files: number } | null {
  let files = 0
  let entries: Record<string, Uint8Array>
  try {
    entries = unzipSync(data, {
      filter: (f) => {
        if (f.name.startsWith('files/') && !f.name.endsWith('/')) files++
        return f.name === 'review.json'
      }
    })
  } catch {
    return null
  }
  const raw = entries['review.json']
  const info = raw ? parsePackageInfo(strFromU8(raw)) : null
  return info ? { info, files } : null
}

/** The whole package: its info and its files (project-relative names). Throws if a name would escape the folder. */
function openPackage(data: Uint8Array): { info: PackageInfo; files: Record<string, Uint8Array> } {
  let entries: Record<string, Uint8Array>
  try {
    entries = unzipSync(data)
  } catch {
    throw new Error('This file isn’t an OpenTex review copy, or it’s damaged.')
  }
  const info = entries['review.json'] ? parsePackageInfo(strFromU8(entries['review.json'])) : null
  if (!info) throw new Error('This file isn’t an OpenTex review copy, or it was made by a newer OpenTex.')
  const files: Record<string, Uint8Array> = {}
  for (const [name, bytes] of Object.entries(entries)) {
    if (!name.startsWith('files/') || name.endsWith('/')) continue
    const rel = name.slice('files/'.length)
    if (!safeEntry(rel)) throw new Error('This review copy contains a file whose name would put it outside its folder, so OpenTex won’t open it.')
    files[rel] = bytes
  }
  return { info, files }
}

// ---------- Sending ----------

export interface ReviewRequest {
  to: string
  mainFile: string
  comments: boolean
  /** Your name (Settings → Author name). */
  from: string
  app: string
}

/** Make the review copy and keep what was sent in .opentex/sent/. */
export async function makeReview(root: string, req: ReviewRequest): Promise<{ record: SentRecord; info: PackageInfo; path: string; files: number; bytes: number }> {
  const to = String(req.to ?? '').trim().slice(0, 100)
  if (!to) throw new Error('Type the name of the person you’re sending it to.')
  const mainFile = String(req.mainFile ?? '')
  if (!mainFile || !safeEntry(mainFile)) throw new Error('OpenTex couldn’t tell which .tex file is the main one.')
  const rels = await paperFiles(root, { comments: !!req.comments, mainFile })
  if (!rels.includes(mainFile)) throw new Error(`The main file, ${mainFile}, isn’t in the project folder.`)
  const { zip, texts, bytes } = await collect(root, rels)
  const id = newSentId()
  const date = new Date().toISOString()
  const title = paperTitle(texts[mainFile] ?? '') ?? basename(root)
  const info: PackageInfo = { format: 'opentex-review', version: 1, kind: 'review', id, from: String(req.from ?? '').trim().slice(0, 100), to, date, title, mainFile, app: req.app }
  const file = friendlyName(title, to).replace(/\.docx$/, '.opentex')
  const dir = join(root, ...SENT_DIR.split('/'))
  await fs.mkdir(join(dir, id), { recursive: true })
  const path = join(dir, id, file)
  await fs.writeFile(path, pack(info, zip))
  const record: SentRecord = { id, to, date, file, mainFile, files: texts, lines: {}, comments: !!req.comments && rels.includes(COMMENTS), via: 'opentex' }
  await fs.writeFile(join(dir, `${id}.json`), JSON.stringify(record) + '\n')
  return { record, info, path, files: Object.keys(zip).length, bytes }
}

// ---------- Opening a review copy (the coworker's side) ----------

/** Open a review copy as a new folder under parent ("<Title> – from <Owner>"). The same copy opened again reuses its folder. */
export async function unpackReview(data: Uint8Array, parent: string): Promise<{ root: string; existing: boolean; info: PackageInfo }> {
  const { info, files } = openPackage(data)
  if (info.kind !== 'review') throw new Error('This is a reply to a copy you sent: open the paper you sent it from, then drop it on that window to see the changes.')
  const name = safeName(info.from ? `${info.title} – from ${info.from}` : info.title, 100) || 'Review copy'
  let root = ''
  for (let n = 1; n < 100; n++) {
    const cand = join(parent, n === 1 ? name : `${name} ${n}`)
    if (!existsSync(cand)) {
      root = cand
      break
    }
    const rc = parseReviewCopy(await fs.readFile(join(cand, ...REVIEW_COPY_FILE.split('/')), 'utf8').catch(() => ''))
    if (rc && rc.id === info.id) return { root: cand, existing: true, info }
  }
  if (!root) throw new Error('OpenTex couldn’t find a free folder name for the review copy.')
  const top = resolve(root)
  const base: Record<string, string> = {}
  const hashes: Record<string, string> = {}
  let baseComments: string[] = []
  await fs.mkdir(top, { recursive: true })
  for (const [rel, bytes] of Object.entries(files)) {
    const dest = resolve(top, ...rel.split('/'))
    if (!dest.startsWith(top + sep)) throw new Error('This review copy contains a file whose name would put it outside its folder, so OpenTex won’t open it.')
    await fs.mkdir(resolve(dest, '..'), { recursive: true })
    await fs.writeFile(dest, bytes)
    hashes[rel] = sha1(bytes)
    if (rel === COMMENTS) {
      try {
        const store = JSON.parse(textOf(bytes)) as { threads?: Thread[] }
        baseComments = Array.isArray(store.threads) ? store.threads.map((t) => t.id).filter((x) => typeof x === 'string') : []
      } catch {
        /* unreadable comments: none count as old */
      }
    } else if (isText(rel, bytes)) base[rel] = textOf(bytes)
  }
  const copy: ReviewCopy = { version: 1, id: info.id, owner: info.from, reviewer: info.to, date: info.date, title: info.title, mainFile: info.mainFile, base, baseComments }
  await fs.mkdir(join(top, '.opentex'), { recursive: true })
  await fs.writeFile(join(top, ...REVIEW_COPY_FILE.split('/')), JSON.stringify(copy) + '\n')
  await fs.writeFile(join(top, ...REVIEW_FILES.split('/')), JSON.stringify({ files: hashes }) + '\n')
  return { root: top, existing: false, info }
}

// ---------- Sending it back ----------

/** The reply: every text file as it is now, pictures they added or changed, and their comments. */
export async function makeReply(root: string, req: { from?: string; note?: string; app: string }): Promise<{ path: string; changed: number; info: PackageInfo }> {
  const raw = await fs.readFile(join(root, ...REVIEW_COPY_FILE.split('/')), 'utf8').catch(() => '')
  const rc = parseReviewCopy(raw)
  if (!rc) throw new Error('This folder isn’t a review copy of someone else’s paper, so there’s nothing to send back.')
  let hashes: Record<string, string> = {}
  try {
    hashes = (JSON.parse(await fs.readFile(join(root, ...REVIEW_FILES.split('/')), 'utf8')) as { files: Record<string, string> }).files ?? {}
  } catch {
    /* no hashes: every picture goes back */
  }
  const rels = await paperFiles(root, { comments: true, mainFile: rc.mainFile })
  const { zip, texts } = await collect(root, rels, (rel, data, text) => text || rel === COMMENTS || hashes[rel] !== sha1(data))
  let changed = 0
  for (const [rel, t] of Object.entries(texts)) if (rc.base[rel] !== t) changed++
  for (const rel of Object.keys(rc.base)) if (!(rel in texts)) changed++
  const from = String(req.from ?? '').trim().slice(0, 100) || rc.reviewer || 'Your coworker'
  const note = String(req.note ?? '').trim()
  const info: PackageInfo = {
    format: 'opentex-review',
    version: 1,
    kind: 'reply',
    id: rc.id,
    from,
    to: rc.owner,
    date: new Date().toISOString(),
    title: rc.title,
    mainFile: rc.mainFile,
    app: req.app,
    baseComments: rc.baseComments,
    ...(note ? { note: note.slice(0, 20000) } : {})
  }
  const dir = join(root, ...REPLIES_DIR.split('/'))
  await fs.mkdir(dir, { recursive: true })
  const path = join(dir, `${safeName(`${rc.title} – from ${from}`, 100) || 'Reply'}.opentex`)
  await fs.writeFile(path, pack(info, zip))
  try {
    const d = JSON.parse(raw.replace(/^﻿/, ''))
    d.sentBack = info.date
    await fs.writeFile(join(root, ...REVIEW_COPY_FILE.split('/')), JSON.stringify(d) + '\n')
  } catch {
    /* the reply is made; only the date is missing */
  }
  return { path, changed, info }
}

// ---------- Reading a reply (your side) ----------

type Range = [number, number]

/** Do two changed ranges touch the same text? (An insertion counts only strictly inside the other range, or at the same point as another insertion.) */
export function overlaps(a: Range, b: Range): boolean {
  const [a0, a1] = a
  const [b0, b1] = b
  if (a0 === a1 && b0 === b1) return a0 === b0
  if (a0 === a1) return b0 < a0 && a0 < b1
  if (b0 === b1) return a0 < b0 && b0 < a1
  return a0 < b1 && b0 < a1
}

const delta = (h: Hunk): number => h.bTo - h.bFrom - (h.aTo - h.aFrom)

/** A position in the base text, in the other text (hunks: base → other, none containing p). end: p ends a range (text inserted right at p stays after it). */
export function mapPos(p: number, list: Hunk[], end = false): number {
  let d = 0
  for (const h of list) if (end ? h.aTo < p || (h.aTo === p && h.aFrom < h.aTo) : h.aTo <= p) d += delta(h)
  return p + d
}

/** The same hunks read the other way (other → base). */
const reverse = (list: Hunk[]): Hunk[] => list.map((h) => ({ aFrom: h.bFrom, aTo: h.bTo, bFrom: h.aFrom, bTo: h.aTo }))

/** Map a range of the base text through hunks; a range inside a changed part becomes that part's whole new text. */
function mapRange(r: Range, list: Hunk[]): Range {
  let [from, to] = r
  for (const h of list) {
    if (h.aFrom < from && from < h.aTo) from = h.aFrom
    if (h.aFrom < to && to < h.aTo) to = h.aTo
  }
  const a = mapPos(from, list)
  return [a, Math.max(a, mapPos(to, list, from !== to))]
}

const NUMBER = /\p{N}+(?:[.,]\p{N}+)*/gu
const WORD = /[\p{L}\p{N}_]+/gu

/** Where a number around p begins and ends in text (p strictly inside it), or null. */
function numberAround(text: string, p: number): [number, number] | null {
  const from = Math.max(0, p - 40)
  for (const m of text.slice(from, p + 40).matchAll(NUMBER)) {
    const s = from + m.index!
    const e = s + m[0].length
    if (s < p && p < e) return [s, e]
  }
  return null
}

/**
 * Changes as a person would mark them (shared/hunks.ts already works word by word): a change that
 * splits a number takes the whole number ("13.9" → "13.6", not "9" → "6"), and changes a word or
 * two apart in the same sentence are one change ("thinner films drift" → "the thinner film drifts").
 * Changes that cross a line break stay apart, as in hunks.ts.
 */
export function phraseHunks(list: Hunk[], a: string, b: string): Hunk[] {
  const grown = list.map((h) => {
    let { aFrom, aTo, bFrom, bTo } = h
    const left = Math.max(aFrom - (numberAround(a, aFrom)?.[0] ?? aFrom), bFrom - (numberAround(b, bFrom)?.[0] ?? bFrom))
    if (left > 0 && a.slice(aFrom - left, aFrom) === b.slice(bFrom - left, bFrom)) {
      aFrom -= left
      bFrom -= left
    }
    const right = Math.max((numberAround(a, aTo)?.[1] ?? aTo) - aTo, (numberAround(b, bTo)?.[1] ?? bTo) - bTo)
    if (right > 0 && a.slice(aTo, aTo + right) === b.slice(bTo, bTo + right)) {
      aTo += right
      bTo += right
    }
    return { aFrom, aTo, bFrom, bTo }
  })
  const apart = (h: Hunk): boolean => a.slice(h.aFrom, h.aTo).includes('\n') || b.slice(h.bFrom, h.bTo).includes('\n')
  const near = (gap: string): boolean => gap.length <= 40 && !gap.includes('\n') && !/[.!?;:]\s/.test(gap) && (gap.match(WORD)?.length ?? 0) <= 2
  const out: Hunk[] = []
  for (const h of grown) {
    const last = out[out.length - 1]
    if (last && (h.aFrom < last.aTo || h.bFrom < last.bTo)) {
      // (two changes grown into the same number)
      out[out.length - 1] = { aFrom: last.aFrom, aTo: Math.max(last.aTo, h.aTo), bFrom: last.bFrom, bTo: Math.max(last.bTo, h.bTo) }
    } else if (last && !apart(last) && !apart(h) && near(a.slice(last.aTo, h.aFrom))) {
      out[out.length - 1] = { aFrom: last.aFrom, aTo: h.aTo, bFrom: last.bFrom, bTo: h.bTo }
    } else out.push(h)
  }
  return out
}

const detId = (...parts: (string | number)[]): string => 's' + sha1(parts.join('\u0000')).slice(0, 16)

export interface ReplyInput {
  /** Your project folder. */
  root: string
  data: Uint8Array
  /** The Sent id it should answer. */
  sent: string
  /** Text of files open in the editor (unsaved edits included); the others are read from disk. */
  current?: Record<string, unknown>
  /** The reply file's name, for the review. */
  fileName: string
}

function readThreads(text: string | null): Thread[] {
  if (!text) return []
  try {
    const store = JSON.parse(text.replace(/^﻿/, '')) as { threads?: unknown }
    return Array.isArray(store.threads) ? (store.threads.filter((t) => t && typeof t === 'object' && typeof (t as Thread).id === 'string') as Thread[]) : []
  } catch {
    return []
  }
}

const sameReply = (a: Reply, b: Reply): boolean => a.author === b.author && a.text === b.text

export async function readReply(input: ReplyInput): Promise<ReplyResult> {
  let pkg: { info: PackageInfo; files: Record<string, Uint8Array> }
  try {
    pkg = openPackage(input.data)
  } catch (e) {
    return { ok: false, error: (e as Error).message }
  }
  const { info, files } = pkg
  if (info.kind !== 'reply') return { ok: false, error: 'This is a review copy someone sent you, not a reply: open it to review the paper.' }
  if (info.id !== input.sent) return { ok: false, error: 'This reply answers a different copy than the one chosen.' }
  const root = input.root
  const sentDir = join(root, ...SENT_DIR.split('/'))
  let record: SentRecord
  try {
    record = JSON.parse(await fs.readFile(join(sentDir, `${info.id}.json`), 'utf8')) as SentRecord
    if (!record || typeof record.files !== 'object') throw new Error()
  } catch {
    return { ok: false, error: 'OpenTex can’t find the copy you sent in this project (it keeps them in the .opentex/sent folder). Open the project you sent it from.' }
  }
  const who = info.from || record.to || 'Your coworker'
  const reviewId = newReviewId()
  const date = info.date || new Date().toISOString()
  const current = input.current ?? {}
  const textNow = async (rel: string): Promise<string | null> => {
    const live = current[rel]
    if (typeof live === 'string') return live
    if (!safeEntry(rel)) return null
    return fs.readFile(join(root, ...rel.split('/')), 'utf8').then((t) => t.replace(/^﻿/, '')).catch(() => null)
  }
  const theirs: Record<string, string> = {}
  for (const [rel, bytes] of Object.entries(files)) if (rel !== COMMENTS && !rel.startsWith('.opentex/') && isText(rel, bytes)) theirs[rel] = textOf(bytes)

  const suggestions: Suggestion[] = []
  const changedFiles: string[] = []
  const deleted: string[] = []
  const nowOf: Record<string, string | null> = {}
  const theirHunks: Record<string, Hunk[]> = {}
  const yourHunks: Record<string, Hunk[]> = {}
  const base = (s: Omit<Suggestion, 'review' | 'author' | 'date'>): Suggestion => ({ ...s, review: reviewId, author: who, date })

  for (const [file, sentText] of Object.entries(record.files)) {
    const their = theirs[file]
    if (their === undefined) {
      deleted.push(file)
      continue
    }
    const now = await textNow(file)
    nowOf[file] = now
    const rh = their === sentText ? [] : phraseHunks(hunks(sentText, their), sentText, their)
    theirHunks[file] = rh
    yourHunks[file] = now === null || now === sentText ? [] : hunks(sentText, now, { keepSpacing: true })
    if (!rh.length) continue
    changedFiles.push(file)
    if (now === null) {
      // The file is gone on your side: keep their changes as text to copy.
      for (const h of rh) {
        const was = sentText.slice(h.aFrom, h.aTo)
        const ins = their.slice(h.bFrom, h.bTo)
        suggestions.push(base({ id: detId(info.id, file, h.aFrom, h.aTo, was, ins), file, ...anchorAt(sentText, h.aFrom, h.aTo), insert: ins, status: 'unplaced', theirs: ins, was }))
      }
      continue
    }
    const oh = yourHunks[file]
    // Group their changes with the edits of yours that touch the same words: a group with any of yours is a conflict.
    const groups: { r: Hunk[]; o: Hunk[] }[] = []
    const seenO = new Set<number>()
    const seenR = new Set<number>()
    for (let i = 0; i < rh.length; i++) {
      if (seenR.has(i)) continue
      const g = { r: [] as Hunk[], o: [] as Hunk[] }
      const queue: ['r' | 'o', number][] = [['r', i]]
      seenR.add(i)
      while (queue.length) {
        const [kind, k] = queue.shift()!
        const h = kind === 'r' ? rh[k] : oh[k]
        ;(kind === 'r' ? g.r : g.o).push(h)
        const other = kind === 'r' ? oh : rh
        const seen = kind === 'r' ? seenO : seenR
        for (let j = 0; j < other.length; j++) {
          if (seen.has(j) || !overlaps([h.aFrom, h.aTo], [other[j].aFrom, other[j].aTo])) continue
          seen.add(j)
          queue.push([kind === 'r' ? 'o' : 'r', j])
        }
      }
      groups.push(g)
    }
    for (const g of groups) {
      if (!g.o.length) {
        const h = g.r[0]
        const quote = sentText.slice(h.aFrom, h.aTo)
        const ins = their.slice(h.bFrom, h.bTo)
        const from = mapPos(h.aFrom, oh)
        const to = h.aFrom === h.aTo ? from : mapPos(h.aTo, oh, true)
        if (now.slice(from, to) === quote) {
          suggestions.push(base({ id: detId(info.id, file, h.aFrom, h.aTo, quote, ins), file, ...anchorAt(now, from, to), insert: ins, status: 'pending' }))
          continue
        }
        // (not expected: the texts agree outside your edits) fall through as a conflict
        g.o.push({ aFrom: h.aFrom, aTo: h.aTo, bFrom: from, bTo: to })
      }
      const all = [...g.r, ...g.o]
      const a0 = Math.min(...all.map((h) => h.aFrom))
      const a1 = Math.max(...all.map((h) => h.aTo))
      if (a0 === a1) {
        // You both added text at the same place (the end of a section, say): theirs goes after yours,
        // unless it's the same text (or begins with yours: then only the rest is new).
        const after = mapPos(a0, oh)
        const yours = now.slice(mapPos(a0, oh, true), after)
        const added = their.slice(mapPos(a0, rh, true), mapPos(a0, rh))
        const ins = added.startsWith(yours) ? added.slice(yours.length) : added
        if (!ins.trim()) continue // you made the same change
        suggestions.push(base({ id: detId(info.id, file, a0, a1, '', ins), file, ...anchorAt(now, after, after), insert: ins, status: 'pending' }))
        continue
      }
      const [c0, c1] = mapRange([a0, a1], oh)
      const [t0, t1] = mapRange([a0, a1], rh)
      const yours = now.slice(c0, c1)
      const ins = their.slice(t0, t1)
      if (yours === ins) continue // you made the same change
      const was = sentText.slice(a0, a1)
      suggestions.push(base({ id: detId(info.id, file, a0, a1, was, ins), file, ...anchorAt(now, c0, c1), insert: ins, status: 'conflict', theirs: ins, was }))
    }
  }

  // Files they added (or pictures they changed): kept aside for you to look at, never put in your paper by themselves.
  const added: string[] = []
  const receivedRel = `${RECEIVED_DIR}/${info.id}`
  for (const [rel, bytes] of Object.entries(files)) {
    if (rel === COMMENTS || rel.startsWith('.opentex/') || rel in record.files) continue
    const mine = await fs.readFile(join(root, ...rel.split('/'))).catch(() => null)
    if (mine && sha1(new Uint8Array(mine)) === sha1(bytes)) continue
    const dest = resolve(root, ...receivedRel.split('/'), ...rel.split('/'))
    if (!dest.startsWith(resolve(root) + sep)) continue
    await fs.mkdir(resolve(dest, '..'), { recursive: true })
    await fs.writeFile(dest, bytes)
    added.push(rel)
  }

  // Comments: new threads, and new replies to yours.
  const comments: IncomingComment[] = []
  const theirThreads = readThreads(files[COMMENTS] ? textOf(files[COMMENTS]) : null)
  const baseIds = new Set(info.baseComments ?? [])
  const mineNow = readThreads(await fs.readFile(join(root, COMMENTS), 'utf8').catch(() => null))
  // The comments as you sent them (from the copy you sent, if it's still there), to tell new replies from old.
  let asSent: Thread[] = []
  const sentCopy = join(sentDir, info.id, record.file)
  if (existsSync(sentCopy)) {
    try {
      const sentFiles = openPackage(new Uint8Array(await fs.readFile(sentCopy))).files
      asSent = readThreads(sentFiles[COMMENTS] ? textOf(sentFiles[COMMENTS]) : null)
    } catch {
      /* compare with your comments as they are now */
    }
  }
  const placeComment = (t: Thread): Pick<IncomingComment, 'quote' | 'prefix' | 'suffix' | 'pos'> => {
    const now = nowOf[t.file] ?? null
    const anchor = { quote: t.quote ?? '', prefix: t.prefix ?? '', suffix: t.suffix ?? '', pos: typeof t.pos === 'number' ? t.pos : 0 }
    if (now === null) return anchor
    const r = locate(now, anchor)
    if (r) return anchorAt(now, r.from, r.to)
    // Not in your text as it is: find it in theirs and map it back through their changes, then yours.
    const their = theirs[t.file]
    const sentText = record.files[t.file]
    const inTheirs = their !== undefined ? locate(their, anchor) : null
    if (!inTheirs || sentText === undefined) return anchor
    const inSent = mapRange([inTheirs.from, inTheirs.to], reverse(theirHunks[t.file] ?? []))
    const [c0, c1] = mapRange(inSent, yourHunks[t.file] ?? [])
    return anchorAt(now, Math.min(c0, now.length), Math.min(c1, now.length))
  }
  for (const t of theirThreads) {
    if (typeof t.file !== 'string' || !safeEntry(t.file) || typeof t.text !== 'string') continue
    const replies = Array.isArray(t.replies) ? t.replies.filter((r) => r && typeof r.text === 'string') : []
    if (baseIds.has(t.id)) {
      // One of the comments you sent: only replies they added come back.
      const mine = mineNow.find((m) => m.id === t.id)
      const old = [...(asSent.find((m) => m.id === t.id)?.replies ?? []), ...(mine?.replies ?? [])]
      const fresh = replies.filter((r) => !old.some((o) => sameReply(o, r)))
      const resolvedNow = !!t.resolved && !!mine && !mine.resolved
      if (!fresh.length && !resolvedNow) continue
      if (mine) {
        const first = fresh[0]
        comments.push({ file: mine.file, quote: mine.quote, prefix: mine.prefix, suffix: mine.suffix, pos: mine.pos, author: first?.author || who, date: first?.date ?? date, text: first?.text ?? '', replies: fresh, thread: t.id, ...(resolvedNow ? { resolved: true } : {}) })
        continue
      }
      // You deleted it since: it comes back whole, with their replies.
    }
    // A comment they made and resolved still comes back, resolved, so the discussion isn't lost.
    comments.push({ file: t.file, ...placeComment(t), author: t.author || who, date: t.date || date, text: t.text, ...(replies.length ? { replies } : {}), ...(t.resolved ? { resolved: true } : {}) })
  }

  // The review, with a short report of what came back.
  const lines: string[] = []
  if (info.note) lines.push(`**Note from ${who}:** ${info.note}`)
  const list = (xs: string[]): string => xs.map((x) => `\`${x}\``).join(', ')
  if (changedFiles.length) lines.push(`${who} changed ${list(changedFiles)}.`)
  if (added.length) lines.push(`${who} added ${list(added)}. ${added.length === 1 ? 'It’s' : 'They’re'} saved in \`${receivedRel}/\`, not in your paper: copy what you want to keep.`)
  if (deleted.length) lines.push(`${who} deleted ${list(deleted)} from their copy (your ${deleted.length === 1 ? 'file is' : 'files are'} unchanged).`)
  const review: Review = { id: reviewId, author: who, kind: 'person', source: 'copy', date, file: input.fileName, sent: info.id, title: info.title || record.mainFile }
  if (lines.length) review.summary = lines.join('\n\n')
  const counts: ReturnCounts = {
    changes: suggestions.length,
    comments: comments.length,
    conflicts: suggestions.filter((s) => s.status === 'conflict').length,
    unplaced: suggestions.filter((s) => s.status === 'unplaced').length,
    formatting: false
  }
  return { ok: true, item: { version: 1, review, suggestions, comments }, counts }
}
