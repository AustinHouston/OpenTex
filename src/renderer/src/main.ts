import './styles.css'
import { EditorState, RangeSet, RangeSetBuilder, StateEffect, StateField, Transaction } from '@codemirror/state'
import { Decoration, DecorationSet, EditorView, GutterMarker, gutterLineClass } from '@codemirror/view'
import { openSearchPanel } from '@codemirror/search'
import type { CompileResult, Engine, Problem, ProjectInfo, Settings, TexInfo, Theme, TreeNode } from '../../shared/types'
import type { OpenTexApi } from '../../preload/index'
import { dimCompartment, dimExtension, goToLine, makeExtensions, PluginMark, setPluginMarks } from './editor'
import { allFiles, expandedFolders, isTextFile, renderTree, setExpandedFolders } from './filetree'
import { PdfView } from './pdfview'
import { openSettings, SettingsOpen } from './settings-ui'
import { applyTheme, BUILT_IN } from './themes'
import { ask, closeContextMenu, contextMenu, MenuItem, MOD, promptText, whenClosed } from './ui'
import { findQuote, parseComments } from './comments'
import { setupFocusTips } from './focus-tips'
import { anchorAt, commentClicks, commentField, COMMENTS_FILE, locate, newId, Placed, placedIn, setComments, StoreFile, Thread, today } from './review'
import { CompletionData, countWords, scanBib, scanTex, spellCompartment, spellExtension } from './assist'
import { PluginPanels } from './panels'
import { buildInsertBar, insertAtCursor, insertNumberedEquation } from './insert'
import { buildHome } from './home'
import { PdfFind } from './pdffind'
import { shortcut } from './keys'
import type { Home } from './home'
import { labelsIn } from './tables'
import { installPaste } from './paste'
import { Ribbon } from './ribbon'
import { applyDesign, currentDesign, CustomDesign, PreambleFile, preambleInputs, PRESETS } from './design'
import { bibChoices, detectFormat, mergeIntoBib, parseRefs, RefFormat } from './refs-import'
import { Layout, LayoutState, leaves, normalize as normalizeLayout, Rect, Side } from './layout'
import { FileViewer, isViewable, ViewerHost } from './viewer'
import type { PluginInfo } from '../../shared/types'
import { lineChanges, setupHistory } from './history'
import type { AppHost } from './apphost'
import { FileOps } from './fileops'
import { ProjectSearch } from './search'
import { exportToWord, placeComments } from './word-export'
import { ChangesStore } from './changes-store'
import { currentMarkup, setSuggestionsShown, suggestExtension } from './suggest'
import { droppedDocx, isPackage, noticeDocx, openPackage, openReturned, PENDING_REPLY_KEY, sendToCoworker, takePendingReply, WordReviewHost } from './word-review'
import { ReviewCopyMode } from './review-copy'
import type { IncomingComment } from '../../shared/changes'
import { setupUpdateNotice } from './update-notice'
import { setupDoi } from './doi'
import { setupStacks } from './stacks'
import { Outline, setupOutline } from './outline'
import { decorateProblems, explain, ExplainHost, statusInWords } from './explain'
import { select as selectSpot, type Spot } from './explain/tools'
import { hoverPreviews } from './hover'
import { setupLivePreview } from './live-preview'

const api = (window as unknown as { opentex: OpenTexApi }).opentex
// Elements are found once and remembered: a hidden panel is taken out of the page, and its
// elements (like the comment count) must still be reachable while it is hidden.
const found = new Map<string, HTMLElement>()
const $ = <T extends HTMLElement = HTMLElement>(id: string): T => {
  const known = found.get(id)
  if (known?.isConnected) return known as T
  const el = document.getElementById(id)
  if (el) found.set(id, el)
  return (el ?? known) as T
}

// ---------- State ----------
interface OpenFile {
  path: string
  state: EditorState
  saved: string
  dirty: boolean
}
const files = new Map<string, OpenFile>()
/**
 * A file window: a panel titled "Files" with its tabs and one editor. Inactive tabs keep their
 * EditorState in `files`; pictures and PDF figures open as viewer tabs (not in `files`).
 */
interface FileWindow {
  id: string // 'files' (the primary one, always there), 'files:2', …
  el: HTMLElement
  tabsEl: HTMLElement
  host: HTMLElement // holds the editor
  emptyEl: HTMLElement
  view: EditorView
  tabs: string[]
  active: string | null // the active tab: a text file or a viewer tab
  viewer: FileViewer | null
  shown: string | null // what the viewer shows
}
const windows: FileWindow[] = []
// `view` and `active` are the focused file window's editor and text file (null for a picture or
// no file), so everything that works on "the open file" works on the one you're in.
let focused: FileWindow
let view: EditorView
let active: string | null = null
let project: ProjectInfo | null = null
let settings: Settings
let tex: TexInfo
let themes: Theme[] = BUILT_IN
let problems: Problem[] = []
// The status bar's compile slot (setCompileResult, setCompileStatus).
let compileStatus = { text: '', cls: '' }
let statusTimer = 0
let noticeLife = 0
let lastLog = ''
let compiling = false
let compileQueued = false
let lastPdf: string | null = null
let lastPdfLoad = 0
/** Compile's PDF for each .tex it builds, once known: a .latexmkrc can put it in a build folder. */
const outputPdfs = new Map<string, string>()
let focusOn = false
let completion: CompletionData = { citations: [], labels: [], commands: [] }
let liveTimer = 0

// Suggested changes from coworkers and AI reviewers (changes-store.ts; drawn by suggest.ts).
const changes = new ChangesStore({
  api, project: () => project, settings: () => settings, layout: () => layout, view: () => view, active: () => active, openPaths: () => [...files.keys()],
  stateOf, viewOf, dispatchTo, markDirty, openFile, versions: { before: (p, t, src) => versions.before(p, t, src) }, addComments: addIncomingComments, ask, status: setCompileStatus,
  sendToCoworker: () => void sendToCoworker(wordReviewHost), openReturned: () => void openReturned(wordReviewHost), panelToggled: () => updatePanelButtons(),
  saveFile: (p) => save(p, false)
})
// A coworker's review copy of someone else's paper: their edits tracked against the text as it arrived (review-copy.ts, tracked.ts).
const reviewCopy = new ReviewCopyMode({
  api, project: () => project, settings: () => settings, stateOf, viewOf, dispatchTo, openPaths: () => [...files.keys()], active: () => active, openFile,
  threads: () => store, saveAll, modal, ask, withProgress, log: (l) => progressSink?.(l), status: setCompileStatus,
  setMarkup: (m) => changes.setMarkup(m), currentMarkup
})

// Compile problems marked in the text: the line's number gets a red (or amber) bar and the line a
// light tint, with the plain-English explanation as its tooltip. Set after each compile (markProblems).
interface LineMark {
  line: number
  severity: 'error' | 'warning'
  title: string
}
class ProblemGutter extends GutterMarker {
  constructor(cls: string) {
    super()
    this.elementClass = cls
  }
}
const PROBLEM_GUTTER = { error: new ProblemGutter('ot-err-gutter'), warning: new ProblemGutter('ot-warn-gutter') }
const setLineMarks = StateEffect.define<LineMark[]>()
interface LineMarks {
  lines: DecorationSet
  gutter: RangeSet<GutterMarker>
}
function buildLineMarks(state: EditorState, marks: LineMark[]): LineMarks {
  // One mark per line (an error wins over a warning), in order for the builders.
  const byLine = new Map<number, LineMark>()
  for (const m of marks) {
    if (m.line < 1 || m.line > state.doc.lines) continue
    const had = byLine.get(m.line)
    if (!had || (had.severity === 'warning' && m.severity === 'error')) byLine.set(m.line, m)
    else if (had.severity === m.severity && !had.title.includes(m.title)) byLine.set(m.line, { ...had, title: `${had.title}\n\n${m.title}` })
  }
  const lines = new RangeSetBuilder<Decoration>()
  const gutter = new RangeSetBuilder<GutterMarker>()
  for (const n of [...byLine.keys()].sort((a, b) => a - b)) {
    const m = byLine.get(n)!
    const at = state.doc.line(n).from
    lines.add(at, at, Decoration.line({ class: m.severity === 'error' ? 'ot-err-line' : 'ot-warn-line', attributes: { title: m.title } }))
    gutter.add(at, at, PROBLEM_GUTTER[m.severity])
  }
  return { lines: lines.finish(), gutter: gutter.finish() }
}
const lineMarks = StateField.define<LineMarks>({
  create: () => ({ lines: Decoration.none, gutter: RangeSet.empty }),
  update(v, tr) {
    for (const e of tr.effects) if (e.is(setLineMarks)) return buildLineMarks(tr.state, e.value)
    return tr.docChanged ? { lines: v.lines.map(tr.changes), gutter: v.gutter.map(tr.changes) } : v
  },
  provide: (f) => [EditorView.decorations.from(f, (v) => v.lines), gutterLineClass.from(f, (v) => v.gutter)]
})
/** The marks from the last compile, per project file (applied again to a file opened later). */
let problemMarks = new Map<string, LineMark[]>()

const extensions = [...makeExtensions(
  {
    onChange: (v) => {
      const path = windows.find((w) => w.view === v)?.active ?? null
      const f = path && files.get(path)
      if (f && !f.dirty) {
        f.dirty = true
        renderTabs()
      }
      scheduleComments()
      scheduleLiveCompile()
      live.edited()
      scheduleWords()
      scheduleDocument()
      versions.edited(path)
      projectSearch.edited()
    },
    onTyped: (n) => noteTyping(n),
    onCursor: (line, col, v) => v === view && ($('st-cursor').textContent = `Ln ${line}, Col ${col}`),
    onSelection: () => {
      placeBubble()
      home?.refresh()
      scheduleWords() // "(12 selected)" follows the selection, and goes when it does
    }
  },
  false,
  () => completion
), commentField, commentClicks((id) => layout.isVisible('comments') && focusCard(id)), suggestExtension(changes.handlers), reviewCopy.extension(), lineMarks]
// A screen reader hears which file the editor holds, not just "text box".
extensions.push(EditorView.contentAttributes.of((v) => ({ 'aria-label': `${windows.find((w) => w.view === v)?.active ?? 'LaTeX source'}, editor` })))
extensions.push(hoverPreviews({ project: () => project, active: () => active, fileOf: (v) => windows.find((w) => w.view === v)?.active ?? null, textOf, lastPdf: () => lastPdf })) // hover previews (hover.ts)
const emptyState = (): EditorState => EditorState.create({ doc: '', extensions })
createWindow('files')
const pdf = new PdfView($('pdf'), $('pdf-zoom'), $('pdf-pages'), $('pdf-fit'))
// Saving automatically, crash recovery and version history (history.ts).
const versions = setupHistory({ api, viewOf, files, active: () => active, project: () => project, settings: () => settings, openFile, autoSave: (p) => save(p, false, true), renderTabs, reloadTree, status: setCompileStatus })
// Live preview: background builds of the unsaved text while typing (live-preview.ts).
const live = setupLivePreview({
  api, get view() { return view }, pdf, pdfEl: $('pdf'), enabled: () => !!settings?.livePreview && !!project, active: () => active, target: compileTarget,
  engine: () => ($('engine') as HTMLSelectElement).value as Engine, compiling: () => compiling, pdfVisible: () => layout.isVisible('pdf'),
  edits: () => [...files.values()].filter((f) => f.dirty && /\.(tex|bib|sty|cls|bst)$/i.test(f.path)).map((f) => ({ path: f.path, text: textOf(f.path) ?? f.state.doc.toString() })),
  jump: (file, line) => void openFile(file).then(() => (goToLine(view, line), view.focus())),
  liveShown: () => setPdfStale(null)
})

// ---------- Settings & themes ----------
function applySettings(): void {
  applyTheme(currentTheme())
  document.documentElement.classList.toggle('dim-pdf', !!settings.dimPdf)
  const r = document.documentElement.style
  r.setProperty('--editor-font', settings.fontFamily)
  r.setProperty('--editor-font-size', `${settings.fontSize}px`)
  r.setProperty('--editor-line-height', String(settings.lineHeight))
  r.setProperty('--focus-width', `${settings.focusWidth}ch`)
  document.body.classList.toggle('no-ribbon', settings.showInsertBar === false)
  for (const w of windows) {
    w.view.dispatch({ effects: [dimCompartment.reconfigure(dimExtension(focusOn && settings.focusDim && w === focused)), spellCompartment.reconfigure(spellExtension(settings.spellcheck))] })
    w.view.requestMeasure()
  }
  plugins?.broadcastTheme()
}

const systemDark = window.matchMedia('(prefers-color-scheme: dark)')
systemDark.addEventListener('change', () => settings?.matchSystem && applySettings())

/** The theme in use: the chosen one, or with "Match the system" the standard theme for the system's mode when the chosen one doesn't suit it. */
function currentTheme(): Theme {
  const chosen = themes.find((t) => t.name === settings.theme) ?? BUILT_IN[0]
  if (!settings.matchSystem || chosen.dark === systemDark.matches) return chosen
  return BUILT_IN.find((t) => t.dark === systemDark.matches) ?? chosen
}

async function updateSettings(patch: Partial<Settings>): Promise<void> {
  settings = await api.setSettings(patch)
  applySettings()
  if ('disabledPlugins' in patch) plugins.setPlugins(allPlugins, settings.disabledPlugins)
  if ('texPath' in patch) await refreshTex()
  if ('livePreview' in patch) live.settingsChanged()
}

async function refreshTex(): Promise<void> {
  tex = await api.detectTex()
  const el = $('st-tex')
  el.textContent = tex.found ? 'LaTeX ready' : 'LaTeX not found'
  el.className = tex.found ? '' : 'err'
  el.title = tex.found
    ? `Compiles with ${tex.latexmk ? 'latexmk' : tex.engines[0]} from ${tex.binDir}. Click to change the TeX folder.`
    : 'Install TeX (MacTeX, MiKTeX, TeX Live or TinyTeX), or click to set its folder in Settings.'
  $('welcome-tex').textContent = tex.found
    ? `Using TeX from ${tex.binDir}`
    : 'No TeX installation was found. Install MacTeX, MiKTeX or TinyTeX, or set its folder in Settings.'
}

// ---------- Project ----------
/**
 * Open another folder in this window. Unsaved changes are settled first, before the main process
 * switches folders, so "Save all" writes them into the folder they belong to and "Cancel" really
 * leaves everything as it was.
 */
async function switchProject(open: () => Promise<ProjectInfo | null>): Promise<void> {
  if (!(await confirmDiscardAll())) return
  const info = await open()
  if (info) await setProject(info, true)
}

async function setProject(info: ProjectInfo | null, confirmed = false): Promise<void> {
  if (!info) return
  if (!confirmed && !(await confirmDiscardAll())) return
  saveWorkspaceNow()
  restoringWorkspace = true
  clearWindows()
  siblingCache.clear()
  rootDocs.clear()
  project = info
  projectSearch.reset()
  clearPdfs()
  live.projectPdfShown()
  showProblems([], false)
  // The Project tree's folders start closed, or as this project's workspace left them.
  setExpandedFolders(((settings.workspaces?.[info.root] as Workspace | undefined)?.folders ?? []))
  $('project-name').textContent = info.name
  document.body.classList.remove('no-project')
  $('welcome').classList.add('hidden')
  layout.render()
  ;($('engine') as HTMLSelectElement).value = info.config.engine ?? settings.engine
  refreshProjectUi()
  scheduleComments()
  refreshIndex()
  refreshGit()
  const restored = await restoreWorkspace(info)
  restoringWorkspace = false
  if (info.mainFile && !restored) await openFile(info.mainFile)
  void restorePdfTabs(info) // don't hold up opening the project
  await loadComments()
  await migrateLegacyComments()
  await changes.load()
  await reviewCopy.load() // someone else's paper, sent to you to review: track your edits
  void changes.mergeInbox() // suggestions AI reviewers left while the folder was closed
  mainTextCache = info.mainFile ? (textOf(info.mainFile) ?? (await api.readFile(info.mainFile).catch(() => ''))) : ''
  await refreshPreambles()
  await versions.projectOpened()
  takePendingReply(wordReviewHost) // a coworker's reply handed over by another window (or opened before this folder)
}

function refreshProjectUi(): void {
  if (!project) return
  renderTree($('tree'), project.tree, focused.active ?? active, project.mainFile, {
    open: (p) => openFile(p),
    contextMenu: (n, x, y) => treeMenu(n, x, y),
    decorate: (row, n) => fileOps.decorate(row, n),
    rename: (n) => void fileOps.rename(n), // F2 on a row
    remove: (n) => void fileOps.remove(n), // Delete on a row (asks first; goes to the Trash)
    toggled: () => scheduleWorkspaceSave()
  })
  void fillMainMenu()
}

// Which .tex files are complete documents (a \documentclass that isn't standalone), for the Main file menu.
const rootDocs = new Map<string, boolean>()
async function fillMainMenu(): Promise<void> {
  if (!project) return
  const p = project
  const texFiles = allFiles(p.tree, (f) => f.endsWith('.tex'))
  for (const f of texFiles) {
    if (rootDocs.has(f)) continue
    const head = (textOf(f) ?? (await api.readFile(f).catch(() => ''))).slice(0, 4000)
    rootDocs.set(f, isRootDocument(head))
  }
  if (project !== p) return
  // Only papers can be the main file (a section file can't be compiled on its own); the current main stays listed whatever it is.
  const choices = texFiles.filter((f) => rootDocs.get(f) || f === p.mainFile)
  const sel = $('st-main') as HTMLSelectElement
  sel.replaceChildren(...choices.map((f) => Object.assign(document.createElement('option'), { value: f, textContent: f, selected: f === p.mainFile })))
  if (!choices.length) sel.innerHTML = '<option>(none)</option>'
}

function treeMenu(n: TreeNode, x: number, y: number): void {
  const items: MenuItem[] = []
  if (!n.dir) items.push(['Open', () => openFile(n.path)])
  if (!n.dir)
    items.push([
      'Open to the Side',
      () => {
        const w = newWindow()
        layout.place(w.id, targetWindow().id, 'right')
        void openFile(n.path, w)
      },
      'Open in a second file window, to the right of the text'
    ])
  if (!n.dir && n.path.endsWith('.tex')) items.push(['Set as Main File', () => setMainFile(n.path)])
  if (!n.dir && versions.tracked(n.path)) items.push(['Show History', () => versions.open(n.path)])
  items.push(null, ['New File Here…', () => newFile(n.dir ? n.path + '/' : n.path.replace(/[^/]+$/, ''))])
  items.push(...fileOps.menuItems(n))
  items.push(null, [navigator.platform.startsWith('Mac') ? 'Reveal in Finder' : 'Show in Folder', () => api.reveal(n.path)])
  contextMenu(x, y, items)
}

async function setMainFile(path: string): Promise<void> {
  if (!project) return
  project.config = await api.setProjectConfig({ mainFile: path })
  project.mainFile = path
  refreshProjectUi()
  mainTextCache = textOf(path) ?? (await api.readFile(path).catch(() => ''))
  await refreshPreambles()
}

async function reloadTree(): Promise<void> {
  if (!project) return
  const info: ProjectInfo = await api.projectInfo()
  project.tree = info.tree
  siblingCache.clear()
  project.mainFile = info.mainFile
  const exists = new Set(allFiles(info.tree, (p) => /\.pdf$/i.test(p)))
  for (const p of pdfTabs.filter((x) => !exists.has(x))) closePdfTab(p)
  refreshProjectUi()
}

function newFile(prefix = ''): Promise<void> {
  return fileOps.newFile(prefix)
}

// ---------- File windows, files & tabs ----------
const TAB_CLOSE = '<button class="close" tabindex="-1"><svg viewBox="0 0 20 20" aria-hidden="true"><path d="M5 5l10 10M15 5L5 15"/></svg></button>'

/**
 * A tab in a strip (files, PDFs) for the keyboard and screen readers: the strip is one tab stop,
 * the arrows move along it, Enter or Space shows the tab and Delete closes it. The × names its file.
 */
function tabRole(tab: HTMLElement, name: string, selected: boolean, select: () => void, close: () => void): void {
  tab.setAttribute('role', 'tab')
  tab.setAttribute('aria-selected', String(selected))
  tab.tabIndex = selected ? 0 : -1
  const x = tab.querySelector<HTMLElement>('.close')!
  x.title = `Close ${name}`
  x.setAttribute('aria-label', x.title)
  tab.addEventListener('keydown', (e) => {
    if (e.target !== tab) return
    const all = [...tab.parentElement!.querySelectorAll<HTMLElement>('[role=tab]')]
    const i = all.indexOf(tab)
    const to = e.key === 'ArrowRight' ? all[(i + 1) % all.length] : e.key === 'ArrowLeft' ? all[(i - 1 + all.length) % all.length] : e.key === 'Home' ? all[0] : e.key === 'End' ? all[all.length - 1] : null
    if (to) {
      e.preventDefault()
      to.focus()
    } else if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault()
      select()
    } else if (e.key === 'Delete' || e.key === 'Backspace') {
      e.preventDefault()
      close()
    }
  })
}
/** A strip with no selected tab (nothing active) still needs one tab stop. */
function tabStop(strip: HTMLElement): void {
  if (!strip.querySelector('[role=tab][tabindex="0"]')) strip.querySelector<HTMLElement>('[role=tab]')?.setAttribute('tabindex', '0')
}
const primaryWindow = (): FileWindow => windows[0]
const windowOf = (path: string): FileWindow | undefined => windows.find((w) => w.tabs.includes(path))

/** The editor showing this file, when it is the active tab of a file window. */
function viewOf(path: string): EditorView | null {
  const w = windows.find((x) => x.active === path)
  return w && files.has(path) ? w.view : null
}

