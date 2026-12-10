// The Home tab's formatting tools, like Word's: Font (font, size, bold, italic, superscript,
// subscript, color), Paragraph (lists and alignment) and Styles (headings). The File group at the
// start of the tab is built in ribbon.ts. The text side (what a tool writes, and what applies at
// the cursor) is in format.ts; this file draws the tools, opens their drop-downs and keeps them
// in step with the cursor.

import type { EditorView } from '@codemirror/view'
import { ICONS, WRAPS, editMainFile, inMath, insertList } from './insert'
import {
  COLORS, FONTS, SIZES, baseSize, cssColor, formatAt, hasChapters, lineTitle, pointsOf, setAlign, setInline, setStyle, titleChanges
} from './format'
import type { Align, Edit, FormatState, Kind, Size, Style } from './format'

export interface HomeHost {
  view: () => EditorView | null // null when no .tex file is open
  mainText: () => string
  ensurePackage: (pkg: string) => Promise<boolean>
  notice: (msg: string) => void
  /** Which of these font files TeX can't find. */
  filesMissing: (files: string[]) => Promise<string[]>
  /** Download fonts' packages; resolves with the files still missing (null: the user installs them by hand). */
  installFonts: (pkgs: string[], files: string[], names: string) => Promise<string[] | null>
}

export interface Home {
  /** Show what applies at the cursor (called as the selection moves). */
  refresh: () => void
}

const esc = (s: string): string => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!)
const svg = (d: string): string => `<svg viewBox="0 0 20 20">${d}</svg>`
const CARET = '<i class="rb-caret" aria-hidden="true"><svg viewBox="0 0 8 8"><path d="M1.75 3l2.25 2.25L6.25 3"/></svg></i>'
const A = (size: number, y: number, x = 8): string =>
  `<text x="${x}" y="${y}" text-anchor="middle" font-size="${size}" font-family="system-ui, sans-serif" font-weight="600" fill="currentColor" stroke="none">A</text>`
const LINES = (xs: [number, number][]): string => `<path d="${xs.map(([a, b], i) => `M${a} ${4.5 + i * 3.7}h${b - a}`).join('')}"/>`
const HOME_ICONS: Record<string, string> = {
  grow: A(14, 15.5, 8) + '<path d="M14.5 9V3.5M12.3 5.7l2.2-2.2 2.2 2.2"/>',
  shrink: A(11, 15.5, 8) + '<path d="M14.5 3.5V9M12.3 6.8l2.2 2.2 2.2-2.2"/>',
  color: `<text x="10" y="13" text-anchor="middle" font-size="13" font-family="system-ui, sans-serif" font-weight="600" fill="currentColor" stroke="none">A</text>`,
  left: LINES([[3, 17], [3, 12], [3, 17], [3, 10], [3, 15]]),
  center: LINES([[3, 17], [5.5, 14.5], [3, 17], [6.5, 13.5], [4, 16]]),
  right: LINES([[3, 17], [8, 17], [3, 17], [10, 17], [5, 17]]),
  justify: LINES([[3, 17], [3, 17], [3, 17], [3, 17], [3, 12]]),
  download: '<path d="M10 3.5v9M6.5 9l3.5 3.5L13.5 9M4.5 16h11"/>'
}
const ICON = (id: string): string => svg(HOME_ICONS[id] ?? ICONS[id])

/** A small square tool, named by its tooltip. `toggle`: it shows whether it applies at the cursor. */
const mini = (attrs: string, icon: string, label: string, title: string, toggle = true): string =>
  `<button class="rb-tile rb-btn rb-mini" ${attrs} title="${esc(`${label}: ${title}`)}" aria-label="${esc(label)}"${toggle ? ' aria-pressed="false"' : ''}>${icon}</button>`

const STYLES: { id: Style; name: string; title: string }[] = [
  { id: 'normal', name: 'Normal', title: 'Plain text: takes the heading off this line' },
  { id: 'title', name: 'Title', title: 'Makes this line the paper’s title (\\title{…}, printed by \\maketitle)' },
  { id: 'chapter', name: 'Chapter', title: '\\chapter{…}: theses and books' },
  { id: 'section', name: 'Section', title: '\\section{…}: Heading 1' },
  { id: 'subsection', name: 'Subsection', title: '\\subsection{…}: Heading 2' },
  { id: 'subsubsection', name: 'Subsubsection', title: '\\subsubsection{…}: Heading 3' },
  { id: 'paragraph', name: 'Paragraph', title: '\\paragraph{…}: a bold run-in heading at the start of a paragraph' }
]
const ALIGNS: { id: Align; name: string; title: string }[] = [
  { id: 'left', name: 'Align Left', title: 'Ragged right edge (\\begin{flushleft}, or \\raggedright in a figure or table)' },
  { id: 'center', name: 'Center', title: '\\begin{center}, or \\centering in a figure or table' },
  { id: 'right', name: 'Align Right', title: '\\begin{flushright}, or \\raggedleft in a figure or table' },
  { id: 'justify', name: 'Justify', title: 'Straight edges on both sides: LaTeX’s normal setting (takes the alignment off)' }
]

