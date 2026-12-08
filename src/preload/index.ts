import { contextBridge, ipcRenderer, webFrame, webUtils } from 'electron'
import { livePreviewApi } from './live-preview'

// The only bridge between the page and the system. Everything goes through IPC handlers in src/main/index.ts.
const api = {
  chooseProject: () => ipcRenderer.invoke('project:choose'),
  openProject: (root: string) => ipcRenderer.invoke('project:open', root),
  projectInfo: () => ipcRenderer.invoke('project:info'),
  setProjectConfig: (patch: object) => ipcRenderer.invoke('project:setConfig', patch),
  reveal: (rel: string) => ipcRenderer.invoke('project:reveal', rel),
  readFile: (rel: string) => ipcRenderer.invoke('file:read', rel),
  readBinary: (rel: string) => ipcRenderer.invoke('file:readBinary', rel),
  writeFile: (rel: string, text: string) => ipcRenderer.invoke('file:write', rel, text),
  createFile: (rel: string) => ipcRenderer.invoke('file:create', rel),
  moveItem: (from: string, to: string, companions: boolean): Promise<{ companions: [string, string][] }> => ipcRenderer.invoke('files:move', from, to, companions),
  makeFolder: (rel: string) => ipcRenderer.invoke('files:mkdir', rel),
  duplicateItem: (rel: string): Promise<string> => ipcRenderer.invoke('files:duplicate', rel),
  trashItem: (rel: string) => ipcRenderer.invoke('files:trash', rel),
  readMany: (rels: string[]): Promise<[string, string | null][]> => ipcRenderer.invoke('files:readMany', rels),
  getSettings: () => ipcRenderer.invoke('settings:get'),
  setSettings: (patch: object) => ipcRenderer.invoke('settings:set', patch),
  openSettingsFile: () => ipcRenderer.invoke('settings:openFile'),
  userThemes: () => ipcRenderer.invoke('themes:user'),
  openThemesFolder: () => ipcRenderer.invoke('themes:openFolder'),
  setFullscreen: (on: boolean) => ipcRenderer.invoke('window:fullscreen', on),
  detectTex: () => ipcRenderer.invoke('tex:detect'),
  compile: (mainFile: string, engine: string) => ipcRenderer.invoke('tex:compile', mainFile, engine),
  /** Where Compile puts mainFile's PDF (a .latexmkrc can say a build folder), if it exists yet. */
  outputPdf: (mainFile: string, engine: string): Promise<string | null> => ipcRenderer.invoke('tex:outputPdf', mainFile, engine),
  cancelCompile: () => ipcRenderer.invoke('tex:cancel'),
  installTinyTex: () => ipcRenderer.invoke('tinytex:install'),
  canInstallPackages: () => ipcRenderer.invoke('tex:canInstallPackages'),
  installMissing: (files: string[]) => ipcRenderer.invoke('tex:installMissing', files),
  setZoom: (factor: number) => webFrame.setZoomFactor(factor),
  synctexForward: (file: string, line: number, pdf: string) => ipcRenderer.invoke('synctex:forward', file, line, pdf),
  synctexInverse: (pdf: string, page: number, x: number, y: number) => ipcRenderer.invoke('synctex:inverse', pdf, page, x, y),
  gitStatus: () => ipcRenderer.invoke('git:status'),
  editCommand: (cmd: 'cut' | 'copy' | 'paste' | 'selectAll') => ipcRenderer.invoke('edit:command', cmd),
  addToDictionary: (word: string) => ipcRenderer.invoke('spell:add', word),
  listPlugins: () => ipcRenderer.invoke('plugins:list'),
  setPluginEnabled: (id: string, on: boolean) => ipcRenderer.invoke('plugins:setEnabled', id, on),
  openPluginsFolder: () => ipcRenderer.invoke('plugins:openFolder'),
  pluginStorageGet: (id: string) => ipcRenderer.invoke('plugins:storageGet', id),
  pluginStorageSet: (id: string, key: string, value: unknown) => ipcRenderer.invoke('plugins:storageSet', id, key, value),
  chooseWord: () => ipcRenderer.invoke('word:choose'),
  chooseFolder: (title: string, defaultPath?: string) => ipcRenderer.invoke('folder:choose', title, defaultPath),
  findPandoc: () => ipcRenderer.invoke('pandoc:find'),
  installPandoc: () => ipcRenderer.invoke('pandoc:install'),
  importWord: (docx: string, parent: string, keepComments: boolean) => ipcRenderer.invoke('word:import', docx, parent, keepComments),
  chooseRefs: () => ipcRenderer.invoke('refs:choose'),
  exportWordChoose: (): Promise<string | null> => ipcRenderer.invoke('word:exportChoose'),
  exportWord: (mainFile: string, comments: object[]) => ipcRenderer.invoke('word:export', mainFile, comments),
  revealExport: () => ipcRenderer.invoke('word:revealExport'),
  reviewPdf: (op: 'start' | 'choose' | 'latexdiff' | 'build' | 'reveal', ...args: unknown[]) => ipcRenderer.invoke(`review:${op}`, ...args),
  updatePending: () => ipcRenderer.invoke('update:pending'),
  checkUpdates: () => ipcRenderer.invoke('update:check'),
  skipUpdate: (version: string) => ipcRenderer.invoke('update:skip', version),
  downloadUpdate: () => ipcRenderer.invoke('update:download'),
  onUpdateAvailable: (fn: (info: { version: string; url: string } | null) => void) => ipcRenderer.on('update:available', (_e, info) => fn(info)),
  openFeedback: (kind: 'bug' | 'idea') => ipcRenderer.invoke('feedback:open', kind),
  lookUpDoi: (id: string, kind: 'doi' | 'arxiv') => ipcRenderer.invoke('doi:lookup', id, kind),
  /** Full path of a file dropped onto the window. */
  pathForFile: (file: File) => webUtils.getPathForFile(file),
  // Paste and drop (pictures and tables); see src/main/paste.ts.
  readClipboard: (): Promise<{ text: string; html: string }> => ipcRenderer.invoke('paste:clipboard'),
  fileExists: (rel: string): Promise<boolean> => ipcRenderer.invoke('paste:exists', rel),
  writeBinary: (rel: string, data: Uint8Array): Promise<void> => ipcRenderer.invoke('paste:writeBinary', rel, data),
  copyIntoProject: (src: string, rel: string): Promise<void> => ipcRenderer.invoke('paste:copyIn', src, rel),
  chooseTableFile: (): Promise<{ name: string; text: string } | null> => ipcRenderer.invoke('paste:chooseTable'),
  closeProject: () => ipcRenderer.invoke('project:close'),
  recentProjects: (): Promise<{ path: string; name: string; parent: string }[]> => ipcRenderer.invoke('project:recent'),
  forgetRecent: (path: string) => ipcRenderer.invoke('project:forgetRecent', path),
  newWindow: (folder?: string) => ipcRenderer.invoke('window:new', folder),
  defaultProjectParent: (): Promise<string> => ipcRenderer.invoke('project:defaultParent'),
  createProject: (parent: string, name: string, template: 'blank' | 'example-paper'): Promise<string> => ipcRenderer.invoke('project:create', parent, name, template),
  exampleProject: (): Promise<string> => ipcRenderer.invoke('project:example'),
  closeOk: () => ipcRenderer.send('app:close-ok'),
  ready: () => ipcRenderer.send('app:ready'),
  closeCancel: () => ipcRenderer.send('app:close-cancel'),
  history: (op: string, ...args: unknown[]) => ipcRenderer.invoke(`history:${op}`, ...args),
  /** Suggested changes: the AI reviewers' inbox and the MCP setup (src/main/changes.ts). */
  changes: (op: string, ...args: unknown[]) => ipcRenderer.invoke(`changes:${op}`, ...args),
  /** Send to Coworker and returned Word files (src/main/review-word.ts, src/main/review-return.ts). */
  reviewWord: (op: string, ...args: unknown[]) => ipcRenderer.invoke(`rword:${op}`, ...args),
  /** OpenTex review copies (.opentex files): sending, opening, sending back, reading a reply (src/main/review-package.ts). */
  reviewPackage: (op: string, ...args: unknown[]) => ipcRenderer.invoke(`rpkg:${op}`, ...args),
  live: livePreviewApi,
  on: (channel: 'menu' | 'project:changed' | 'app:before-close' | 'tex:progress' | 'context-menu' | 'settings:changed' | 'open-package', fn: (...args: any[]) => void) => {
    ipcRenderer.on(channel, (_e, ...args) => fn(...args))
  }
}

contextBridge.exposeInMainWorld('opentex', api)
export type OpenTexApi = typeof api