/** Make a file window. Its panel is added to the layout by addWindowPanel. */
function createWindow(id: string): FileWindow {
  const el = document.createElement('div')
  el.className = 'fw'
  const tabsEl = document.createElement('div')
  tabsEl.className = 'tabs fw-tabs'
  tabsEl.setAttribute('role', 'tablist')
  tabsEl.setAttribute('aria-label', 'Open files')
  const host = document.createElement('div')
  host.className = 'fw-editor'
  if (id === 'files') {
    host.id = 'editor'
    tabsEl.id = 'tabs'
  }
  const emptyEl = document.createElement('div')
  emptyEl.className = 'fw-empty'
  emptyEl.innerHTML = '<p>No file open here.</p><p class="muted">Click a file in Project, or drag a tab here.</p>'
  el.append(tabsEl, host, emptyEl)
  const v = new EditorView({ parent: host, state: emptyState() })
  const w: FileWindow = { id, el, tabsEl, host, emptyEl, view: v, tabs: [], active: null, viewer: null, shown: null }
  windows.push(w)
  el.addEventListener('pointerdown', () => focusWindow(w), true)
  el.addEventListener('focusin', () => focusWindow(w))
  host.addEventListener('scroll', hideBubble, true)
  if (!focused) {
    focused = w
    view = v
  }
  updateEmpty(w)
  return w
}

function addWindowPanel(w: FileWindow): void {
  const primary = w.id === 'files'
  layout.add({
    id: w.id,
    title: 'Files',
    body: w.el,
    className: 'fw-panel',
    defaultZone: 'right',
    onClose: primary ? undefined : () => closeWindow(w),
    closeTitle: primary ? 'Hide this file window' : 'Close this file window (its files move to the first one)'
  })
  if (w === focused) layout.element(w.id)?.classList.add('fw-focused')
}

/** A new, empty file window (place it with layout.place). */
function newWindow(): FileWindow {
  let n = 2
  while (windows.some((w) => w.id === `files:${n}`) || layout.knows(`files:${n}`)) n++
  const w = createWindow(`files:${n}`)
  addWindowPanel(w)
  return w
}

/** Close a secondary file window; its tabs move to the primary one, unsaved edits and all. */
function closeWindow(w: FileWindow): void {
  const main = primaryWindow()
  if (w === main) return
  if (w.active && files.has(w.active)) files.get(w.active)!.state = w.view.state
  const show = !main.active && w.tabs.length ? (w.active ?? w.tabs[0]) : null
  main.tabs.push(...w.tabs)
  w.tabs = []
  w.active = null
  removeWindow(w)
  if (show) showTab(main, show)
  renderTabs()
}

function removeWindow(w: FileWindow): void {
  const i = windows.indexOf(w)
  if (i <= 0) return
  windows.splice(i, 1)
  if (focused === w) focusWindow(windows[0])
  w.viewer?.dispose()
  w.view.destroy()
  layout.forget(w.id)
}

/** Where a file clicked in the Project tree opens: the file window used last. */
function targetWindow(): FileWindow {
  if (layout.isShown(focused.id)) return focused
  return windows.find((w) => layout.isShown(w.id)) ?? focused
}

/** Make `w` the focused file window: `view` and `active` follow it. */
function focusWindow(w: FileWindow, always = false): void {
  const changed = focused !== w
  if (changed) {
    const old = focused
    layout.element(old.id)?.classList.remove('fw-focused')
    focused = w
    view = w.view
    layout.element(w.id)?.classList.add('fw-focused')
    if (focusOn && settings.focusDim) {
      old.view.dispatch({ effects: dimCompartment.reconfigure(dimExtension(false)) })
      if (w.active && files.has(w.active)) view.dispatch({ effects: dimCompartment.reconfigure(dimExtension(true)) })
    }
  }
  active = w.active && files.has(w.active) ? w.active : null
  if (changed || always) focusChanged()
}

/** The focused window or its file changed: update what follows the open file. */
function focusChanged(): void {
  hideBubble()
  void updateWords()
  scheduleDocument(50)
  refreshProjectUi()
  followTargetPdf()
  if (active) {
    const pos = view.state.selection.main.head
    const line = view.state.doc.lineAt(pos)
    $('st-cursor').textContent = `Ln ${line.number}, Col ${pos - line.from + 1}`
  } else $('st-cursor').textContent = ''
}

/** Show the editor, the viewer or the empty message, whichever the window's active tab needs. */
function updateEmpty(w: FileWindow): void {
  const text = !!w.active && files.has(w.active)
  w.host.classList.toggle('hidden', !text)
  w.viewer?.el.classList.toggle('hidden', !w.active || text)
  w.emptyEl.classList.toggle('hidden', !!w.active)
}

// Viewable files per folder, in tree order (the viewer asks on every show); cleared when the tree changes.
const siblingCache = new Map<string, string[]>()
function viewerHost(w: FileWindow): ViewerHost {
  const dirOf = (p: string): string => p.slice(0, p.lastIndexOf('/') + 1)
  return {
    readBinary: (rel) => api.readBinary(rel),
    siblings: (rel) => {
      if (!project) return []
      const dir = dirOf(rel)
      let list = siblingCache.get(dir)
      if (!list) siblingCache.set(dir, (list = allFiles(project.tree, (p) => isViewable(p) && dirOf(p) === dir)))
      return list
    },
    navigate: (rel) => {
      const i = w.active ? w.tabs.indexOf(w.active) : -1
      if (i < 0 || w.active === rel || files.has(w.active!)) return
      const other = windowOf(rel)
      if (other) return switchTo(other, rel)
      w.tabs[i] = rel
      w.active = rel
      w.shown = rel
      void w.viewer?.show(rel)
      renderTabs()
    },
    reveal: (rel) => api.reveal(rel)
  }
}

const pdfOf = (p: string | null | undefined): string | null => (p ? p.replace(/\.tex$/i, '.pdf') : null)

/** A complete document of its own (not a standalone figure), like the paper or its supplement. */
const isRootDocument = (head: string): boolean => /^[^%\n]*\\documentclass(?!\s*(\[[^\]]*\])?\s*\{standalone\})/m.test(head)

/**
 * A .pdf that Compile makes goes to the PDF panel, the paper's and a supplement's alike (si.pdf
 * next to a complete si.tex); other PDFs are figures.
 */
async function isOutputPdf(path: string): Promise<boolean> {
  if (!project) return false
  if (path === lastPdf || pdfTabs.includes(path) || [...outputPdfs.values()].includes(path) || path === pdfOf(compileTarget()) || path === pdfOf(project.mainFile)) return true
  const tex = path.replace(/\.pdf$/i, '.tex')
  if (!allFiles(project.tree, (x) => x === tex).length) return false
  const head = (textOf(tex) ?? (await api.readFile(tex).catch(() => ''))).slice(0, 4000)
  return isRootDocument(head)
}

async function openFile(path: string, into?: FileWindow): Promise<void> {
  if (/\.pdf$/i.test(path) && (await isOutputPdf(path))) {
    if (!layout.isVisible('pdf')) layout.show('pdf')
    return showPdf(path)
  }
  const picture = isViewable(path)
  if (!picture && !isTextFile(path)) {
    api.reveal(path)
    return
  }
  const open = windowOf(path)
  if (open) {
    if (!layout.isVisible(open.id)) layout.show(open.id)
    return switchTo(open, path)
  }
  if (!picture && !files.has(path)) {
    let text: string
    try {
      text = await api.readFile(path)
    } catch (e) {
      await ask(`Could not open ${path}.`, ['OK'])
      return
    }
    const meanwhile = windowOf(path)
    if (meanwhile) return switchTo(meanwhile, path)
    const created = EditorState.create({ doc: text, extensions })
    const marks = problemMarks.get(path)
    files.set(path, { path, saved: text, dirty: false, state: marks ? created.update({ effects: setLineMarks.of(marks) }).state : created })
    placeIn(path)
    changes.placeIn(path)
    reviewCopy.placeIn(path)
  }
  const w = into ?? targetWindow()
  if (!layout.isVisible(w.id)) layout.show(w.id)
  w.tabs.push(path)
  switchTo(w, path)
}

/** Make `path` (one of w's tabs) the window's active tab, without moving the focus. */
function showTab(w: FileWindow, path: string): void {
  const f = files.get(path)
  if (w.active !== path) {
    if (w.active && files.has(w.active)) files.get(w.active)!.state = w.view.state
    w.view.setState(f ? f.state : emptyState())
    if (f) w.view.dispatch({ effects: [dimCompartment.reconfigure(dimExtension(focusOn && settings.focusDim && w === focused)), spellCompartment.reconfigure(spellExtension(settings.spellcheck))] })
    w.active = path
  }
  if (!f) {
    if (!w.viewer) {
      w.viewer = new FileViewer(viewerHost(w))
      w.viewer.el.classList.add('fw-viewer')
      w.el.append(w.viewer.el)
    }
    if (w.shown !== path) {
      w.shown = path
      void w.viewer.show(path)
    }
  }
  updateEmpty(w)
  if (w === focused) active = f ? path : null
  renderTabs()
}

function switchTo(w: FileWindow, path: string): void {
  showTab(w, path)
  focusWindow(w, true)
  if (files.has(path)) w.view.focus()
}

/** Move a tab to another window (or another place in its own), keeping its state. */
function moveTab(path: string, to: FileWindow, index?: number): void {
  const from = windowOf(path)
  if (!from) return
  const i = from.tabs.indexOf(path)
  const wasActive = from.active === path
  if (wasActive && files.has(path)) files.get(path)!.state = from.view.state
  from.tabs.splice(i, 1)
  if (wasActive && from !== to) {
    from.active = null
    from.view.setState(emptyState())
    const next = from.tabs[Math.min(i, from.tabs.length - 1)]
    if (next) showTab(from, next)
    else updateEmpty(from)
  }
  to.tabs.splice(Math.min(index ?? to.tabs.length, to.tabs.length), 0, path)
  if (from === to) return renderTabs()
  if (!from.tabs.length && from !== primaryWindow()) removeWindow(from)
  switchTo(to, path)
}

function renderTabs(): void {
  scheduleWorkspaceSave()
  home?.refresh()
  for (const w of windows) {
    w.tabsEl.replaceChildren(
      ...w.tabs.map((p) => {
        const f = files.get(p)
        const tab = document.createElement('div')
        tab.className = `tab${p === w.active ? ' active' : ''}${f?.dirty ? ' dirty' : ''}${f ? '' : ' viewer'}`
        tab.title = p
        tab.dataset.path = p
        tab.innerHTML = `<span></span>${TAB_CLOSE}`
        tab.firstElementChild!.textContent = p.split('/').pop()!
        tabRole(tab, p.split('/').pop()!, p === w.active, () => switchTo(w, p), () => void closeTab(p))
        if (f?.dirty) tab.setAttribute('aria-label', `${p.split('/').pop()!}, unsaved changes`)
        tab.addEventListener('pointerdown', (e) => {
          if (e.button === 0 && !(e.target as HTMLElement).closest('.close')) dragTab(e, p)
        })
        tab.addEventListener('mousedown', (e) => {
          if (e.button === 1) closeTab(p)
        })
        tab.addEventListener('click', (e) => {
          if ((e.target as HTMLElement).closest('.close')) closeTab(p)
          else switchTo(w, p)
        })
        return tab
      })
    )
    tabStop(w.tabsEl)
    updateEmpty(w)
  }
  // The status bar says whether everything is on disk (autosave makes this "Saved" again by itself).
  $('st-saved').textContent = !project ? '' : [...files.values()].some((f) => f.dirty) ? 'Unsaved changes' : 'Saved'
}

/** Drag a tab: onto a tab strip (reorder or move), into another file window, or to an edge (a new window there). */
function dragTab(e: PointerEvent, path: string): void {
  type Plan = { kind: 'strip'; w: FileWindow; index: number } | { kind: 'into'; w: FileWindow } | { kind: 'split'; target: string | null; side: Side }
  let origin = { left: 0, top: 0 }
  let strips: { w: FileWindow; r: DOMRect; tabs: DOMRect[] }[] = []
  let ready = false
  const decide = (x: number, y: number): { plan: Plan; rect: Rect } | null => {
    const from = windowOf(path)
    if (!from) return null
    for (const s of strips) {
      if (y < s.r.top - 4 || y > s.r.bottom + 4 || x < s.r.left || x > s.r.right) continue
      const index = s.tabs.filter((t) => x > t.left + t.width / 2).length
      const at = index < s.tabs.length ? s.tabs[index].left : s.tabs.length ? s.tabs[s.tabs.length - 1].right : s.r.left + 2
      return { plan: { kind: 'strip', w: s.w, index }, rect: { x: at - origin.left - 1, y: s.r.top - origin.top, w: 3, h: s.r.height } }
    }
    const h = layout.hit(x, y, origin)
    if (!h) return null
    if (h.side === 'center') {
      const w = windows.find((x) => x.id === h.id)
      return w && w !== from ? { plan: { kind: 'into', w }, rect: h.rect } : null
    }
    if (h.id === from.id && from.tabs.length === 1) return null
    return { plan: { kind: 'split', target: h.id, side: h.side }, rect: h.rect }
  }
  layout.drag(e, {
    label: path.split('/').pop()!,
    move: (x, y) => {
      if (!ready) {
        ready = true
        origin = layout.origin()
        strips = windows
          .filter((w) => layout.isVisible(w.id))
          .map((w) => ({ w, r: w.tabsEl.getBoundingClientRect(), tabs: [...w.tabsEl.querySelectorAll<HTMLElement>('.tab')].filter((t) => t.dataset.path !== path).map((t) => t.getBoundingClientRect()) }))
          .filter((s) => s.r.width > 0)
        document.querySelector(`.tab[data-path="${CSS.escape(path)}"]`)?.classList.add('being-dragged')
      }
      return decide(x, y)?.rect ?? null
    },
    drop: (x, y) => {
      const d = decide(x, y)
      if (!d) return
      const p = d.plan
      if (p.kind === 'strip') moveTab(path, p.w, p.index)
      else if (p.kind === 'into') moveTab(path, p.w)
      else {
        const w = newWindow()
        layout.place(w.id, p.target, p.side, p.target ? 0.5 : 0.25)
        moveTab(path, w)
      }
    },
    end: () => document.querySelector('.tab.being-dragged')?.classList.remove('being-dragged')
  })
}

async function closeTab(path: string): Promise<void> {
  const f = files.get(path)
  if (f) {
    const v = viewOf(path)
    if (v) f.state = v.state
    if (f.dirty) {
      const r = await ask(`Save changes to ${path}?`, ['Save', "Don't save", 'Cancel'])
      if (r === 2 || r === -1) return
      if (r === 0) await save(path, false)
    }
  }
  const w = windowOf(path)
  if (!w) return
  const i = w.tabs.indexOf(path)
  w.tabs.splice(i, 1)
  if (f) {
    files.delete(path)
    versions.closed(path)
  }
  if (w.active === path) {
    w.active = null
    w.shown = null
    const next = w.tabs[Math.min(i, w.tabs.length - 1)]
    if (next) switchTo(w, next)
    else if (w !== primaryWindow()) removeWindow(w)
    else {
      w.view.setState(emptyState())
      if (w === focused) active = null
      renderTabs()
      focusChanged()
    }
  } else renderTabs()
}

/** Copy each window's live editor state into `files`. */
function syncStates(): void {
  for (const w of windows) if (w.active && files.has(w.active)) files.get(w.active)!.state = w.view.state
}

/** Files were renamed or moved (fileops.ts already re-keyed `files`). */
function renamePaths(map: (p: string) => string | null): void {
  for (const w of windows) {
    w.tabs = w.tabs.map((p) => map(p) ?? p)
    const to = w.active && map(w.active)
    if (to) {
      w.active = to
      if (!files.has(to)) {
        w.shown = to
        void w.viewer?.show(to)
      }
    }
  }
  active = focused.active && files.has(focused.active) ? focused.active : null
}

// ---------- Each project's workspace: panels, file windows, tabs and cursors come back as you left them ----------
interface Workspace {
  at: number // when it was saved (the oldest are dropped past MAX_WORKSPACES)
  layout: unknown
  windows: { id: string; tabs: string[]; active: string | null }[]
  focused: string
  cursors: Record<string, [number, number]> // anchor, head
  folders?: string[] // folders open in the Project tree
  pdfs?: string[] // tabs in the PDF panel
}
const MAX_WORKSPACES = 40
let restoringWorkspace = false
let workspaceTimer = 0

// Quitting or closing the window with a project open keeps its last cursor positions too.
window.addEventListener('beforeunload', () => saveWorkspaceNow())

function scheduleWorkspaceSave(): void {
  clearTimeout(workspaceTimer)
  workspaceTimer = window.setTimeout(saveWorkspaceNow, 800)
}

function saveWorkspaceNow(): void {
  clearTimeout(workspaceTimer)
  if (!project || restoringWorkspace || !windows.length) return
  syncStates()
  const cursors: Workspace['cursors'] = {}
  for (const [path, f] of files) {
    const sel = (viewOf(path)?.state ?? f.state).selection.main
    cursors[path] = [sel.anchor, sel.head]
  }
  const ws: Workspace = {
    at: Date.now(),
    layout: JSON.parse(JSON.stringify(layout.state)),
    windows: windows.map((w) => ({ id: w.id, tabs: [...w.tabs], active: w.active })),
    focused: focused.id,
    cursors,
    folders: expandedFolders(),
    pdfs: [...pdfTabs]
  }
  const all = { ...(settings.workspaces ?? {}), [project.root]: ws } as Record<string, Workspace>
  const keep = Object.entries(all).sort((a, b) => b[1].at - a[1].at).slice(0, MAX_WORKSPACES)
  settings.workspaces = Object.fromEntries(keep)
  void api.setSettings({ workspaces: settings.workspaces })
}

/** Put `info`'s saved workspace back. False when there is none (or none of its files exist any more). */
async function restoreWorkspace(info: ProjectInfo): Promise<boolean> {
  const ws = settings.workspaces?.[info.root] as Workspace | undefined
  if (!ws || !Array.isArray(ws.windows)) return false
  // The panels first, with the file windows the layout names.
  layout.state = normalizeLayout(ws.layout, layout.workspaceSize())
  const wanted = new Set(layout.treeIds().filter((x) => /^files:\d+$/.test(x)))
  for (const w of [...windows]) if (w.id !== 'files' && !wanted.has(w.id)) removeWindow(w)
  for (const id of wanted) if (!windows.some((w) => w.id === id)) addWindowPanel(createWindow(id))
  layout.render()
  if (!problems.length && layout.isShown('problems')) layout.hide('problems') // nothing to report yet: it opens when a compile has something
  // Then each window's tabs, skipping files that are gone.
  const exists = new Set(allFiles(info.tree, () => true))
  let opened = 0
  for (const saved of ws.windows) {
    const w = windows.find((x) => x.id === saved.id) ?? primaryWindow()
    for (const path of saved.tabs) {
      if (!exists.has(path) || windowOf(path)) continue
      await openFile(path, w)
      if (windowOf(path)) opened++
    }
    if (saved.active && w.tabs.includes(saved.active)) showTab(w, saved.active)
  }
  // The cursor in each file, scrolled into view where it shows.
  for (const [path, [anchor, head]] of Object.entries(ws.cursors ?? {})) {
    const f = files.get(path)
    if (!f) continue
    const len = f.state.doc.length
    const sel = { anchor: Math.min(anchor, len), head: Math.min(head, len) }
    const v = viewOf(path)
    if (v) v.dispatch({ selection: sel, effects: EditorView.scrollIntoView(sel.head, { y: 'center' }) })
    else f.state = f.state.update({ selection: sel }).state
  }
  const fw = windows.find((x) => x.id === ws.focused)
  if (fw) focusWindow(fw, true)
  renderTabs()
  return opened > 0
}

/** Forget every open tab (another project is opening, or the folder closed). */
function clearWindows(): void {
  files.clear()
  for (const w of windows) {
    w.tabs = []
    w.active = null
    w.shown = null
    w.view.setState(emptyState())
  }
  active = null
  renderTabs()
}

async function save(path = active, maybeCompile = true, auto = false): Promise<void> {
  if (!path) return
  const f = files.get(path)
  if (!f) return
  const state = stateOf(path)!
  const text = state.doc.toString()
  await api.writeFile(path, text)
  f.saved = text
  f.dirty = false
  rootDocs.delete(path)
  versions.saved(path, text, auto)
  syncAnchors(path, state)
  changes.syncAnchors(path, state)
  if (path === project?.mainFile) mainTextCache = text
  if (path === project?.mainFile || preambles.some((f) => f.path === path)) void refreshPreambles()
  renderTabs()
  refreshIndex()
  refreshGit()
  if (maybeCompile && settings.compileOnSave && /\.(tex|bib|sty|cls)$/i.test(path)) compile()
}

async function saveAll(): Promise<void> {
  for (const f of files.values()) if (f.dirty) await save(f.path, false)
}

async function confirmDiscardAll(): Promise<boolean> {
  syncStates()
  const dirty = [...files.values()].filter((f) => f.dirty)
  if (!dirty.length) return true
  const r = await ask(`You have unsaved changes in ${dirty.map((f) => f.path).join(', ')}.`, ['Save all', 'Discard', 'Cancel'])
  if (r === 0) await saveAll()
  if (r === 1) await versions.discarded()
  return r === 0 || r === 1
}

