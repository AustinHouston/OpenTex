import { app, BrowserWindow, dialog, ipcMain, IpcMainEvent, IpcMainInvokeEvent, Menu, MenuItemConstructorOptions, shell } from 'electron'
import { execFile } from 'child_process'
import { existsSync, promises as fs } from 'fs'
import { userInfo } from 'os'
import { basename, dirname, join } from 'path'
import { Engine, ProjectConfig, Settings } from '../shared/types'
import { Project } from './project'
import { cancelCompile, compile, detectTex, outputPdf } from './tex'
import { gitStatus, synctexForward, synctexInverse } from './extras'
import { builtinPluginsDir, listPlugins, pluginStorageGet, pluginStorageSet, registerPluginScheme, servePlugins, userPluginsDir } from './plugins'
import { cancelPandoc, findPandoc, importWord, installPandoc, pandocVersion } from './pandoc'
import { cancelTinyTex, installMissing, installPackages, installTinyTex, isTinyTex, notFound } from './tinytex'
import { loadSettings, loadUserThemes, saveSettings, settingsPath, themesDir } from './settings'
import { noteWrite, registerHistoryIpc } from './history'
import { editMenu, registerFileOpsIpc } from './fileops'
import { registerPasteIpc } from './paste'
import { registerWordExportIpc } from './word-export'
import { registerReviewPdfIpc } from './review-pdf'
import { registerChangesIpc } from './changes'
import { registerReviewWordIpc } from './review-word'
import { registerReviewReturnIpc } from './review-return'
import { registerReviewPackageIpc } from './review-package'
import { checkForUpdatesInBackground, registerUpdateIpc } from './updates'
import { registerDoiIpc } from './doi'
import { registerStacksIpc } from './stacks'
import { registerFeedbackIpc } from './feedback'
import { registerLivePreviewIpc } from './live-preview'

registerPluginScheme()

// Each window works in its own folder, like VS Code.
interface WindowCtx {
  win: BrowserWindow
  project: Project | null
  forceClose: boolean
  /** The page has started and is listening for menu actions; until then they wait in `queue`. */
  ready: boolean
  queue: (() => void)[]
}
const windows = new Map<number, WindowCtx>() // keyed by webContents id

type Ev = IpcMainInvokeEvent | IpcMainEvent
const ctxOf = (e: Ev): WindowCtx | undefined => windows.get(e.sender.id)
const winOf = (e: Ev): BrowserWindow => ctxOf(e)!.win
function need(e: Ev): Project {
  const p = ctxOf(e)?.project
  if (!p) throw new Error('No project folder is open')
  return p
}

export const templatesDir = (): string => (app.isPackaged ? join(process.resourcesPath, 'templates') : join(app.getAppPath(), 'templates'))

function createWindow(openFolder?: string): BrowserWindow {
  const focused = BrowserWindow.getFocusedWindow()
  const win = new BrowserWindow({
    width: 1400,
    height: 900,
    minWidth: 700,
    minHeight: 400,
    title: 'OpenTex',
    show: false,
    // Cascade new windows a little so they don't stack exactly.
    ...(focused ? { x: focused.getBounds().x + 30, y: focused.getBounds().y + 30 } : {}),
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true
    }
  })
  const ctx: WindowCtx = { win, project: null, forceClose: false, ready: false, queue: [] }
  const id = win.webContents.id
  windows.set(id, ctx)
  win.once('ready-to-show', () => win.show())
  // Keep the folder name in the title bar instead of the page's <title>.
  win.on('page-title-updated', (e) => e.preventDefault())
  // A reload (after a crash, say) starts the page over: hold menu actions until it says it's ready again.
  win.webContents.on('did-start-loading', () => (ctx.ready = false))
  // Open external links in the user's browser, never inside the app.
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:/.test(url)) shell.openExternal(url)
    return { action: 'deny' }
  })
  // Spelling suggestions and the right-click position go to the page, which draws its own menu.
  win.webContents.on('context-menu', (_e, p) => {
    win.webContents.send('context-menu', { misspelled: p.misspelledWord, suggestions: p.dictionarySuggestions.slice(0, 6) })
  })
  win.on('close', (e) => {
    // Ask the page whether there are unsaved changes first.
    if (!ctx.forceClose) {
      e.preventDefault()
      win.webContents.send('app:before-close')
    }
  })
  // If the page crashes, log why and bring it back instead of leaving a blank window.
  win.webContents.on('render-process-gone', (_e, d) => {
    console.error(`[opentex] window ${id} renderer gone: ${d.reason} (exit ${d.exitCode})`)
    if (d.reason !== 'clean-exit' && !win.isDestroyed()) win.reload()
  })
  win.on('closed', () => {
    ctx.project?.close()
    windows.delete(id)
  })
  const query = openFolder ? { open: openFolder } : undefined
  if (process.env.ELECTRON_RENDERER_URL) {
    const url = new URL(process.env.ELECTRON_RENDERER_URL)
    if (openFolder) url.searchParams.set('open', openFolder)
    win.loadURL(url.toString())
  } else win.loadFile(join(__dirname, '../renderer/index.html'), { query })
  return win
}

