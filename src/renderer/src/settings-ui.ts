import type { PluginInfo, Settings, TexInfo, Theme } from '../../shared/types'
import { themePreview } from './themes'
import './ai-reviewers.css'

type Api = {
  openThemesFolder: () => void
  openSettingsFile: () => void
  openPluginsFolder: () => void
  detectTex: () => Promise<TexInfo>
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

/** Settings dialog. Every change is applied live through `onChange`. */
export function openSettings(s: Settings, themes: Theme[], tex: TexInfo, api: Api, onChange: (patch: Partial<Settings>) => Promise<void>, plugins: PluginInfo[] = []): void {
  const d = document.getElementById('settings-dialog') as HTMLDialogElement
  const opt = (v: string, label: string, cur: string): string => `<option value="${v}" ${v === cur ? 'selected' : ''}>${label}</option>`
  d.innerHTML = `
    <div class="pane-head"><span>Settings</span><span class="spacer"></span><button class="link" data-close>Done</button></div>
    <div class="settings">
      <h3>Appearance</h3>
      <div class="theme-grid">${themes
        .map((t) => `<button class="theme-card${t.name === s.theme ? ' on' : ''}" data-theme="${t.name.replace(/"/g, '&quot;')}">${themePreview(t)}<span></span></button>`)
        .join('')}</div>
      <span></span><span class="note">Add your own: drop a theme .json into the themes folder. <button class="link" data-act="themes">Open themes folder</button></span>
      <label>Editor font</label><input type="text" name="fontFamily" />
      <label>Font size</label><input type="number" name="fontSize" min="8" max="40" />
      <label>Line height</label><input type="number" name="lineHeight" min="1" max="3" step="0.1" />
      <label>Check spelling</label><input type="checkbox" name="spellcheck" />
      <h3>Focus mode</h3>
      <label>Text width (characters)</label><input type="number" name="focusWidth" min="40" max="200" />
      <label>Dim other paragraphs</label><input type="checkbox" name="focusDim" />
      <label>Go full screen</label><input type="checkbox" name="focusFullscreen" />
      <h3>Saving</h3>
      <label>Save automatically</label><input type="checkbox" name="autoSave" />
      <span></span><span class="note">Saves your changes 2 seconds after you stop typing. Automatic saves don’t compile; press Ctrl/Cmd+S or Compile for that. OpenTex also keeps earlier versions of each file (File → History…).</span>
      <h3>Compiling</h3>
      <label>Default engine</label><select name="engine">${opt('pdflatex', 'pdfLaTeX', s.engine)}${opt('xelatex', 'XeLaTeX', s.engine)}${opt('lualatex', 'LuaLaTeX', s.engine)}</select>
      <label>Compile on save</label><input type="checkbox" name="compileOnSave" />
      <label>Live preview</label><input type="checkbox" name="livePreview" />
      <span></span><span class="note">The PDF updates by itself about a second after you pause typing, without saving your files. If something has a mistake, the PDF waits and shows where. Compile still makes the final PDF in your folder.</span>
      <label>Use latexmk</label><input type="checkbox" name="useLatexmk" />
      <label>TeX folder</label><input type="text" name="texPath" placeholder="Auto-detect" />
      <span></span><span class="note" data-tex>${tex.found ? `Found: ${tex.binDir}` : 'No TeX installation found. Use Build → Install TinyTeX… to get one.'}</span>
      <h3>Comments</h3>
      <label>Your name</label><input type="text" name="authorName" placeholder="Shown on comments you add" />
      <h3>AI reviewers</h3>
      <span></span><span class="note ai-lead">An AI app can review your paper the way a coworker would: its suggested edits and comments appear in the Changes panel, and you accept or reject each one. Your files don’t change until you do.</span>
      <label>Claude Code</label><span class="ai-code"><code data-mcp="claude">…</code><button class="link" data-copy="claude">Copy</button></span>
      <span></span><span class="note">Run this once in a terminal. Then start <code>claude</code> in your paper’s folder and type <code>/mcp__opentex__copy_edit</code>, or one of ${REVIEW_PROMPTS.filter((p) => p !== 'copy_edit')
        .map((p) => `<code>${p}</code>`)
        .join(', ')}.</span>
      <label>Claude Desktop</label><span class="ai-code"><pre data-mcp="desktop">…</pre><button class="link" data-copy="desktop">Copy</button></span>
      <span></span><span class="note">In Claude Desktop, open Settings → Developer → Edit Config, add this to the file, and replace the last path with your paper’s folder.</span>
      <span></span><span class="note" data-mcp="note" hidden></span>
      <label>Notes for reviewers</label><span><button class="link" data-act="guide">Write notes for reviewers…</button></span>
      <span></span><span class="note" data-guide>Standing instructions every AI reviewer reads first: the journal, your style, what not to change. They’re kept with the paper, in <code>.opentex/review-guide.md</code>.</span>
      <span></span><span class="note ai-privacy">OpenTex itself sends nothing anywhere. Your AI app sends what it reads of your paper to its provider, under that app’s terms.</span>
      <h3>Plugins</h3>
      ${plugins.map((p) => `<label class="plugin-name"></label><span class="plugin-row"><input type="checkbox" data-plugin="${p.id}" ${s.disabledPlugins.includes(p.id) ? '' : 'checked'} /><span class="note-inline"></span></span>`).join('')}
      <span></span><span class="note">Plugins add panels on the right. Put your own in the plugins folder. <button class="link" data-act="plugins">Open plugins folder</button> · <button class="link" data-act="plugin-help">How to make a plugin</button></span>
      <h3>Help and feedback</h3>
      <span></span><span class="note">Something not working, or missing? Tell us on GitHub. OpenTex fills in your version and system for you. <button class="link" data-act="bug">Report a bug</button> · <button class="link" data-act="idea">Suggest a feature</button></span>
      <h3>Advanced</h3>
      <label>Check for updates</label><input type="checkbox" name="checkForUpdates" />
      <span></span><span class="note">Once a day, OpenTex asks GitHub whether a newer version exists and lets you know. Nothing is downloaded or installed by itself.</span>
      <span></span><span><button class="link" data-act="file">Open settings.json</button></span>
    </div>`
  d.querySelectorAll<HTMLInputElement | HTMLSelectElement>('[name]').forEach((el) => {
    const key = el.name as keyof Settings
    if (el instanceof HTMLInputElement && el.type === 'checkbox') el.checked = Boolean(s[key])
    else el.value = String(s[key])
    el.addEventListener('change', async () => {
      let v: string | number | boolean = el.value
      if (el instanceof HTMLInputElement && el.type === 'checkbox') v = el.checked
      else if (el instanceof HTMLInputElement && el.type === 'number') v = Number(el.value)
      await onChange({ [key]: v } as Partial<Settings>)
      if (key === 'texPath') {
        const t = await api.detectTex()
        d.querySelector('[data-tex]')!.textContent = t.found ? `Found: ${t.binDir}` : 'No TeX found in that folder.'
      }
    })
  })
  d.querySelectorAll<HTMLButtonElement>('.theme-card').forEach((b) => {
    b.querySelector('span')!.textContent = b.dataset.theme!
    b.onclick = async () => {
      d.querySelectorAll('.theme-card').forEach((x) => x.classList.toggle('on', x === b))
      await onChange({ theme: b.dataset.theme! })
    }
  })
  const names = d.querySelectorAll('.plugin-name')
  const notes = d.querySelectorAll('.plugin-row .note-inline')
  plugins.forEach((p, i) => {
    names[i].textContent = `${p.icon ? p.icon + ' ' : ''}${p.name}`
    notes[i].textContent = p.description
  })
  d.querySelectorAll<HTMLInputElement>('[data-plugin]').forEach((cb) => {
    cb.onchange = () => {
      const off = new Set(s.disabledPlugins)
      cb.checked ? off.delete(cb.dataset.plugin!) : off.add(cb.dataset.plugin!)
      s = { ...s, disabledPlugins: [...off] }
      onChange({ disabledPlugins: [...off] })
    }
  })
  d.querySelector('[data-act=plugins]')!.addEventListener('click', () => api.openPluginsFolder())
  d.querySelector('[data-act=plugin-help]')!.addEventListener('click', () => window.open('https://github.com/AustinHouston/OpenTex#plugins'))
  d.querySelector('[data-act=themes]')!.addEventListener('click', () => api.openThemesFolder())
  d.querySelector('[data-act=file]')!.addEventListener('click', () => api.openSettingsFile())
  d.querySelector('[data-act=bug]')!.addEventListener('click', () => api.report?.('bug'))
  d.querySelector('[data-act=idea]')!.addEventListener('click', () => api.report?.('idea'))
  d.querySelector('[data-close]')!.addEventListener('click', () => d.close())
  setupAiReviewers(d, api)
  d.showModal()
}

/** Settings → AI reviewers: the setup commands (from the main process) with Copy buttons, and the notes for reviewers. */
function setupAiReviewers(d: HTMLDialogElement, api: Api): void {
  const field = (k: string): HTMLElement => d.querySelector<HTMLElement>(`[data-mcp=${k}]`)!
  const values: Record<string, string> = {}
  if (api.changes) {
    api
      .changes('mcpInfo')
      .then((info: McpInfo) => {
        values.claude = info.claudeCode
        values.desktop = info.desktopJson
        field('claude').textContent = info.claudeCode
        field('desktop').textContent = info.desktopJson
        if (info.note) {
          field('note').textContent = info.note
          field('note').hidden = false
        }
      })
      .catch(() => {
        field('claude').textContent = 'Not available in this copy of OpenTex.'
        field('desktop').textContent = ''
      })
  }
  d.querySelectorAll<HTMLButtonElement>('[data-copy]').forEach((b) => {
    b.addEventListener('click', async () => {
      const v = values[b.dataset.copy!]
      if (!v) return
      await navigator.clipboard.writeText(v).catch(() => {})
      b.textContent = 'Copied'
      setTimeout(() => (b.textContent = 'Copy'), 1500)
    })
  })
  const guide = d.querySelector<HTMLButtonElement>('[data-act=guide]')!
  guide.addEventListener('click', async () => {
    const note = d.querySelector<HTMLElement>('[data-guide]')!
    let r: { path: string; created: boolean }
    try {
      r = await api.changes!('guide')
    } catch {
      note.textContent = 'Open your paper’s folder first (File → Open Folder…); the notes are kept with the paper.'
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