export function buildHome(pane: HTMLElement, host: HomeHost): Home {
  const tools = document.createElement('div')
  tools.className = 'hm-tools'
  tools.innerHTML = `
    <div class="rb-sep"></div>
    <div class="rb-group hm-font" role="group" aria-label="Font">
      <div class="hm-rows">
        <div class="hm-row">
          <button class="rb-tile hm-box hm-fontbox" data-pick="font" aria-haspopup="dialog" aria-expanded="false" title="Font of the selected text (the whole paper’s font is on the Design tab)"><span data-font-name>Default</span>${CARET}</button>
          <button class="rb-tile hm-box hm-sizebox" data-pick="size" aria-haspopup="dialog" aria-expanded="false" title="Text size of the selection, in points"><span data-size-name>10</span>${CARET}</button>
          ${mini('data-do="grow"', ICON('grow'), 'Grow Font', 'Make the selected text one size bigger', false)}
          ${mini('data-do="shrink"', ICON('shrink'), 'Shrink Font', 'Make the selected text one size smaller', false)}
        </div>
        <div class="hm-row">
          ${mini('data-do="bold"', ICON('bold'), 'Bold', '\\textbf{…} in text, \\mathbf{…} in math (Ctrl/Cmd+B). Click again to take it off.')}
          ${mini('data-do="italic"', ICON('italic'), 'Italic', '\\emph{…} in text, \\mathit{…} in math (Ctrl/Cmd+I). Click again to take it off.')}
          ${mini('data-do="superscript"', ICON('superscript'), 'Superscript', '\\textsuperscript{…} in text, ^{…} in math')}
          ${mini('data-do="subscript"', ICON('subscript'), 'Subscript', '\\textsubscript{…} in text, _{…} in math')}
          <div class="hm-split">
            <button class="rb-tile rb-btn rb-mini hm-color" data-do="color" title="Font Color: color the selected text (\\textcolor, from the xcolor package)" aria-label="Font Color">${ICON('color')}<i class="hm-bar" data-color-bar></i></button>
            <button class="rb-tile hm-split-caret" data-pick="color" aria-haspopup="dialog" aria-expanded="false" title="Choose a font color" aria-label="Choose a font color">${CARET}</button>
          </div>
        </div>
      </div>
    </div>
    <div class="rb-sep"></div>
    <div class="rb-group hm-para" role="group" aria-label="Paragraph">
      <div class="hm-rows">
        <div class="hm-row">
          ${mini('data-do="bullets"', ICON('bullets'), 'Bullets', '\\begin{itemize} \\item …. Selected lines become the items.', false)}
          ${mini('data-do="numbers"', ICON('numbers'), 'Numbering', '\\begin{enumerate} \\item …. Selected lines become the items.', false)}
        </div>
        <div class="hm-row">${ALIGNS.map((a) => mini(`data-align="${a.id}"`, ICON(a.id), a.name, a.title)).join('')}</div>
      </div>
    </div>
    <div class="rb-sep"></div>
    <div class="rb-group hm-styles" role="group" aria-label="Styles"></div>`
  pane.appendChild(tools)

  const pop = document.createElement('div')
  pop.className = 'ins-pop hm-pop hidden'
  pop.setAttribute('role', 'dialog')
  document.body.appendChild(pop)
  const colorInput = document.createElement('input')
  colorInput.type = 'color'
  colorInput.className = 'hm-color-input'
  colorInput.tabIndex = -1
  document.body.appendChild(colorInput)

  let state: FormatState | null = null
  let lastColor = 'red'
  let missing: Set<string> | null = null // font ids whose files aren't installed (null: not checked yet)

  // ----- Applying edits -----
  const need = (): EditorView | null => {
    const v = host.view()
    if (!v) host.notice('Open a .tex file and select the text to format.')
    return v
  }
  const apply = (v: EditorView, e: Edit | null): void => {
    if (!e) return host.notice('Select whole words, without cutting a command such as \\textbf{…} in half.')
    const changes = [...e.changes].sort((a, b) => a.from - b.from)
    v.dispatch({
      changes,
      selection: e.anchor !== undefined ? { anchor: e.anchor, head: e.head ?? e.anchor } : undefined,
      scrollIntoView: true,
      userEvent: 'input'
    })
    v.focus()
  }
  const inline = (kind: Kind, value: string | null, opener?: string): void => {
    const v = need()
    if (!v) return
    const { from, to } = v.state.selection.main
    const math = inMath(v.state, from)
    if (kind === 'size' && math) return host.notice('Text sizes don’t work inside math. Select the whole equation’s surrounding text instead.')
    apply(v, setInline(v.state.doc.toString(), from, to, kind, value, math, opener))
  }
  const toggle = (id: 'bold' | 'italic' | 'superscript' | 'subscript'): void => {
    const v = need()
    if (!v) return
    const kind: Kind = id === 'superscript' ? 'sup' : id === 'subscript' ? 'sub' : id
    const { from, to } = v.state.selection.main
    const math = inMath(v.state, from)
    const on = formatAt(v.state.doc.toString(), from, to)[kind as 'bold']
    apply(v, setInline(v.state.doc.toString(), from, to, kind, on ? null : id, math, WRAPS[id][math ? 0 : 1]))
  }
  const setColor = async (c: string | null): Promise<void> => {
    if (c !== null) {
      if (!host.view()) return void need()
      if (!(await host.ensurePackage('xcolor'))) return
      lastColor = c
      paintColorBar()
    }
    inline('color', c)
  }
  const setSize = (s: Size | null): void => inline('size', s === 'normalsize' ? null : s)
  const step = (by: 1 | -1): void => {
    const cur = SIZES.indexOf(state?.size ?? 'normalsize')
    const next = SIZES[Math.max(0, Math.min(SIZES.length - 1, cur + by))]
    setSize(next)
  }
  const align = (a: Align): void => {
    const v = need()
    if (!v) return
    const { from, to } = v.state.selection.main
    if (inMath(v.state, from)) return host.notice('Put the cursor in ordinary text to align it.')
    apply(v, setAlign(v.state.doc.toString(), from, to, a))
  }
  const style = async (s: Style): Promise<void> => {
    const v = need()
    if (!v) return
    const pos = v.state.selection.main.head
    const text = v.state.doc.toString()
    if (s !== 'title') return apply(v, setStyle(text, pos, s))
    const line = lineTitle(text, pos)
    if (!line.title) return host.notice('Type the title on this line first, then click Title.')
    if (/^\\title\b/.test(text.slice(line.from, line.to).trim())) return
    // The line leaves the text and becomes \title{…} in the main file (which \maketitle prints).
    let to = text[line.to] === '\n' ? line.to + 1 : line.to
    // A paragraph of its own: take one of the blank lines around it too.
    if (text.slice(line.from - 2, line.from) === '\n\n' && text[to] === '\n') to++
    v.dispatch({ changes: { from: line.from, to, insert: '' }, userEvent: 'delete' })
    const done = await editMainFile((main) => {
      const c = titleChanges(main, line.title)
      return c.length ? c : null
    })
    host.notice(done ? `“${line.title}” is now the paper’s title.` : 'Couldn’t find \\begin{document} in the main file to put the title before.')
  }

  // ----- Drop-downs -----
  let openPick: string | null = null
  let opener: HTMLElement | null = null
  const closePop = (refocus = false): void => {
    pop.classList.add('hidden')
    opener?.setAttribute('aria-expanded', 'false')
    if (refocus) opener?.focus()
    openPick = null
    opener = null
  }
  const showPop = (id: string, btn: HTMLElement, html: string, width: number): void => {
    if (openPick === id) return closePop()
    closePop()
    openPick = id
    opener = btn
    btn.setAttribute('aria-expanded', 'true')
    pop.dataset.pick = id
    pop.innerHTML = html
    pop.style.width = `${width}px`
    pop.classList.remove('hidden')
    const r = btn.getBoundingClientRect()
    pop.style.left = `${Math.max(8, Math.min(r.left, window.innerWidth - width - 8))}px`
    pop.style.top = `${r.bottom + 4}px`
    pop.style.maxHeight = `${window.innerHeight - r.bottom - 24}px`
    if (btn.matches(':focus-visible')) pop.querySelector<HTMLElement>('button')?.focus()
  }
  pop.addEventListener('mousedown', (e) => {
    if ((e.target as HTMLElement).closest('button')) e.preventDefault() // keep the editor's selection
  })
  document.addEventListener('mousedown', (e) => {
    if (openPick && !pop.contains(e.target as Node) && !tools.contains(e.target as Node)) closePop()
  })
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && openPick) closePop(true)
  })

  const fontRow = (f: (typeof FONTS)[number] | null): string => {
    const id = f?.id ?? ''
    const on = (state?.font ?? '') === id
    const name = f ? f.name : 'Default'
    const like = f?.like ? `<small>${esc(f.like)}</small>` : !f ? '<small>the paper’s font</small>' : ''
    const off = f && missing?.has(f.id)
    return `<div class="hm-font-item${off ? ' missing' : ''}">
      <button class="hm-choice${on ? ' on' : ''}" data-font="${id}" style="font-family:${esc(f?.css ?? 'inherit')}" title="${off ? `${esc(name)} isn’t installed yet: download it first` : esc(f?.cmd ? `\\${f.cmd}{…}` : f ? `{\\fontfamily{${f.family}}\\selectfont …}` : 'Takes the font off the selection')}">${esc(name)}${like}</button>
      ${off ? `<button class="hm-dl" data-dl="${f!.id}" title="Download ${esc(name)} (TeX Live package ${esc(f!.pkg!)})" aria-label="Download ${esc(name)}">${ICON('download')}</button>` : ''}
    </div>`
  }
  const fontMenu = (btn: HTMLElement): void => {
    const draw = (): string =>
      `<div class="hm-hint">For the selected text. The whole paper’s font is on the Design tab.</div>${fontRow(null)}${FONTS.map(fontRow).join('')}`
    showPop('font', btn, draw(), 250)
    const wire = (): void => {
      pop.querySelectorAll<HTMLButtonElement>('[data-font]').forEach((b) => {
        b.onclick = async () => {
          const id = b.dataset.font!
          if (id && missing?.has(id) && !(await download(id))) return
          closePop()
          inline('font', id || null)
        }
      })
      pop.querySelectorAll<HTMLButtonElement>('[data-dl]').forEach((b) => (b.onclick = () => void download(b.dataset.dl!)))
    }
    wire()
    // Which fonts are installed: checked once (and again after a download).
    if (!missing) {
      const files = FONTS.filter((f) => f.file)
      void host.filesMissing(files.map((f) => f.file!)).then((gone) => {
        missing = new Set(files.filter((f) => gone.includes(f.file!)).map((f) => f.id))
        if (openPick === 'font') {
          pop.innerHTML = draw()
          wire()
        }
      })
    }
    const download = async (id: string): Promise<boolean> => {
      const f = FONTS.find((x) => x.id === id)!
      closePop()
      const left = await host.installFonts([f.pkg!], [f.file!], f.name)
      if (left === null) return false
      missing = null
      if (left.length) {
        host.notice(`${f.name} couldn’t be installed. See the log for why.`)
        return false
      }
      host.notice(`${f.name} is installed.`)
      return true
    }
  }
  const sizeMenu = (btn: HTMLElement): void => {
    const base = baseSize(host.mainText())
    const cur = state?.size ?? 'normalsize'
    const rows = SIZES.map(
      (s) =>
        `<button class="hm-choice hm-size${s === cur ? ' on' : ''}" data-size="${s}" title="\\${s}${s === 'normalsize' ? ': the paper’s normal size (takes the size off)' : ''}"><b>${pointsOf(s, base)}</b><small>${s === 'normalsize' ? 'Normal' : `\\${s}`}</small></button>`
    ).join('')
    showPop('size', btn, `<div class="hm-hint">Points, for this ${base}pt paper.</div>${rows}`, 150)
    pop.querySelectorAll<HTMLButtonElement>('[data-size]').forEach((b) => {
      b.onclick = () => {
        closePop()
        setSize(b.dataset.size as Size)
      }
    })
  }
  const colorMenu = (btn: HTMLElement): void => {
    const sw = COLORS.map((c) => `<button class="hm-swatch${state?.color === c.id ? ' on' : ''}" data-color="${c.id}" style="--sw:${c.hex}" title="${esc(c.name)} (${c.id})" aria-label="${esc(c.name)}"></button>`).join('')
    showPop(
      'color',
      btn,
      `<button class="hm-choice hm-auto" data-color="" title="Takes the color off the selection"><i class="hm-swatch-auto"></i>Automatic</button>
       <div class="hm-swatches">${sw}</div>
       <button class="hm-choice" data-more title="Any color, written as \\textcolor[HTML]{RRGGBB}{…}">More Colors…</button>`,
      198
    )
    pop.querySelectorAll<HTMLButtonElement>('[data-color]').forEach((b) => {
      b.onclick = () => {
        closePop()
        void setColor(b.dataset.color || null)
      }
    })
    pop.querySelector<HTMLButtonElement>('[data-more]')!.onclick = () => {
      closePop()
      colorInput.value = cssColor(lastColor).startsWith('#') ? cssColor(lastColor) : '#1f6fd0'
      colorInput.onchange = () => void setColor(colorInput.value.slice(1).toUpperCase())
      colorInput.click()
    }
  }

  // ----- Wiring -----
  tools.addEventListener('mousedown', (e) => e.preventDefault()) // keep the editor's cursor and selection
  tools.querySelectorAll<HTMLButtonElement>('[data-do]').forEach((b) => {
    b.onclick = () => {
      closePop()
      const id = b.dataset.do!
      if (id === 'bold' || id === 'italic' || id === 'superscript' || id === 'subscript') return toggle(id)
      if (id === 'grow' || id === 'shrink') return step(id === 'grow' ? 1 : -1)
      if (id === 'color') return void setColor(lastColor)
      const v = need()
      if (!v) return
      if (inMath(v.state, v.state.selection.main.from)) return host.notice('A list can’t go inside math. Put the cursor in ordinary text.')
      insertList(v, id === 'bullets' ? 'itemize' : 'enumerate')
    }
  })
  tools.querySelectorAll<HTMLButtonElement>('[data-pick]').forEach((b) => {
    b.onclick = () => {
      if (!host.view() && openPick !== b.dataset.pick) return void need()
      const id = b.dataset.pick!
      if (id === 'font') fontMenu(b)
      else if (id === 'size') sizeMenu(b)
      else colorMenu(b)
    }
  })
  tools.querySelectorAll<HTMLButtonElement>('[data-align]').forEach((b) => (b.onclick = () => align(b.dataset.align as Align)))

  const stylesEl = tools.querySelector<HTMLElement>('.hm-styles')!
  let chapters: boolean | null = null
  const drawStyles = (): void => {
    const ch = hasChapters(host.mainText())
    if (ch === chapters) return
    chapters = ch
    const list = STYLES.filter((s) => s.id !== 'chapter' || ch)
    const card = (s: (typeof STYLES)[number]): string =>
      `<button class="rb-tile rb-btn rb-row hm-style hm-style-${s.id}" data-style="${s.id}" title="${esc(`${s.name}: ${s.title}`)}" aria-pressed="false"><span>${esc(s.name)}</span></button>`
    const cols: string[] = []
    for (let i = 0; i < list.length; i += 2) cols.push(`<div class="rb-stack">${list.slice(i, i + 2).map(card).join('')}</div>`)
    stylesEl.innerHTML = cols.join('')
    stylesEl.querySelectorAll<HTMLButtonElement>('[data-style]').forEach((b) => (b.onclick = () => void style(b.dataset.style as Style)))
  }
  const paintColorBar = (): void => {
    tools.querySelector<HTMLElement>('[data-color-bar]')!.style.background = cssColor(lastColor)
  }

  let frame = 0
  const refresh = (): void => {
    if (frame) return
    frame = requestAnimationFrame(() => {
      frame = 0
      drawStyles()
      const v = host.view()
      tools.classList.toggle('hm-off', !v)
      if (!v) {
        state = null
        tools.querySelectorAll<HTMLElement>('[aria-pressed]').forEach((b) => b.setAttribute('aria-pressed', 'false'))
        tools.querySelector('[data-font-name]')!.textContent = 'Default'
        tools.querySelector('[data-size-name]')!.textContent = pointsOf('normalsize', baseSize(host.mainText()))
        return
      }
      const { from, to } = v.state.selection.main
      const text = v.state.doc.toString()
      state = formatAt(text, from, to)
      const press = (sel: string, on: boolean): void => tools.querySelector(sel)?.setAttribute('aria-pressed', String(on))
      press('[data-do=bold]', state.bold)
      press('[data-do=italic]', state.italic)
      press('[data-do=superscript]', state.sup)
      press('[data-do=subscript]', state.sub)
      for (const a of ALIGNS) press(`[data-align=${a.id}]`, state.align === a.id)
      for (const s of STYLES) press(`[data-style=${s.id}]`, state.style === s.id)
      const f = FONTS.find((x) => x.id === state!.font)
      tools.querySelector('[data-font-name]')!.textContent = f ? f.name : state.font ? state.font : 'Default'
      tools.querySelector('[data-size-name]')!.textContent = pointsOf(state.size ?? 'normalsize', baseSize(host.mainText()))
    })
  }
  paintColorBar()
  refresh()
  return { refresh }
}