// Quitting asks each window about unsaved changes, which stops the quit while it asks. Once a window
// says it's fine, carry on quitting; if the user chooses Cancel, stop. Without this, Quit closed the
// windows but left OpenTex running with none open (on a Mac).
let quitting = false
app.on('before-quit', () => (quitting = true))
ipcMain.on('app:close-ok', (e) => {
  const ctx = ctxOf(e)
  if (!ctx) return
  ctx.forceClose = true
  ctx.win.close()
  if (quitting) setImmediate(() => app.quit())
})
ipcMain.on('app:close-cancel', () => (quitting = false))

/** Progress lines for the window that started a long job; dropped once that window is closed. */
const progressTo = (wc: Electron.WebContents) => (line: string): void => {
  if (!wc.isDestroyed()) wc.send('tex:progress', line)
}

// The page says it has finished starting and is listening; run the menu actions that were waiting.
ipcMain.on('app:ready', (e) => {
  const ctx = ctxOf(e)
  if (!ctx) return
  ctx.ready = true
  for (const go of ctx.queue.splice(0)) go()
})

/** Send a menu action to the focused window (creating one if none is open). A window that is still
 *  starting gets it once its page is listening, so the action isn't lost (e.g. Open Recent with no
 *  window open on a Mac). */
function send(action: string, ...args: unknown[]): void {
  const w = BrowserWindow.getFocusedWindow() ?? BrowserWindow.getAllWindows()[0] ?? createWindow()
  const ctx = windows.get(w.webContents.id)
  const go = (): void => {
    if (!w.isDestroyed()) w.webContents.send('menu', action, ...args)
  }
  if (!ctx || ctx.ready) go()
  else ctx.queue.push(go)
}

async function recentProjects(): Promise<string[]> {
  return ((await loadSettings()).recentProjects ?? []).filter((p) => existsSync(p))
}

/** Turn a plugin on or off everywhere (from the Plugins menu). */
async function setPluginEnabled(id: string, on: boolean): Promise<void> {
  const off = new Set((await loadSettings()).disabledPlugins ?? [])
  if (on) off.delete(id)
  else off.add(id)
  const s = await saveSettings({ disabledPlugins: [...off] })
  for (const c of windows.values()) if (!c.win.isDestroyed()) c.win.webContents.send('settings:changed', s, { enabledPlugin: on ? id : null })
  buildMenu()
}