/** Files changed on disk (by a collaborator, Dropbox, git or another editor). */
async function onDiskChange(paths: string[]): Promise<void> {
  for (const p of paths) rootDocs.delete(p)
  if (!project) return
  versions.diskChanged(paths)
  const structural = paths.some((p) => !p.startsWith('.opentex/') && !/\.(aux|log|fls|fdb_latexmk|synctex\.gz|out|toc|bbl|blg|bcf|xml)$/i.test(p))
  if (structural) reloadTree()
  projectSearch.diskChanged(paths)
  for (const w of windows) if (w.viewer && w.shown && paths.includes(w.shown)) void w.viewer.show(w.shown) // a figure was regenerated
  if (paths.includes(COMMENTS_FILE)) {
    const now = await api.readFile(COMMENTS_FILE).catch(() => '')
    if (now !== storeText) await loadComments() // a collaborator's comments arrived
  }
  for (const p of paths) {
    const f = files.get(p)
    if (!f) continue
    const disk: string | null = await api.readFile(p).catch(() => null)
    if (disk === null || disk === f.saved) continue
    if (!f.dirty) {
      // Reload silently, changing only the lines that changed, so the cursor, comments and suggested changes stay put.
      f.saved = disk
      const v = viewOf(p)
      const state = v ? v.state : f.state
      const tr = state.update({ changes: lineChanges(state.doc.toString(), disk) })
      if (v) v.dispatch(tr)
      else f.state = tr.state
      f.dirty = false
      placeIn(p) // match the comments to the new text
      changes.placeIn(p)
      renderTabs()
    } else {
      setCompileStatus(`${p} changed on disk; your unsaved edits are kept`, 'warn')
    }
  }
  if (paths.some((p) => p.endsWith('.tex'))) {
    await checkDetached()
    scheduleComments()
  }
  await changes.diskChanged(paths)
  void reviewCopy.diskChanged(paths)
  // A coworker's Word file or OpenTex reply saved into the paper's folder: offer to review it.
  for (const p of paths) if (/\.(docx|opentex)$/i.test(p) && !p.startsWith('.opentex/') && !/(^|\/)~\$/.test(p)) void noticeDocx(wordReviewHost, p)
  if (paths.some((p) => /\.(tex|bib)$/.test(p))) refreshIndex()
  if (paths.some((p) => p === project?.mainFile || preambles.some((f) => f.path === p))) void refreshPreambles()
  if (structural) refreshGit()
  if (lastPdf && paths.includes(lastPdf) && !compiling && Date.now() - lastPdfLoad > 2000 && !(stalePdf?.partial && stalePdf.path === lastPdf)) showPdf(lastPdf)
}

// ---------- Compile ----------
// The status bar's slot holds the last compile's result (compileStatus). Other messages ("Moved
// scratch.tex to the Trash") are passing news: they show in the notice under the ribbon, near the
// controls that caused them, and leave on their own. An error stays until it is dismissed.

function drawStatus(text: string, cls: string): void {
  const el = $('st-compile')
  el.textContent = text
  el.className = `st-result ${cls}`
  el.title = text.length > 60 ? text : text ? 'Show the problems from the last compile' : ''
}

/** A compile's progress or result: it stays until the next compile. */
function setCompileResult(text: string, cls = ''): void {
  compileStatus = { text, cls }
  drawStatus(text, cls)
  // Read out the result, not "Compiling…" (the Compile button already says that).
  if (cls) $('st-live').textContent = text
}

/** A passing message (what most of the app reports), with an optional action such as Undo. */
function setCompileStatus(text: string, cls = '', action?: { label: string; run: () => void }): void {
  clearTimeout(statusTimer)
  const n = $('notice')
  n.className = `notice ${cls}`
  n.setAttribute('role', cls === 'err' ? 'alert' : 'status')
  n.style.top = `${$('workspace').getBoundingClientRect().top + 8}px` // just under the ribbon, whatever its height
  n.querySelector('.notice-text')!.textContent = text
  const b = n.querySelector<HTMLButtonElement>('.notice-action')!
  b.classList.toggle('hidden', !action)
  b.textContent = action?.label ?? ''
  b.onclick = action
    ? () => {
        restoreStatus()
        action.run()
      }
    : null
  noticeLife = cls === 'err' ? 0 : action || cls === 'warn' ? 10000 : 6000
  if (noticeLife) statusTimer = window.setTimeout(restoreStatus, noticeLife)
}

/** Take the notice away. */
function restoreStatus(): void {
  clearTimeout(statusTimer)
  $('notice').classList.add('hidden')
}

const plural = (n: number, one: string, many = `${one}s`): string => `${n.toLocaleString()} ${n === 1 ? one : many}`

/** Join a path relative to a project file's folder ("../../thesis.tex") into a project path. */
function joinRel(fromFile: string, rel: string): string {
  const parts = fromFile.split('/').slice(0, -1)
  for (const seg of rel.trim().replace(/\\/g, '/').split('/')) {
    if (seg === '..') parts.pop()
    else if (seg && seg !== '.') parts.push(seg)
  }
  return parts.join('/')
}

/**
 * What Compile builds. Usually the main file, but the file you're editing wins when it names its
 * root with "% !TEX root = …", or when it is a complete document of its own (it has a
 * \documentclass), like a supplement (si.tex) that sits next to the paper.
 */
function compileTarget(): string | null {
  if (!project) return null
  if (active && /\.tex$/i.test(active) && active !== project.mainFile) {
    const head = (textOf(active) ?? '').slice(0, 4000)
    const root = head.match(/^%\s*!TEX\s+root\s*=\s*(.+?)\s*$/im)
    if (root) {
      const target = joinRel(active, root[1])
      if (allFiles(project.tree, (x) => x === target).length) return target
    }
    if (/^[^%\n]*\\documentclass/m.test(head)) return active
  }
  return project.mainFile ?? null
}
let lastTarget: string | null = null

/** After switching files: show the PDF of what Compile would build now, if it has one. */
function followTargetPdf(): void {
  const target = compileTarget()
  if (!project || !target) return
  const known = outputPdfs.get(target)
  if (known) {
    if (known !== lastPdf) void showPdf(known)
  } else void showOutputPdf(target, true)
}

/**
 * Shows the PDF Compile made of `target` last time, wherever it is: next to the .tex file, or in
 * the build folder a .latexmkrc names. onlyIfTarget: skip it if you've moved on to another file.
 */
async function showOutputPdf(target: string, onlyIfTarget: boolean): Promise<void> {
  const root = project?.root
  const engine = ($('engine') as HTMLSelectElement).value
  const path = await api.outputPdf(target, engine).catch(() => null)
  if (!path || !project || project.root !== root) return
  outputPdfs.set(target, path)
  if (onlyIfTarget && compileTarget() !== target) return
  if (path !== lastPdf && !compiling) await showPdf(path)
}

async function compile(): Promise<void> {
  if (!project) return
  const target = compileTarget()
  if (!target) {
    await ask('No main .tex file found. Right-click a .tex file in the sidebar and choose "Set as main file".', ['OK'])
    return
  }
  if (!tex?.found) {
    await ask('No TeX installation was found. Install MacTeX (macOS), MiKTeX (Windows) or TinyTeX, then restart OpenTex, or set the TeX folder in Settings.', ['OK'])
    return
  }
  if (compiling) {
    compileQueued = true
    return
  }
  compiling = true
  live.compileStarting()
  setCompiling(true)
  const other = target !== project.mainFile ? `${target.split('/').pop()} ` : '' // say so when it isn't the main file
  setCompileResult(other ? `Compiling ${other.trim()}…` : 'Compiling…')
  lastTarget = target
  await saveAll()
  const engine = ($('engine') as HTMLSelectElement).value as Engine
  let r: CompileResult
  try {
    r = await api.compile(target, engine)
  } catch (e) {
    setCompileResult(`Compile failed: ${(e as Error).message.replace(/^.*Error: /, '')}`, 'err')
    finishCompile()
    return
  }
  lastLog = r.log
  const errors = r.problems.filter((p) => p.severity === 'error').length
  const warnings = r.problems.length - errors
  const secs = (r.durationMs / 1000).toFixed(1)
  if (r.cancelled) setCompileResult('Compile stopped')
  else if (errors) setCompileResult(`${other}${plural(errors, 'error')}${warnings ? `, ${plural(warnings, 'warning')}` : ''}`, 'err')
  else setCompileResult(`${other ? `${other.trim()} compiled` : 'Compiled'} in ${secs}s${warnings ? ` · ${plural(warnings, 'warning')}` : ''}`, warnings ? 'warn' : 'ok')
  if (r.missingFiles.length) setCompileResult(`Missing package file: ${r.missingFiles.join(', ')}`, 'err')
  showProblems(r.problems, errors > 0)
  if (errors && !r.cancelled && !r.missingFiles.length) {
    // The first error in plain words, added to the result (and kept when a passing message comes and goes).
    const before = compileStatus.text
    void statusInWords(r.problems, explainHost, $('st-compile')).then(() => {
      const now = $('st-compile').textContent ?? ''
      if (compileStatus.text === before && now.startsWith(before)) compileStatus.text = now
    })
  }
  // A compile with errors still writes a PDF, often cut short. When the panel already shows this
  // paper's PDF, keep that one (the last that worked) and offer the new one, instead of replacing a
  // whole paper with half of it.
  const keep = !!r.pdf && errors > 0 && !r.cancelled && lastPdf === r.pdf
  if (!r.cancelled) {
    const shown = r.pdf ?? outputPdfs.get(target) ?? null
    if (!errors) setPdfStale(null)
    else if (shown) setPdfStale({ path: shown, text: keep || !r.pdf ? 'Showing the PDF from before this compile. Fix the error to update it.' : PARTIAL_PDF, partial: keep })
  }
  if (r.pdf) {
    outputPdfs.set(target, r.pdf)
    if (!keep) await showPdf(r.pdf)
  }
  finishCompile()
  if (r.missingFiles.length) offerMissing(r.missingFiles)
}

/** The Compile button while a compile runs: it says so, and a click stops it. */
function setCompiling(on: boolean): void {
  const b = $('btn-compile')
  b.classList.toggle('busy', on)
  b.setAttribute('aria-busy', String(on))
  b.querySelector('span')!.textContent = on ? 'Stop' : 'Compile'
  b.title = on ? 'Compiling… Click to stop' : `Compile (${keys('CmdOrCtrl+Return')})`
  b.setAttribute('aria-label', on ? 'Compiling. Stop' : 'Compile')
}

function finishCompile(): void {
  compiling = false
  setCompiling(false)
  if (compileQueued) {
    compileQueued = false
    compile()
  }
}

// ---------- The PDF panel: a tab for each compiled document (the paper, its supplement), like a file window ----------
let pdfTabs: string[] = []
const pdfScroll = new Map<string, number>() // where each PDF was scrolled to when you left its tab
const pdfTabsEl = document.createElement('div')
pdfTabsEl.className = 'tabs pdf-tabs'
pdfTabsEl.setAttribute('role', 'tablist')
pdfTabsEl.setAttribute('aria-label', 'Compiled PDFs')

// After a compile with errors the PDF is the one from before, or half made: a quiet strip on the PDF
// panel says so until a compile (or a live preview) works again.
const PARTIAL_PDF = 'This PDF is from a compile with errors, so it may be incomplete.'
const pdfStaleEl = document.createElement('div')
pdfStaleEl.className = 'pdf-stale hidden'
pdfStaleEl.setAttribute('role', 'status')
pdfStaleEl.innerHTML = '<span></span><div class="pdf-stale-actions"><button class="link" type="button" data-partial>Show what compiled</button><button class="link" type="button" data-problems>Show problems</button></div>'
pdfStaleEl.querySelector<HTMLElement>('[data-problems]')!.onclick = () => $('st-compile').click()
pdfStaleEl.querySelector<HTMLElement>('[data-partial]')!.onclick = () => {
  if (!stalePdf) return
  const path = stalePdf.path
  setPdfStale({ path, text: PARTIAL_PDF })
  void showPdf(path)
}
/** `partial`: the panel still shows the PDF from before a failed compile; the new, cut-short one is on disk. */
let stalePdf: { path: string; text: string; partial?: boolean } | null = null
function setPdfStale(s: { path: string; text: string; partial?: boolean } | null): void {
  stalePdf = s
  updatePdfStale()
}
/** Shown only while that PDF is the one in front. */
function updatePdfStale(): void {
  const on = !!stalePdf && stalePdf.path === lastPdf && !live.showing()
  pdfStaleEl.classList.toggle('hidden', !on)
  if (stalePdf) pdfStaleEl.firstElementChild!.textContent = stalePdf.text
  pdfStaleEl.querySelector('[data-partial]')!.classList.toggle('hidden', !stalePdf?.partial)
}

/** Show `path` in the PDF panel, in its own tab (the paper's PDF first). */
async function showPdf(path: string): Promise<void> {
  try {
    const data: Uint8Array = await api.readBinary(path)
    const other = lastPdf !== path
    if (other && lastPdf) pdfScroll.set(lastPdf, pdf.scrollRatio())
    if (!pdfTabs.includes(path)) {
      const main = project?.mainFile
      if (main && (path === outputPdfs.get(main) || path === pdfOf(main))) pdfTabs.unshift(path)
      else pdfTabs.push(path)
    }
    lastPdf = path
    lastPdfLoad = Date.now()
    live.projectPdfShown()
    renderPdfTabs()
    updatePdfStale()
    await pdf.load(data, other ? (pdfScroll.get(path) ?? 0) : undefined)
  } catch (e) {
    console.warn('Could not show PDF', e)
  }
}

function closePdfTab(path: string): void {
  const i = pdfTabs.indexOf(path)
  if (i < 0) return
  pdfTabs.splice(i, 1)
  pdfScroll.delete(path)
  if (path === lastPdf) {
    lastPdf = null
    const next = pdfTabs[Math.min(i, pdfTabs.length - 1)]
    if (next) void showPdf(next)
    else pdf.clear()
  }
  renderPdfTabs()
}

/** The PDF tabs you had, with the PDF of what Compile builds now (the paper, or the supplement you were in) in front. */
async function restorePdfTabs(info: ProjectInfo): Promise<void> {
  const exists = new Set(allFiles(info.tree, (p) => /\.pdf$/i.test(p)))
  const ws = settings.workspaces?.[info.root] as Workspace | undefined
  for (const p of ws?.pdfs ?? []) if (exists.has(p) && !pdfTabs.includes(p)) pdfTabs.push(p)
  renderPdfTabs()
  const target = compileTarget() ?? info.mainFile
  if (target) await showOutputPdf(target, false)
  if (!lastPdf && info.mainFile && target !== info.mainFile) await showOutputPdf(info.mainFile, false) // the supplement has no PDF yet
}

/** Forget every PDF tab (another project is opening, or the folder closed). */
function clearPdfs(): void {
  outputPdfs.clear()
  pdfTabs = []
  pdfScroll.clear()
  lastPdf = null
  pdf.clear()
  renderPdfTabs()
  setPdfStale(null)
}

function renderPdfTabs(): void {
  scheduleWorkspaceSave()
  pdfTabsEl.classList.toggle('hidden', !pdfTabs.length)
  pdfTabsEl.replaceChildren(
    ...pdfTabs.map((p) => {
      const tab = document.createElement('div')
      tab.className = `tab${p === lastPdf ? ' active' : ''}`
      tab.title = p
      tab.innerHTML = `<span></span>${TAB_CLOSE}`
      tab.firstElementChild!.textContent = p.split('/').pop()!
      tabRole(tab, p.split('/').pop()!, p === lastPdf, () => p !== lastPdf && void showPdf(p), () => closePdfTab(p))
      tab.addEventListener('mousedown', (e) => {
        if (e.button === 1) closePdfTab(p)
      })
      tab.addEventListener('click', (e) => {
        if ((e.target as HTMLElement).closest('.close')) closePdfTab(p)
        else if (p !== lastPdf) void showPdf(p)
      })
      return tab
    })
  )
  tabStop(pdfTabsEl)
  // Zoom and Fit width mean nothing until a PDF shows.
  $('pdf-extras').classList.toggle('no-pdf', !lastPdf)
}

// Plain-English explanations and one-click fixes for the problems list (see explain/).
const explainHost: ExplainHost = {
  get view() {
    return view
  },
  openFile,
  readText: async (p) => textOf(p) ?? (await api.readFile(p).catch(() => null)),
  files: () => (project ? allFiles(project.tree, () => true) : []),
  mainFile: () => project?.mainFile ?? null,
  target: () => lastTarget ?? project?.mainFile ?? null,
  citations: () => completion.citations,
  labels: () => completion.labels,
  commands: () => completion.commands,
  hasPackage,
  compile: () => void compile(),
  importRefs: () => void importRefs(),
  setEngine: (e) => {
    const s = $<HTMLSelectElement>('engine')
    s.value = e
    s.dispatchEvent(new Event('change'))
  },
  engine: () => $<HTMLSelectElement>('engine').value as Engine,
  status: (t, cls) => setCompileStatus(t, cls)
}

/** Where a problem is in the paper, and its plain-English explanation for a tooltip. */
interface ProblemPlace {
  file: string
  line: number
  at?: Spot // the exact spot the explanation found
}
let problemsGen = 0

/** Where TeX said the problem is, as a project path (macOS doesn't mind the case, so TeX may say Sub.tex for sub.tex). */
function texPlace(p: Problem): ProblemPlace | null {
  if (!p.line || !project) return null
  let file = p.file ?? lastTarget ?? project.mainFile
  if (p.file) file = allFiles(project.tree, (f) => f.toLowerCase() === p.file!.toLowerCase())[0] ?? p.file
  return file ? { file, line: p.line } : null
}

/**
 * Where a problem really is. TeX names the line of the main file it was reading (often the
 * \input line); the explanation usually finds the real file and line, and that wins.
 */
