// Types shared by the main process, preload and renderer.

export type Engine = 'pdflatex' | 'xelatex' | 'lualatex'

export interface Settings {
  theme: string
  fontFamily: string
  fontSize: number
  lineHeight: number
  texPath: string // folder containing latexmk/pdflatex; '' = auto-detect
  engine: Engine
  compileOnSave: boolean
  useLatexmk: boolean
  focusWidth: number // characters
  focusDim: boolean
  focusFullscreen: boolean
  /** Follow the system's light or dark mode: the chosen theme when it suits, else the standard Light or Dark. */
  matchSystem: boolean
  /** In dark themes, draw the PDF page a little darker than pure white. */
  dimPdf: boolean
  authorName: string
  lastProject: string
  recentProjects: string[]
  uiZoom: number
  spellcheck: boolean
  liveCompile: boolean
  livePreview: boolean // rebuild the PDF in the background while typing (see live-preview.ts)
  disabledPlugins: string[]
  showInsertBar: boolean
  autoSave: boolean // save edited files 2 seconds after typing stops (never compiles)
  checkForUpdates: boolean // once a day, ask GitHub whether a newer OpenTex exists
  lastUpdateCheck: number // ms since 1970
  skippedVersion: string // "Skip this version" on the update notice
  layout?: unknown // panel arrangement, see renderer/src/layout.ts
  /** Layouts saved by name from the panels menu (Save Layout…), oldest first. */
  savedLayouts?: { name: string; layout: unknown }[]
  /** The saved layout Reset Layout returns to; '' or missing is the standard one. */
  layoutTarget?: string
  /** Each project's own window setup, keyed by its folder (renderer/src/main.ts: Workspace). Kept here, not in the project, so co-authors aren't affected. */
  workspaces?: Record<string, unknown>
  /** Names you've sent a Word copy to (Send to Coworker), most recent first. */
  coworkers: string[]
  /** How each coworker gets the paper: a Word file, or an OpenTex review copy (they have OpenTex). */
  coworkerApps?: Record<string, 'word' | 'opentex'>
}

export const DEFAULT_SETTINGS: Settings = {
  theme: 'Light',
  fontFamily: "'SF Mono', Menlo, Consolas, 'Cascadia Mono', monospace",
  fontSize: 14,
  lineHeight: 1.6,
  texPath: '',
  engine: 'pdflatex',
  compileOnSave: true,
  useLatexmk: true,
  focusWidth: 80,
  focusDim: true,
  focusFullscreen: false,
  matchSystem: false,
  dimPdf: false,
  authorName: '',
  lastProject: '',
  recentProjects: [],
  uiZoom: 1,
  spellcheck: true,
  liveCompile: false,
  livePreview: true,
  disabledPlugins: [],
  showInsertBar: true,
  autoSave: true,
  checkForUpdates: true,
  lastUpdateCheck: 0,
  skippedVersion: '',
  coworkers: []
}

/** Stored in <project>/.opentex/project.json so collaborators share it. */
export interface ProjectConfig {
  mainFile?: string
  engine?: Engine
  design?: { custom?: unknown } // see renderer/src/design.ts (CustomDesign)
}

export interface TreeNode {
  name: string
  path: string // relative to project root, '/'-separated
  dir: boolean
  children?: TreeNode[]
}

export interface ProjectInfo {
  root: string
  name: string
  tree: TreeNode[]
  mainFile: string | null
  config: ProjectConfig
}

export interface TexInfo {
  found: boolean
  binDir: string | null
  latexmk: boolean
  engines: Engine[]
}

export interface Problem {
  severity: 'error' | 'warning'
  file: string | null // relative to project root
  line: number | null
  message: string
  context?: string // raw log lines around it, for explain.ts
}

export interface CompileResult {
  ok: boolean
  pdf: string | null // relative path of produced PDF
  log: string
  problems: Problem[]
  missingFiles: string[] // e.g. ['siunitx.sty'] for the TinyTeX helper
  durationMs: number
  cancelled?: boolean
  auxDir?: string | null // project path of the folder with the .aux and .log ('' = project folder; null = outside it)
}

export interface PluginInfo {
  id: string
  name: string
  description: string
  version: string
  panel: string
  icon: string
  /** Extra access the plugin asks for, e.g. 'document' to read the open file and highlight it. */
  permissions: string[]
  builtIn: boolean
}

export interface Theme {
  name: string
  dark: boolean
  colors: Record<string, string>
  syntax: Record<string, string>
}
