// Open a Returned Word File: recognise a coworker's reply (docVar OpenTexSent, or the closest sent
// copy by content), convert the copy you sent and their reply the same way with Pandoc, and turn
// the differences into suggested changes anchored in your current source (src/main/word-return.ts).
//
// IPC (preload: window.opentex.reviewWord(op, ...args)):
//   rword:choose  → string | null                        an Open dialog for a .docx
//   rword:inspect (path) → { sent: Sent | null; guess: Sent | null; to?: string; title?: string }
//                                                        which sent copy it answers (null: not one of ours)
//   rword:import  ({ path, sent: string, current: Record<string,string> }) → ReturnResult
//      current: the text of each open .tex file as it is in the editor (unsaved edits included); others are read from disk
//   ReturnResult = { ok: true; item: InboxItem; counts: { changes; comments; conflicts; unplaced; formatting: boolean } }
//                | { ok: false; error: string; log?: string }
// Nothing here writes to the project: the page merges the item into changes.opentex.json.

import { app, BrowserWindow, dialog, ipcMain, IpcMainInvokeEvent } from 'electron'
import { existsSync, promises as fs } from 'fs'
import { tmpdir } from 'os'
import { basename, isAbsolute, join, resolve } from 'path'
import { CHANGES_FILE, InboxItem, newReviewId, parseChanges, Sent, SENT_DIR, SentRecord } from '../shared/changes'
import { Docx, readDocx, sentIdOf, text, withLineMarkers, writeDocx } from './docx'
import { convertForReview, findPandoc } from './pandoc'
import type { Project } from './project'
import { readReturn, ReturnCounts } from './word-return'

export type ReturnResult = { ok: true; item: InboxItem; counts: ReturnCounts } | { ok: false; error: string; log?: string }

const MAX_DOCX = 300 * 1024 * 1024
const ID = /^[A-Za-z0-9_-]{1,80}$/

const where = (project: Project, p: string): string => (isAbsolute(p) ? resolve(p) : project.abs(p))

async function readWord(path: string): Promise<Docx> {
  const st = await fs.stat(path)
  if (st.size > MAX_DOCX) throw new Error('This Word file is too big to compare.')
  return readDocx(new Uint8Array(await fs.readFile(path)))
}

/** The copy sent with this id, from .opentex/sent/<id>.json. */
export async function loadRecord(project: Project, id: string): Promise<SentRecord | null> {
  if (!ID.test(id)) return null
  try {
    const r = JSON.parse(await fs.readFile(project.abs(`${SENT_DIR}/${id}.json`), 'utf8')) as SentRecord
    if (!r || typeof r !== 'object' || !r.files || typeof r.files !== 'object' || !r.lines || typeof r.mainFile !== 'string') return null
    return { ...r, id }
  } catch {
    return null
  }
}

/** Everything sent from this project: the list in changes.opentex.json, and any record in .opentex/sent/ it doesn't have. */
async function sentList(project: Project): Promise<Sent[]> {
  const out = new Map<string, Sent>()
  const changes = parseChanges(await fs.readFile(project.abs(CHANGES_FILE), 'utf8').catch(() => ''))
  for (const s of changes?.sent ?? []) out.set(s.id, s)
  for (const name of await fs.readdir(project.abs(SENT_DIR)).catch(() => [] as string[])) {
    const id = name.replace(/\.json$/, '')
    if (!name.endsWith('.json') || out.has(id)) continue
    const r = await loadRecord(project, id)
    if (r) out.set(id, { id, to: String(r.to ?? ''), date: String(r.date ?? ''), file: String(r.file ?? '') })
  }
  return [...out.values()]
}

/** The words of a Word file's body (deleted text not included), for guessing which copy it is. */
function docxWords(files: Docx): Set<string> {
  const xml = text(files, 'word/document.xml') ?? ''
  const words = new Set<string>()
  for (const m of xml.matchAll(/<w:t(?:\s[^>]*)?>([^<]*)<\/w:t>/g)) for (const w of m[1].toLowerCase().match(/[\p{L}\p{N}]{3,}/gu) ?? []) words.add(w)
  return words
}

function similarity(a: Set<string>, b: Set<string>): number {
  if (!a.size || !b.size) return 0
  let both = 0
  for (const w of a) if (b.has(w)) both++
  return both / (a.size + b.size - both)
}

