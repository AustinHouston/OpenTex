// Send to Coworker: a Word copy of the paper with Track Changes on, hidden line bookmarks
// (_ot<n>) and the docVar OpenTexSent=<id>, so the reply can be matched to your source.
// Saves .opentex/sent/<id>.docx and <id>.json (a SentRecord) and opens the share menu / Outlook.
// The work is in send-word.ts (and word-export.ts, which makes the Word file).
//
// IPC (preload: window.opentex.reviewWord(op, ...args)):
//   rword:send   ({ to, mainFile, comments: ExportComment[] })
//                → { ok: true; sent: Sent; path: string; details: { comments, commentsMissed, figures, missingFigures, citations, lines, bookmarks } }
//                | { ok: false; error: string; log?: string }
//                Progress lines arrive on 'tex:progress', as for Export to Word. The page saves first,
//                records `sent` in changes.opentex.json and remembers the name in Settings.coworkers.
//   rword:share  (path) → 'share' | 'outlook' | 'folder'      Mac share menu, Windows Outlook with the file attached, or the folder
//                (a sent .docx or .opentex in .opentex/sent/, or a reply .opentex in .opentex/replies/)
//   rword:reveal (path) → boolean                            show it in Finder / Explorer: a file in .opentex/sent/ or in the project; false for other paths

import { BrowserWindow, ipcMain, IpcMainInvokeEvent, shell } from 'electron'
import { Project } from './project'
import { allowedPath, sendToCoworker, SendRequest, shareFile } from './send-word'

export function registerReviewWordIpc(need: (e: IpcMainInvokeEvent) => Project): void {
  ipcMain.handle('rword:send', async (e, req: SendRequest) => {
    const project = need(e)
    try {
      return await sendToCoworker(project, req ?? ({} as SendRequest), (line) => !e.sender.isDestroyed() && e.sender.send('tex:progress', line))
    } catch (err) {
      return { ok: false, error: `OpenTex couldn’t make the Word copy (${(err as Error).message}).` }
    }
  })
  ipcMain.handle('rword:share', async (e, path: unknown) => {
    const p = allowedPath(need(e), path)
    if (!p) throw new Error('That file can’t be shared from here.')
    return shareFile(p, BrowserWindow.fromWebContents(e.sender))
  })
  ipcMain.handle('rword:reveal', (e, path: unknown) => {
    const p = allowedPath(need(e), path, true)
    if (!p) return false
    shell.showItemInFolder(p)
    return true
  })
}
