import { MOD } from './ui'
import { DEFAULT_SETTINGS } from '../../shared/types'
import type { PluginInfo, Settings, TexInfo, Theme } from '../../shared/types'
import { themePreview } from './themes'
import './settings.css'
import './ai-reviewers.css'

type Api = {
  openThemesFolder: () => void
  openSettingsFile: () => void
  openPluginsFolder: () => void
  detectTex: () => Promise<TexInfo>
  /** The system's folder chooser; resolves to null when cancelled. Without it the TeX folder has no Choose… button. */
  chooseFolder?: (title: string, defaultPath?: string) => Promise<string | null>
  report?: (kind: 'bug' | 'idea') => void
  // AI reviewers (src/main/changes.ts). main.ts passes the whole window.opentex API, so these are there.
  changes?: (op: string, ...args: unknown[]) => Promise<any>
  reveal?: (rel: string) => Promise<unknown>
  /** Open a project file in the editor (closes Settings first). Falls back to showing it in the folder. */
  openFile?: (rel: string) => void
}

interface McpInfo {
  claudeCode: string
  desktopJson: string
  ok: boolean
  note?: string
}

const REVIEW_PROMPTS = ['copy_edit', 'clarity', 'consistency', 'referee', 'abstract_and_title', 'journal_fit']

/** The entries of the section list, in order. */
export type SettingsSection = 'appearance' | 'editing' | 'compiling' | 'review' | 'plugins' | 'advanced'

/** Where Settings opens: a section, and a field to put the cursor in (a setting's name, such as 'texPath'). */
export interface SettingsOpen {
  section?: SettingsSection
  focus?: string
}

const SECTIONS: { id: SettingsSection; label: string }[] = [
  { id: 'appearance', label: 'Appearance' },
  { id: 'editing', label: 'Editing and saving' },
  { id: 'compiling', label: 'Compiling' },
  { id: 'review', label: 'Comments and review' },
  { id: 'plugins', label: 'Plugins' },
  { id: 'advanced', label: 'Advanced' }
]

/** Monospace fonts offered for the editor; the ones this computer doesn't have are left out. */
const EDITOR_FONTS = ['SF Mono', 'Menlo', 'Monaco', 'Consolas', 'Cascadia Mono', 'JetBrains Mono', 'Fira Code', 'Source Code Pro', 'DejaVu Sans Mono', 'Courier New']

const esc = (v: string): string => v.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!)

/** The value stored for a font picked from the list: the font, then any monospace font as a fallback. */
const fontStack = (family: string): string => `${/\s/.test(family) ? `'${family}'` : family}, monospace`

