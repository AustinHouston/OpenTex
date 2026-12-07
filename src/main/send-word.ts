// Send to Coworker: make the Word copy (exportWord with line bookmarks, Track Changes on and the
// copy's id), keep what was sent in .opentex/sent/ so the reply can be matched to the source on
// any computer, and hand the file to the share menu or Outlook. Nothing is sent by OpenTex itself.
//
// In the project folder:
//   .opentex/sent/<id>.docx              the Word file exactly as sent
//   .opentex/sent/<id>.json              a SentRecord: the sources as sent and where each line bookmark is
//   .opentex/sent/<id>/<friendly>.docx   the same bytes under a name the coworker sees, e.g. "Timing paper – for Jane.docx"

import { BrowserWindow, ShareMenu, shell } from 'electron'
import { execFile, spawn } from 'child_process'
import { existsSync, promises as fs } from 'fs'
import { basename, join, resolve, sep } from 'path'
import type { Project } from './project'
import { exportWord, ExportComment, WordExportResult } from './word-export'
import { SENT_DIR, Sent, SentRecord } from '../shared/changes'

export interface SendRequest {
  to: string
  mainFile: string
  comments: ExportComment[]
}

export type SendResult =
  | {
      ok: true
      sent: Sent
      path: string // the friendly copy, to share
      /** For the page's report: comments placed, figures, citations, and how many lines were marked. */
      details: Pick<WordExportResult, 'comments' | 'commentsMissed' | 'figures' | 'missingFigures' | 'citations'> & { lines: number; bookmarks: number }
    }
  | { ok: false; error: string; log?: string }

export const newSentId = (): string => `w${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`