async function realPlace(p: Problem, i: number, list: Problem[]): Promise<{ place: ProblemPlace | null; title: string }> {
  const ex = await explain(p, i, list, explainHost)
  const title = ex ? ex.text.replace(/`/g, '') : p.message
  if (ex?.at) return { place: { file: ex.at.file, line: ex.at.line, at: ex.at }, title }
  return { place: texPlace(p), title }
}

function showProblems(list: Problem[], open: boolean): void {
  problems = list
  const gen = ++problemsGen
  layout.setTitle('problems', list.length ? `Problems (${list.length})` : 'Problems')
  const places = list.map((p, i) => realPlace(p, i, list))
  const ul = $('problems-list')
  ul.replaceChildren(
    ...list.map((p, i) => {
      const li = document.createElement('li')
      li.className = p.severity
      const loc = p.line ? `${p.file ?? lastTarget ?? project?.mainFile ?? ''}:${p.line}` : p.file ?? ''
      // The place is a real button, so the error can be reached and followed from the keyboard; the row's click does the same.
      li.innerHTML = `<span class="sev">${p.severity === 'error' ? SEV_ERROR : SEV_WARNING}<span class="sr-only">${p.severity === 'error' ? 'Error' : 'Warning'}</span></span>${loc ? '<button class="loc" type="button"></button>' : '<span class="loc"></span>'}<span class="msg"></span>`
      const locEl = li.querySelector<HTMLElement>('.loc')!
      locEl.textContent = loc
      if (loc) locEl.setAttribute('aria-label', `Show ${loc.replace(/:(\d+)$/, ' line $1')} in the editor`)
      li.querySelector('.msg')!.textContent = p.message
      li.addEventListener('click', async (e) => {
        if ((e.target as HTMLElement).closest('button, summary, a') && e.target !== locEl) return
        const { place } = await places[i]
        if (!place) return
        if (place.at) return selectSpot(explainHost, place.at)
        await openFile(place.file)
        goToLine(view, place.line)
      })
      return li
    })
  )
  void markProblems(list, places, gen)
  if (open && list.length) layout.show('problems')
  if (!list.length && layout.isShown('problems')) layout.hide('problems')
  // Once the explanations are in, give the panel the room its list needs (up to 45% of the column).
  void decorateProblems(ul, list, explainHost).then(async () => {
    if (gen !== problemsGen) return
    fitProblems()
    // The panel has just taken room from the editor: bring the first error's line back into view
    // (only when its file is the one in front; nothing is opened and the cursor stays put).
    if (!open) return
    const first = list.findIndex((p) => p.severity === 'error')
    const place = first >= 0 ? (await places[first]).place : null
    if (gen !== problemsGen || !place || place.file !== active) return
    const doc = view.state.doc
    requestAnimationFrame(() => view.dispatch({ effects: EditorView.scrollIntoView(doc.line(Math.min(Math.max(1, place.line), doc.lines)).from, { y: 'center' }) }))
  })
}

const SEV_ERROR = '<svg viewBox="0 0 20 20" aria-hidden="true"><circle cx="10" cy="10" r="7"/><path d="M7.5 7.5l5 5M12.5 7.5l-5 5"/></svg>'
const SEV_WARNING = '<svg viewBox="0 0 20 20" aria-hidden="true"><path d="M10 3.5l7 12.5H3z"/><path d="M10 8.5v3.5M10 14.2v.3"/></svg>'

/** Problems takes the height of its list, between a quarter and 45% of the workspace, so the first errors show whole. */
function fitProblems(): void {
  if (!layout.isVisible('problems')) return
  const h = layout.workspaceSize().h
  if (!h) return
  const want = ($('problems-list').scrollHeight + 44) / h
  layout.grow('problems', Math.min(0.45, Math.max(0.25, want)))
}

/** Once the real places are known: name them on the cards, and mark the lines in the editor. */
async function markProblems(list: Problem[], places: Promise<{ place: ProblemPlace | null; title: string }>[], gen: number): Promise<void> {
  const found = await Promise.all(places)
  if (gen !== problemsGen) return // a newer compile
  const items = $('problems-list').children
  const marks = new Map<string, LineMark[]>()
  found.forEach(({ place, title }, i) => {
    if (!place) return
    if (!marks.has(place.file)) marks.set(place.file, [])
    marks.get(place.file)!.push({ line: place.line, severity: list[i].severity, title })
    const loc = items[i]?.querySelector<HTMLElement>('.loc')
    if (loc && place.at && loc.textContent !== `${place.file}:${place.line}`) {
      loc.title = `TeX reported ${loc.textContent}`
      loc.textContent = `${place.file}:${place.line}`
    }
  })
  const before = problemMarks
  problemMarks = marks
  for (const path of files.keys()) {
    if (!before.has(path) && !marks.has(path)) continue
    const st = stateOf(path)
    if (st) dispatchTo(path, st.update({ effects: setLineMarks.of(marks.get(path) ?? []) }))
  }
}

// ---------- Interface zoom ----------
const ZOOMS = [0.6, 0.67, 0.75, 0.8, 0.9, 1, 1.1, 1.25, 1.4, 1.6, 1.8, 2]
function zoom(dir: 1 | -1 | 0): void {
  const cur = settings.uiZoom || 1
  let next = 1
  if (dir !== 0) {
    const i = ZOOMS.findIndex((z) => z >= cur - 0.001)
    next = ZOOMS[Math.max(0, Math.min(ZOOMS.length - 1, (i < 0 ? ZOOMS.indexOf(1) : i) + dir))]
  }
  api.setZoom(next)
  updateSettings({ uiZoom: next })
  setCompileStatus(`Interface size ${Math.round(next * 100)}%`)
}
document.addEventListener(
  'keydown',
  (e) => {
    if (!(e.ctrlKey || e.metaKey) || e.altKey) return
    const k = e.key
    if (k === '=' || k === '+') zoom(1)
    else if (k === '-' || k === '_') zoom(-1)
    else if (k === '0') zoom(0)
    else return
    e.preventDefault()
    e.stopPropagation()
  },
  true
)

// Review → Accept / Reject Change (Ctrl/Cmd+Alt+Return, Ctrl/Cmd+Alt+Backspace). The menu shows the keys without taking them system-wide.
document.addEventListener(
  'keydown',
  (e) => {
    if (!(e.ctrlKey || e.metaKey) || !e.altKey || !project) return
    if (e.key === 'Enter') void actions['accept-change']()
    else if (e.key === 'Backspace') void actions['reject-change']()
    else return
    e.preventDefault()
    e.stopPropagation()
  },
  true
)

// ---------- Focus mode ----------
let exitTimer = 0
function setFocus(on: boolean): void {
  focusOn = on
  document.body.classList.toggle('focus', on)
  setPressed($('btn-focus'), on)
  view.dispatch({ effects: dimCompartment.reconfigure(dimExtension(on && settings.focusDim)) })
  if (settings.focusFullscreen) api.setFullscreen(on)
  if (on) flashExit()
  view.requestMeasure()
  view.focus()
}
function flashExit(): void {
  const b = $('focus-exit')
  b.classList.add('show')
  clearTimeout(exitTimer)
  exitTimer = window.setTimeout(() => b.classList.remove('show'), 1800)
}
document.addEventListener('mousemove', () => focusOn && flashExit())
document.addEventListener(
  'keydown',
  (e) => {
    // Esc leaves focus mode unless it is closing the search panel or a dialog.
    if (e.key === 'Escape' && focusOn && !document.querySelector('.cm-search') && !document.querySelector('dialog[open]')) {
      e.preventDefault()
      setFocus(false)
    }
  },
  true
)

// ---------- TinyTeX ----------
/** Run a long task while showing its output in a dialog. */
/** A dialog with a live log while task runs. closeOnSuccess: when a result dialog follows, close by itself if it worked (failures still wait, to show the log). */
async function withProgress(title: string, task: () => Promise<boolean>, opts: { closeOnSuccess?: boolean; cancel?: () => Promise<unknown> } = {}): Promise<boolean> {
  const d = $<HTMLDialogElement>('modal')
  d.removeAttribute('aria-label')
  d.setAttribute('aria-labelledby', 'progress-title')
  // One line says what is happening now; the installer's own output is under Details.
  d.innerHTML = `<div class="modal-body"><h2 class="modal-title" id="progress-title"></h2><p class="progress-now" role="status">Starting…</p></div>
    <details class="progress-details"><summary>Details</summary><pre class="progress-log" tabindex="0"></pre></details>
    <div class="modal-actions"><button type="button" data-cancel class="hidden">Cancel</button><button class="primary" data-done disabled>Working…</button></div>`
  d.querySelector('h2')!.textContent = title
  const logEl = d.querySelector('pre')!
  const nowEl = d.querySelector<HTMLElement>('.progress-now')!
  const details = d.querySelector('details')!
  // Installers redraw their progress line with backspaces or carriage returns ("61% 6710 - file"):
  // keep only what's left after the redraw, show one updating percentage line instead of thousands,
  // and keep just the last few hundred lines so a long install stays light.
  const lines: string[] = []
  const percent = /^\d+%/
  progressSink = (raw) => {
    for (const piece of raw.split('\n')) {
      const line = piece.split(/[\r\b]+/).map((x) => x.trim()).filter(Boolean).pop()?.replace(/\s{2,}/g, ' ')
      if (!line) continue
      if (percent.test(line) && percent.test(lines[lines.length - 1] ?? '')) lines[lines.length - 1] = line
      else lines.push(line)
    }
    if (lines.length > 400) lines.splice(0, lines.length - 400)
    logEl.textContent = lines.join('\n')
    logEl.scrollTop = logEl.scrollHeight
    nowEl.textContent = lines[lines.length - 1] ?? ''
  }
  const keepOpen = (e: Event): void => e.preventDefault() // Esc can't hide a running install
  d.addEventListener('cancel', keepOpen)
  const cancelBtn = d.querySelector<HTMLButtonElement>('[data-cancel]')!
  let cancelled = false
  if (opts.cancel) {
    cancelBtn.classList.remove('hidden')
    cancelBtn.onclick = () => {
      cancelled = true
      cancelBtn.disabled = true
      cancelBtn.textContent = 'Cancelling…'
      void opts.cancel!()
    }
  }
  d.showModal()
  ;(opts.cancel ? cancelBtn : logEl).focus()
  const ok = await task().catch(() => false)
  progressSink = null
  d.removeEventListener('cancel', keepOpen)
  if (ok && opts.closeOnSuccess) {
    d.close()
    return ok
  }
  cancelBtn.classList.add('hidden')
  if (!ok) {
    details.open = !cancelled
    nowEl.textContent = cancelled ? 'Cancelled. Nothing was installed.' : 'That didn’t work. The details below say why.'
  }
  const btn = d.querySelector<HTMLButtonElement>('[data-done]')!
  btn.disabled = false
  btn.textContent = ok ? 'Done' : 'Close'
  btn.focus()
  await new Promise<void>((r) => (btn.onclick = () => (d.close(), r())))
  return ok
}
let progressSink: ((line: string) => void) | null = null

async function installTinyTex(): Promise<void> {
  const r = await ask(
    'TinyTeX is a small (about 100 MB), standard TeX installation. OpenTex will download it from the TinyTeX project on GitHub and install it in your user folder. No administrator password is needed.',
    ['Install TinyTeX', 'Cancel']
  )
  if (r !== 0) return
  const ok = await withProgress('Installing TinyTeX', () => api.installTinyTex(), { cancel: () => api.cancelInstall() })
  await refreshTex()
  if (ok && tex.found) setCompileStatus('TinyTeX installed. Missing packages are offered when a paper needs them.', 'ok')
}

/** Download fonts for Home → Font. A TinyTeX OpenTex can add to does it here; a system TeX needs the
 *  user's password, so they get the command to run. Resolves with the files still missing, or null. */
async function installFonts(pkgs: string[], files: string[], name: string): Promise<string[] | null> {
  if (!(await api.canInstallPackages())) {
    const win = navigator.platform.startsWith('Win')
    const cmd = `${win ? '' : 'sudo '}tlmgr install ${pkgs.join(' ')}`
    const how = win
      ? `<p>Open <b>MiKTeX Console</b>, go to <b>Packages</b>, search for <b>${pkgs.join(', ')}</b> and click <b>+</b> to install it. With TeX Live instead, run this in a Command Prompt opened as administrator:</p>`
      : `<p>Your TeX installation belongs to the system, so adding a font needs your password. Open <b>Terminal</b>, paste this command, press Return and type your password:</p>`
    await modal(
      `<div class="modal-body"><h2 class="modal-title">Download ${name}</h2>${how}<pre class="hm-cmd">${cmd}</pre><p class="hint">Then choose ${name} again.</p></div>
       <div class="modal-actions"><button data-copy>Copy Command</button><button class="primary" data-value="ok">Done</button></div>`,
      (d) => {
        const b = d.querySelector<HTMLButtonElement>('[data-copy]')!
        b.onclick = () => {
          void navigator.clipboard.writeText(cmd)
          b.textContent = 'Copied'
        }
      }
    )
    return null
  }
  if ((await ask(`${name} isn’t installed yet. Download it now?`, ['Download', 'Cancel'])) !== 0) return null
  let left = files
  await withProgress(`Installing ${name}`, async () => {
    left = await api.installPackages(pkgs, files)
    return left.length === 0
  }, { closeOnSuccess: true })
  return left
}

async function offerMissing(missing: string[]): Promise<void> {
  if (!(await api.canInstallPackages())) {
    await ask(
      `Your TeX installation is missing ${missing.join(', ')}. Install the package that provides it with your TeX distribution's package manager (TeX Live Utility on macOS, MiKTeX Console on Windows), then compile again.`,
      ['OK']
    )
    return
  }
  const r = await ask(`This paper needs ${missing.join(', ')}, which isn't installed. Install it now?`, ['Install', 'Not now'])
  if (r !== 0) return
  if (await withProgress('Installing missing packages', () => api.installMissing(missing))) compile()
}

// ---------- Comments (kept in comments.opentex.json, never in the .tex text) ----------
let store: Thread[] = []
let storeText = '' // last contents read or written, to tell our own writes from a collaborator's
const detached = new Set<string>() // comments whose text can't be found any more
let autoMigrate = false
let commentsTimer = 0
function scheduleComments(): void {
  clearTimeout(commentsTimer)
  commentsTimer = window.setTimeout(renderComments, 200)
}

function textOf(path: string): string | null {
  return stateOf(path)?.doc.toString() ?? null
}
function stateOf(path: string): EditorState | null {
  return viewOf(path)?.state ?? files.get(path)?.state ?? null
}

/** Apply a transaction made from stateOf(path) to that file, in its editor if it is showing. */
function dispatchTo(path: string, tr: Transaction): void {
  const v = viewOf(path)
  if (v) v.dispatch(tr)
  else {
    const f = files.get(path)
    if (f) f.state = tr.state
  }
}

/** A file was edited without its editor showing (accepting a suggested change in a background tab). */
function markDirty(path: string): void {
  const f = files.get(path)
  if (f && !f.dirty) {
    f.dirty = true
    renderTabs()
  }
}

/** The comments file is there but can't be read (a merge conflict, say): never write over it. */
let commentsUnreadable = false

async function loadComments(): Promise<void> {
  store = []
  detached.clear()
  commentsUnreadable = false
  if (!project) return
  storeText = await api.readFile(COMMENTS_FILE).catch(() => '')
  if (storeText.trim()) {
    try {
      const d = JSON.parse(storeText.replace(/^\uFEFF/, '')) as StoreFile // a byte-order mark from Notepad is fine
      store = Array.isArray(d.threads) ? d.threads.filter((t) => t && t.id && t.file) : []
    } catch {
      commentsUnreadable = true
      setCompileStatus(`${COMMENTS_FILE} could not be read, so comments are not shown`, 'warn')
    }
  }
  for (const f of files.keys()) placeIn(f)
  await checkDetached()
  // In the standard layout Comments follows the paper: open when it has open comments, a strip when it has none.
  layout.follow('comments', store.some((t) => !t.resolved))
  scheduleComments()
}

let warnedUnreadable = false

async function saveComments(): Promise<void> {
  if (!project) return
  if (!store.length && !storeText) return // nothing to save and no file yet
  if (commentsUnreadable) {
    // Saving now would replace everyone's comments with only the ones made since. Leave the file alone.
    if (!warnedUnreadable) {
      warnedUnreadable = true
      await ask(
        `${COMMENTS_FILE} can't be read, so OpenTex won't change it: saving now would delete the comments in it. It may have a sync or merge conflict. Fix or replace the file (an earlier copy from Dropbox, OneDrive or git), and the comments will come back. New comments can't be kept until then.`,
        ['OK']
      )
    }
    return
  }
  storeText = JSON.stringify({ version: 1, threads: store } satisfies StoreFile, null, 2) + '\n'
  await api.writeFile(COMMENTS_FILE, storeText)
}

function applyPlaced(path: string, placed: Placed[]): void {
  const f = files.get(path)
  if (!f) return
  const v = viewOf(path)
  if (v) v.dispatch({ effects: setComments.of(placed) })
  else f.state = f.state.update({ effects: setComments.of(placed) }).state
}

/** Match a file's comments to its current text and show them in its editor. */
function placeIn(path: string): void {
  const state = stateOf(path)
  if (!state) return
  const text = state.doc.toString()
  const placed: Placed[] = []
  for (const t of store.filter((x) => x.file === path)) {
    const r = locate(text, t)
    if (r) {
      placed.push({ id: t.id, ...r, resolved: t.resolved })
      detached.delete(t.id)
    } else detached.add(t.id)
  }
  applyPlaced(path, placed)
}

/** Redraw a file's comments at their current (live) positions, e.g. after resolving one. */
function redraw(path: string, extra?: Placed): void {
  const state = stateOf(path)
  if (!state) return
  const byId = new Map(store.map((t) => [t.id, t]))
  const placed = placedIn(state)
    .filter((p) => byId.has(p.id) && p.id !== extra?.id)
    .map((p) => ({ ...p, resolved: byId.get(p.id)!.resolved }))
  if (extra) placed.push(extra)
  applyPlaced(path, placed)
}

/** On save: record where each comment is now, so the comments file matches the saved text. */
function syncAnchors(path: string, state: EditorState): void {
  const mine = store.filter((t) => t.file === path)
  if (!mine.length) return
  const text = state.doc.toString()
  const live = new Map(placedIn(state).map((p) => [p.id, p]))
  const before = JSON.stringify(mine)
  for (const t of mine) {
    const p = live.get(t.id)
    if (p) {
      Object.assign(t, anchorAt(text, p.from, p.to))
      detached.delete(t.id)
    } else detached.add(t.id) // its text was deleted
  }
  if (JSON.stringify(mine) !== before) saveComments()
  scheduleComments()
}

/** For files that aren't open, check against the text on disk which comments still fit. */
async function checkDetached(): Promise<void> {
  const disk = new Map<string, string | null>()
  for (const t of store) {
    if (files.has(t.file)) continue
    if (!disk.has(t.file)) disk.set(t.file, await api.readFile(t.file).catch(() => null))
    const text = disk.get(t.file)
    if (text != null && locate(text, t)) detached.delete(t.id)
    else detached.add(t.id)
  }
}

function lineOf(t: Thread): number | null {
  const state = stateOf(t.file)
  const p = state && placedIn(state).find((x) => x.id === t.id)
  return p ? state!.doc.lineAt(p.from).number : null
}

/** "Nov 11", with the year when it isn't this one (comments store the day as 2026-11-11). */
function shortDate(iso: string): string {
  const m = iso.match(/^(\d{4})-(\d{2})-(\d{2})/)
  if (!m) return iso
  const d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]))
  const thisYear = d.getFullYear() === new Date().getFullYear()
  return d.toLocaleDateString(undefined, thisYear ? { month: 'short', day: 'numeric' } : { month: 'short', day: 'numeric', year: 'numeric' })
}

/** Comments in reading order: the main file first, then the other files by name, each from its top. */
function inReadingOrder(list: Thread[]): Thread[] {
  const main = project?.mainFile
  return list
    .map((t) => ({ t, first: t.file === main ? 0 : 1, line: lineOf(t) ?? Number.MAX_SAFE_INTEGER }))
    .sort((a, b) => a.first - b.first || a.t.file.localeCompare(b.t.file) || a.line - b.line)
    .map((x) => x.t)
}

// A comment or a reply is typed in the Comments panel itself, never in a dialog over the text.
// The box is kept across redraws of the list, so what was typed stays.
let composing: { /** 'new', or the id of the thread being replied to */ on: string; el: HTMLElement } | null = null

/** The box and its buttons. `askName` is the name to suggest when none is set yet (null: one is set). */
function composer(o: { label: string; button: string; askName: string | null; submit: (text: string, name: string | null) => void }): HTMLFormElement {
  const f = document.createElement('form')
  f.className = 'c-compose'
  f.innerHTML = `${o.askName !== null ? '<label class="c-name">Your name, shown on your comments<input type="text" autocomplete="name" /></label>' : ''}
    <textarea rows="3" spellcheck="true"></textarea>
    <div class="c-compose-row"><span class="c-hint"></span><button type="button" data-cancel>Cancel</button><button class="primary" type="submit"></button></div>`
  const name = f.querySelector<HTMLInputElement>('input')
  if (name) name.value = o.askName ?? ''
  const box = f.querySelector('textarea')!
  box.setAttribute('aria-label', o.label)
  box.placeholder = o.label
  f.querySelector('.c-hint')!.textContent = `${keys('CmdOrCtrl+Return')} to save`
  f.querySelector<HTMLButtonElement>('button.primary')!.textContent = o.button
  const stop = (): void => {
    composing = null
    renderComments()
  }
  f.querySelector<HTMLButtonElement>('[data-cancel]')!.onclick = stop
  f.onclick = (e) => e.stopPropagation()
  f.onsubmit = (e) => {
    e.preventDefault()
    const text = box.value.trim()
    const who = name ? name.value.trim() : null
    if (name && !who) return name.focus()
    if (!text) return box.focus()
    composing = null
    o.submit(text, who)
  }
  f.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && (e.metaKey || e.ctrlKey) && !e.isComposing) {
      e.preventDefault()
      f.requestSubmit()
    } else if (e.key === 'Escape') {
      e.preventDefault()
      e.stopPropagation()
      stop()
      view.focus()
    }
  })
  return f
}

/** Open the box in the panel (`on`: 'new' or a thread's id) and put the cursor in it. */
async function compose(on: string, make: (askName: string | null) => HTMLElement): Promise<void> {
  const askName = settings.authorName ? null : await api.fullName().catch(() => '')
  const el = make(askName)
  composing = { on, el }
  if (!layout.isVisible('comments')) layout.show('comments')
  renderComments()
  el.scrollIntoView({ block: 'nearest' })
  el.querySelector<HTMLElement>(askName === '' ? 'input' : 'textarea')?.focus()
}

function renderComments(): void {
  const open = store.filter((t) => !t.resolved).length
  const count = $('comment-count')
  count.textContent = open ? String(open) : ''
  count.title = open ? plural(open, 'open comment') : ''
  if (!layout.isVisible('comments')) return
  const showResolved = ($('show-resolved') as HTMLInputElement).checked
  const list = $('comments-list')
  const shown = inReadingOrder(store.filter((t) => showResolved || !t.resolved))
  if (composing && composing.on !== 'new' && !shown.some((t) => t.id === composing!.on)) composing = null
  const draft = composing?.on === 'new' ? composing.el : null
  // Redrawing moves the box in the page: give the cursor back to whatever in it had it.
  const typing = composing?.el.contains(document.activeElement) ? (document.activeElement as HTMLElement) : null
  if (!shown.length && !draft) {
    list.innerHTML = `<div class="c-empty">${store.length ? 'No open comments.' : `No comments yet. Select some text in the editor or the PDF and click <b>+ Comment</b>, or right-click it. Press ${keys('CmdOrCtrl+Shift+M')} to comment at the cursor.`}</div>`
    return
  }
  list.replaceChildren(
    ...(draft ? [draft] : []),
    ...shown.map((t) => {
      const card = document.createElement('div')
      const broken = detached.has(t.id)
      card.className = `c-card${t.resolved ? ' resolved' : ''}${broken ? ' detached' : ''}`
      card.dataset.id = t.id
      card.setAttribute('role', 'listitem')
      const entry = (e: { author: string; date: string; text: string }, cls = ''): HTMLElement => {
        const d = document.createElement('div')
        d.className = cls
        d.innerHTML = `<div class="c-meta"><b></b><span></span></div><div class="c-text"></div>`
        d.querySelector('b')!.textContent = e.author || 'Anonymous'
        const when = d.querySelector<HTMLElement>('.c-meta span')!
        when.textContent = shortDate(e.date)
        when.title = e.date
        d.querySelector('.c-text')!.textContent = e.text
        return d
      }
      if (broken) {
        const b = document.createElement('button')
        b.className = 'c-broken'
        b.title = 'The text this comment was on has changed or moved. Click to re-link it.'
        b.innerHTML = '<svg viewBox="0 0 20 20" aria-hidden="true"><path d="M8.5 11.5l3-3M7 9.2 5.4 10.8a2.6 2.6 0 0 0 3.7 3.7l1.6-1.6M13 10.8l1.6-1.6a2.6 2.6 0 0 0-3.7-3.7L9.3 7.1M4 4l2 2M16 16l-2-2"/></svg> Not found in the text · Re-link'
        b.onclick = (e) => {
          e.stopPropagation()
          relink(t)
        }
        card.appendChild(b)
      }
      if (t.quote.trim()) {
        const q = document.createElement('div')
        q.className = 'c-quote'
        const short = t.quote.replace(/\s+/g, ' ').trim()
        q.textContent = `“${short.length > 140 ? short.slice(0, 140) + '…' : short}”`
        card.appendChild(q)
      }
      card.appendChild(entry(t))
      t.replies.forEach((r) => card.appendChild(entry(r, 'c-reply')))
      // Where it is in the paper: a real button, so the keyboard can follow a comment to its text too.
      const ctx = document.createElement('button')
      ctx.type = 'button'
      ctx.className = 'c-ctx'
      const ln = lineOf(t)
      ctx.textContent = `${t.file}${ln ? `:${ln}` : ''}`
      ctx.title = 'Show this in the text'
      ctx.setAttribute('aria-label', `Show ${t.file}${ln ? ` line ${ln}` : ''} in the text`)
      ctx.onclick = (e) => {
        e.stopPropagation()
        void showThread(t)
      }
      card.appendChild(ctx)
      if (composing?.on === t.id) card.appendChild(composing.el)
      else {
        const actions = document.createElement('div')
        actions.className = 'c-actions'
        const btn = (label: string, fn: () => void): void => {
          const b = document.createElement('button')
          b.textContent = label
          b.onclick = (e) => {
            e.stopPropagation()
            fn()
          }
          actions.appendChild(b)
        }
        btn('Reply', () => replyTo(t))
        btn(t.resolved ? 'Reopen' : 'Resolve', () => setResolved(t, !t.resolved))
        btn('Delete', () => deleteThread(t))
        card.appendChild(actions)
      }
      card.onclick = () => showThread(t)
      return card
    })
  )
  typing?.focus()
}