async function buildMenu(): Promise<void> {
  const isMac = process.platform === 'darwin'
  const recent = await recentProjects()
  const plugins = await listPlugins()
  const disabled = new Set((await loadSettings()).disabledPlugins ?? [])
  const template: MenuItemConstructorOptions[] = [
    ...(isMac ? [{ role: 'appMenu' as const }] : []),
    {
      label: 'File',
      submenu: [
        { label: 'New Window', accelerator: 'CmdOrCtrl+Shift+N', click: () => createWindow() },
        { label: 'New Project…', click: () => send('new-project') },
        { label: 'New File…', accelerator: 'CmdOrCtrl+N', click: () => send('new-file') },
        { type: 'separator' },
        { label: 'Open Folder…', accelerator: 'CmdOrCtrl+O', click: () => send('open-folder') },
        { label: 'Open Folder in New Window…', click: () => openFolderInNewWindow() },
        {
          label: 'Open Recent',
          submenu: recent.length
            ? [
                ...recent.map((p): MenuItemConstructorOptions => ({ label: p.replace(app.getPath('home'), '~'), click: () => send('open-path', p) })),
                { type: 'separator' },
                { label: 'Clear Recent', click: async () => (await saveSettings({ recentProjects: [] }), buildMenu()) }
              ]
            : [{ label: 'No recent folders', enabled: false }]
        },
        { label: 'Open the Example Paper', click: () => send('open-example') },
        { type: 'separator' },
        { label: 'Import Word Document…', click: () => send('import-word') },
        { label: 'Export to Word…', click: () => send('export-word') },
        { label: 'Export Review PDF…', click: () => send('export-review') },
        { label: 'Import References (EndNote, Zotero, Mendeley)…', click: () => send('import-refs') },
        { label: 'Add Reference by DOI…', click: () => send('add-doi') },
        { label: 'Add References from Stacks…', click: () => send('add-stacks') },
        { type: 'separator' },
        { label: 'Save', accelerator: 'CmdOrCtrl+S', click: () => send('save') },
        { label: 'Version History…', click: () => send('history') },
        { label: 'Compare with Earlier…', click: () => send('changes-since') },
        { label: 'Close Tab', accelerator: 'CmdOrCtrl+W', click: () => send('close-tab') },
        { label: 'Close Folder', click: () => send('close-folder') },
        { label: 'Close Window', accelerator: 'CmdOrCtrl+Shift+W', click: () => BrowserWindow.getFocusedWindow()?.close() },
        { type: 'separator' },
        { label: 'Settings…', accelerator: 'CmdOrCtrl+,', click: () => send('settings') },
        ...(isMac ? [] : [{ type: 'separator' as const }, { role: 'quit' as const }])
      ]
    },
    editMenu(isMac, () => send('find-in-project'), () => send('find')),
    {
      label: 'View',
      submenu: [
        { label: 'Focus Mode', accelerator: 'CmdOrCtrl+Shift+D', click: () => send('focus') },
        { label: 'Show or Hide Project', accelerator: 'CmdOrCtrl+Shift+T', click: () => send('toggle-sidebar') },
        { label: 'Show or Hide Comments', accelerator: 'CmdOrCtrl+Shift+C', click: () => send('toggle-comments') },
        { label: 'Show or Hide PDF', accelerator: 'CmdOrCtrl+Shift+P', click: () => send('toggle-pdf') },
        { label: 'Show or Hide the Ribbon', accelerator: 'CmdOrCtrl+Shift+I', click: () => send('show-insert') },
        { type: 'separator' },
        // Zoom keys are handled in the page so both Ctrl and Cmd work on macOS.
        { label: 'Bigger Interface', accelerator: 'CmdOrCtrl+=', registerAccelerator: false, click: () => send('zoom-in') },
        { label: 'Smaller Interface', accelerator: 'CmdOrCtrl+-', registerAccelerator: false, click: () => send('zoom-out') },
        { label: 'Actual Size', accelerator: 'CmdOrCtrl+0', registerAccelerator: false, click: () => send('zoom-reset') },
        { type: 'separator' },
        { role: 'togglefullscreen' },
        { role: 'toggleDevTools' }
      ]
    },
    {
      label: 'Review',
      submenu: [
        { label: 'Add Comment', accelerator: 'CmdOrCtrl+Shift+M', click: () => send('add-comment') },
        { label: 'Show Comments', click: () => send('show-comments') },
        { type: 'separator' },
        { label: 'Send to Coworker…', click: () => send('send-coworker') },
        { label: 'Open Returned File…', click: () => send('open-returned') },
        { label: 'Send Back…', click: () => send('send-back') },
        { label: 'Show Suggestions', click: () => send('show-changes') },
        { label: 'Next Change', accelerator: 'CmdOrCtrl+Alt+]', click: () => send('next-change') },
        { label: 'Previous Change', accelerator: 'CmdOrCtrl+Alt+[', click: () => send('prev-change') },
        { label: 'Accept Change', accelerator: 'CmdOrCtrl+Alt+Return', registerAccelerator: false, click: () => send('accept-change') },
        { label: 'Reject Change', accelerator: 'CmdOrCtrl+Alt+Backspace', registerAccelerator: false, click: () => send('reject-change') },
        { type: 'separator' },
        { label: 'Show Source Line in PDF', accelerator: 'CmdOrCtrl+J', click: () => send('sync-forward') }
      ]
    },
    {
      label: 'Build',
      submenu: [
        { label: 'Compile', accelerator: 'CmdOrCtrl+Return', click: () => send('compile') },
        { label: 'Stop Compile', click: () => send('stop-compile') },
        { label: 'Show Log', accelerator: 'CmdOrCtrl+Shift+L', click: () => send('show-log') },
        { type: 'separator' },
        { label: 'Install TinyTeX…', click: () => send('install-tinytex') }
      ]
    },
    {
      // The Home tab's tools, with Word's shortcuts where they don't clash with OpenTex's own.
      label: 'Format',
      submenu: [
        { label: 'Bold', accelerator: 'CmdOrCtrl+B', click: () => send('format', 'bold') },
        { label: 'Italic', accelerator: 'CmdOrCtrl+I', click: () => send('format', 'italic') },
        { label: 'Superscript', click: () => send('format', 'superscript') },
        { label: 'Subscript', click: () => send('format', 'subscript') },
        { type: 'separator' },
        { label: 'Grow Font', accelerator: 'CmdOrCtrl+Shift+.', click: () => send('format', 'grow') },
        { label: 'Shrink Font', accelerator: 'CmdOrCtrl+Shift+,', click: () => send('format', 'shrink') },
        { type: 'separator' },
        { label: 'Normal Text', accelerator: 'CmdOrCtrl+Alt+0', click: () => send('format', 'style:normal') },
        { label: 'Section (Heading 1)', accelerator: 'CmdOrCtrl+Alt+1', click: () => send('format', 'style:section') },
        { label: 'Subsection (Heading 2)', accelerator: 'CmdOrCtrl+Alt+2', click: () => send('format', 'style:subsection') },
        { label: 'Subsubsection (Heading 3)', accelerator: 'CmdOrCtrl+Alt+3', click: () => send('format', 'style:subsubsection') },
        { label: 'Promote Heading', click: () => send('format', 'promote') },
        { label: 'Demote Heading', click: () => send('format', 'demote') },
        { type: 'separator' },
        { label: 'Align Left', click: () => send('format', 'align:left') },
        { label: 'Center', click: () => send('format', 'align:center') },
        { label: 'Align Right', click: () => send('format', 'align:right') },
        { label: 'Justify', click: () => send('format', 'align:justify') },
        { type: 'separator' },
        { label: 'Bulleted List', click: () => send('format', 'bullets') },
        { label: 'Numbered List', click: () => send('format', 'numbers') },
        { label: 'Description List', click: () => send('format', 'description') },
        { label: 'Quote', click: () => send('format', 'quote') }
      ]
    },
    {
      label: 'Insert',
      submenu: [
        { label: 'Table…', click: () => send('insert-table') },
        { label: 'Equation', click: () => send('insert', 'equation') },
        { label: 'Inline Math', click: () => send('insert', 'inline-math') },
        { label: 'Figure…', click: () => send('insert-figure') },
        { type: 'separator' },
        { label: 'Symbol…', click: () => send('insert-symbol') },
        { label: 'Citation', click: () => send('insert', 'citation') },
        { label: 'Add Reference by DOI…', click: () => send('add-doi') },
        { label: 'Add References from Stacks…', click: () => send('add-stacks') },
        { label: 'Cross-reference', click: () => send('insert', 'reference') },
        { label: 'Footnote', click: () => send('insert', 'footnote') }
      ]
    },
    {
      label: 'Plugins',
      submenu: [
        ...plugins.map((p): MenuItemConstructorOptions => ({
          label: `${p.icon ? p.icon + '  ' : ''}${p.name}`,
          type: 'checkbox',
          checked: !disabled.has(p.id),
          toolTip: p.description,
          click: (item) => setPluginEnabled(p.id, item.checked)
        })),
        ...(plugins.length ? [{ type: 'separator' as const }] : []),
        { label: 'Open Plugins Folder', click: async () => shell.openPath(userPluginsDir()) },
        { label: 'Plugin Settings…', click: () => send('settings') }
      ]
    },
    { role: 'windowMenu' },
    {
      role: 'help',
      submenu: [
        { label: 'Getting Started', click: () => send('getting-started') },
        { label: 'Keyboard Shortcuts', click: () => send('keyboard-shortcuts') },
        { type: 'separator' },
        { label: 'Open the Example Paper', click: () => send('open-example') },
        { label: 'OpenTex on GitHub', click: () => shell.openExternal('https://github.com/AustinHouston/OpenTex') },
        { label: 'Check for Updates…', click: () => send('check-updates') },
        // On a Mac, About is in the OpenTex menu; elsewhere it goes here.
        ...(isMac ? [] : [{ label: 'About OpenTex', click: () => app.showAboutPanel() }]),
        { type: 'separator' },
        { label: 'Report a Bug…', click: () => send('report-bug') },
        { label: 'Suggest a Feature…', click: () => send('suggest-feature') },
        { label: 'See All Issues on GitHub', click: () => shell.openExternal('https://github.com/AustinHouston/OpenTex/issues') }
      ]
    }
  ]
  Menu.setApplicationMenu(Menu.buildFromTemplate(template))
}