/** Two font lists are the same setting when they name the same fonts in the same order, however they are quoted or spaced. */
const sameFonts = (a: string, b: string): boolean => {
  const norm = (v: string): string =>
    v
      .split(',')
      .map((f) => f.trim().replace(/^['"]|['"]$/g, '').toLowerCase())
      .join(',')
  return norm(a) === norm(b)
}

/**
 * Tells whether a font is installed, or returns null when that can't be told. A line of text set in
 * an installed font is a different width from the same line in at least one of the fallback fonts;
 * a font that isn't there measures the same as every fallback. (document.fonts.check can't be used:
 * Chromium answers "yes" for any name.)
 */
function fontChecker(): ((family: string) => boolean) | null {
  try {
    const ctx = document.createElement('canvas').getContext('2d')
    if (!ctx) return null
    const width = (font: string): number => {
      ctx.font = `72px ${font}`
      return ctx.measureText('mmmmmmmmmmlli10OQ@#').width
    }
    const fallbacks = ['monospace', 'serif', 'sans-serif'].map((f) => ({ f, w: width(f) }))
    const has = (family: string): boolean => fallbacks.some(({ f, w }) => width(`"${family}", ${f}`) !== w)
    return has('OpenTex No Such Font') ? null : has
  } catch {
    return null
  }
}

/** A plugin's name as the Settings list shows it: without the emoji some plugins put in front. */
export function plainTitle(name: string): string {
  return name.replace(/^(?:[\p{Extended_Pictographic}\p{Regional_Indicator}\u{1F3FB}-\u{1F3FF}\u200D\uFE0F\u20E3]+\s*)+/u, '').trim() || name
}

const CHEVRON = '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M6 3.5 10.5 8 6 12.5"/></svg>'
const ICON_OK = '<svg class="i-ok" viewBox="0 0 16 16" aria-hidden="true"><path d="M3 8.5 6.5 12 13 4.5"/></svg>'
const ICON_BAD = '<svg class="i-bad" viewBox="0 0 16 16" aria-hidden="true"><path d="M8 2.5 14 13.5H2Z"/><path d="M8 6.5v3.5M8 12v.01"/></svg>'

/**
 * Settings dialog: a section list on the left, the chosen section on the right. Every change is
 * applied live through `onChange`. `open` picks the section shown (Appearance by default) and a
 * field to focus, e.g. `{ section: 'compiling', focus: 'texPath' }`.
 */
export function openSettings(
  s: Settings,
  themes: Theme[],
  tex: TexInfo,
  api: Api,
  onChange: (patch: Partial<Settings>) => Promise<void>,
  plugins: PluginInfo[] = [],
  open: SettingsOpen = {}
): void {
  const d = document.getElementById('settings-dialog') as HTMLDialogElement
  const opt = (v: string, label: string, cur: string): string => `<option value="${esc(v)}" ${v === cur ? 'selected' : ''}>${esc(label)}</option>`
  const check = (name: keyof Settings, label: string, note = ''): string =>
    `<label for="set-${name}">${label}</label><input type="checkbox" id="set-${name}" name="${name}"${note ? ` aria-describedby="set-${name}-note"` : ''} />` +
    (note ? `<p class="note" id="set-${name}-note">${note}</p>` : '')
  const number = (name: keyof Settings, label: string, attrs: string): string => `<label for="set-${name}">${label}</label><input type="number" id="set-${name}" name="${name}" ${attrs} />`
  const panel = (id: SettingsSection, body: string): string => `<div class="settings" role="tabpanel" id="set-panel-${id}" aria-labelledby="set-tab-${id}" hidden>${body}</div>`

  // Editor font: the default, the installed fonts from the list, the stored one if it is on the list, and Custom…
  const has = fontChecker()
  const defaultFont = DEFAULT_SETTINGS.fontFamily
  const firstDefault = has && defaultFont.split(',').map((f) => f.trim().replace(/^['"]|['"]$/g, '')).find((f) => f !== 'monospace' && has(f))
  const fontChoices = [
    { value: defaultFont, label: firstDefault ? `Default (${firstDefault})` : 'Default' },
    ...EDITOR_FONTS.filter((f) => !has || has(f) || sameFonts(fontStack(f), s.fontFamily)).map((f) => ({ value: fontStack(f), label: f }))
  ]
  const fontChoice = fontChoices.find((c) => sameFonts(c.value, s.fontFamily))?.value ?? 'custom'

  d.setAttribute('aria-labelledby', 'settings-title')
  d.innerHTML = `
    <div class="pane-head set-head"><h2 id="settings-title">Settings</h2><span class="spacer"></span><button class="link" data-close>Done</button></div>
    <div class="set-body">
      <div class="set-nav" role="tablist" aria-orientation="vertical" aria-labelledby="settings-title">${SECTIONS.map(
        (sec) => `<button role="tab" id="set-tab-${sec.id}" aria-controls="set-panel-${sec.id}" aria-selected="false" tabindex="-1" data-section="${sec.id}">${sec.label}</button>`
      ).join('')}</div>
      <div class="set-panels">
        ${panel(
          'appearance',
          `<h3 id="set-h-theme">Theme</h3>
          <div class="theme-grid" role="radiogroup" aria-labelledby="set-h-theme" aria-describedby="set-theme-note">${themes
            .map((t) => `<button class="theme-card" role="radio" aria-checked="false" tabindex="-1" data-theme="${esc(t.name)}">${themePreview(t)}<span></span></button>`)
            .join('')}</div>
          <p class="note wide"><span id="set-theme-note">Add your own: drop a theme .json into the themes folder.</span> <button class="link" data-act="themes">Open themes folder</button></p>
          ${check('matchSystem', 'Match the system', 'Follows the system’s light or dark mode: your theme when it suits the mode, the standard Light or Dark theme when it doesn’t.')}
          ${check('dimPdf', 'Dim the PDF page', 'In dark themes, draws the white page a step darker.')}
          <h3>Editor text</h3>
          <label for="set-font">Editor font</label>
          <select id="set-font" data-font>${fontChoices.map((c) => opt(c.value, c.label, fontChoice)).join('')}${opt('custom', 'Custom…', fontChoice)}</select>
          <label for="set-fontFamily" data-font-custom>Custom font</label>
          <input type="text" id="set-fontFamily" name="fontFamily" data-font-custom aria-describedby="set-fontFamily-note" spellcheck="false" />
          <p class="note" id="set-fontFamily-note" data-font-custom>Font names separated by commas. The first one this computer has is used.</p>
          ${number('fontSize', 'Font size', 'min="8" max="40"')}
          ${number('lineHeight', 'Line height', 'min="1" max="3" step="0.1"')}
          <h3>Focus mode</h3>
          ${number('focusWidth', 'Text width (characters)', 'min="40" max="200"')}
          ${check('focusDim', 'Dim other paragraphs')}
          ${check('focusFullscreen', 'Go full screen')}`
        )}
        ${panel(
          'editing',
          `<h3>Editing</h3>
          ${check('spellcheck', 'Check spelling')}
          <h3>Saving</h3>
          ${check('autoSave', 'Save automatically', 'Saves your changes 2 seconds after you stop typing. Automatic saves don’t compile; press ${MOD}S or Compile for that. OpenTex also keeps earlier versions of each file (Review → Version History).')}`
        )}
        ${panel(
          'compiling',
          `<h3>Compiling</h3>
          <label for="set-engine">Default engine</label><select id="set-engine" name="engine">${opt('pdflatex', 'pdfLaTeX', s.engine)}${opt('xelatex', 'XeLaTeX', s.engine)}${opt('lualatex', 'LuaLaTeX', s.engine)}</select>
          ${check('compileOnSave', 'Compile on save')}
          ${check('livePreview', 'Live preview', 'The PDF updates by itself about a second after you pause typing, without saving your files. If something has a mistake, the PDF waits and shows where. Compile still makes the final PDF in your folder.')}
          ${check('useLatexmk', 'Use latexmk')}
          <h3>TeX installation</h3>
          <label for="set-texPath">TeX folder</label>
          <span class="set-inline"><input type="text" id="set-texPath" name="texPath" placeholder="Auto-detect" aria-describedby="set-texPath-note" spellcheck="false" /><button class="secondary" data-act="tex-choose">Choose…</button></span>
          <p class="note tex-status" id="set-texPath-note" role="status" data-tex>${ICON_OK}${ICON_BAD}<span></span></p>`
        )}
        ${panel(
          'review',
          `<h3>Comments</h3>
          <label for="set-authorName">Your name</label><input type="text" id="set-authorName" name="authorName" aria-describedby="set-authorName-note" />
          <p class="note" id="set-authorName-note">Shown on comments you add.</p>
          <h3>AI reviewers</h3>
          <p class="note wide ai-lead">Optional. An AI app can review your paper the way a coworker would: its suggested edits and comments appear in the Suggestions panel, and you accept or reject each one. Your files don’t change until you do.</p>
          <details class="ai-setup">
            <summary>${CHEVRON}Set up an AI reviewer…</summary>
            <div class="ai-setup-body">
              <label for="set-mcp-claude">Claude Code</label>
              <span class="ai-code"><input type="text" readonly id="set-mcp-claude" data-mcp="claude" aria-describedby="set-mcp-claude-note" spellcheck="false" /><button class="link" data-copy="claude" aria-label="Copy the Claude Code command" disabled>Copy</button></span>
              <p class="note" id="set-mcp-claude-note">Run this once in a terminal. Then start <code>claude</code> in your paper’s folder and type one of ${REVIEW_PROMPTS.map((p) => `<code>/mcp__opentex__${p}</code>`).join(', ')}.</p>
              <label for="set-mcp-desktop" class="top">Claude Desktop</label>
              <span class="ai-code"><textarea readonly id="set-mcp-desktop" data-mcp="desktop" rows="3" wrap="off" aria-describedby="set-mcp-desktop-note" spellcheck="false"></textarea><button class="link" data-copy="desktop" aria-label="Copy the Claude Desktop settings" disabled>Copy</button></span>
              <p class="note" id="set-mcp-desktop-note">In Claude Desktop, open Settings → Developer → Edit Config, add this to the file, and replace the last path with your paper’s folder.</p>
              <p class="note" data-mcp="note" hidden></p>
            </div>
          </details>
          <span class="set-label">Notes for reviewers</span><span class="set-actions"><button class="link" data-act="guide" aria-describedby="set-guide-note">Write notes for reviewers…</button></span>
          <p class="note" id="set-guide-note" aria-live="polite" data-guide>Standing instructions every AI reviewer reads first: the journal, your style, what not to change. They’re kept with the paper, in <code>.opentex/review-guide.md</code>.</p>
          <p class="note wide ai-privacy">OpenTex itself sends nothing anywhere. Your AI app sends what it reads of your paper to its provider, under that app’s terms.</p>`
        )}
        ${panel(
          'plugins',
          `<h3>Plugins</h3>
          <p class="note wide">Plugins add panels on the right. Put your own in the plugins folder. <span class="set-links"><button class="link" data-act="plugins">Open plugins folder</button> · <button class="link" data-act="plugin-help">How to make a plugin</button></span></p>
          ${plugins
            .map(
              (p, i) =>
                `<label class="plugin-name top" for="set-plugin-${i}"></label><span class="plugin-row"><input type="checkbox" id="set-plugin-${i}" data-plugin="${esc(p.id)}" aria-describedby="set-plugin-${i}-note" ${s.disabledPlugins.includes(p.id) ? '' : 'checked'} /><span class="note-inline" id="set-plugin-${i}-note"></span></span>`
            )
            .join('')}`
        )}
        ${panel(
          'advanced',
          `<h3>Advanced</h3>
          ${check('checkForUpdates', 'Check for updates', 'Once a day, OpenTex asks GitHub whether a newer version exists and lets you know. Nothing is downloaded or installed by itself.')}
          <span class="set-actions"><button class="link" data-act="file">Open settings.json</button></span>
          <h3>Help and feedback</h3>
          <p class="note wide">Something not working, or missing? Tell us on GitHub. OpenTex fills in your version and system for you. <span class="set-links"><button class="link" data-act="bug">Report a bug</button> · <button class="link" data-act="idea">Suggest a feature</button></span></p>`
        )}
      </div>
    </div>`

  const q = <T extends HTMLElement>(sel: string): T => d.querySelector<T>(sel)!
  /** Keep our copy of the settings in step, so a later change starts from what is really set. */
  const apply = async (patch: Partial<Settings>): Promise<void> => {
    s = { ...s, ...patch }
    await onChange(patch)
  }

  // ---- Sections: a vertical tab list. One tab stop; Up, Down, Home and End move and show the section.
  const tabs = [...d.querySelectorAll<HTMLButtonElement>('[role=tab]')]
  const show = (id: SettingsSection, focus = false): void => {
    for (const t of tabs) {
      const on = t.dataset.section === id
      t.setAttribute('aria-selected', String(on))
      t.tabIndex = on ? 0 : -1
      q(`#set-panel-${t.dataset.section}`).hidden = !on
      if (on && focus) t.focus()
    }
    q('.set-panels').scrollTop = 0
  }
  tabs.forEach((t, i) => {
    t.addEventListener('click', () => show(t.dataset.section as SettingsSection))
    t.addEventListener('keydown', (e) => {
      const to = { ArrowDown: (i + 1) % tabs.length, ArrowUp: (i + tabs.length - 1) % tabs.length, Home: 0, End: tabs.length - 1 }[e.key]
      if (to === undefined) return
      e.preventDefault()
      show(tabs[to].dataset.section as SettingsSection, true)
    })
  })

  // ---- Fields that carry a setting's name.
  const texNote = q('[data-tex]')
  const showTex = (t: TexInfo): void => {
    const programs = [...t.engines, ...(t.latexmk ? ['latexmk'] : [])].join(', ')
    texNote.classList.toggle('bad', !t.found)
    texNote.querySelector('span')!.textContent = t.found
      ? `TeX found in ${t.binDir}${programs ? ` (${programs})` : ''}`
      : s.texPath
        ? 'No TeX found in that folder. Choose the folder that holds the pdflatex program, or empty the field and OpenTex looks for TeX itself.'
        : 'No TeX installation found. Use Build → Install TinyTeX… to get one.'
  }
  showTex(tex)
  d.querySelectorAll<HTMLInputElement | HTMLSelectElement>('[name]').forEach((el) => {
    const key = el.name as keyof Settings
    const box = el instanceof HTMLInputElement && el.type === 'checkbox'
    const num = el instanceof HTMLInputElement && el.type === 'number'
    if (box) (el as HTMLInputElement).checked = Boolean(s[key])
    else el.value = String(s[key] ?? '')
    el.addEventListener('change', async () => {
      let v: string | number | boolean = el.value
      if (box) v = (el as HTMLInputElement).checked
      else if (num) {
        // An empty or unreadable number keeps the old value; one outside the range moves to its nearest end.
        const n = (el as HTMLInputElement).valueAsNumber
        if (!Number.isFinite(n)) {
          el.value = String(s[key])
          return
        }
        v = Math.min(Number(el.max), Math.max(Number(el.min), n))
        el.value = String(v)
      } else if (key === 'texPath') v = el.value = el.value.trim()
      await apply({ [key]: v } as Partial<Settings>)
      if (key === 'texPath') {
        const t = await api.detectTex().catch(() => null)
        if (t) showTex(t)
      }
    })
  })

  // ---- TeX folder: Choose… fills the field from the system's folder chooser.
  const texField = q<HTMLInputElement>('[name=texPath]')
  const chooseTex = q<HTMLButtonElement>('[data-act=tex-choose]')
  if (api.chooseFolder) {
    chooseTex.addEventListener('click', async () => {
      const dir = await api.chooseFolder!('Choose the folder that holds pdflatex', s.texPath || undefined).catch(() => null)
      if (!dir) return
      texField.value = dir
      texField.dispatchEvent(new Event('change'))
    })
  } else chooseTex.hidden = true

  // ---- Editor font: a list of fonts; Custom… shows the stored font list as text.
  const fontList = q<HTMLSelectElement>('[data-font]')
  const fontText = q<HTMLInputElement>('[name=fontFamily]')
  const showCustomFont = (): void => d.querySelectorAll<HTMLElement>('[data-font-custom]').forEach((el) => (el.hidden = fontList.value !== 'custom'))
  showCustomFont()
  fontList.addEventListener('change', async () => {
    showCustomFont()
    if (fontList.value === 'custom') {
      fontText.focus()
      return
    }
    fontText.value = fontList.value
    await apply({ fontFamily: fontList.value })
  })

  // ---- Themes: a radio group. One tab stop; the arrow keys move through the grid and choose.
  const cards = [...d.querySelectorAll<HTMLButtonElement>('.theme-card')]
  const mark = (chosen: HTMLButtonElement | undefined): void => {
    for (const c of cards) {
      const on = c === chosen
      c.setAttribute('aria-checked', String(on))
      c.tabIndex = on || (!chosen && c === cards[0]) ? 0 : -1
    }
  }
  const choose = async (c: HTMLButtonElement, focus = false): Promise<void> => {
    mark(c)
    if (focus) c.focus()
    await apply({ theme: c.dataset.theme! })
  }
  mark(cards.find((c) => c.dataset.theme === s.theme))
  cards.forEach((c, i) => {
    c.querySelector('span')!.textContent = c.dataset.theme!
    c.addEventListener('click', () => void choose(c))
    c.addEventListener('keydown', (e) => {
      const perRow = cards.filter((x) => x.offsetTop === cards[0].offsetTop).length || 1
      const to = { ArrowRight: i + 1, ArrowLeft: i - 1, ArrowDown: i + perRow, ArrowUp: i - perRow, Home: 0, End: cards.length - 1 }[e.key]
      if (to === undefined) return
      e.preventDefault()
      if (cards[to]) void choose(cards[to], true)
    })
  })

  // ---- Plugins.
  plugins.forEach((p, i) => {
    q(`[for=set-plugin-${i}]`).textContent = plainTitle(p.name)
    q(`#set-plugin-${i}-note`).textContent = p.description
  })
  d.querySelectorAll<HTMLInputElement>('[data-plugin]').forEach((cb) => {
    cb.addEventListener('change', () => {
      const off = new Set(s.disabledPlugins)
      cb.checked ? off.delete(cb.dataset.plugin!) : off.add(cb.dataset.plugin!)
      void apply({ disabledPlugins: [...off] })
    })
  })

  q('[data-act=plugins]').addEventListener('click', () => api.openPluginsFolder())
  q('[data-act=plugin-help]').addEventListener('click', () => window.open('https://github.com/AustinHouston/OpenTex#plugins'))
  q('[data-act=themes]').addEventListener('click', () => api.openThemesFolder())
  q('[data-act=file]').addEventListener('click', () => api.openSettingsFile())
  q('[data-act=bug]').addEventListener('click', () => api.report?.('bug'))
  q('[data-act=idea]').addEventListener('click', () => api.report?.('idea'))
  q('[data-close]').addEventListener('click', () => d.close())
  setupAiReviewers(d, api)

  // ---- Open at the asked section; a field to focus brings its own section with it.
  const field = open.focus ? d.querySelector<HTMLElement>(`[name="${CSS.escape(open.focus)}"]`) : null
  const section = (field?.closest<HTMLElement>('[role=tabpanel]')?.id.replace('set-panel-', '') as SettingsSection | undefined) ?? open.section ?? 'appearance'
  show(SECTIONS.some((x) => x.id === section) ? section : 'appearance')
  if (!d.open) d.showModal()
  if (field && !field.hidden) {
    field.focus()
    field.scrollIntoView({ block: 'nearest' })
  } else tabs.find((t) => t.tabIndex === 0)?.focus()
}

/** Settings → AI reviewers: the setup commands (from the main process) with Copy buttons, and the notes for reviewers. */
function setupAiReviewers(d: HTMLDialogElement, api: Api): void {
  const field = <T extends HTMLElement = HTMLInputElement>(k: string): T => d.querySelector<T>(`[data-mcp=${k}]`)!
  const values: Record<string, string> = {}
  const missing = (): void => {
    field('claude').value = 'Not available in this copy of OpenTex.'
    field('desktop').value = ''
  }
  if (api.changes) {
    api
      .changes('mcpInfo')
      .then((info: McpInfo) => {
        values.claude = info.claudeCode
        values.desktop = info.desktopJson
        field('claude').value = info.claudeCode
        field<HTMLTextAreaElement>('desktop').value = info.desktopJson
        field<HTMLTextAreaElement>('desktop').rows = Math.min(12, Math.max(3, info.desktopJson.split('\n').length))
        d.querySelectorAll<HTMLButtonElement>('[data-copy]').forEach((b) => (b.disabled = !values[b.dataset.copy!]))
        if (info.note) {
          field<HTMLElement>('note').textContent = info.note
          field<HTMLElement>('note').hidden = false
        }
      })
      .catch(missing)
  } else missing()
  d.querySelectorAll<HTMLButtonElement>('[data-copy]').forEach((b) => {
    const label = b.getAttribute('aria-label')!
    b.addEventListener('click', async () => {
      const v = values[b.dataset.copy!]
      if (!v) return
      await navigator.clipboard.writeText(v).catch(() => {})
      b.textContent = 'Copied'
      b.setAttribute('aria-label', 'Copied')
      setTimeout(() => {
        b.textContent = 'Copy'
        b.setAttribute('aria-label', label)
      }, 1500)
    })
  })
  const guide = d.querySelector<HTMLButtonElement>('[data-act=guide]')!
  guide.addEventListener('click', async () => {
    const note = d.querySelector<HTMLElement>('[data-guide]')!
    let r: { path: string; created: boolean }
    try {
      r = await api.changes!('guide')
    } catch {
      note.textContent = 'Open your paper’s folder first (Home → Open → Open Folder…); the notes are kept with the paper.'
      return
    }
    if (api.openFile) {
      d.close()
      api.openFile(r.path)
    } else {
      await api.reveal?.(r.path)
      note.textContent = `${r.created ? 'Created' : 'Shown'} ${r.path} in your paper’s folder. Open it in any text editor.`
    }
  })
}