export async function inspectReturned(project: Project, path: string): Promise<{ sent: Sent | null; guess: Sent | null; to?: string; title?: string }> {
  const files = await readWord(where(project, path))
  const title = /<dc:title>([^<]*)<\/dc:title>/.exec(text(files, 'docProps/core.xml') ?? '')?.[1]?.trim() || undefined
  const list = await sentList(project)
  const id = sentIdOf(files)
  if (id && (await loadRecord(project, id))) {
    const sent = list.find((s) => s.id === id) ?? null
    return { sent, guess: null, to: sent?.to, title }
  }
  // No id (Google Docs and some other editors drop it): the sent copy whose words are closest.
  const words = docxWords(files)
  const scored: { s: Sent; score: number }[] = []
  for (const s of list) {
    const p = project.abs(`${SENT_DIR}/${s.id}.docx`)
    if (!ID.test(s.id) || !existsSync(p)) continue
    const theirs = await readWord(p).catch(() => null)
    if (theirs) scored.push({ s, score: similarity(words, docxWords(theirs)) })
  }
  scored.sort((a, b) => b.score - a.score)
  const best = scored[0]
  const clear = best && best.score >= 0.5 && (scored.length < 2 || best.score - scored[1].score >= 0.1)
  return { sent: null, guess: clear ? best.s : null, to: clear ? best.s.to : undefined, title }
}

export async function importReturned(project: Project, req: { path: string; sent: string; current?: Record<string, unknown> }, pandoc: string | null): Promise<ReturnResult> {
  if (!pandoc) return { ok: false, error: 'Pandoc isn’t installed, so OpenTex can’t read Word files yet.' }
  const record = await loadRecord(project, String(req.sent ?? ''))
  if (!record) return { ok: false, error: 'OpenTex can’t find the copy you sent in this project (it keeps them in the .opentex/sent folder). Open the project you sent it from.' }
  const sentDocx = project.abs(`${SENT_DIR}/${record.id}.docx`)
  if (!existsSync(sentDocx)) return { ok: false, error: 'The Word file you sent is missing from the .opentex/sent folder, so there’s nothing to compare the reply with.' }
  let back: Docx
  let sent: Docx
  try {
    back = await readWord(where(project, String(req.path ?? '')))
    sent = await readWord(sentDocx)
  } catch (e) {
    return { ok: false, error: `OpenTex couldn’t open the Word file: ${(e as Error).message}` }
  }
  const tmp = await fs.mkdtemp(join(tmpdir(), 'opentex-return-'))
  try {
    await fs.writeFile(join(tmp, 'sent.docx'), writeDocx(withLineMarkers(sent).files))
    await fs.writeFile(join(tmp, 'back.docx'), writeDocx(withLineMarkers(back).files))
    const [a, b] = await Promise.all([convertForReview(pandoc, join(tmp, 'sent.docx'), tmp), convertForReview(pandoc, join(tmp, 'back.docx'), tmp)])
    if (!a.ok || !b.ok) return { ok: false, error: 'Pandoc couldn’t read the Word file.', log: (!a.ok ? a.log : '') + (!b.ok ? b.log : '') }
    const current: Record<string, string | null> = {}
    for (const file of Object.keys(record.files)) {
      const live = req.current?.[file]
      current[file] = typeof live === 'string' ? live : await fs.readFile(project.abs(file), 'utf8').catch(() => null)
    }
    const doc = text(back, 'word/document.xml') ?? ''
    const r = readReturn({
      record,
      sent: a.doc,
      back: b.doc,
      current,
      reviewId: newReviewId(),
      date: new Date().toISOString(),
      file: basename(String(req.path)),
      formatting: /<w:(?:rPrChange|pPrChange)\b/.test(doc)
    })
    return { ok: true, ...r }
  } catch (e) {
    return { ok: false, error: `OpenTex couldn’t compare the Word file with the copy you sent: ${(e as Error).message}` }
  } finally {
    await fs.rm(tmp, { recursive: true, force: true }).catch(() => {})
  }
}

export function registerReviewReturnIpc(need: (e: IpcMainInvokeEvent) => Project): void {
  ipcMain.handle('rword:choose', async (e) => {
    const win = BrowserWindow.fromWebContents(e.sender)
    const opts = {
      title: 'Open a Returned Word File',
      buttonLabel: 'Review Changes',
      defaultPath: app.getPath('downloads'),
      filters: [{ name: 'Word document', extensions: ['docx'] }],
      properties: ['openFile' as const]
    }
    const r = win ? await dialog.showOpenDialog(win, opts) : await dialog.showOpenDialog(opts)
    return r.canceled || !r.filePaths[0] ? null : r.filePaths[0]
  })
  ipcMain.handle('rword:inspect', async (e, path: string) => inspectReturned(need(e), String(path ?? '')))
  ipcMain.handle('rword:import', async (e, req: { path: string; sent: string; current?: Record<string, unknown> }) => {
    const project = need(e)
    return importReturned(project, req && typeof req === 'object' ? req : { path: '', sent: '' }, await findPandoc())
  })
}
