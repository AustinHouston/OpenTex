// OpenTex review copies: the native way to send a paper to a coworker who also has OpenTex.
// One .opentex file (a zip: review.json, a PackageInfo, plus files/<project path> for every
// file the paper needs to compile), sent by email like the Word file. They open it as a project
// of its own (a "review copy", .opentex/review-copy.json), where their edits are tracked; Send Back
// makes a reply .opentex file; dropping that on your window turns their edits into suggested
// changes, compared on the LaTeX source itself (no Word conversion), three-way against your
// current text. The work is in package-core.ts.
//
// IPC (preload: window.opentex.reviewPackage(op, ...args)):
//   rpkg:send     ({ to, mainFile, comments: boolean }) → { ok: true; sent: Sent; path: string; details: { files: number; bytes: number } } | { ok: false; error: string }
//                 saves .opentex/sent/<id>.json (SentRecord with via 'opentex', files = every text file as sent, lines {})
//                 and the file to share at .opentex/sent/<id>/<Title> – for <Name>.opentex. Share it with rword:share.
//                 The page saves first, records `sent` in changes.opentex.json and remembers the name.
//   rpkg:inspect  (path) → { info: PackageInfo; sent: Sent | null; files: number } | null     null: not an OpenTex review copy
//                 sent: for a reply, the copy it answers when it was sent from the open project
//                 path: absolute, or relative to the open project
//   rpkg:unpack   ({ path, parent? }) → { ok: true; root: string; existing: boolean } | { ok: false; error: string }
//                 a review copy: extract into a new folder "<Title> – from <Owner>" under parent (default: the
//                 usual new-project folder, Documents), write .opentex/review-copy.json; the page then opens root.
//                 existing: this copy was opened before, and root is that folder (nothing was written)
//   rpkg:sendBack ({ note? }) → { ok: true; path: string; changed: number } | { ok: false; error: string }
//                 in a review copy: the reply file, at .opentex/replies/<Title> – from <Reviewer>.opentex (share with rword:share)
//                 from = Settings → Author name, else the name it was sent to. The page saves first.
//   rpkg:import   ({ path, sent: string, current: Record<string,string> }) → same result as rword:import (ReturnResult):
//                 { ok: true; item: InboxItem; counts: { changes, comments, conflicts, unplaced, formatting: false } } | { ok: false; error }
//                 Suggestion ids are deterministic, so importing a later reply from the same copy doesn't repeat old ones.
//                 A comment with `thread` set adds `replies` (all of them new; `text` is the first) to your thread of that id.
//                 Files they added are saved in .opentex/received/<id>/ (named in the review's summary), never in the paper.
//   rpkg:choose   () → string | null                           an Open dialog for a returned file (.docx or .opentex)
//   rpkg:findProject (id) → string | null                      the recent project this copy was sent from (it has .opentex/sent/<id>.json)
//   rpkg:size     (path) → number                            the file's size in bytes (to warn before emailing a big one)
//   rpkg:saveCopy (path) → string | null                       a Save dialog (Desktop, else Downloads), then a copy of a file to share
//                 (a sent .docx or .opentex, or a reply; the same files rword:share takes) there; null: cancelled
//
// A .opentex file opened from Finder/Explorer (double-click) reaches the page as the 'open-package' event (path).

import { app, BrowserWindow, dialog, ipcMain, IpcMainInvokeEvent } from 'electron'
import { existsSync, promises as fs } from 'fs'
import { basename, extname, isAbsolute, join, resolve } from 'path'
import { CHANGES_FILE, parseChanges, Sent, SENT_DIR, SentRecord } from '../shared/changes'
import { Project } from './project'
import { allowedPath } from './send-word'
import { loadSettings, saveSettings } from './settings'
import { makeReply, makeReview, readPackageInfo, readReply, unpackReview } from './package-core'

const MAX_PACKAGE = 500 * 1024 * 1024
const ID = /^[A-Za-z0-9_-]{1,80}$/

async function readPackage(path: string): Promise<Uint8Array> {
  const st = await fs.stat(path)
  if (!st.isFile()) throw new Error('That isn’t a file.')
  if (st.size > MAX_PACKAGE) throw new Error('That file is too big to be an OpenTex review copy.')
  return new Uint8Array(await fs.readFile(path))
}

const errorOf = (e: unknown): string => (e instanceof Error ? e.message : String(e))

/** The copies sent from this project: changes.opentex.json first, the records in .opentex/sent as a fallback. */
async function sentCopy(project: Project, id: string): Promise<Sent | null> {
  if (!ID.test(id)) return null
  const fromStore = parseChanges(await fs.readFile(project.abs(CHANGES_FILE), 'utf8').catch(() => ''))?.sent.find((s) => s.id === id)
  if (fromStore) return fromStore
  try {
    const r = JSON.parse(await fs.readFile(project.abs(`${SENT_DIR}/${id}.json`), 'utf8')) as SentRecord
    return { id: r.id, to: r.to, date: r.date, file: r.file, ...(r.via ? { via: r.via } : {}) }
  } catch {
    return null
  }
}