/** A name safe on Windows and macOS: no path characters, no trailing dots or spaces, not too long. */
export function safeName(s: string, max = 80): string {
  let out = s
    .replace(/[\\/:*?"<>|\x00-\x1f]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
  if (out.length > max) out = out.slice(0, max).replace(/\s+\S*$/, '') || out.slice(0, max)
  return out.replace(/[. ]+$/, '')
}

/** The paper's \title in plain words, or null. */
export function paperTitle(mainText: string): string | null {
  const body = mainText.replace(/(^|[^\\])%.*$/gm, '$1')
  const at = body.search(/\\title\s*(\[[^\]]*\])?\s*\{/)
  if (at < 0) return null
  let i = body.indexOf('{', at)
  const start = i + 1
  let depth = 0
  for (; i < body.length; i++) {
    if (body[i] === '\\') {
      i++
      continue
    }
    if (body[i] === '{') depth++
    else if (body[i] === '}' && --depth === 0) break
  }
  const raw = body.slice(start, i)
  const plain = raw
    .replace(/\\\\(\[[^\]]*\])?/g, ' ')
    .replace(/\\(thanks|footnote|label)\s*\{[^{}]*\}/g, '')
    .replace(/\\(LaTeX|TeX)\b(\{\})?/g, '$1')
    .replace(/\\&/g, '&')
    .replace(/~/g, ' ')
    .replace(/\\[A-Za-z@]+\*?/g, '')
    .replace(/[{}$]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
  return plain || null
}

/** "Timing paper – for Jane.docx" */
export function friendlyName(title: string, to: string): string {
  const t = safeName(title, 60) || 'Paper'
  const who = safeName(to, 40)
  return `${who ? `${t} – for ${who}` : t}.docx`
}

export async function sendToCoworker(project: Project, req: SendRequest, log: (line: string) => void): Promise<SendResult> {
  const to = String(req.to ?? '').trim().slice(0, 100)
  if (!to) return { ok: false, error: 'Type the name of the person you’re sending it to.' }
  const mainFile = String(req.mainFile ?? '')
  if (!mainFile) return { ok: false, error: 'OpenTex couldn’t tell which .tex file is the main one.' }
  const id = newSentId()
  const dir = project.abs(SENT_DIR)
  await fs.mkdir(join(dir, id), { recursive: true })
  const docx = join(dir, `${id}.docx`)
  const comments = Array.isArray(req.comments) ? req.comments : []
  const r = await exportWord(project, mainFile, docx, comments, log, { send: { id } })
  if (!r.ok || !r.sent) {
    await fs.rm(join(dir, id), { recursive: true, force: true }).catch(() => {})
    await fs.rm(docx, { force: true }).catch(() => {})
    return { ok: false, error: r.error ?? 'OpenTex couldn’t make the Word file.', log: r.log }
  }
  const mainText = r.sent.files[mainFile] ?? (await fs.readFile(project.abs(mainFile), 'utf8').catch(() => ''))
  const file = friendlyName(paperTitle(mainText) ?? basename(project.root), to)
  const path = join(dir, id, file)
  await fs.copyFile(docx, path)
  const date = new Date().toISOString()
  const record: SentRecord = { id, to, date, file, mainFile, files: r.sent.files, lines: r.sent.lines, comments: comments.length > 0 }
  await fs.writeFile(join(dir, `${id}.json`), JSON.stringify(record) + '\n')
  return {
    ok: true,
    sent: { id, to, date, file },
    path,
    details: { comments: r.comments, commentsMissed: r.commentsMissed, figures: r.figures, missingFigures: r.missingFigures, citations: r.citations, lines: Object.keys(r.sent.lines).length, bookmarks: r.sent.bookmarks }
  }
}

// ---------- Handing the file over ----------

/** Paths a page may ask to share or show: a copy in the project's sent folder (.docx or an OpenTex review copy), a reply
 *  made in a review copy (.opentex/replies/*.opentex), or, to reveal, anything in the project. */
export function allowedPath(project: Project, path: unknown, anyInProject = false): string | null {
  if (typeof path !== 'string' || !path) return null
  const p = resolve(path)
  const sent = resolve(project.abs(SENT_DIR))
  const replies = resolve(project.abs('.opentex/replies'))
  const inSent = p.startsWith(sent + sep) && /\.(docx|opentex)$/i.test(p)
  const inReplies = p.startsWith(replies + sep) && /\.opentex$/i.test(p)
  const inProject = p === project.root || p.startsWith(project.root + sep)
  if (!(inSent || inReplies || (anyInProject && inProject))) return null
  return existsSync(p) ? p : null
}

const regQuery = (key: string): Promise<string | null> =>
  new Promise((done) => {
    execFile('reg', ['query', key, '/ve'], { windowsHide: true, timeout: 5000 }, (err, out) => {
      if (err) return done(null)
      const m = /REG_(?:EXPAND_)?SZ\s+(.+)$/m.exec(String(out))
      done(m ? m[1].trim() : null)
    })
  })

/** Classic Outlook (outlook.exe), which can start an email with a file attached. New Outlook can't, and isn't found here. */
async function findOutlook(): Promise<string | null> {
  const keys = ['HKCU', 'HKLM', 'HKLM\\SOFTWARE\\WOW6432Node'].map((h) => `${h.includes('\\') ? h : `${h}\\SOFTWARE`}\\Microsoft\\Windows\\CurrentVersion\\App Paths\\OUTLOOK.EXE`)
  for (const key of keys) {
    const v = await regQuery(key)
    if (!v) continue
    const exe = v.replace(/^"|"$/g, '').replace(/%([^%]+)%/g, (all, name: string) => process.env[name] ?? all)
    if (existsSync(exe)) return exe
  }
  return null
}

/** Mac: the share menu (Mail, Outlook, Messages, AirDrop…). Windows: a new Outlook email with the file attached. Otherwise: the file in its folder. */
export async function shareFile(path: string, win: BrowserWindow | null): Promise<'share' | 'outlook' | 'folder'> {
  if (process.platform === 'darwin' && win) {
    try {
      new ShareMenu({ filePaths: [path] }).popup({ window: win })
      return 'share'
    } catch {
      /* no share menu: show the file instead */
    }
  }
  if (process.platform === 'win32') {
    const outlook = await findOutlook()
    if (outlook) {
      const started = await new Promise<boolean>((done) => {
        try {
          const child = spawn(outlook, ['/a', path], { detached: true, stdio: 'ignore', windowsHide: false })
          child.once('error', () => done(false))
          child.once('spawn', () => {
            child.unref()
            done(true)
          })
        } catch {
          done(false)
        }
      })
      if (started) return 'outlook'
    }
  }
  shell.showItemInFolder(path)
  return 'folder'
}
