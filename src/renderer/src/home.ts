// The Home tab's formatting tools, like Word's: Font (font, size, bold, italic, superscript,
// subscript, color), Paragraph (lists, quote and alignment) and Styles (a style box for the line's
// heading level, with Promote and Demote). The File group at the
// start of the tab is built in ribbon.ts. The text side (what a tool writes, and what applies at
// the cursor) is in format.ts; this file draws the tools, opens their drop-downs and keeps them
// in step with the cursor.

import type { EditorView } from '@codemirror/view'
import { ICONS, WRAPS, editMainFile, inMath, insertList } from './insert'
import { shortcut } from './keys'
import {
  COLORS, FONTS, SIZES, baseSize, cssColor, formatAt, hasChapters, lineTitle, pointsOf, setAlign, setInline, setStyle, shiftHeading, titleChanges, toggleQuote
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
  /** A Format menu command: a tool's id ('bold', 'grow'…), 'style:section' or 'align:center'. */
  run: (cmd: string) => void
}

const esc = (s: string): string => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!)
const svg = (d: string): string => `<svg viewBox="0 0 20 20" aria-hidden="true">${d}</svg>`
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
  download: '<path d="M10 3.5v9M6.5 9l3.5 3.5L13.5 9M4.5 16h11"/>',
  description: '<path d="M3 5h5M3 12h5" stroke-width="2.4"/><path d="M10.5 5H17M6 8.4h11M10.5 12H17M6 15.4h11"/>',
  quote: '<text x="6.2" y="16" text-anchor="middle" font-size="17" font-family="Georgia, serif" font-weight="700" fill="currentColor" stroke="none">\u201C</text><path d="M11 6h6M11 10h6M5 14.5h12"/>',
  promote: '<path d="M3.5 4v12M16.5 10H7.5M11 6.5 7.5 10l3.5 3.5"/>',
  demote: '<path d="M16.5 4v12M3.5 10h9M9 6.5l3.5 3.5L9 13.5"/>',
  // Styles: plain text, title, chapter, and Word's Heading 1-4.
  normal: '<path d="M9 16V4.5M13 16V4.5M15.5 4.5H8.5a3.5 3.5 0 0 0 0 7H9"/>',
  title: '<path d="M4.5 4.5h11M10 4.5V16"/>',
  chapter: '<path d="M3.5 5h4.5A2 2 0 0 1 10 7v9.5a1.6 1.6 0 0 0-1.6-1.6H3.5zM16.5 5H12a2 2 0 0 0-2 2v9.5a1.6 1.6 0 0 1 1.6-1.6h4.9z"/>',
  ...Object.fromEntries(
    (['section', 'subsection', 'subsubsection', 'paragraph'] as const).map((s, i) => [
      s,
      `<path d="M2.5 5v10M9.5 5v10M2.5 10h7"/><text x="14.6" y="15.4" text-anchor="middle" font-size="9" font-family="system-ui, sans-serif" font-weight="600" fill="currentColor" stroke="none">${i + 1}</text>`
    ])
  )
}
const ICON = (id: string): string => svg(HOME_ICONS[id] ?? ICONS[id])

/** A small square tool, named by its tooltip. `toggle`: it shows whether it applies at the cursor. */
const mini = (attrs: string, icon: string, label: string, title: string, toggle = true): string =>
  `<button class="rb-tile rb-btn rb-mini" ${attrs} title="${esc(`${label}: ${title}`)}" aria-label="${esc(label)}"${toggle ? ' aria-pressed="false"' : ''}>${icon}</button>`