/** Jump to a comment's text in the editor and select it. */
async function showThread(t: Thread): Promise<void> {
  if (detached.has(t.id)) {
    await relink(t)
    return
  }
  await openFile(t.file)
  const p = placedIn(view.state).find((x) => x.id === t.id)
  if (!p) return
  view.dispatch({ selection: { anchor: p.from, head: p.to }, effects: EditorView.scrollIntoView(p.from, { y: 'center' }) })
  view.focus()
}

/** Clicking commented text in the editor highlights its card. */
function focusCard(id: string): void {
  if (!store.some((t) => t.id === id)) return
  if (!layout.isVisible('comments')) layout.show('comments')
  renderComments()
  const card = $('comments-list').querySelector<HTMLElement>(`[data-id="${id}"]`)
  if (!card) return
  card.scrollIntoView({ block: 'nearest', behavior: 'smooth' })
  card.classList.remove('flash')
  void card.offsetWidth
  card.classList.add('flash')
}

/**
 * Add a comment on the editor selection (or at the cursor). From the PDF, `target` names the
 * source file and line found with SyncTeX, and the PDF text, which is looked up near that line.
 * The comment is typed in the Comments panel, on a card that shows what it will be attached to.
 */
async function addComment(target?: { file: string; line: number; quote: string }): Promise<void> {
  if (!target && (!active || !active.endsWith('.tex'))) {
    await ask('Open a .tex file and select the text (or click where) you want to comment.', ['OK'])
    return
  }
  hideBubble()
  let { from, to } = view.state.selection.main
  if (target) {
    await openFile(target.file)
    const doc = view.state.doc
    const line = doc.line(Math.min(Math.max(1, target.line), doc.lines))
    const end = doc.line(Math.min(doc.lines, line.number + 4)).to
    const hit = findQuote(doc.sliceString(line.from, end), target.quote)
    from = hit ? line.from + hit[0] : line.from
    to = hit ? line.from + hit[1] : line.from
  }
  // Where it goes is fixed now, as an anchor in the text: the selection may be gone, and the text
  // edited, by the time the comment is typed.
  const file = active!
  const anchor = anchorAt(view.state.doc.toString(), from, to)
  const place = `${file}:${view.state.doc.lineAt(from).number}`
  const short = (target ? target.quote : view.state.sliceDoc(from, to)).replace(/\s+/g, ' ').trim()
  await compose('new', (askName) => {
    const card = document.createElement('div')
    card.className = 'c-card c-draft'
    card.setAttribute('role', 'listitem')
    if (short) {
      const q = document.createElement('div')
      q.className = 'c-quote'
      q.textContent = `“${short.length > 140 ? short.slice(0, 140) + '…' : short}”`
      card.appendChild(q)
    }
    const ctx = document.createElement('div')
    ctx.className = 'c-ctx'
    ctx.textContent = short ? place : `At the cursor · ${place}`
    card.append(
      ctx,
      composer({
        label: 'Comment',
        button: 'Comment',
        askName,
        submit: async (text, who) => {
          if (who) await updateSettings({ authorName: who })
          const t: Thread = { id: newId(), file, ...anchor, author: who ?? settings.authorName ?? 'Anonymous', date: today(), text, replies: [], resolved: false }
          store.push(t)
          const now = textOf(file)
          const at = now === null ? null : locate(now, t)
          if (at) redraw(file, { id: t.id, ...at, resolved: false })
          else if (now !== null) detached.add(t.id)
          await saveComments()
          focusCard(t.id)
        }
      })
    )
    return card
  })
}

async function replyTo(t: Thread): Promise<void> {
  await compose(t.id, (askName) =>
    composer({
      label: 'Reply',
      button: 'Reply',
      askName,
      submit: async (text, who) => {
        if (who) await updateSettings({ authorName: who })
        t.replies.push({ author: who ?? settings.authorName ?? 'Anonymous', date: today(), text })
        await saveComments()
        renderComments()
      }
    })
  )
}

async function setResolved(t: Thread, resolved: boolean): Promise<void> {
  t.resolved = resolved
  redraw(t.file)
  await saveComments()
  renderComments()
}

/** Delete a comment. A thread with replies is confirmed first; either way the notice offers Undo. */
async function deleteThread(t: Thread): Promise<void> {
  if (t.replies.length && (await ask(`Delete this comment and its ${plural(t.replies.length, 'reply', 'replies')}?`, ['Delete', 'Cancel'])) !== 0) return
  const index = store.indexOf(t)
  const state = stateOf(t.file)
  const was = state ? placedIn(state).find((p) => p.id === t.id) : undefined
  const wasDetached = detached.has(t.id)
  store = store.filter((x) => x !== t)
  detached.delete(t.id)
  redraw(t.file)
  await saveComments()
  renderComments()
  setCompileStatus('Comment deleted.', 'ok', {
    label: 'Undo',
    run: async () => {
      if (store.includes(t)) return
      store.splice(Math.min(index, store.length), 0, t)
      const now = stateOf(t.file)
      if (wasDetached) detached.add(t.id)
      else if (now && was) {
        const len = now.doc.length
        redraw(t.file, { id: t.id, from: Math.min(was.from, len), to: Math.min(was.to, len), resolved: t.resolved })
      } else if (now) placeIn(t.file)
      await saveComments()
      renderComments()
    }
  })
}

/** Attach a comment to the text selected in the editor (or the cursor position). */
async function relink(t: Thread): Promise<void> {
  const sel = view.state.selection.main
  if (!active || !active.endsWith('.tex') || (sel.empty && !detached.has(t.id))) {
    await ask(`Select the text this comment belongs to${t.quote.trim() ? ` (it was on “${t.quote.replace(/\s+/g, ' ').trim().slice(0, 60)}”)` : ''}, then click Re-link on the comment.`, ['OK'])
    if (!active || active !== t.file) await openFile(t.file).catch(() => {})
    return
  }
  if (sel.empty && (await ask('Nothing is selected. Attach the comment at the cursor position?', ['Attach here', 'Cancel'])) !== 0) return
  const oldFile = t.file
  Object.assign(t, { file: active }, anchorAt(view.state.doc.toString(), sel.from, sel.to))
  detached.delete(t.id)
  if (oldFile !== active) redraw(oldFile)
  redraw(active, { id: t.id, from: sel.from, to: sel.to, resolved: t.resolved })
  await saveComments()
  focusCard(t.id)
}