export function registerReviewPackageIpc(need: (e: IpcMainInvokeEvent) => Project): void {
  const maybe = (e: IpcMainInvokeEvent): Project | null => {
    try {
      return need(e)
    } catch {
      return null
    }
  }
  const where = (e: IpcMainInvokeEvent, p: unknown): string | null => {
    if (typeof p !== 'string' || !p) return null
    if (isAbsolute(p)) return resolve(p)
    const project = maybe(e)
    return project ? project.abs(p) : null
  }

  ipcMain.handle('rpkg:send', async (e, req: { to?: string; mainFile?: string; comments?: boolean }) => {
    const project = need(e)
    try {
      const settings = await loadSettings()
      const r = await makeReview(project.root, { to: String(req?.to ?? ''), mainFile: String(req?.mainFile ?? ''), comments: !!req?.comments, from: settings.authorName ?? '', app: app.getVersion() })
      const sent: Sent = { id: r.record.id, to: r.record.to, date: r.record.date, file: r.record.file, via: 'opentex' }
      return { ok: true, sent, path: r.path, details: { files: r.files, bytes: r.bytes } }
    } catch (err) {
      return { ok: false, error: errorOf(err) }
    }
  })

  ipcMain.handle('rpkg:inspect', async (e, path: unknown) => {
    const p = where(e, path)
    if (!p || !existsSync(p)) return null
    let r
    try {
      r = readPackageInfo(await readPackage(p))
    } catch {
      return null
    }
    if (!r) return null
    const project = maybe(e)
    const sent = r.info.kind === 'reply' && project ? await sentCopy(project, r.info.id) : null
    return { info: r.info, sent, files: r.files }
  })

  ipcMain.handle('rpkg:unpack', async (_e, req: { path?: string; parent?: string }) => {
    try {
      const path = typeof req?.path === 'string' && isAbsolute(req.path) ? req.path : null
      if (!path) return { ok: false, error: 'OpenTex couldn’t find that file.' }
      const parent = typeof req?.parent === 'string' && isAbsolute(req.parent) ? req.parent : app.getPath('documents')
      const r = await unpackReview(await readPackage(path), parent)
      // Show it under Open Recent, as opening a folder does.
      const recent = ((await loadSettings()).recentProjects ?? []).filter((x) => x !== r.root && existsSync(x))
      await saveSettings({ recentProjects: [r.root, ...recent].slice(0, 12) }).catch(() => {})
      return { ok: true, root: r.root, existing: r.existing }
    } catch (err) {
      return { ok: false, error: errorOf(err) }
    }
  })

  ipcMain.handle('rpkg:sendBack', async (e, req: { note?: string }) => {
    const project = need(e)
    try {
      const settings = await loadSettings()
      const r = await makeReply(project.root, { from: settings.authorName ?? '', note: typeof req?.note === 'string' ? req.note : '', app: app.getVersion() })
      return { ok: true, path: r.path, changed: r.changed }
    } catch (err) {
      return { ok: false, error: errorOf(err) }
    }
  })

  ipcMain.handle('rpkg:import', async (e, req: { path?: string; sent?: string; current?: Record<string, unknown> }) => {
    const project = need(e)
    try {
      const p = where(e, req?.path)
      if (!p || !existsSync(p)) return { ok: false, error: 'OpenTex couldn’t find that file.' }
      return await readReply({ root: project.root, data: await readPackage(p), sent: String(req?.sent ?? ''), current: req?.current && typeof req.current === 'object' ? req.current : {}, fileName: basename(p) })
    } catch (err) {
      return { ok: false, error: `OpenTex couldn’t read the reply (${errorOf(err)}).` }
    }
  })

  ipcMain.handle('rpkg:choose', async (e) => {
    const win = BrowserWindow.fromWebContents(e.sender)
    const opts = { title: 'Open a returned file', properties: ['openFile' as const], filters: [{ name: 'Returned copies', extensions: ['docx', 'opentex'] }] }
    const r = win ? await dialog.showOpenDialog(win, opts) : await dialog.showOpenDialog(opts)
    return r.canceled ? null : (r.filePaths[0] ?? null)
  })

  /** The file to share is in the hidden .opentex folder: a copy anywhere you like, to attach by hand. */
  ipcMain.handle('rpkg:saveCopy', async (e, path: unknown) => {
    const p = allowedPath(need(e), path)
    if (!p) throw new Error('That file can’t be saved from here.')
    let dir = app.getPath('downloads')
    try {
      if (existsSync(app.getPath('desktop'))) dir = app.getPath('desktop')
    } catch {
      /* no Desktop folder: Downloads */
    }
    const win = BrowserWindow.fromWebContents(e.sender)
    const ext = extname(p).slice(1).toLowerCase()
    const opts = { title: 'Save a Copy', buttonLabel: 'Save', defaultPath: join(dir, basename(p)), filters: [{ name: ext === 'docx' ? 'Word document' : 'OpenTex file', extensions: [ext] }] }
    const r = win ? await dialog.showSaveDialog(win, opts) : await dialog.showSaveDialog(opts)
    if (r.canceled || !r.filePath) return null
    const out = extname(r.filePath).toLowerCase() === `.${ext}` ? r.filePath : `${r.filePath}.${ext}`
    if (resolve(out) !== p) await fs.copyFile(p, out)
    return out
  })

  ipcMain.handle('rpkg:size', async (e, path: unknown) => {
    const p = allowedPath(need(e), path)
    if (!p) throw new Error('That file can’t be read from here.')
    return (await fs.stat(p)).size
  })

  ipcMain.handle('rpkg:findProject', async (_e, id: unknown) => {
    if (typeof id !== 'string' || !ID.test(id)) return null
    for (const root of (await loadSettings()).recentProjects ?? []) if (existsSync(join(root, ...SENT_DIR.split('/'), `${id}.json`))) return root
    return null
  })
}