async function openFolderInNewWindow(): Promise<void> {
  const r = await dialog.showOpenDialog({ properties: ['openDirectory', 'createDirectory'] })
  if (!r.canceled && r.filePaths[0]) focusOrOpen(r.filePaths[0])
}

/** Bring forward the window that already has this folder, or open it in a new window. */
function focusOrOpen(root: string): void {
  const existing = [...windows.values()].find((c) => c.project?.root === root)
  if (existing) existing.win.focus()
  else createWindow(root)
}

async function openProject(ctx: WindowCtx, root: string) {
  // A folder is open in at most one window: if another window has it, switch to that one.
  const other = [...windows.values()].find((c) => c !== ctx && c.project?.root === root)
  if (other) {
    other.win.focus()
    return null
  }
  ctx.project?.close()
  const project = new Project(root)
  ctx.project = project
  project.watch((paths) => !ctx.win.isDestroyed() && ctx.win.webContents.send('project:changed', paths))
  const recent = [root, ...(await recentProjects()).filter((p) => p !== root)].slice(0, 12)
  await saveSettings({ lastProject: root, recentProjects: recent })
  app.addRecentDocument(root)
  ctx.win.setTitle(`${basename(root)} — OpenTex`)
  ctx.win.setRepresentedFilename?.(root)
  buildMenu()
  return project.info()
}