const STYLES: { id: Style; name: string; title: string; keys?: string }[] = [
  { id: 'normal', name: 'Normal', title: 'Plain text: takes the heading off this line', keys: 'Mod+Alt+0' },
  { id: 'title', name: 'Title', title: 'Makes this line the paper’s title (\\title{…}, printed by \\maketitle)' },
  { id: 'chapter', name: 'Chapter', title: '\\chapter{…}: theses and books' },
  { id: 'section', name: 'Section', title: '\\section{…}: Heading 1', keys: 'Mod+Alt+1' },
  { id: 'subsection', name: 'Subsection', title: '\\subsection{…}: Heading 2', keys: 'Mod+Alt+2' },
  { id: 'subsubsection', name: 'Subsubsection', title: '\\subsubsection{…}: Heading 3', keys: 'Mod+Alt+3' },
  // LaTeX calls it \\paragraph, but next to Normal that name reads as body text: it is named for what it prints.
  { id: 'paragraph', name: 'Run-in heading', title: '\\paragraph{…}: Heading 4, a bold heading that runs into the first line of its paragraph' }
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
          ${mini('data-do="grow"', ICON('grow'), 'Grow Font', `Make the selected text one size bigger (${shortcut('Mod+Shift+.')})`, false)}
          ${mini('data-do="shrink"', ICON('shrink'), 'Shrink Font', `Make the selected text one size smaller (${shortcut('Mod+Shift+,')})`, false)}
        </div>
        <div class="hm-row">
          ${mini('data-do="bold"', ICON('bold'), 'Bold', `\\textbf{…} in text, \\mathbf{…} in math (${shortcut('Mod+B')}). Click again to take it off.`)}
          ${mini('data-do="italic"', ICON('italic'), 'Italic', `\\emph{…} in text, \\mathit{…} in math (${shortcut('Mod+I')}). Click again to take it off.`)}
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
          ${mini('data-do="description"', ICON('description'), 'Description List', '\\begin{description} \\item[Term] …: a term, then what it means. Selected lines become the items.', false)}
          ${mini('data-do="quote"', ICON('quote'), 'Quote', '\\begin{quote}: sets the paragraph in from both margins, for a quotation. Click again to take it off.')}
        </div>
        <div class="hm-row">${ALIGNS.map((a) => mini(`data-align="${a.id}"`, ICON(a.id), a.name, a.title)).join('')}</div>
      </div>
    </div>
    <div class="rb-sep"></div>
    <div class="rb-group hm-styles" role="group" aria-label="Styles">
      <div class="hm-rows">
        <button class="rb-tile hm-box hm-stylebox" data-pick="style" aria-haspopup="dialog" aria-expanded="false" title="Style of the line at the cursor: plain text, the title, or a heading level"><span class="hm-style-icon" data-style-icon>${ICON('normal')}</span><span data-style-name>Normal</span>${CARET}</button>
        <div class="hm-row">
          <button class="rb-tile rb-btn rb-row" data-do="promote" title="Promote: make this heading one level bigger (a subsection becomes a section)">${ICON('promote')}<span>Promote</span></button>
          <button class="rb-tile rb-btn rb-row" data-do="demote" title="Demote: make this heading one level smaller (a section becomes a subsection)">${ICON('demote')}<span>Demote</span></button>
        </div>
      </div>
    </div>`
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
  const quote = (): void => {
    const v = need()
    if (!v) return
    const { from, to } = v.state.selection.main
    if (inMath(v.state, from)) return host.notice('Put the cursor in ordinary text to make it a quote.')
    apply(v, toggleQuote(v.state.doc.toString(), from, to))
  }
  const shift = (by: 1 | -1): void => {
    const v = need()
    if (!v) return
    const cur = formatAt(v.state.doc.toString(), v.state.selection.main.head).style
    const ch = hasChapters(host.mainText())
    const next = shiftHeading(cur, ch, by)
    if (next) return void style(next)
    if (cur === 'normal' || cur === 'title') return host.notice('Put the cursor on a heading to promote or demote it.')
    host.notice(by < 0 ? `${STYLES.find((s) => s.id === cur)?.name ?? 'This'} is already the biggest heading level.` : 'This is already the smallest heading level.')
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
      <button class="hm-choice${on ? ' on' : ''}" data-font="${id}" style="font-family:${esc(f?.css ?? 'inherit')}" title="${off ? `${esc(name)} isn’t installed yet: choosing it downloads it first` : esc(f?.cmd ? `\\${f.cmd}{…}` : f ? `{\\fontfamily{${f.family}}\\selectfont …}` : 'Takes the font off the selection')}">${esc(name)}${like}</button>
      ${off ? `<button class="hm-dl" data-dl="${f!.id}" title="Download ${esc(name)} (TeX Live package ${esc(f!.pkg!)})" aria-label="Download ${esc(name)}">${ICON('download')}</button>` : ''}
    </div>`
  }
  const fontMenu = (btn: HTMLElement): void => {
    // Fonts this TeX has, then the ones it can download (once the check is back).
    const draw = (): string => {
      const have = FONTS.filter((f) => !missing?.has(f.id))
      const get = FONTS.filter((f) => missing?.has(f.id))
      return `<div class="hm-hint">For the selected text. The whole paper’s font is on the Design tab.</div>${fontRow(null)}${have.map(fontRow).join('')}${
        get.length ? `<div class="hm-head">Not installed yet</div>${get.map(fontRow).join('')}` : ''
      }`
    }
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
    const sw = COLORS.map((c) => `<button class="hm-swatch${state?.color === c.id ? ' on' : ''}" data-color="${c.id}" style="--sw:${c.hex}" title="${esc(c.name)}: \\textcolor{${c.id}}{…}" aria-label="${esc(c.name)}"></button>`).join('')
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
      run(b.dataset.do!)
    }
  })
  tools.querySelectorAll<HTMLButtonElement>('[data-pick]').forEach((b) => {
    b.onclick = () => {
      if (!host.view() && openPick !== b.dataset.pick) return void need()
      const id = b.dataset.pick!
      if (id === 'font') fontMenu(b)
      else if (id === 'size') sizeMenu(b)
      else if (id === 'style') styleMenu(b)
      else colorMenu(b)
    }
  })
  tools.querySelectorAll<HTMLButtonElement>('[data-align]').forEach((b) => (b.onclick = () => align(b.dataset.align as Align)))

  /** Every tool by id, for the buttons and for the app's Format menu. */
  function run(cmd: string): void {
    closePop()
    if (cmd.startsWith('style:')) return void style(cmd.slice(6) as Style)
    if (cmd.startsWith('align:')) return align(cmd.slice(6) as Align)
    if (cmd === 'bold' || cmd === 'italic' || cmd === 'superscript' || cmd === 'subscript') return toggle(cmd)
    if (cmd === 'grow' || cmd === 'shrink') return step(cmd === 'grow' ? 1 : -1)
    if (cmd === 'color') return void setColor(lastColor)
    if (cmd === 'quote') return quote()
    if (cmd === 'promote' || cmd === 'demote') return shift(cmd === 'promote' ? -1 : 1)
    if (cmd !== 'bullets' && cmd !== 'numbers' && cmd !== 'description') return
    const v = need()
    if (!v) return
    if (inMath(v.state, v.state.selection.main.from)) return host.notice('A list can’t go inside math. Put the cursor in ordinary text.')
    insertList(v, cmd === 'bullets' ? 'itemize' : cmd === 'numbers' ? 'enumerate' : 'description')
  }

  const styleMenu = (btn: HTMLElement): void => {
    const ch = hasChapters(host.mainText())
    const cur = state?.style ?? 'normal'
    const rows = STYLES.filter((s) => s.id !== 'chapter' || ch)
      .map(
        (s) =>
          `<button class="hm-choice hm-style-item hm-style-${s.id}${s.id === cur ? ' on' : ''}" data-style="${s.id}" title="${esc(s.title)}">${ICON(s.id)}<span>${esc(s.name)}</span>${s.keys ? `<small>${shortcut(s.keys)}</small>` : ''}</button>`
      )
      .join('')
    showPop('style', btn, `<div class="hm-hint">For the line at the cursor.</div>${rows}`, 236)
    pop.querySelectorAll<HTMLButtonElement>('[data-style]').forEach((b) => {
      b.onclick = () => {
        closePop()
        void style(b.dataset.style as Style)
      }
    })
  }
  const paintColorBar = (): void => {
    tools.querySelector<HTMLElement>('[data-color-bar]')!.style.background = cssColor(lastColor)
  }

  let frame = 0
  const refresh = (): void => {
    if (frame) return
    frame = requestAnimationFrame(() => {
      frame = 0
      const v = host.view()
      tools.classList.toggle('hm-off', !v)
      if (!v) {
        state = null
        tools.querySelectorAll<HTMLElement>('[aria-pressed]').forEach((b) => b.setAttribute('aria-pressed', 'false'))
        tools.querySelector('[data-font-name]')!.textContent = 'Default'
        showStyle('normal')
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
      press('[data-do=quote]', state.quote)
      showStyle(state.style)
      const f = FONTS.find((x) => x.id === state!.font)
      tools.querySelector('[data-font-name]')!.textContent = f ? f.name : state.font ? state.font : 'Default'
      tools.querySelector('[data-size-name]')!.textContent = pointsOf(state.size ?? 'normalsize', baseSize(host.mainText()))
    })
  }
  let shownStyle = ''
  const showStyle = (s: Style): void => {
    if (s === shownStyle) return
    shownStyle = s
    const st = STYLES.find((x) => x.id === s) ?? STYLES[0]
    tools.querySelector('[data-style-name]')!.textContent = st.name
    tools.querySelector('[data-style-icon]')!.innerHTML = ICON(st.id)
  }

  paintColorBar()
  refresh()
  return { refresh, run }
}
