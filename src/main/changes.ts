// Suggested changes, main-process side: the inbox AI reviewers write to (.opentex/inbox/, see
// src/mcp/server.ts) and the setup details shown in Settings → AI reviewers.
// The page owns changes.opentex.json (it reads and writes it with file:read / file:write);
// this module only lists and removes inbox items, which the page merges in.
//
// IPC (preload: window.opentex.changes(op, ...args)):
//   changes:inboxList   → { name: string; item: InboxItem }[]   unreadable files are skipped (and left alone)
//   changes:inboxRemove (names: string[]) → void                after the page has merged them
//   changes:mcpInfo     → { command: string; args: string[]; env: Record<string,string>; claudeCode: string; desktopJson: string; ok: boolean; note?: string }
//   changes:guide       → { path: string; created: boolean }   creates .opentex/review-guide.md (a short template) if missing

import { app, ipcMain, IpcMainInvokeEvent } from 'electron'
import { existsSync, promises as fs } from 'fs'
import { basename, join } from 'path'
import { INBOX_DIR, InboxItem, parseInbox } from '../shared/changes'
import { Project } from './project'

export const REVIEW_GUIDE = '.opentex/review-guide.md'

const GUIDE_TEMPLATE = `# Notes for reviewers

AI reviewers connected to OpenTex read this file before every review, and follow it.
Write here what you'd tell a coworker before they review your paper.

## About the paper
- Target journal:
- Audience:
- Word limit:

## Style
- Spelling: US English
- Keep "we" for the authors.
- Figures are "Fig." in the text and "Figure" at the start of a sentence.

## Please don't
- Change the notation or the names of the methods.
- Rewrite whole paragraphs: suggest small edits, one sentence at a time.
`

/** Where the built MCP server is: next to the main process's own code, outside app.asar when packaged. */
function serverPath(): string {
  return join(__dirname, 'mcp.js').replace(/app\.asar([\\/])/, 'app.asar.unpacked$1')
}

const quote = (s: string): string => (/^[\w./:@%+=,-]+$/.test(s) ? s : process.platform === 'win32' ? `"${s.replace(/"/g, '\\"')}"` : `'${s.replace(/'/g, "'\\''")}'`)

export function mcpInfo(): { command: string; args: string[]; env: Record<string, string>; claudeCode: string; desktopJson: string; ok: boolean; note?: string } {
  const command = process.execPath
  const script = serverPath()
  const env = { ELECTRON_RUN_AS_NODE: '1' }
  const ok = existsSync(script)
  // Claude Code starts the server in the folder you run claude in, and the server reviews the paper
  // there, so one user-wide entry works for every paper.
  const claudeCode = `claude mcp add opentex --scope user --env ELECTRON_RUN_AS_NODE=1 -- ${quote(command)} ${quote(script)}`
  // Claude Desktop has no working folder of its own: say which paper with --project.
  const desktopJson = JSON.stringify({ mcpServers: { opentex: { command, args: [script, '--project', '/path/to/your/paper'], env } } }, null, 2)
  const note = ok
    ? app.isPackaged
      ? undefined
      : 'This is a development build: the command points at this copy of OpenTex’s source. Use the installed app’s Settings for a command that keeps working.'
    : 'The MCP server isn’t built yet (run npm run build).'
  return { command, args: [script], env, claudeCode, desktopJson, ok, ...(note ? { note } : {}) }
}

export function registerChangesIpc(need: (e: IpcMainInvokeEvent) => Project): void {
  ipcMain.handle('changes:inboxList', async (e): Promise<{ name: string; item: InboxItem }[]> => {
    const dir = need(e).abs(INBOX_DIR)
    let names: string[]
    try {
      names = (await fs.readdir(dir)).filter((n) => n.endsWith('.json')).sort()
    } catch {
      return [] // no inbox yet
    }
    const out: { name: string; item: InboxItem }[] = []
    for (const name of names) {
      try {
        const item = parseInbox(await fs.readFile(join(dir, name), 'utf8'))
        if (item) out.push({ name, item })
      } catch {
        // being written, or unreadable: leave it for later
      }
    }
    return out
  })

  ipcMain.handle('changes:inboxRemove', async (e, names: unknown) => {
    if (!Array.isArray(names)) return
    const dir = need(e).abs(INBOX_DIR)
    for (const n of names) {
      // Only plain file names of inbox items: never a path.
      if (typeof n !== 'string' || n !== basename(n) || n.startsWith('.') || !n.endsWith('.json')) continue
      await fs.rm(join(dir, n), { force: true }).catch(() => {})
    }
  })

  ipcMain.handle('changes:mcpInfo', () => mcpInfo())

  ipcMain.handle('changes:guide', async (e): Promise<{ path: string; created: boolean }> => {
    const p = need(e).abs(REVIEW_GUIDE)
    if (existsSync(p)) return { path: REVIEW_GUIDE, created: false }
    await fs.mkdir(join(p, '..'), { recursive: true })
    await fs.writeFile(p, GUIDE_TEMPLATE, { encoding: 'utf8', flag: 'wx' }).catch(() => {})
    return { path: REVIEW_GUIDE, created: true }
  })
}