function registerIpc(): void {
  ipcMain.handle('project:choose', async (e) => {
    const r = await dialog.showOpenDialog(winOf(e), { properties: ['openDirectory', 'createDirectory'] })
    return r.canceled || !r.filePaths[0] ? null : openProject(ctxOf(e)!, r.filePaths[0])
  })
  ipcMain.handle('project:open', async (e, root: string) => {
    try {
      await fs.access(root)
      return await openProject(ctxOf(e)!, root)
    } catch {
      return null
    }
  })
  ipcMain.handle('project:close', (e) => {
    const ctx = ctxOf(e)!
    ctx.project?.close()
    ctx.project = null
    ctx.win.setTitle('OpenTex')
  })
  ipcMain.handle('project:recent', async () => (await recentProjects()).map((p) => ({ path: p, name: basename(p), parent: dirname(p).replace(app.getPath('home'), '~') })))
  ipcMain.handle('project:forgetRecent', async (_e, p: string) => {
    await saveSettings({ recentProjects: (await recentProjects()).filter((x) => x !== p) })
    buildMenu()
  })
  ipcMain.handle('window:new', (_e, folder?: string) => {
    if (folder) focusOrOpen(folder)
    else createWindow()
  })
  ipcMain.handle('project:defaultParent', () => app.getPath('documents'))
  ipcMain.handle('project:create', async (_e, parent: string, name: string, template: 'blank' | 'example-paper') => {
    const clean = name.replace(/[\\/:*?"<>|]+/g, '-').trim()
    if (!clean) throw new Error('Please give the project a name.')
    const folder = join(parent, clean)
    if (existsSync(folder) && (await fs.readdir(folder)).length) throw new Error(`A folder named “${clean}” already exists there and isn't empty.`)
    await fs.cp(join(templatesDir(), template), folder, { recursive: true })
    return folder
  })
  ipcMain.handle('project:example', async () => {
    // A fresh copy in Documents, so the reader can edit it freely; reused if it already exists.
    const folder = join(app.getPath('documents'), 'OpenTex Example Paper')
    if (!existsSync(folder)) await fs.cp(join(templatesDir(), 'example-paper'), folder, { recursive: true })
    return folder
  })
  ipcMain.handle('project:info', (e) => need(e).info())
  ipcMain.handle('project:setConfig', (e, patch: ProjectConfig) => need(e).writeConfig(patch))
  ipcMain.handle('project:reveal', (e, rel: string) => shell.showItemInFolder(need(e).abs(rel)))

  ipcMain.handle('file:read', (e, rel: string) => fs.readFile(need(e).abs(rel), 'utf8'))
  ipcMain.handle('file:readBinary', async (e, rel: string) => new Uint8Array(await fs.readFile(need(e).abs(rel))))
  ipcMain.handle('file:write', async (e, rel: string, text: string) => {
    const p = need(e).abs(rel)
    await fs.mkdir(dirname(p), { recursive: true })
    noteWrite(need(e).root, rel, text)
    await fs.writeFile(p, text, 'utf8')
  })
  ipcMain.handle('file:create', async (e, rel: string) => {
    const p = need(e).abs(rel)
    await fs.mkdir(dirname(p), { recursive: true })
    await fs.writeFile(p, '', { flag: 'wx' })
  })

  ipcMain.handle('settings:get', () => loadSettings())
  ipcMain.handle('settings:set', async (e, patch: Partial<Settings>) => {
    const s = await saveSettings(patch)
    if ('disabledPlugins' in patch) buildMenu() // keep the Plugins menu checkmarks in sync
    // Keep every window's look in sync (themes, fonts, zoom…); layout stays per window until reload.
    if (!('layout' in patch && Object.keys(patch).length === 1)) {
      for (const c of windows.values()) if (c.win.webContents.id !== e.sender.id) c.win.webContents.send('settings:changed', s)
    }
    return s
  })
  ipcMain.handle('settings:openFile', async () => {
    await loadSettings().then(() => saveSettings({}))
    shell.openPath(settingsPath())
  })
  ipcMain.handle('themes:user', () => loadUserThemes())
  ipcMain.handle('themes:openFolder', async () => {
    await loadUserThemes()
    shell.openPath(themesDir())
  })
  ipcMain.handle('window:fullscreen', (e, on: boolean) => winOf(e).setFullScreen(on))

  ipcMain.handle('tex:detect', async () => detectTex((await loadSettings()).texPath))
  ipcMain.handle('tex:compile', async (e, mainFile: string, engine: Engine) => {
    const s = await loadSettings()
    const tex = detectTex(s.texPath)
    if (!tex.found) throw new Error('No TeX installation found. Set the TeX folder in Settings.')
    return compile(need(e).root, mainFile, engine, tex, s.useLatexmk)
  })
  ipcMain.handle('tex:outputPdf', async (e, mainFile: string, engine: Engine) => {
    const s = await loadSettings()
    const p = ctxOf(e)?.project
    return p ? outputPdf(p.root, mainFile, engine, detectTex(s.texPath), s.useLatexmk).catch(() => null) : null
  })
  ipcMain.handle('tex:cancel', (e) => {
    const p = ctxOf(e)?.project
    if (p) cancelCompile(p.root)
  })
  const binDir = async (): Promise<string | null> => detectTex((await loadSettings()).texPath).binDir
  ipcMain.handle('synctex:forward', async (e, file: string, line: number, pdf: string) => synctexForward(await binDir(), need(e).root, file, line, pdf))
  ipcMain.handle('synctex:inverse', async (e, pdf: string, page: number, x: number, y: number) => synctexInverse(await binDir(), need(e).root, pdf, page, x, y))
  ipcMain.handle('git:status', (e) => {
    const p = ctxOf(e)?.project
    return p ? gitStatus(p.root) : null
  })
  ipcMain.handle('edit:command', (e, cmd: 'cut' | 'copy' | 'paste' | 'selectAll') => e.sender[cmd]())
  ipcMain.handle('spell:add', (e, word: string) => e.sender.session.addWordToSpellCheckerDictionary(word))
  // The account's full name, to suggest for comments ("Jane Smith", not the login "jsmith"). Empty if unknown.
  ipcMain.handle('user:fullName', () => fullName())

  // ---------- Importing ----------
  ipcMain.handle('word:choose', async (e) => {
    const r = await dialog.showOpenDialog(winOf(e), { title: 'Import a Word document', properties: ['openFile'], filters: [{ name: 'Word documents', extensions: ['docx'] }] })
    return r.canceled ? null : (r.filePaths[0] ?? null)
  })
  ipcMain.handle('folder:choose', async (e, title: string, defaultPath?: string) => {
    // OPENTEX_TEST_FOLDER answers the folder dialog in automated tests only.
    if (process.env.OPENTEX_TEST_FOLDER) return process.env.OPENTEX_TEST_FOLDER
    const r = await dialog.showOpenDialog(winOf(e), { title, defaultPath, properties: ['openDirectory', 'createDirectory'] })
    return r.canceled ? null : (r.filePaths[0] ?? null)
  })
  ipcMain.handle('pandoc:find', async () => {
    const p = await findPandoc()
    const v = p && (await pandocVersion(p))
    return v ? { path: p, version: v } : null
  })
  ipcMain.handle('pandoc:install', (e) => installPandoc(progressTo(e.sender)))
  ipcMain.handle('word:import', async (_e, docx: string, parent: string, keepComments: boolean) => {
    const p = await findPandoc()
    if (!p) throw new Error('Pandoc is not installed')
    if (!/\.docx$/i.test(docx)) throw new Error('Only .docx files can be imported (in Word, use File → Save As → Word Document).')
    return importWord(p, docx, parent, keepComments)
  })
  ipcMain.handle('refs:choose', async (e) => {
    const r = await dialog.showOpenDialog(winOf(e), {
      title: 'Choose an exported reference library',
      properties: ['openFile'],
      filters: [{ name: 'Reference libraries', extensions: ['xml', 'ris', 'txt', 'bib', 'json', 'nbib', 'enw'] }, { name: 'All files', extensions: ['*'] }]
    })
    const file = r.canceled ? null : r.filePaths[0]
    if (!file) return null
    const stat = await fs.stat(file)
    if (stat.size > 80 * 1024 * 1024) throw new Error('That file is too large to be a reference library.')
    return { name: basename(file), text: await fs.readFile(file, 'utf8') }
  })
  ipcMain.handle('plugins:list', () => listPlugins())
  ipcMain.handle('plugins:setEnabled', (_e, id: string, on: boolean) => setPluginEnabled(id, on))
  ipcMain.handle('plugins:openFolder', async () => {
    await listPlugins()
    shell.openPath(userPluginsDir())
  })
  ipcMain.handle('plugins:storageGet', (_e, id: string) => pluginStorageGet(id))
  ipcMain.handle('plugins:storageSet', (_e, id: string, key: string, value: unknown) => pluginStorageSet(id, key, value))

  ipcMain.handle('tinytex:install', (e) => installTinyTex(progressTo(e.sender)))
  // The progress dialog's Cancel: stops a TinyTeX install or a Pandoc download (true when one was running).
  ipcMain.handle('install:cancel', () => [cancelTinyTex(), cancelPandoc()].some(Boolean))
  ipcMain.handle('tex:canInstallPackages', async () => isTinyTex(detectTex((await loadSettings()).texPath).binDir))
  // Fonts in the Home tab: which of these font files TeX can't find (all of them when there's no TeX).
  ipcMain.handle('tex:filesMissing', async (_e, files: unknown) => {
    const list = Array.isArray(files) ? files.filter((f): f is string => typeof f === 'string' && /^[A-Za-z0-9._-]+$/.test(f)) : []
    const tex = detectTex((await loadSettings()).texPath)
    return tex.binDir ? notFound(tex.binDir, list) : list
  })
  ipcMain.handle('tex:installPackages', async (e, pkgs: unknown, files: unknown) => {
    const ok = (a: unknown): string[] => (Array.isArray(a) ? a.filter((f): f is string => typeof f === 'string' && /^[A-Za-z0-9._-]+$/.test(f)) : [])
    const tex = detectTex((await loadSettings()).texPath)
    if (!tex.binDir || !isTinyTex(tex.binDir)) return ok(files)
    return installPackages(tex.binDir, ok(pkgs), ok(files), progressTo(e.sender))
  })
  ipcMain.handle('tex:installMissing', async (e, files: string[]) => {
    const tex = detectTex((await loadSettings()).texPath)
    return tex.binDir ? installMissing(tex.binDir, files, progressTo(e.sender), ctxOf(e)?.project?.root) : false
  })
}

// One OpenTex at a time: opening it again (a second click on the Windows shortcut) brings the running
// one forward with a new window, instead of a second copy that would overwrite the first's settings.
// (Installed copies only, so a development build can run next to the installed app.)
const firstCopy = !app.isPackaged || app.requestSingleInstanceLock()
if (!firstCopy) app.quit()

// OpenTex review copies (.opentex files) opened from Finder or Explorer (a double-click, or a drop on
// the Dock icon) go to a window's page as 'open-package', which opens it or reads it as a reply.
// Paths that arrive before OpenTex is ready wait for the first window.
const pendingPackages: string[] = []
const packageArgs = (argv: string[]): string[] => argv.filter((a) => /\.opentex$/i.test(a) && !a.startsWith('-') && existsSync(a))
function openPackage(path: string): void {
  if (!app.isReady()) {
    pendingPackages.push(path)
    return
  }
  const w = BrowserWindow.getFocusedWindow() ?? BrowserWindow.getAllWindows()[0] ?? createWindow()
  if (w.isMinimized()) w.restore()
  w.focus()
  const ctx = windows.get(w.webContents.id)
  const go = (): void => {
    if (!w.isDestroyed()) w.webContents.send('open-package', path)
  }
  if (!ctx || ctx.ready) go()
  else ctx.queue.push(go)
}
app.on('open-file', (e, path) => {
  if (!/\.opentex$/i.test(path)) return
  e.preventDefault()
  openPackage(path)
})
pendingPackages.push(...packageArgs(process.argv.slice(1))) // Windows: the file is on the command line

app.on('second-instance', (_e, argv) => {
  if (!app.isReady()) return
  const packages = packageArgs(argv.slice(1))
  if (packages.length) for (const p of packages) openPackage(p)
  else createWindow()
})

app.whenReady().then(async () => {
  if (!firstCopy) return
  // The license's "appropriate legal notices": shown in OpenTex → About OpenTex.
  app.setAboutPanelOptions({
    applicationName: 'OpenTex',
    applicationVersion: app.getVersion(),
    copyright: 'Copyright © 2026 Austin Houston\nFree software under the GNU AGPL v3 or later, with no warranty.\nSource code: github.com/AustinHouston/OpenTex',
    website: 'https://github.com/AustinHouston/OpenTex'
  })
  await listPlugins()
  servePlugins(join(builtinPluginsDir(), 'opentex-sdk.js'))
  registerIpc()
  registerHistoryIpc(need)
  registerFileOpsIpc(need)
  registerPasteIpc(need)
  registerWordExportIpc(need)
  registerReviewPdfIpc(need)
  registerChangesIpc(need)
  registerReviewWordIpc(need)
  registerReviewReturnIpc(need)
  registerReviewPackageIpc(need)
  registerUpdateIpc()
  registerDoiIpc()
  registerStacksIpc()
  registerFeedbackIpc()
  registerLivePreviewIpc(need)
  await buildMenu()
  createWindow()
  for (const p of pendingPackages.splice(0)) openPackage(p)
  void checkForUpdatesInBackground()
  app.on('activate', () => BrowserWindow.getAllWindows().length === 0 && createWindow())
})

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit()
})

/** The user's full name from the system account, or '' (macOS: id -F; Linux: the passwd comment field). */
function fullName(): Promise<string> {
  const user = userInfo().username
  const run = (cmd: string, args: string[]): Promise<string> =>
    new Promise((resolve) => execFile(cmd, args, { timeout: 2000 }, (err, out) => resolve(err ? '' : String(out))))
  if (process.platform === 'darwin') return run('id', ['-F']).then((s) => s.trim())
  if (process.platform === 'linux') return run('getent', ['passwd', user]).then((s) => (s.split(':')[4] ?? '').split(',')[0].trim())
  return Promise.resolve('')
}