/** Convert comments written as %@comment lines (older OpenTex, and Word import) into the comments file. */
async function migrateLegacyComments(): Promise<void> {
  if (!project) return
  const found: { file: string; text: string }[] = []
  for (const f of allFiles(project.tree, (p) => p.endsWith('.tex'))) {
    const text = textOf(f) ?? (await api.readFile(f).catch(() => ''))
    if (/^\s*%@comment\[/m.test(text)) found.push({ file: f, text })
  }
  const auto = autoMigrate
  autoMigrate = false
  if (!found.length) return
  if (!auto) {
    const r = await ask('This project has comments written as %@comment lines in its .tex files (the older OpenTex format). Move them into OpenTex’s comments file? Your text stays the same; only those comment lines are removed.', ['Move them', 'Not now'])
    if (r !== 0) return
  }
  for (const { file, text } of found) {
    if (files.get(file)?.dirty) await save(file, false)
    const threads = parseComments(text, file)
    const lines = text.split('\n')
    const removed = new Set<number>()
    for (const t of threads) for (let i = t.line - 1; i <= t.endLine - 1; i++) removed.add(i)
    const kept: string[] = []
    const newIndex: number[] = []
    lines.forEach((l, i) => {
      newIndex[i] = kept.length
      if (!removed.has(i)) kept.push(l)
    })
    const newText = kept.join('\n')
    const starts: number[] = []
    let off = 0
    for (const l of kept) {
      starts.push(off)
      off += l.length + 1
    }
    for (const t of threads) {
      const at = starts[Math.min(newIndex[Math.min(t.targetLine - 1, lines.length - 1)] ?? 0, starts.length - 1)] ?? 0
      let from = at
      let to = at
      if (t.quote) {
        const hit = findQuote(newText.slice(at, at + 3000), t.quote)
        if (hit) {
          from = at + hit[0]
          to = at + hit[1]
        }
      }
      store.push({ id: newId(), file, ...anchorAt(newText, from, to), author: t.author, date: t.date, text: t.text, replies: t.replies.map((r) => ({ author: r.author, date: r.date, text: r.text })), resolved: t.resolved })
    }
    await api.writeFile(file, newText)
    const f = files.get(file)
    if (f) {
      // Replace the open copy right away so the comments land on the new text.
      const st = stateOf(file)!
      const tr = st.update({ changes: { from: 0, to: st.doc.length, insert: newText } })
      dispatchTo(file, tr)
      f.saved = newText
      f.dirty = false
    }
  }
  await saveComments()
  for (const f of files.keys()) placeIn(f)
  renderTabs()
  scheduleComments()
}

/** Comments that came with a review (a coworker's Word comments, an AI reviewer's): new threads, skipping ones already here. */
async function addIncomingComments(list: IncomingComment[]): Promise<number> {
  const key = (file: string, quote: string, text: string): string => `${file}\u0000${quote}\u0000${text}`
  const have = new Set(store.map((t) => key(t.file, t.quote, t.text)))
  let added = 0
  for (const c of list) {
    // Replies to one of your own comments (a coworker answered it in their review copy): add them to that thread.
    const thread = c.thread ? store.find((t) => t.id === c.thread) : undefined
    if (thread) {
      const seen = new Set(thread.replies.map((r) => `${r.author}\u0000${r.text}`))
      for (const r of [{ author: c.author, date: c.date || today(), text: c.text }, ...(c.replies ?? [])]) {
        const rk = `${r.author}\u0000${r.text}`
        if (!r.text.trim() || seen.has(rk) || (r.author === thread.author && r.text === thread.text)) continue
        seen.add(rk)
        thread.replies.push({ author: r.author, date: r.date || today(), text: r.text })
        added++
      }
      if (c.resolved && !thread.resolved) {
        thread.resolved = true
        added++
      }
      continue
    }
    if (!c.text.trim()) continue
    const k = key(c.file, c.quote, c.text)
    if (have.has(k)) continue
    have.add(k)
    store.push({ id: newId(), file: c.file, quote: c.quote, prefix: c.prefix, suffix: c.suffix, pos: c.pos, author: c.author, date: c.date || today(), text: c.text, replies: c.replies ?? [], resolved: !!c.resolved })
    added++
  }
  if (!added) return 0
  await saveComments()
  for (const f of files.keys()) placeIn(f)
  await checkDetached()
  scheduleComments()
  return added
}

// ---------- "+ Comment" bubble over selections ----------
let pointerDown = false
document.addEventListener('pointerdown', (e) => {
  if (!(e.target as HTMLElement).closest('#comment-bubble')) pointerDown = true
})
document.addEventListener('pointerup', () => {
  pointerDown = false
  setTimeout(placeBubble, 0)
})
function hideBubble(): void {
  $('comment-bubble').classList.add('hidden')
}
/** Show the bubble above a non-empty selection in the editor or the PDF. */
function placeBubble(): void {
  const b = $('comment-bubble')
  if (pointerDown || focusOn || !project) return hideBubble()
  const pdfSel = pdf.selection()
  if (pdfSel) {
    b.dataset.source = 'pdf'
    b.style.left = `${pdfSel.rect.left + Math.min(pdfSel.rect.width, 240) / 2}px`
    b.style.top = `${pdfSel.rect.top - 8}px`
    b.classList.remove('hidden')
    return
  }
  const sel = view.state.selection.main
  if (sel.empty || !view.hasFocus || !active?.endsWith('.tex')) return hideBubble()
  const start = view.coordsAtPos(sel.from)
  const host = view.dom.getBoundingClientRect()
  if (!start || start.top < host.top || start.top > host.bottom) return hideBubble()
  const end = view.coordsAtPos(sel.to)
  const left = end && Math.abs(end.top - start.top) < 4 ? (start.left + end.left) / 2 : start.left + 30
  b.dataset.source = 'editor'
  b.style.left = `${Math.max(host.left + 40, Math.min(left, host.right - 50))}px`
  b.style.top = `${start.top - 8}px`
  b.classList.remove('hidden')
}
async function commentFromPdf(): Promise<void> {
  const s = pdf.selection()
  if (!s || !(lastPdf || live.showing())) return
  hideBubble()
  const hit = live.showing() ? await api.live.inverse(s.page, s.x, s.y) : await api.synctexInverse(lastPdf!, s.page, s.x, s.y)
  if (!hit) {
    await ask('Could not find where this text is in the source. Compile again (SyncTeX data is made during compiling), then try once more.', ['OK'])
    return
  }
  window.getSelection()?.removeAllRanges()
  await addComment({ file: hit.file, line: hit.line, quote: s.text })
}

// ---------- Right-click menus (editor and PDF), with spelling suggestions ----------
let lastContext: { target: HTMLElement; x: number; y: number } | null = null
document.addEventListener('contextmenu', (e) => {
  lastContext = { target: e.target as HTMLElement, x: e.clientX, y: e.clientY }
})
function showContextMenu(spell: { misspelled: string; suggestions: string[] }): void {
  const c = lastContext
  if (!c) return
  const items: MenuItem[] = []
  const inWindow = windows.find((w) => w.host.contains(c.target))
  if (inWindow) {
    const pos = view.posAtCoords({ x: c.x, y: c.y })
    const word = pos !== null ? view.state.wordAt(pos) : null
    if (spell.misspelled && word) {
      for (const s of spell.suggestions) items.push([s, () => view.dispatch({ changes: { from: word.from, to: word.to, insert: s } })])
      if (!spell.suggestions.length) items.push(['(no spelling suggestions)', () => {}])
      items.push([`Add “${spell.misspelled}” to dictionary`, () => api.addToDictionary(spell.misspelled)])
    }
    const sel = view.state.selection.main
    if (!sel.empty || !items.length) items.push([sel.empty ? 'Add comment here' : 'Add comment on selection', () => addComment()])
    items.push(['Show in PDF', () => syncForward()])
    items.push(
      null,
      { label: 'Cut', run: () => (view.focus(), api.editCommand('cut')), disabled: sel.empty },
      { label: 'Copy', run: () => (view.focus(), api.editCommand('copy')), disabled: sel.empty },
      ['Paste', () => (view.focus(), api.editCommand('paste'))],
      [
        'Select All',
        () => {
          view.focus()
          view.dispatch({ selection: { anchor: 0, head: view.state.doc.length } })
        }
      ]
    )
    items.push(null, ...splitItems(inWindow.id, c.x, c.y))
  } else if (c.target.closest('#pdf')) {
    if (pdf.selection()) items.push(['Add comment on selection', () => commentFromPdf()], ['Copy', () => api.editCommand('copy')])
    items.push(['Show source here', () => {
      const hit = pdf.pointAt(c.x, c.y)
      if (hit) syncInverse(hit.page, hit.x, hit.y)
    }])
    items.push(null, ...splitItems('pdf', c.x, c.y))
  } else return
  hideBubble()
  contextMenu(c.x, c.y, items)
}

// ---------- SyncTeX ----------
async function syncForward(): Promise<void> {
  if (!active || !(lastPdf || live.showing()) || !active.endsWith('.tex')) return
  const line = view.state.doc.lineAt(view.state.selection.main.head).number
  const box = live.showing() ? await api.live.forward(active, line) : await api.synctexForward(active, line, lastPdf!)
  if (box) {
    if (!layout.isVisible('pdf')) {
      layout.show('pdf')
      await new Promise((r) => setTimeout(r, 300)) // let the PDF lay out before scrolling to it
    }
    pdf.showBox(box)
  } else setCompileStatus('No PDF position for this line yet. Compile first.', 'warn')
}
async function syncInverse(page: number, x: number, y: number): Promise<void> {
  if (!lastPdf && !live.showing()) return
  const hit = live.showing() ? await api.live.inverse(page, x, y) : await api.synctexInverse(lastPdf!, page, x, y)
  if (!hit) return setCompileStatus('No source position found. Compile again to refresh SyncTeX.', 'warn')
  await openFile(hit.file)
  goToLine(view, hit.line)
}
pdf.onInverse = (page, x, y) => syncInverse(page, x, y)

// ---------- Index for autocomplete, word count, git, live compile ----------
async function refreshIndex(): Promise<void> {
  if (!project) return
  const labels = new Set<string>()
  const commands = new Set<string>()
  const citations: CompletionData['citations'] = []
  for (const f of allFiles(project.tree, (p) => /\.(tex|bib)$/.test(p))) {
    const text = textOf(f) ?? (await api.readFile(f).catch(() => ''))
    if (f.endsWith('.bib')) citations.push(...scanBib(text))
    else scanTex(text, labels, commands)
  }
  completion = { citations, labels: [...labels].sort(), commands: [...commands] }
  if (project.mainFile) mainTextCache = textOf(project.mainFile) ?? (await api.readFile(project.mainFile).catch(() => ''))
}

let wordsTimer = 0
let fileWords = 0 // the open file's word count, for plugins (the status text also shows the selection)
function scheduleWords(): void {
  clearTimeout(wordsTimer)
  wordsTimer = window.setTimeout(updateWords, 600)
}
let wordsGen = 0
async function updateWords(): Promise<void> {
  const el = $('st-words')
  const gen = ++wordsGen
  if (!active || !/\.tex$/.test(active)) {
    el.textContent = ''
    fileWords = 0
    return
  }
  const sel = view.state.selection.main
  const n = (fileWords = countWords(view.state.doc.toString()))
  const s = sel.empty ? 0 : countWords(view.state.sliceDoc(sel.from, sel.to))
  const selected = s ? ` (${s.toLocaleString()} selected)` : ''
  el.textContent = `${n.toLocaleString()} words${selected}`
  el.title = 'Approximate count for this file, ignoring LaTeX commands, math and comments'
  plugins?.broadcastContext()
  // The main file is often only \input lines: there, count the whole paper (every file it pulls in).
  if (active !== project?.mainFile) return
  const doc = await paperDocument()
  if (gen !== wordsGen || !doc) return
  const total = doc.files.reduce((sum, f) => sum + countWords(f.file === active ? view.state.doc.toString() : f.text), 0)
  if (doc.files.length < 2 && total === n) return
  el.textContent = `${total.toLocaleString()} words in the paper${selected}`
  el.title = `Approximate count for the whole paper (${doc.files.length.toLocaleString()} files), ignoring LaTeX commands, math and comments. ${n.toLocaleString()} of them are in ${active}.`
}

async function refreshGit(): Promise<void> {
  const g = project ? await api.gitStatus() : null
  const el = $('st-git')
  el.innerHTML = g ? '<svg viewBox="0 0 20 20" aria-hidden="true"><circle cx="6" cy="5" r="2"/><circle cx="6" cy="15" r="2"/><circle cx="14" cy="7" r="2"/><path d="M6 7v6M14 9c0 3-8 1.5-8 4"/></svg><span></span>' : ''
  if (g) {
    el.querySelector('span')!.textContent = `${g.branch}${g.changed ? ` · ${g.changed} changed` : ''}`
    el.title = `Git branch ${g.branch}${g.changed ? `, ${plural(g.changed, 'changed file')}` : ''}`
  }
  el.title = g ? 'Git branch and number of files with uncommitted changes' : ''
}

function scheduleLiveCompile(): void {
  if (!settings.liveCompile) return
  clearTimeout(liveTimer)
  liveTimer = window.setTimeout(async () => {
    if (active && /\.(tex|bib)$/.test(active) && files.get(active)?.dirty) {
      await save(active, false, true)
      compile()
    }
  }, 1500)
}

// ---------- Plugins ----------
// Typing activity for plugins (e.g. the spaceship speeds up while you type).
let typedSince = 0
let typingTimer = 0
function noteTyping(n: number): void {
  typedSince += n
  if (typingTimer) return
  typingTimer = window.setTimeout(() => {
    typingTimer = 0
    plugins?.broadcastActivity(typedSince)
    typedSince = 0
  }, 250)
}
// Document text for plugins with the 'document' permission (e.g. Readability). Versioned so a
// highlight computed for older text is ignored rather than drawn in the wrong place.
let docVersion = 0
let docTimer = 0
function scheduleDocument(delay = 800): void {
  docVersion++
  clearTimeout(docTimer)
  docTimer = window.setTimeout(() => plugins?.broadcastDocument(), delay)
  outline?.schedule()
}
/**
 * The open file plus every .tex file of the paper, in reading order: the main file, then each
 * \\input / \\include / \\subfile at the point it first appears (depth first).
 */
async function paperDocument(): Promise<{ file: string; text: string; version: number; files: { file: string; text: string }[] } | null> {
  if (!active || !/\.tex$/i.test(active)) return null
  const version = docVersion
  const text = view.state.doc.toString()
  const out: { file: string; text: string }[] = []
  if (project?.mainFile) {
    const tex = new Set(allFiles(project.tree, (p) => p.endsWith('.tex')))
    const seen = new Set<string>()
    const resolve = (name: string, from: string): string | null => {
      const n = name.trim().replace(/^\.\//, '')
      const withExt = /\.tex$/i.test(n) ? n : `${n}.tex`
      const dir = from.includes('/') ? from.slice(0, from.lastIndexOf('/') + 1) : ''
      for (const c of [withExt, dir + withExt]) if (tex.has(c)) return c
      return null
    }
    const walk = async (f: string): Promise<void> => {
      if (seen.has(f) || seen.size > 200) return
      seen.add(f)
      const t = textOf(f) ?? (await api.readFile(f).catch(() => ''))
      out.push({ file: f, text: t })
      const body = t.replace(/(^|[^\\])%.*$/gm, '$1')
      for (const m of body.matchAll(/\\(?:input|include|subfile)\s*\{([^}]+)\}/g)) {
        const child = resolve(m[1], f)
        if (child) await walk(child)
      }
    }
    await walk(project.mainFile)
  }
  if (!out.some((f) => f.file === active)) out.unshift({ file: active, text })
  return { file: active, text, version, files: out }
}
let allPlugins: PluginInfo[] = []
// ---------- Panels ----------
let layoutSaveTimer = 0
const layout = new Layout($('workspace'), {} as LayoutState, (state) => {
  clearTimeout(layoutSaveTimer)
  layoutSaveTimer = window.setTimeout(() => api.setSettings({ layout: state }), 300)
  scheduleWorkspaceSave()
  updatePanelButtons()
  plugins.syncVisibility()
})
// Closing a panel from its title bar says so, with a way back; with every panel closed the workspace offers the way back itself.
layout.onUserHide = (id, undo) => setCompileStatus(`${panelLabel(id)} panel hidden. Panels (top right) brings it back.`, 'ok', { label: 'Undo', run: undo })
layout.onEmpty = (empty) => $('ws-empty').classList.toggle('hidden', !empty)
const plugins = new PluginPanels(layout, {
  storageGet: (id) => api.pluginStorageGet(id),
  storageSet: (id, k, v) => api.pluginStorageSet(id, k, v),
  theme: () => currentTheme(),
  document: () => paperDocument(),
  highlight: (file, version, marks) => {
    if (file !== active || version !== docVersion) return
    view.dispatch({ effects: setPluginMarks.of(marks as PluginMark[]) })
  },
  clearHighlights: () => {
    const none = setPluginMarks.of([])
    for (const w of windows) w.view.dispatch({ effects: none })
    for (const [path, f] of files) if (!viewOf(path)) f.state = f.state.update({ effects: none }).state
  },
  goTo: async (file, from, to) => {
    if (file !== active) await openFile(file)
    const len = view.state.doc.length
    const a = Math.max(0, Math.min(from, len))
    const b = Math.max(a, Math.min(to, len))
    view.dispatch({ selection: { anchor: a, head: b }, effects: EditorView.scrollIntoView(a, { y: 'center' }) })
    view.focus()
  },
  context: () => ({ project: project?.name ?? null, file: active, words: fileWords })
})

// File management in the file list (fileops.ts) and Find in Project (search.ts).
const appHost: AppHost = {
  api, get view() { return view }, viewOf, files, project: () => project, active: () => active, openTabs: () => windows.flatMap((w) => w.tabs), syncStates, renamed: renamePaths,
  openFile, closeTab, newFile, renderTabs, reloadTree, setMainFile, threads: () => store, saveComments, scheduleComments,
  save: (p) => save(p, false),
  lastPdf: () => lastPdf, showPdf, forgetPdf: () => lastPdf && closePdfTab(lastPdf), refresh: () => (refreshIndex(), void refreshPreambles()), status: setCompileStatus
}
const fileOps = new FileOps(appHost)
const projectSearch = new ProjectSearch(appHost)

let outline: Outline | null = null
function setupPanels(saved: unknown): void {
  // Remember the panels' elements now: a hidden panel is out of the page, where getElementById can't find it.
  document.querySelectorAll<HTMLElement>('#panel-store [id]').forEach((el) => found.set(el.id, el))
  layout.state = normalizeLayout(saved, layout.workspaceSize())
  layout.add({ id: 'project', title: 'Project', body: $('tree'), extras: $('files-extras'), defaultZone: 'left' })
  addWindowPanel(primaryWindow())
  // File windows saved in the layout come back (empty) where they were.
  for (const id of layout.treeIds().filter((x) => /^files:\d+$/.test(x))) addWindowPanel(createWindow(id))
  const pdfPane = document.createElement('div')
  pdfPane.className = 'pdf-pane'
  pdfPane.append(pdfTabsEl, pdfStaleEl, $('pdf'))
  pdfFind = new PdfFind(pdf, pdfPane, $('pdf'))
  renderPdfTabs()
  layout.add({ id: 'pdf', title: 'PDF', body: pdfPane, extras: $('pdf-extras'), defaultZone: 'right' })
  layout.add({ id: 'comments', title: 'Comments', body: $('comments'), extras: $('comments-extras'), defaultZone: 'side', onVisible: () => scheduleComments() })
  layout.add({ id: 'problems', title: 'Problems', body: $('problems'), extras: $('problems-extras'), defaultZone: 'bottom', startHidden: true })
  changes.mount(layout)
  projectSearch.mount(layout)
  outline = setupOutline(layout, saved, { project: () => project, active: () => active, cursor: () => (active ? view.state.selection.main.head : null), textOf, goTo: async (f, line) => (await openFile(f), goToLine(view, line)) })
  extensions.push(outline.extension) // follows the cursor in files opened from now on
  layout.onHeaderMenu = (id, x, y) => contextMenu(x, y, panelMenu(id, x, y))
  layout.render()
  updatePanelButtons()
}

// ---------- Splitting: right-click → Split Right… and so on ----------
const SPLITS: [string, Side][] = [['Split Right…', 'right'], ['Split Left…', 'left'], ['Split Down…', 'bottom'], ['Split Up…', 'top']]

function panelLabel(id: string): string {
  const n = /^files:(\d+)$/.exec(id)
  return n ? `Files ${n[1]}` : layout.title(id)
}

/** Split Right…, Split Left…, Split Down…, Split Up… for this panel. */
function splitItems(panel: string, x: number, y: number): MenuItem[] {
  return SPLITS.map(([label, side]) => [label, () => chooseSplit(panel, side, x, y)] as [string, () => void])
}

/** After choosing a split: what fills the new space (a new file window, or any other panel, moved there). */
function chooseSplit(target: string, side: Side, x: number, y: number): void {
  const items: MenuItem[] = [
    [
      'New File Window',
      () => {
        const w = newWindow()
        layout.place(w.id, target, side)
        focusWindow(w)
      }
    ],
    null
  ]
  for (const id of layout.ids()) if (id !== target) items.push([panelLabel(id), () => layout.place(id, target, side)])
  contextMenu(x, y, items)
}

/** Right-click on a panel's title bar (or on a panel with no menu of its own). */
function panelMenu(id: string, x: number, y: number): MenuItem[] {
  const w = windows.find((x) => x.id === id)
  const items: MenuItem[] = [...splitItems(id, x, y), null]
  items.push([layout.isCollapsed(id) ? 'Expand' : 'Collapse', () => layout.toggleCollapsed(id)])
  if (w && w !== primaryWindow()) items.push(['Close Window', () => closeWindow(w)])
  else items.push(['Hide', () => layout.hideByUser(id)])
  return items
}

/** Right-click on a tab. */
function tabMenu(path: string, x: number, y: number): MenuItem[] {
  const w = windowOf(path)!
  const toNew = (side: Side) => () => {
    const nw = newWindow()
    layout.place(nw.id, w.id, side)
    moveTab(path, nw)
  }
  const items: MenuItem[] = [['Close', () => closeTab(path)]]
  if (w.tabs.length > 1) items.push(['Move to New Window on the Right', toNew('right')], ['Move to New Window Below', toNew('bottom')])
  return [...items, null, ...splitItems(w.id, x, y)]
}

// Panels whose body has no menu of its own (Comments, Outline, an empty file window…) get the split items.
document.addEventListener('contextmenu', (e) => {
  const t = e.target as HTMLElement
  const panel = t.closest<HTMLElement>('.panel')
  if (!panel || e.defaultPrevented || t.closest('.fw-editor, #pdf, input, textarea, select')) return
  e.preventDefault()
  const tab = t.closest<HTMLElement>('.tab')
  const id = panel.dataset.panel!
  contextMenu(e.clientX, e.clientY, tab?.dataset.path && windowOf(tab.dataset.path) ? tabMenu(tab.dataset.path, e.clientX, e.clientY) : panelMenu(id, e.clientX, e.clientY))
})

// ---------- Insert toolbar helpers ----------
let ribbon: Ribbon | null = null
let home: Home | null = null
let pdfFind: PdfFind | null = null
// Where the user last clicked or typed: Cmd/Ctrl+F searches the PDF when it's the PDF panel.
let inPdf = false
for (const type of ['pointerdown', 'focusin'] as const)
  document.addEventListener(type, (e) => {
    const t = e.target as HTMLElement | null
    if (!t?.closest) return
    if (t.closest('.pdf-pane')) inPdf = true
    else if (t.closest('.cm-editor, .fw-tabs, .tree, #rb-home, #rb-insert')) inPdf = false
  }, true)

/** Switch the main file to a design preset (or back to Custom). */
async function applyDesignPreset(id: string): Promise<void> {
  if (!project?.mainFile) return
  const main = project.mainFile
  const text = textOf(main) ?? (await api.readFile(main))
  const saved = project.config.design?.custom as CustomDesign | undefined
  const r = applyDesign(text, id, saved, livePreambles())
  if (r.error) {
    await ask(r.error, ['OK'])
    return
  }
  if (r.custom !== saved) project.config = await api.setProjectConfig({ design: { custom: r.custom } })
  await versions.before(main, text, 'design')
  for (const f of r.extras) await versions.before(f.path, textOf(f.path), 'design')
  if (files.has(main)) {
    // Through the editor, so Undo works.
    const st = stateOf(main)!
    const tr = st.update({ changes: { from: 0, to: st.doc.length, insert: r.text }, userEvent: 'input' })
    dispatchTo(main, tr)
    files.get(main)!.dirty = true
    await save(main, false)
  } else await api.writeFile(main, r.text)
  // Settings switched off (or back on) in preamble files the main file pulls in.
  for (const f of r.extras) {
    if (files.has(f.path)) {
      const st = stateOf(f.path)!
      const tr = st.update({ changes: { from: 0, to: st.doc.length, insert: f.text }, userEvent: 'input' })
      dispatchTo(f.path, tr)
      files.get(f.path)!.dirty = true
      await save(f.path, false)
    } else await api.writeFile(f.path, f.text)
  }
  mainTextCache = r.text
  await refreshPreambles()
  ribbon?.renderDesign()
  const name = id === 'custom' ? 'your Custom setup' : PRESETS.find((p) => p.id === id)!.name
  setCompileStatus(`Design: ${name}${id !== 'custom' && r.custom ? ' (your previous setup is saved as Custom)' : ''}`, 'ok')
  compile()
}

function openInsertTool(id: string): void {
  if (settings.showInsertBar === false) updateSettings({ showInsertBar: true })
  ribbon?.select('insert', false)
  setTimeout(() => document.querySelector<HTMLButtonElement>(`#ribbon [data-tool="${id}"]`)?.click(), 50)
}
let mainTextCache = ''
const mainText = (): string => (project?.mainFile ? (textOf(project.mainFile) ?? mainTextCache) : '')

// Files the main file's preamble pulls in with \input (e.g. preamble.tex), with their text. Design and
// "does the paper load package X" look at these too.
let preambles: PreambleFile[] = []
const livePreambles = (): PreambleFile[] => preambles.map((f) => ({ ...f, text: textOf(f.path) ?? f.text }))
async function refreshPreambles(): Promise<void> {
  const main = project?.mainFile
  const out: PreambleFile[] = []
  if (main && project) {
    const tex = new Set(allFiles(project.tree, (x) => /\.(tex|sty)$/i.test(x)))
    for (const ref of preambleInputs(mainText())) {
      const name = ref.replace(/^"|"$/g, '')
      const path: string | undefined = [name, `${name}.tex`].map((n: string): string => joinRel(main, n)).find((c) => tex.has(c))
      if (!path || path === main || out.some((f) => f.path === path)) continue
      out.push({ path, ref, text: textOf(path) ?? (await api.readFile(path).catch(() => '')) })
    }
  }
  preambles = out
  ribbon?.renderDesign()
}
function hasPackage(pkg: string): boolean {
  const alts: Record<string, string[]> = { amsmath: ['amsmath', 'mathtools'], amssymb: ['amssymb'], graphicx: ['graphicx'], booktabs: ['booktabs'] }
  const names = alts[pkg] ?? [pkg]
  const text = [mainText(), ...livePreambles().map((f) => f.text)].join('\n').replace(/(^|[^\\])%.*$/gm, '$1')
  return [...text.matchAll(/\\usepackage(?:\[[^\]]*\])?\{([^}]*)\}/g)].some((m) => m[1].split(',').some((n) => names.includes(n.trim())))
}
/** Make sure the main file loads a package, asking first. */
async function ensurePackage(pkg: string): Promise<boolean> {
  if (!project?.mainFile || hasPackage(pkg)) return true
  const main = project.mainFile
  const r = await ask(`This needs the ${pkg} package, which ${main} doesn’t load yet. Add \\usepackage{${pkg}} to it?`, [`Add ${pkg}`, 'Insert anyway', 'Cancel'])
  if (r === 2 || r === -1) return false
  if (r === 1) return true
  const line = `\\usepackage{${pkg}}\n`
  const place = (text: string): number => {
    const m = [...text.matchAll(/^\\usepackage.*$/gm)].pop()
    if (m) return m.index! + m[0].length + 1
    const b = text.indexOf('\\begin{document}')
    return b >= 0 ? b : 0
  }
  const f = files.get(main)
  if (f) {
    const st = stateOf(main)!
    const tr = st.update({ changes: { from: place(st.doc.toString()), insert: line } })
    dispatchTo(main, tr)
    f.dirty = true
    renderTabs()
  } else {
    const text = await api.readFile(main)
    const at = place(text)
    await api.writeFile(main, text.slice(0, at) + line + text.slice(at))
  }
  mainTextCache = mainText()
  setCompileStatus(`Added \\usepackage{${pkg}} to ${main}`, 'ok')
  return true
}

function updatePanelButtons(): void {
  // Comment highlights show only while the Comments panel is open (adding a comment reopens it).
  document.body.classList.toggle('comments-off', !layout.isVisible('comments'))
  setPressed($('btn-sidebar'), layout.isVisible('project'))
  setPressed($('btn-pdf'), layout.isVisible('pdf'))
  const comments = document.querySelector<HTMLElement>(".rb-btn[data-run='toggle-comments']")
  if (comments) comments.setAttribute('aria-pressed', String(layout.isVisible('comments')))
  // Suggested changes show in the text only while the Changes panel is open, the same way.
  document.body.classList.toggle('changes-shown', layout.isVisible('changes'))
  setSuggestionsShown(layout.isVisible('changes'))
  const ch = document.querySelector<HTMLElement>(".rb-btn[data-run='toggle-changes']")
  if (ch) ch.setAttribute('aria-pressed', String(layout.isVisible('changes')))
}

/** A toggle button's on state: the .on class draws it, aria-pressed announces it. */
function setPressed(b: HTMLElement, on: boolean): void {
  b.classList.toggle('on', on)
  b.setAttribute('aria-pressed', String(on))
}

// ---------- Layouts: the standard one, and ones saved by name ----------
const STANDARD_LAYOUT = 'Standard'
const MAX_SAVED_LAYOUTS = 20

const savedLayouts = (): { name: string; layout: unknown }[] => settings.savedLayouts ?? []

/** The saved layout Reset Layout returns to, if it still exists. */
function layoutTarget(): { name: string; layout: unknown } | null {
  return savedLayouts().find((l) => l.name === settings.layoutTarget) ?? null
}

/** Put a layout in place. File windows it doesn't have close (their files move to the first one); ones it has open empty. */
function applyLayout(saved: unknown | null): void {
  if (saved === null) {
    for (const w of windows.slice(1)) closeWindow(w)
    layout.reset()
    return
  }
  const state = normalizeLayout(JSON.parse(JSON.stringify(saved)), layout.workspaceSize())
  const wanted = new Set([...leaves(state.root), ...Object.keys(state.hidden)].filter((x) => /^files:\d+$/.test(x)))
  for (const w of windows.slice(1)) if (!wanted.has(w.id)) closeWindow(w)
  layout.apply(state)
  for (const id of wanted) if (!windows.some((w) => w.id === id)) addWindowPanel(createWindow(id))
  layout.render()
}

/** Back to the layout you chose (the last one saved or picked), or the standard one. */
function resetLayout(): void {
  const t = layoutTarget()
  const before = JSON.parse(JSON.stringify(layout.state)) as LayoutState
  applyLayout(t ? t.layout : null)
  setCompileStatus(`Layout reset to ${t ? `“${t.name}”` : 'the standard layout'}`, 'ok', { label: 'Undo', run: () => applyLayout(before) })
}

/** Switch to a saved layout (or the standard one); Reset Layout returns to it from now on. */
async function useLayout(name: string): Promise<void> {
  const l = savedLayouts().find((x) => x.name === name) ?? null
  settings = await api.setSettings({ layoutTarget: l ? l.name : '' })
  applyLayout(l ? l.layout : null)
}

async function saveLayoutAs(): Promise<void> {
  const current = layoutTarget()?.name ?? ''
  const name = (await promptText('Name this layout. Reset Layout returns to it, and it’s listed under My Layouts in this menu.', current || 'My Layout'))?.trim()
  if (!name) return
  if (name.toLowerCase() === STANDARD_LAYOUT.toLowerCase()) {
    await ask(`“${STANDARD_LAYOUT}” is the layout OpenTex starts with. Choose another name.`, ['OK'])
    return void saveLayoutAs()
  }
  const list = savedLayouts().filter((l) => l.name !== name)
  if (list.length >= MAX_SAVED_LAYOUTS) {
    await ask(`You have ${MAX_SAVED_LAYOUTS} saved layouts, the most OpenTex keeps. Delete one first (Delete a Layout… in this menu).`, ['OK'])
    return
  }
  const replaced = list.length < savedLayouts().length
  list.push({ name, layout: JSON.parse(JSON.stringify(layout.state)) })
  settings = await api.setSettings({ savedLayouts: list, layoutTarget: name })
  setCompileStatus(`${replaced ? 'Updated' : 'Saved'} the layout “${name}”`, 'ok')
}

function deleteLayoutMenu(x: number, y: number): void {
  const items: MenuItem[] = savedLayouts().map((l) => [l.name, () => void deleteLayout(l.name)] as [string, () => void])
  contextMenu(x, y, [{ heading: 'Delete a layout' }, ...items], { opener: $('btn-panels') })
}

async function deleteLayout(name: string): Promise<void> {
  if ((await ask(`Delete the layout “${name}”? The panels stay as they are now.`, ['Delete', 'Cancel'])) !== 0) return
  const list = savedLayouts().filter((l) => l.name !== name)
  settings = await api.setSettings({ savedLayouts: list, ...(settings.layoutTarget === name ? { layoutTarget: '' } : {}) })
  setCompileStatus(`Deleted the layout “${name}”`, 'ok')
}

/** The panels menu, in sections: where you find things, what you look at, review, plugins, layouts. */
const PANEL_GROUPS: string[][] = [
  ['project', 'outline', 'search'],
  ['pdf', 'files', 'problems'],
  ['comments', 'changes']
]

const PANEL_KEYS: Record<string, string> = { project: 'CmdOrCtrl+Shift+T', pdf: 'CmdOrCtrl+Shift+P', comments: 'CmdOrCtrl+Shift+C' }

function panelsMenu(): void {
  const r = $('btn-panels').getBoundingClientRect()
  const ids = layout.ids().filter((id) => !/^files:/.test(id) || id === 'files')
  const row = (id: string): MenuItem => ({
    label: layout.title(id).replace(/^[\p{Extended_Pictographic}\uFE0F\u200D]+\s*/u, ''), // a plugin's emoji stays on its own panel, not in this list
    checked: layout.isShown(id),
    keys: PANEL_KEYS[id] && keys(PANEL_KEYS[id]),
    run: () => (layout.isShown(id) ? layout.hide(id) : layout.show(id))
  })
  const grouped = new Set(PANEL_GROUPS.flat())
  const sections: MenuItem[][] = PANEL_GROUPS.map((g) => g.filter((id) => ids.includes(id)).map(row))
  // Any other built-in panel joins the last group, so nothing is ever missing from the menu.
  sections[sections.length - 1].push(...ids.filter((id) => !grouped.has(id) && !id.startsWith('plugin:')).map(row))
  const pluginRows = ids.filter((id) => id.startsWith('plugin:')).map(row)
  if (pluginRows.length) sections.push([{ heading: 'Plugins' }, ...pluginRows])
  const saved = savedLayouts()
  const target = layoutTarget()?.name ?? ''
  const layoutRows: MenuItem[] = [
    ['Save Layout…', () => void saveLayoutAs(), 'Save how the panels are arranged now, under a name'],
    ['Reset Layout', () => resetLayout(), `Back to ${target ? `“${target}”` : 'the standard layout'}`]
  ]
  if (saved.length) {
    const pick = (name: string, value: string): MenuItem => ({ label: name, radio: true, checked: target === value, run: () => void useLayout(value), tip: 'Switch to this layout; Reset Layout returns to it' })
    layoutRows.push({ heading: 'My Layouts' }, pick(STANDARD_LAYOUT, ''), ...saved.map((l) => pick(l.name, l.name)))
    layoutRows.push(['Delete a Layout…', () => deleteLayoutMenu(r.left - 120, r.bottom + 4)])
  }
  sections.push(layoutRows)
  const items = sections.filter((x) => x.length).flatMap((x, i) => (i ? [null, ...x] : x))
  contextMenu(r.left - 120, r.bottom + 4, items, { opener: $('btn-panels') })
}

// ---------- Importing: references ----------
const FORMAT_NAMES: Record<RefFormat, string> = { 'endnote-xml': 'EndNote XML', ris: 'RIS', 'csl-json': 'CSL JSON (Zotero)', bibtex: 'BibTeX' }

/** A modal built from HTML; resolves with the clicked button's value (or '' on Escape). */
function modal(html: string, setup?: (d: HTMLDialogElement) => void): Promise<string> {
  const d = $<HTMLDialogElement>('modal')
  d.innerHTML = html
  // The dialog is named by its heading (or, without one, by its first bold line).
  const title = d.querySelector<HTMLElement>('.modal-title')
  d.removeAttribute('aria-label')
  d.removeAttribute('aria-labelledby')
  if (title) {
    title.id = 'modal-title'
    d.setAttribute('aria-labelledby', 'modal-title')
  } else d.setAttribute('aria-label', d.querySelector('b')?.textContent ?? 'OpenTex')
  setup?.(d)
  return new Promise((resolve) => {
    let value = ''
    d.querySelectorAll<HTMLButtonElement>('[data-value]').forEach((b) =>
      b.addEventListener('click', () => {
        value = b.dataset.value!
        d.close()
      })
    )
    whenClosed(d, () => resolve(value)) // not the previous dialog's late close event
    d.showModal()
    // A dialog with nothing to fill in starts on its main action, not on whichever button comes first.
    if (document.activeElement?.closest('.modal-actions')) d.querySelector<HTMLElement>('.modal-actions .primary:not(:disabled)')?.focus()
  })
}

async function importRefs(file?: { name: string; text: string }): Promise<void> {
  if (!project) {
    if ((await ask('Open your paper’s folder first, then import references into it.', ['Open Folder…', 'Cancel'])) === 0) await chooseFolder()
    return
  }
  if (!file) {
    const go = await modal(`<div class="modal-body import">
      <h2 class="modal-title">Import References</h2>
      <p>Choose a reference library exported from EndNote, Zotero, Mendeley, Web of Science or PubMed. OpenTex adds the references to your <code>.bib</code> file so you can cite them with <code>\\cite{…}</code>.</p>
      <div class="howto"><b>From EndNote</b><ol><li>Select all references (<kbd>${MOD}A</kbd>).</li><li>Choose <b>File → Export…</b></li><li>Set <b>Save as type</b> (Windows) or <b>Format</b> (Mac) to <b>XML</b>, and save.</li></ol></div>
      <div class="howto"><b>From Zotero or Mendeley</b><ol><li>Select the references or collection.</li><li>Choose <b>Export…</b> and pick <b>BibTeX</b> or <b>RIS</b>.</li></ol></div>
      <p class="hint">You can also drag the exported file onto the OpenTex window.</p>
    </div><div class="modal-actions"><button data-value="">Cancel</button><button class="primary" data-value="choose">Choose file…</button></div>`)
    if (go !== 'choose') return
    try {
      file = (await api.chooseRefs()) ?? undefined
    } catch (e) {
      await ask((e as Error).message.replace(/^.*Error: /, ''), ['OK'])
      return
    }
    if (!file) return
  }
  const fmt = detectFormat(file.text, file.name)
  if (!fmt) {
    await ask(`OpenTex couldn’t recognize “${file.name}” as a reference library. From EndNote, export as XML; from Zotero or Mendeley, export as BibTeX or RIS.`, ['OK'])
    return
  }
  let refs
  try {
    refs = parseRefs(file.text, fmt)
  } catch (e) {
    await ask((e as Error).message, ['OK'])
    return
  }
  if (!refs.length) {
    await ask(`No references were found in “${file.name}”.`, ['OK'])
    return
  }
  const bibs = allFiles(project.tree, (p) => p.endsWith('.bib'))
  const options = bibChoices(bibs).map((c) => `<option value="${c.value}">${c.label}</option>`).join('')
  let target = ''
  const go = await modal(
    `<div class="modal-body import"><p><b>Found ${refs.length} reference${refs.length === 1 ? '' : 's'}</b> in <span data-name></span> (${FORMAT_NAMES[fmt]}).</p>
     <p><label>Add them to <select data-target>${options}</select></label></p>
     <p class="hint">References already in that file (same DOI, or same title and year) are skipped.</p></div>
     <div class="modal-actions"><button data-value="">Cancel</button><button class="primary" data-value="go">Import</button></div>`,
    (d) => {
      d.querySelector('[data-name]')!.textContent = `“${file!.name}”`
      const sel = d.querySelector<HTMLSelectElement>('[data-target]')!
      target = sel.value
      sel.onchange = () => (target = sel.value)
    }
  )
  if (go !== 'go') return
  let bibPath = target
  if (target === '__new') {
    bibPath = 'refs.bib'
    for (let i = 2; bibs.includes(bibPath); i++) bibPath = `refs-${i}.bib`
  }
  if (files.get(bibPath)?.dirty) await save(bibPath, false)
  const existing = bibs.includes(bibPath) ? await api.readFile(bibPath) : ''
  const merged = mergeIntoBib(existing, refs)
  if (merged.added.length) await api.writeFile(bibPath, merged.text)
  await reloadTree()
  await onDiskChange([bibPath])
  await refreshIndex()
  // Quietly: the reference list switches itself on with the first citation (doi.ts).
  setCompileStatus(
    merged.added.length
      ? `Added ${merged.added.length} reference${merged.added.length === 1 ? '' : 's'} to ${bibPath}${merged.duplicates ? ` (${merged.duplicates} already there)` : ''}. Type \\cite{ to use them.`
      : `All ${merged.duplicates} reference${merged.duplicates === 1 ? ' was' : 's were'} already in ${bibPath}.`,
    'ok'
  )
}

const doi = setupDoi({
  chooseFolder,
  view: () => (active?.endsWith('.tex') ? view : null),
  active: () => active,
  project: () => project,
  textOf,
  isDirty: (p) => Boolean(files.get(p)?.dirty),
  save: (p) => save(p, false),
  changed: async (p) => (await reloadTree(), await onDiskChange([p]), await refreshIndex()),
  notice: (m) => setCompileStatus(m, 'ok')
})
const stacks = setupStacks({ projectRoot: () => project?.root ?? null, doi })

// ---------- Importing: Word ----------
async function importWordDoc(docx?: string): Promise<void> {
  docx = docx ?? (await api.chooseWord()) ?? undefined
  if (!docx) return
  if (!/\.docx$/i.test(docx)) {
    await ask('Only .docx files can be imported. In Word, open the document and use File → Save As → Word Document (.docx) first.', ['OK'])
    return
  }
  const name = docx.split(/[\\/]/).pop()!
  let parent = docx.replace(/[\\/][^\\/]+$/, '')
  let keepComments = true
  const go = await modal(
    `<div class="modal-body import"><h2 class="modal-title">Import <span data-name></span></h2>
     <p>OpenTex makes a new project folder laid out like the example paper: <code>main.tex</code>, one file per section in <code>sections</code>, the pictures in <code>figures</code>, a copy of your Word file in <code>original</code> and, if the document has Zotero, Mendeley or EndNote citations, a <code>refs.bib</code>. Your Word file isn’t changed.</p>
     <p>New folder goes in: <code data-parent></code> <button class="link" data-change>Change…</button></p>
     <p><label><input type="checkbox" data-comments checked /> Keep Word comments as OpenTex comments</label></p>
     <p class="hint">Tracked changes are accepted. Equations become LaTeX math.</p></div>
     <div class="modal-actions"><button data-value="">Cancel</button><button class="primary" data-value="go">Import</button></div>`,
    (d) => {
      d.querySelector('[data-name]')!.textContent = `“${name}”`
      d.querySelector('[data-parent]')!.textContent = parent
      d.querySelector<HTMLButtonElement>('[data-change]')!.onclick = async () => {
        const p = await api.chooseFolder('Where should the new project folder go?', parent)
        if (p) {
          parent = p
          d.querySelector('[data-parent]')!.textContent = p
        }
      }
      const cb = d.querySelector<HTMLInputElement>('[data-comments]')!
      cb.onchange = () => (keepComments = cb.checked)
    }
  )
  if (go !== 'go') return
  if (!(await ensurePandoc())) return
  type Res = { ok: boolean; folder: string; log: string; citations: number; comments: number; images: number; unsupportedImages: string[] }
  let res: Res | null = null
  const ok = await withProgress(`Converting ${name}`, async () => {
    progressSink?.('Converting with Pandoc…')
    try {
      res = (await api.importWord(docx!, parent, keepComments)) as Res
    } catch (e) {
      progressSink?.((e as Error).message.replace(/^.*Error: /, ''))
      return false
    }
    if (res.log.trim()) progressSink?.(res.log.trim())
    progressSink?.(res.ok ? `Created ${res.folder}` : 'The conversion did not finish.')
    return res.ok
  })
  const r = res as Res | null
  if (!ok || !r) return
  autoMigrate = true // Word comments arrive as %@comment lines; move them into the comments file
  await switchProject(() => api.openProject(r.folder))
  const parts = [`${r.images} figure${r.images === 1 ? '' : 's'}`, `${r.comments} comment${r.comments === 1 ? '' : 's'}`, `${r.citations} reference${r.citations === 1 ? '' : 's'}`]
  let msg = `Imported ${name}: ${parts.join(', ')}. OpenTex will compile it now. Look over the result, especially tables and figure placement.`
  if (!r.citations) msg += '\n\nNo linked citations were found. If the document cites from EndNote, use Citations → Import References to bring in the library.'
  if (r.unsupportedImages.length) msg += `\n\n${r.unsupportedImages.length} picture(s) are in a Windows-only format LaTeX can’t use (${r.unsupportedImages.join(', ')}). In Word, right-click each one → Save as Picture → PNG, and save it in the figures folder with the same name (for example fig3.png for fig3.emf).`
  await ask(msg, ['OK'])
  compile()
}

/** Make sure Pandoc is here, offering to download it. False if it isn't (the user was told why). */
async function ensurePandoc(): Promise<boolean> {
  if (await api.findPandoc()) return true
  const r = await ask(
    'To convert Word files, OpenTex uses Pandoc, a free, widely used document converter (about 35 MB). OpenTex can download it from the Pandoc project on GitHub and keep it in its own folder. No administrator password is needed.',
    ['Download Pandoc', 'I’ll install it myself', 'Cancel']
  )
  if (r === 1) {
    window.open('https://pandoc.org/installing.html')
    await ask('Install Pandoc (the Windows .msi installs just for you without admin rights), then try again.', ['OK'])
    return false
  }
  if (r !== 0) return false
  const ok = await withProgress('Getting Pandoc', () => api.installPandoc(), { cancel: () => api.cancelInstall() })
  if (!ok) await ask('Pandoc could not be downloaded (your network may block it). You can install it from pandoc.org instead, then try again.', ['OK'])
  return ok
}

// Drop files onto the window: .opentex → a review copy or a coworker's reply; .docx → a returned copy or the Word import;
// reference libraries → reference import.
document.addEventListener(
  'dragover',
  (e) => {
    if (e.dataTransfer?.types.includes('Files')) {
      e.preventDefault()
      e.dataTransfer.dropEffect = 'copy'
    }
  },
  true
)
document.addEventListener(
  'drop',
  async (e) => {
    const f = e.dataTransfer?.files?.[0]
    if (!f) return
    e.preventDefault()
    e.stopPropagation()
    if (isPackage(f.name)) {
      // An OpenTex review copy someone sent you, or a coworker's reply to one you sent.
      const path = api.pathForFile(f)
      if (path) void openPackage(wordReviewHost, path)
      else ask('Save the OpenTex file to your computer first, then drag it from Finder or File Explorer.', ['OK'])
    } else if (/\.docx$/i.test(f.name)) {
      const path = api.pathForFile(f)
      // A coworker's returned copy opens the review; any other .docx, the Word import.
      if (path) void droppedDocx(wordReviewHost, path)
      else ask('Save the Word file to your computer first, then drag it from Finder or File Explorer (or use Home → Import Word).', ['OK'])
    }
    else if (/\.(xml|ris|bib|json|txt|nbib|enw)$/i.test(f.name)) importRefs({ name: f.name, text: await f.text() })
    else if (/\.doc$/i.test(f.name)) ask('Old .doc files can’t be imported. In Word, use File → Save As → Word Document (.docx) first.', ['OK'])
  },
  true
)

// ---------- Sending to coworkers and their Word files coming back (word-review.ts) ----------
const wordReviewHost: WordReviewHost = {
  chooseFolder,
  project: () => project,
  settings: () => settings,
  saveSettings: updateSettings,
  saveAll,
  ensurePandoc,
  withProgress,
  modal,
  ask,
  log: (l) => progressSink?.(l),
  exportComments: async () => (await placeComments(store.filter((t) => !t.resolved))).comments,
  currentTexts: () => {
    const out: Record<string, string> = {}
    for (const p of files.keys()) if (p.endsWith('.tex')) out[p] = textOf(p) ?? files.get(p)!.state.doc.toString()
    return out
  },
  recordSent: (s) => changes.recordSent(s),
  sentList: () => changes.sentList(),
  mergeReturned: (item) => changes.mergeReturned(item),
  importWord: (p) => importWordDoc(p),
  status: setCompileStatus,
  openFolder: async (root) => {
    if (project) await api.newWindow(root)
    else await switchProject(() => api.openProject(root))
  }
}

// ---------- Welcome page, new projects, closing folders ----------
async function showWelcome(): Promise<void> {
  saveWorkspaceNow()
  project = null
  store = []
  storeText = ''
  detached.clear()
  clearWindows()
  void changes.load() // no folder: empty
  reviewCopy.clear()
  clearPdfs()
  live.compileStarting() // stop any background build of the closed folder
  live.projectPdfShown()
  showProblems([], false)
  if (focusOn) setFocus(false)
  $('project-name').textContent = 'OpenTex'
  document.body.classList.add('no-project')
  $('welcome').classList.remove('hidden')
  const list = $('wl-recent')
  const recent = await api.recentProjects()
  $('wl-example').classList.toggle('wl-main', !recent.length)
  $('btn-open').classList.toggle('wl-main', recent.length > 0)
  if (!recent.length) {
    list.innerHTML = '<li class="empty">Folders you open will appear here.</li>'
    return
  }
  list.replaceChildren(
    ...recent.map((r) => {
      const li = document.createElement('li')
      li.innerHTML = `<button class="open"><span class="name"></span><span class="path"></span></button><button class="side" data-act="window" title="Open in a new window">New window</button><button class="side" data-act="forget" title="Remove from this list"><svg viewBox="0 0 20 20" aria-hidden="true"><path d="M5 5l10 10M15 5L5 15"/></svg></button>`
      li.querySelector('.name')!.textContent = r.name
      li.querySelector('.path')!.textContent = r.parent
      li.title = r.path
      li.querySelector<HTMLButtonElement>('.open')!.onclick = async () => switchProject(() => api.openProject(r.path))
      li.querySelector<HTMLButtonElement>('[data-act=window]')!.onclick = () => api.newWindow(r.path)
      li.querySelector<HTMLElement>('[data-act=forget]')!.setAttribute('aria-label', `Remove ${r.name} from this list`)
      li.querySelector<HTMLElement>('[data-act=window]')!.setAttribute('aria-label', `Open ${r.name} in a new window`)
      li.querySelector<HTMLButtonElement>('[data-act=forget]')!.onclick = async () => {
        await api.forgetRecent(r.path)
        showWelcome()
      }
      return li
    })
  )
}

/** Help → Report a Bug / Suggest a Feature: a new GitHub issue in the browser, with the version and system filled in. */
async function reportProblem(kind: 'bug' | 'idea'): Promise<void> {
  const what = kind === 'bug' ? 'a bug report' : 'a feature suggestion'
  const r = await ask(
    `This opens ${what} on GitHub in your web browser, with your OpenTex version, system and TeX already filled in (no names, file paths or text from your papers). You’ll need a free GitHub account to send it. Please describe what you did and what happened, and leave out anything private.`,
    ['Open GitHub', 'Cancel']
  )
  if (r === 0) await api.openFeedback(kind)
}

async function closeFolder(): Promise<void> {
  if (!project || !(await confirmDiscardAll())) return
  await api.closeProject()
  await showWelcome()
}

async function newProject(preset: 'blank' | 'example-paper' = 'blank'): Promise<void> {
  let parent = await api.defaultProjectParent()
  let template: 'blank' | 'example-paper' = preset
  let name = preset === 'blank' ? 'My Paper' : 'Example Paper'
  const go = await modal(
    `<div class="modal-body import"><h2 class="modal-title">New Project</h2>
     <div class="np-grid">
       <label for="np-name">Name</label><input type="text" id="np-name" />
       <span>Location</span><span><code data-parent></code> <button class="link" data-change>Change…</button></span>
       <div class="np-template">
         <label><input type="radio" name="np-t" value="blank" /> Blank paper<small>Title, abstract and the usual sections, ready to fill in</small></label>
         <label><input type="radio" name="np-t" value="example-paper" /> Example paper<small>A short paper full of LaTeX tips, to learn from</small></label>
       </div>
     </div></div>
     <div class="modal-actions"><button data-value="">Cancel</button><button class="primary" data-value="go">Create</button></div>`,
    (d) => {
      const input = d.querySelector<HTMLInputElement>('#np-name')!
      input.value = name
      input.oninput = () => (name = input.value)
      d.querySelector('[data-parent]')!.textContent = parent
      d.querySelector<HTMLButtonElement>('[data-change]')!.onclick = async () => {
        const p = await api.chooseFolder('Where should the new project folder go?', parent)
        if (p) {
          parent = p
          d.querySelector('[data-parent]')!.textContent = p
        }
      }
      d.querySelectorAll<HTMLInputElement>('input[name=np-t]').forEach((r) => {
        r.checked = r.value === template
        r.onchange = () => {
          template = r.value as typeof template
          if (input.value === 'My Paper' || input.value === 'Example Paper') input.value = name = template === 'blank' ? 'My Paper' : 'Example Paper'
        }
      })
      setTimeout(() => input.select())
    }
  )
  if (go !== 'go') return
  let folder: string
  try {
    folder = await api.createProject(parent, name, template)
  } catch (e) {
    await ask((e as Error).message.replace(/^.*Error: /, ''), ['OK'])
    return
  }
  await switchProject(() => api.openProject(folder))
  if (project) compile()
}

async function openExample(): Promise<void> {
  const folder = await api.exampleProject()
  await switchProject(() => api.openProject(folder))
  if (project) compile()
}

// ---------- Help → Getting Started, Keyboard Shortcuts ----------
const isMac = navigator.platform.startsWith('Mac')
/** An Electron accelerator ("CmdOrCtrl+Shift+N") as this system writes it: ⇧⌘N on a Mac, Ctrl+Shift+N elsewhere. */
function keys(accel: string): string {
  const parts = accel.split('+')
  if (!isMac) return parts.map((k) => (k === 'CmdOrCtrl' ? 'Ctrl' : k === 'Return' ? 'Enter' : k)).join('+')
  const sym: Record<string, string> = { CmdOrCtrl: '⌘', Shift: '⇧', Alt: '⌥', Return: '↩', Backspace: '⌫', Esc: 'Esc' }
  const order = ['Ctrl', 'Alt', 'Shift', 'CmdOrCtrl']
  const mods = parts.slice(0, -1).sort((a, b) => order.indexOf(a) - order.indexOf(b))
  return [...mods, parts[parts.length - 1]].map((k) => sym[k] ?? k).join('')
}

/** A first-steps sheet for someone new to OpenTex (or to LaTeX), naming the buttons to press. */
function gettingStarted(): void {
  const k = (a: string): string => `<kbd>${keys(a)}</kbd>`
  void modal(`<div class="modal-body help"><h2 class="modal-title">Getting Started</h2>
    <ol class="help-steps">
      <li><b>Write</b> in the editor (the Files panel). Your paper is in the main file (<b>Main file</b> in the status bar); each section may sit in a file of its own under Project, pulled in with <code>\\input{…}</code>.</li>
      <li><b>Compile</b> (the blue button, or ${k('CmdOrCtrl+Return')}) turns the text into the PDF on the right. With live preview on, the PDF also follows your typing.</li>
      <li><b>Something wrong?</b> Click the red message in the status bar: Problems explains each error in plain English, and clicking one takes you to the line.</li>
      <li><b>Cite</b>: Citations → <b>Add by DOI</b> looks a paper up and adds it to your references; <b>Cite</b> inserts one you already have. OpenTex turns on the reference list at the end of the paper with your first citation.</li>
      <li><b>Figures and tables</b>: Insert → <b>Figure</b> (or drag a picture onto the text), Insert → <b>Table</b>, or paste cells from Excel.</li>
      <li><b>Look</b>: the <b>Design</b> tab sets the fonts and layout in one click.</li>
      <li><b>Comments</b>: select text, then Review → <b>Add Comment</b> (${k('CmdOrCtrl+Shift+M')}).</li>
      <li><b>Send to a coworker</b>: Review → <b>Send to Coworker</b>. When their copy comes back, <b>Open Returned File</b> shows each change for you to accept or reject.</li>
    </ol>
    <p class="muted">For more, open Help → Open the Example Paper: a short paper full of LaTeX tips. Help → Keyboard Shortcuts lists every shortcut.</p></div>
    <div class="modal-actions"><button data-value="keys">Keyboard Shortcuts</button><button class="primary" data-value="ok">Done</button></div>`).then((v) => v === 'keys' && keyboardShortcuts())
}

/** Every shortcut, as the app menus (src/main/index.ts) and the editor define them. */
const SHORTCUTS: [string, [string, string][]][] = [
  ['File', [['New file', 'CmdOrCtrl+N'], ['Open folder', 'CmdOrCtrl+O'], ['Save', 'CmdOrCtrl+S'], ['Close tab', 'CmdOrCtrl+W'], ['New window', 'CmdOrCtrl+Shift+N'], ['Close window', 'CmdOrCtrl+Shift+W'], ['Settings', 'CmdOrCtrl+,']]],
  ['Edit', [['Undo', 'CmdOrCtrl+Z'], ['Redo', isMac ? 'CmdOrCtrl+Shift+Z' : 'CmdOrCtrl+Y'], ['Cut', 'CmdOrCtrl+X'], ['Copy', 'CmdOrCtrl+C'], ['Paste', 'CmdOrCtrl+V'], ['Select all', 'CmdOrCtrl+A'], ['Find in this file', 'CmdOrCtrl+F'], ['Find in all files', 'CmdOrCtrl+Shift+F'], ['Take the highlighted autocomplete choice', 'Tab']]],
  ['Write', [['Bold', 'CmdOrCtrl+B'], ['Italic', 'CmdOrCtrl+I'], ['Grow font', 'CmdOrCtrl+Shift+.'], ['Shrink font', 'CmdOrCtrl+Shift+,']]],
  ['Styles', [['Normal text', 'CmdOrCtrl+Alt+0'], ['Section (Heading 1)', 'CmdOrCtrl+Alt+1'], ['Subsection (Heading 2)', 'CmdOrCtrl+Alt+2'], ['Subsubsection (Heading 3)', 'CmdOrCtrl+Alt+3']]],
  ['Build', [['Compile', 'CmdOrCtrl+Return'], ['Show the log', 'CmdOrCtrl+Shift+L'], ['Show this line in the PDF', 'CmdOrCtrl+J']]],
  ['Review', [['Add comment', 'CmdOrCtrl+Shift+M'], ['Next change', 'CmdOrCtrl+Alt+]'], ['Previous change', 'CmdOrCtrl+Alt+['], ['Accept change', 'CmdOrCtrl+Alt+Return'], ['Reject change', 'CmdOrCtrl+Alt+Backspace']]],
  ['View', [['Show or hide the ribbon', 'CmdOrCtrl+Shift+I'], ['Focus mode', 'CmdOrCtrl+Shift+D'], ['Leave focus mode', 'Esc'], ['Project files', 'CmdOrCtrl+Shift+T'], ['Comments', 'CmdOrCtrl+Shift+C'], ['PDF', 'CmdOrCtrl+Shift+P'], ['Bigger interface', 'CmdOrCtrl+='], ['Smaller interface', 'CmdOrCtrl+-'], ['Actual size', 'CmdOrCtrl+0']]]
]

function keyboardShortcuts(): void {
  const esc = (t: string): string => t.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!)
  const sections = SHORTCUTS.map(([group, list]) => `<section><h3>${group}</h3>${list.map(([what, accel]) => `<div class="help-key"><span>${esc(what)}</span><kbd>${esc(keys(accel))}</kbd></div>`).join('')}</section>`)
  // Two columns of about the same height, filled in order (CSS columns would spill a third one out of view).
  const half = SHORTCUTS.reduce((n, [, list]) => n + list.length + 2, 0) / 2
  let used = 0
  const cols: [string[], string[]] = [[], []]
  SHORTCUTS.forEach(([, list], i) => {
    cols[used + (list.length + 2) / 2 <= half ? 0 : 1].push(sections[i])
    used += list.length + 2
  })
  const rows = cols.map((c) => `<div class="help-col">${c.join('')}</div>`).join('')
  void modal(
    `<div class="modal-body help help-wide"><h2 class="modal-title">Keyboard Shortcuts</h2>
    <input type="search" class="help-filter" placeholder="Filter (try “comment” or “PDF”)" aria-label="Filter the shortcuts" />
    <div class="help-keys" tabindex="0" role="group" aria-label="Shortcuts">${rows}</div>
    <p class="help-none muted hidden" role="status">No shortcut matches.</p>
    <p class="muted">Double-click a word in the PDF to jump to its line in the text.</p></div>
    <div class="modal-actions"><button class="primary" data-value="ok">Done</button></div>`,
    (d) => {
      const input = d.querySelector<HTMLInputElement>('.help-filter')!
      input.oninput = () => {
        const q = input.value.trim().toLowerCase()
        let any = false
        d.querySelectorAll<HTMLElement>('.help-keys section').forEach((sec) => {
          let n = 0
          sec.querySelectorAll<HTMLElement>('.help-key').forEach((row) => {
            const on = !q || `${sec.querySelector('h3')!.textContent} ${row.textContent}`.toLowerCase().includes(q)
            row.classList.toggle('hidden', !on)
            if (on) n++
          })
          sec.classList.toggle('hidden', !n)
          any ||= n > 0
        })
        d.querySelector('.help-none')!.classList.toggle('hidden', any)
      }
    }
  )
}

/** "Ctrl/Cmd+Shift+T" in a tooltip, written this computer's way (⇧⌘T on a Mac, Ctrl+Shift+T elsewhere). */
function platformKeys(text: string): string {
  return text.replace(/Ctrl\/Cmd\+((?:(?:Shift|Alt)\+)*)(Enter|[A-Za-z0-9,.[\]\\/=-])/g, (_m, mods: string, key: string) => keys(`CmdOrCtrl+${mods}${key === 'Enter' ? 'Return' : key.toUpperCase()}`))
}

// ---------- Wiring ----------
async function chooseFolder(): Promise<void> {
  await switchProject(() => api.chooseProject())
}

const updates = setupUpdateNotice(api, ask)
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const actions: Record<string, (...args: any[]) => unknown> = {
  'new-project': () => newProject(),
  'open-example': () => openExample(),
  'open-path': async (path: string) => switchProject(() => api.openProject(path)),
  'close-folder': () => closeFolder(),
  'stop-compile': () => api.cancelCompile(),
  'open-folder': chooseFolder,
  'new-file': () => newFile(),
  save: () => save(),
  'close-tab': () => focused.active && closeTab(focused.active),
  history: () => versions.open(active),
  'changes-since': () => versions.changes(),
  settings: () => showSettings(),
  'report-bug': () => reportProblem('bug'),
  'getting-started': () => gettingStarted(),
  'keyboard-shortcuts': () => keyboardShortcuts(),
  'suggest-feature': () => reportProblem('idea'),
  focus: () => project && setFocus(!focusOn),
  'toggle-sidebar': () => layout.toggle('project'),
  'toggle-pdf': () => layout.toggle('pdf'),
  compile: () => compile(),
  'add-comment': () => addComment(),
  'install-tinytex': () => installTinyTex(),
  'import-word': () => importWordDoc(),
  'import-refs': () => importRefs(),
  'export-word': () => exportToWord({ project: () => project, saveAll, ensurePandoc, withProgress, modal, ask, log: (l) => progressSink?.(l) }),
  'export-review': () => import('./review-pdf').then((m) => m.exportReviewPdf({ project: () => project, saveAll, withProgress, modal, ask, log: (l) => progressSink?.(l), engine: () => $<HTMLSelectElement>('engine').value, sessions: () => versions.sessions() })),
  'check-updates': () => updates.checkNow(),
  'add-doi': () => doi.open(),
  'add-stacks': () => stacks.open(),
  'show-comments': () => layout.show('comments'),
  'toggle-comments': () => layout.toggle('comments'),
  // Suggested changes (changes-store.ts) and the Word round trip (word-review.ts).
  'send-coworker': () => sendToCoworker(wordReviewHost),
  'open-returned': () => openReturned(wordReviewHost),
  'send-back': () => reviewCopy.sendBack(),
  'show-changes': () => changes.showPanel(),
  'toggle-changes': () => changes.togglePanel(),
  'next-change': () => changes.next(1),
  'prev-change': () => changes.next(-1),
  'accept-change': () => changes.decideCurrent('accepted'),
  'reject-change': () => changes.decideCurrent('rejected'),
  'accept-all-changes': () => changes.decideAll('accepted', {}),
  'reject-all-changes': () => changes.decideAll('rejected', {}),
  'markup-all': () => changes.setMarkup('all', true),
  'markup-simple': () => changes.setMarkup('simple', true),
  'markup-none': () => changes.setMarkup('none', true),
  'markup-final': () => changes.setMarkup('final', true),
  'find-in-project': () => projectSearch.open(),
  // Edit → Find (Cmd/Ctrl+F): the search bar of the file you're editing, or the PDF's when the PDF
  // panel was the last thing clicked (the PDF text selected, if any, becomes the search).
  find: () => {
    if (!project) return
    if (inPdf && pdfFind && layout.isVisible('pdf')) return pdfFind.open(pdf.selection()?.text ?? '')
    view.focus()
    openSearchPanel(view)
  },
  // Format menu (Cmd/Ctrl+B, Cmd/Ctrl+I, heading levels…): the same as Home's tools.
  format: (kind: unknown) => home?.run(String(kind)),
  'sync-forward': () => syncForward(),
  'show-insert': () => updateSettings({ showInsertBar: !settings.showInsertBar }),
  'insert-table': () => openInsertTool('table'),
  'insert-figure': () => openInsertTool('figure'),
  'insert-symbol': () => openInsertTool('symbol'),
  insert: (kind: string) => {
    if (!active?.endsWith('.tex')) return setCompileStatus('Open a .tex file first', 'warn')
    if (kind === 'equation') insertNumberedEquation(view, [...completion.labels, ...labelsIn(mainText())])
    else if (kind === 'inline-math') insertAtCursor(view, '$¦$')
    else document.querySelector<HTMLButtonElement>(`#ribbon [data-tool="${kind}"]`)?.click()
  },
  'zoom-in': () => zoom(1),
  'zoom-out': () => zoom(-1),
  'zoom-reset': () => zoom(0),
  'show-log': () => {
    $('log-text').textContent = lastLog || 'No compile yet.'
    ;($('log-dialog') as HTMLDialogElement).showModal()
  }
}

/** Ribbon → Citations → Open .bib: open the project's .bib file, choose one if there are several, or offer to make refs.bib. */
async function openBibMenu(x: number, y: number, opener?: HTMLElement): Promise<void> {
  if (!project) return
  const bibs = allFiles(project.tree, (p) => p.endsWith('.bib'))
  if (bibs.length === 1) return openFile(bibs[0])
  if (bibs.length) return contextMenu(x, y, bibs.map((b) => [b, () => void openFile(b)]), { opener })
  const r = await ask('This project has no .bib file yet. A .bib file holds your references, and \\cite{…} picks from it. Make one called refs.bib?', ['Create refs.bib', 'Cancel'])
  if (r !== 0) return
  try {
    await api.createFile('refs.bib')
  } catch (e) {
    await ask(`Could not create refs.bib: ${(e as Error).message.replace(/^.*Error: /, '')}`, ['OK'])
    return
  }
  await reloadTree()
  await openFile('refs.bib')
}

function wire(): void {
  api.on('menu', (a: string, ...args: unknown[]) => actions[a]?.(...args))
  api.on('settings:changed', (s: Settings, info?: { enabledPlugin?: string | null }) => {
    const pluginsChanged = JSON.stringify(s.disabledPlugins) !== JSON.stringify(settings.disabledPlugins)
    settings = s
    applySettings()
    api.setZoom(s.uiZoom || 1)
    if (pluginsChanged) plugins.setPlugins(allPlugins, s.disabledPlugins ?? [])
    // A plugin just switched on from the Plugins menu: show its panel.
    if (info?.enabledPlugin && project) layout.show(`plugin:${info.enabledPlugin}`)
  })
  api.on('tex:progress', (line: string) => progressSink?.(line))
  api.on('project:changed', (paths: string[]) => onDiskChange(paths))
  // A .opentex file double-clicked in Finder or File Explorer (src/main/review-package.ts).
  api.on('open-package', (path: string) => void openPackage(wordReviewHost, path))
  // Another window found the folder a coworker's reply belongs to, and it's this one.
  window.addEventListener('storage', (e) => e.key === PENDING_REPLY_KEY && e.newValue && takePendingReply(wordReviewHost))
  api.on('app:before-close', async () => {
    if (await confirmDiscardAll()) api.closeOk()
    else api.closeCancel() // the user chose Cancel: stop quitting too
  })
  $('btn-open').onclick = chooseFolder
  $('ws-empty-text').onclick = () => layout.show('files')
  $('ws-empty-reset').onclick = () => resetLayout()
  $('btn-import-word').onclick = () => importWordDoc()
  $('wl-new').onclick = () => newProject()
  $('wl-example').onclick = () => openExample()
  $('wl-help').onclick = () => gettingStarted()
  $('wl-keys').onclick = () => keyboardShortcuts()
  $('wl-settings').onclick = () => showSettings()
  $('st-tex').onclick = () => showSettings({ focus: 'texPath' })
  // The notice under the ribbon: it waits while the pointer or the focus is on it.
  const notice = $('notice')
  notice.querySelector<HTMLElement>('.notice-close')!.onclick = restoreStatus
  const hold = (): void => clearTimeout(statusTimer)
  const letGo = (): void => {
    clearTimeout(statusTimer)
    if (noticeLife && !notice.matches(':hover, :focus-within')) statusTimer = window.setTimeout(restoreStatus, 3000)
  }
  notice.addEventListener('pointerenter', hold)
  notice.addEventListener('focusin', hold)
  notice.addEventListener('pointerleave', letGo)
  notice.addEventListener('focusout', letGo)
  setupFocusTips()
  // Shortcuts in the page's own tooltips, written this computer's way.
  document.querySelectorAll<HTMLElement>('[title*="Ctrl/Cmd+"]').forEach((el) => (el.title = platformKeys(el.title)))
  // Show the right shortcut for this system.
  const newWindowKeys = navigator.platform.startsWith('Mac') ? '⇧⌘N' : 'Ctrl+Shift+N'
  document.querySelectorAll('[data-keys=new-window]').forEach((el) => (el.textContent = newWindowKeys))
  $('btn-compile').onclick = () => (compiling ? void api.cancelCompile() : void compile())
  $('btn-focus').onclick = () => actions.focus()
  $('focus-exit').onclick = () => setFocus(false)
  $('btn-sidebar').onclick = actions['toggle-sidebar']
  $('btn-pdf').onclick = actions['toggle-pdf']
  $('btn-new-file').onclick = () => newFile()
  ribbon = new Ribbon($('ribbon'), {
    run: (a) => (a === 'new-window' ? api.newWindow() : actions[a]?.()),
    recentMenu: async (x, y, opener) => {
      const recent = await api.recentProjects()
      contextMenu(x, y, [
        ['Open Folder…', () => actions['open-folder']()],
        ['-', () => {}],
        { heading: 'Recent' },
        ...(recent.length ? recent.map((r) => [`${r.name}   ·   ${r.parent}`, async () => switchProject(() => api.openProject(r.path))] as [string, () => void]) : [['No recent folders', () => {}] as [string, () => void]]),
        ['-', () => {}],
        ['Example Paper', () => actions['open-example']()],
        ['Close Folder', () => actions['close-folder']()]
      ], { opener })
    },
    bibMenu: (x, y, opener) => openBibMenu(x, y, opener),
    reviewMenu: (kind, x, y, opener) => contextMenu(x, y, changes.decideMenu(kind === 'accept' ? 'accepted' : 'rejected'), { opener }),
    view: () => (active?.endsWith('.tex') ? view : null),
    notice: (m) => setCompileStatus(m, 'warn'),
    design: () => ({ current: project?.mainFile ? currentDesign(mainText(), livePreambles()) : null, hasCustom: Boolean(project?.config.design?.custom) }),
    applyDesign: (id) => applyDesignPreset(id),
    editPreamble: async () => {
      if (!project?.mainFile) return
      await openFile(project.mainFile)
      goToLine(view, 1)
    }
  })
  const paste = installPaste({ get view() { return view }, texActive: () => Boolean(project && active?.endsWith('.tex')), project: () => project, mainText, hasPackage, ensurePackage, notice: (m) => setCompileStatus(m, 'warn') })
  buildInsertBar($('rb-insert'), $('ins-pop'), {
    tableMore: paste.tableButtons,
    addPictures: paste.addPictures,
    labels: () => completion.labels,
    view: () => (active?.endsWith('.tex') ? view : null),
    // (isOutputPdf is async: asked only of PDFs, and awaited. Unawaited, it hid every picture.)
    images: async () => {
      if (!project) return []
      const all = allFiles(project.tree, (p) => /\.(png|jpe?g|eps|pdf)$/i.test(p) && p !== lastPdf)
      const output = await Promise.all(all.map((p) => (/\.pdf$/i.test(p) ? isOutputPdf(p) : false)))
      return all.filter((_, i) => !output[i])
    },
    hasPackage,
    mainText,
    ensurePackage,
    notice: (m) => setCompileStatus(m, 'warn'),
    addByDoi: () => doi.open()
  })
  home = buildHome($('rb-home'), {
    view: () => (active?.endsWith('.tex') ? view : null),
    mainText,
    ensurePackage,
    notice: (m) => setCompileStatus(m, 'warn'),
    filesMissing: (files) => api.filesMissing(files),
    installFonts: (pkgs, files, name) => installFonts(pkgs, files, name)
  })
  // The toolbar's view buttons say what they do (their shortcuts the platform's way).
  $('btn-focus').title = `Focus mode: hide everything but the text you’re writing (${shortcut('Mod+Shift+D')}; Esc to leave)`
  $('btn-panels').title = 'Show a hidden panel (Project, Files, PDF, Comments, Outline…), or save or reset the layout'
  $('btn-panels').onclick = (e) => {
    e.stopPropagation()
    if ($('btn-panels').getAttribute('aria-expanded') === 'true') return closeContextMenu()
    panelsMenu()
  }
  $('show-resolved').onchange = () => renderComments()
  const bubble = $('comment-bubble')
  bubble.addEventListener('pointerdown', (e) => e.preventDefault()) // keep the selection
  bubble.onclick = () => (bubble.dataset.source === 'pdf' ? commentFromPdf() : addComment())
  $('pdf').addEventListener('scroll', hideBubble)
  api.on('context-menu', (p: { misspelled: string; suggestions: string[] }) => showContextMenu(p))
  $('btn-log').onclick = actions['show-log']
  // Clicking the compile result always shows the problems (never hides them); a failure with none listed shows the log.
  $('st-compile').onclick = () => {
    if (problems.length) {
      layout.show('problems')
      const ul = $('problems-list')
      ul.tabIndex = -1
      ul.focus({ preventScroll: true })
      ul.firstElementChild?.scrollIntoView({ block: 'nearest' })
    } else if (compileStatus.cls === 'err' && lastLog) actions['show-log']()
  }
  $('st-changes').onclick = () => changes.showPanel()
  $('pdf-zoom-in').onclick = () => pdf.zoomBy(1.2)
  $('pdf-zoom-out').onclick = () => pdf.zoomBy(1 / 1.2)
  $('pdf-fit').onclick = () => pdf.setZoom('fit')
  $('st-main').onchange = (e) => setMainFile((e.target as HTMLSelectElement).value)
  $('engine').onchange = async (e) => {
    if (project) project.config = await api.setProjectConfig({ engine: (e.target as HTMLSelectElement).value })
  }
  document.querySelectorAll('[data-close]').forEach((b) => b.addEventListener('click', () => (b.closest('dialog') as HTMLDialogElement).close()))
}

function showSettings(open: SettingsOpen = {}): void {
  openSettings(settings, themes, tex, { ...api, report: reportProblem, openFile: (rel: string) => void openFile(rel) }, updateSettings, allPlugins, open)
}

async function init(): Promise<void> {
  settings = await api.getSettings()
  themes = [...BUILT_IN, ...((await api.userThemes()) as Theme[])]
  applySettings()
  api.setZoom(settings.uiZoom || 1)
  wire()
  allPlugins = await api.listPlugins()
  setupPanels(settings.layout)
  if (layout.isShown('problems')) layout.hide('problems') // a window starts with nothing to report
  plugins.setPlugins(allPlugins, settings.disabledPlugins ?? [])
  await refreshTex()
  if (!tex.found) {
    const r = await ask('OpenTex needs a TeX installation to turn your .tex files into PDFs, and none was found on this computer.', [
      'Install TinyTeX (recommended)',
      'I have TeX: choose its folder',
      'Not now'
    ])
    if (r === 0) await installTinyTex()
    if (r === 1) showSettings({ focus: 'texPath' }) // straight to the one field, not the whole of Settings
  }
  // A window opened for a specific folder (File → Open Folder in New Window, Recent → New window).
  const open = new URLSearchParams(location.search).get('open')
  if (open) await switchProject(() => api.openProject(open))
  if (!project) await showWelcome()
}

// Menu actions sent while the window was starting (Open Recent with no window open) run once it is
// ready, and also if starting failed part way, so they are never lost.
init().finally(() => api.ready())
