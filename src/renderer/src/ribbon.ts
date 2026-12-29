// The ribbon across the top, like Word: content tabs (Home, Insert, Design, Citations, Review)
// with buttons in each, then a Settings button styled as a tab (it opens the Settings window), and
// at the right end of the tab row a Help menu and a collapse chevron. Home's formatting tools are
// built in home.ts and the Insert tab in insert.ts; this file builds the tabs, Home's File group and
// the other panes. Citations and Review are built the first time they are shown. Plugins are turned
// on and off in Settings → Plugins (and the app's Plugins menu), not here.

import type { EditorView } from '@codemirror/view'
import { startCompletion } from '@codemirror/autocomplete'
import { designThumb, PRESETS } from './design'
import { insertAtCursor } from './insert'
import { shortcut } from './keys'
import { closeContextMenu, contextMenu } from './ui'

export interface RibbonHost {
  run: (action: string) => void
  // Menus get the tile that opened them, for aria-expanded and to hand the keyboard focus back on Escape.
  recentMenu: (x: number, y: number, opener: HTMLElement) => void // Home → Open: Open Folder…, the recent folders, Example Paper, Close Folder
  bibMenu: (x: number, y: number, opener: HTMLElement) => void // open the project's .bib file (choose one if there are several)
  reviewMenu: (kind: 'accept' | 'reject', x: number, y: number, opener: HTMLElement) => void // suggested changes: accept / reject this one or all
  view: () => EditorView | null // null when no .tex file is open
  notice: (msg: string) => void
  design: () => { current: string | null; hasCustom: boolean } // current is null when there's no main file
  applyDesign: (id: string) => void
  editPreamble: () => void
}

const I = (d: string): string => `<svg viewBox="0 0 20 20">${d}</svg>`
const ICON = {
  newProject: I('<path d="M5 2.5h6.5L15.5 6.5V17a.5.5 0 0 1-.5.5H5a.5.5 0 0 1-.5-.5V3a.5.5 0 0 1 .5-.5z"/><path d="M10 9v6M7 12h6"/>'),
  open: I('<path d="M2.5 5.5a1 1 0 0 1 1-1h4l1.5 2h7.5a1 1 0 0 1 1 1v8a1 1 0 0 1-1 1h-13a1 1 0 0 1-1-1z"/>'),
  word: I('<path d="M5 2.5h6.5L15.5 6.5V17a.5.5 0 0 1-.5.5H5a.5.5 0 0 1-.5-.5V3a.5.5 0 0 1 .5-.5z"/><path d="M7 9.5l1 4 2-3 2 3 1-4"/>'),
  wordOut: I('<path d="M11.5 2.5H5a.5.5 0 0 0-.5.5v14a.5.5 0 0 0 .5.5h10a.5.5 0 0 0 .5-.5V10"/><path d="M7 10.5l1 4 2-3 2 3 1-4M12.5 2.5h5v5M17.5 2.5l-5.5 5.5"/>'),
  review: I('<path d="M11.5 2.5H5a.5.5 0 0 0-.5.5v14a.5.5 0 0 0 .5.5h10a.5.5 0 0 0 .5-.5V6.5z"/><path d="M7 8h4M7 10.5h4M7 13h3"/><path d="M13 8.5h4.5v4h-2l-1.5 1.3v-1.3h-1z"/>'),
  refs: I('<path d="M4 3.5h9.5a1.5 1.5 0 0 1 1.5 1.5v11.5H5.5A1.5 1.5 0 0 1 4 15z"/><path d="M4 15a1.5 1.5 0 0 1 1.5-1.5H15M7.5 6.5h4.5M7.5 9h3"/>'),
  save: I('<path d="M4 3.5h10l2.5 2.5v10.5H4z"/><path d="M7 3.5v4h6v-4M7 16.5v-5h6v5"/>'),
  history: I('<path d="M3.6 11.5A6.5 6.5 0 1 0 5.4 5.4"/><path d="M5.6 2.8v2.8H2.8M10 6.5V10l2.5 1.5"/>'),
  code: I('<path d="M7 6l-4 4 4 4M13 6l4 4-4 4"/>'),
  cite: I('<path d="M3.5 15.5V11c0-3.5 1.5-5.5 4.5-6.5M3.5 11h4v4.5h-4M11 15.5V11c0-3.5 1.5-5.5 4.5-6.5M11 11h4v4.5h-4"/>'),
  // Three books lying in a stack: Stacks, the companion citation manager.
  stacks: I('<path d="M3.5 13.5h13v3h-13zM5 10.5h11v3H5zM4 7.5h10.5v3H4z"/><path d="M13.5 14.2v1.6M14 11.2v1.6M12 8.2v1.6"/>'),
  doi: I('<path d="M10 16.5H5.5A1.5 1.5 0 0 1 4 15V3.5h9.5a1.5 1.5 0 0 1 1.5 1.5v3.5M4 15a1.5 1.5 0 0 1 1.5-1.5H9.5M7.5 6.5h4.5"/><circle cx="13.5" cy="13" r="2.5"/><path d="M15.3 14.8l2 2"/>'),
  bib: I('<path d="M5 2.5h6.5L15.5 6.5V17a.5.5 0 0 1-.5.5H5a.5.5 0 0 1-.5-.5V3a.5.5 0 0 1 .5-.5z"/><path d="M8.5 9c-1 0-1 .4-1 1.5s0 1.5-1 1.5c1 0 1 .4 1 1.5s0 1.5 1 1.5M11.5 9c1 0 1 .4 1 1.5s0 1.5 1 1.5c-1 0-1 .4-1 1.5s0 1.5-1 1.5"/>'),
  comment: I('<path d="M3 4.5a1 1 0 0 1 1-1h12a1 1 0 0 1 1 1v8a1 1 0 0 1-1 1H9l-3.5 3v-3H4a1 1 0 0 1-1-1z"/><path d="M10 6v5M7.5 8.5h5"/>'),
  comments: I('<rect x="2.5" y="3.5" width="15" height="13" rx="1.5"/><path d="M11 3.5v13M13 6.5h3V9h-1.2l-.9.8V9H13zM13 11.5h3V14h-1.2l-.9.8V14H13z"/>'),
  bug: I('<path d="M7 6.5a3 3 0 0 1 6 0"/><rect x="6" y="6.5" width="8" height="10" rx="4"/><path d="M10 9.5v7M6 10H3M14 10h3M6 13.5H3.5M14 13.5h2.5M7.5 4L6 2.5M12.5 4L14 2.5"/>'),
  idea: I('<path d="M7.5 14.5v-1.6c0-1-.6-1.6-1.3-2.4a5 5 0 1 1 7.6 0c-.7.8-1.3 1.4-1.3 2.4v1.6z"/><path d="M8 17h4"/>'),
  issues: I('<circle cx="10" cy="10" r="7"/><circle cx="10" cy="10" r="1.2"/>'),
  collapse: I('<path d="M6 12.5l4-4 4 4"/>'),
  expand: I('<path d="M6 8l4 4 4-4"/>'),
  changes: I('<path d="M11.5 2.5H5a.5.5 0 0 0-.5.5v14a.5.5 0 0 0 .5.5h10a.5.5 0 0 0 .5-.5V6.5z"/><path d="M10 6.5v4M8 8.5h4M8 13.5h4"/>'),
  // Suggested changes
  send: I('<path d="M2.5 9.5l14.5-6-5 14-2.5-6z"/><path d="M9.5 11.5L17 3.5"/>'),
  // A reply arrow: back the way it came.
  reply: I('<path d="M8 5.5 3.5 10 8 14.5"/><path d="M3.5 10H12a4.5 4.5 0 0 1 4.5 4.5v1"/>'),
  returned: I('<path d="M11.5 2.5H5a.5.5 0 0 0-.5.5v14a.5.5 0 0 0 .5.5h10a.5.5 0 0 0 .5-.5V6.5z"/><path d="M12.5 13.5h-5V9M7.5 13.5l4.5-4.5"/>'),
  tracked: I('<path d="M3.5 4.5v11"/><path d="M6.5 6.5h10M6.5 10h7M6.5 13.5h9"/><path d="M8.5 10h3" stroke-width="2.4"/>'),
  accept: I('<circle cx="10" cy="10" r="7"/><path d="M6.8 10.2l2.2 2.2 4.4-4.6"/>'),
  reject: I('<circle cx="10" cy="10" r="7"/><path d="M7.5 7.5l5 5M12.5 7.5l-5 5"/>'),
  prev: I('<path d="M10 16V4M5 9l5-5 5 5"/>'),
  next: I('<path d="M10 4v12M5 11l5 5 5-5"/>')
}

const esc = (s: string): string => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!)
/** A ribbon tile: icon slot on top, a two-line label slot below; `caret` marks a tile that opens a menu. */
const btn = (attrs: string, icon: string, label: string, title: string, caret = false): string =>
  `<button class="rb-tile rb-btn" ${attrs} title="${esc(title)}"${caret ? ' aria-haspopup="menu" aria-expanded="false"' : ''}>${icon}<span>${esc(label)}</span>${caret ? '<i class="rb-caret" aria-hidden="true"><svg viewBox="0 0 8 8"><path d="M1.75 3l2.25 2.25L6.25 3"/></svg></i>' : ''}</button>`

/** A small tile: icon beside a one-line label, 21px tall. Two make a .rb-stack, one tile tall, for
 *  actions that come in pairs or matter less than their neighbours. */
const row = (attrs: string, icon: string, label: string, title: string, caret = false): string =>
  `<button class="rb-tile rb-btn rb-row" ${attrs} title="${esc(title)}"${caret ? ' aria-haspopup="menu" aria-expanded="false"' : ''}>${icon}<span>${esc(label)}</span>${caret ? '<i class="rb-caret" aria-hidden="true"><svg viewBox="0 0 8 8"><path d="M1.75 3l2.25 2.25L6.25 3"/></svg></i>' : ''}</button>`
/** A single-mark tool (an arrow): a 26×21 square named only by its tooltip, like Insert's B and I. */
const mini = (attrs: string, icon: string, label: string, title: string): string =>
  `<button class="rb-tile rb-btn rb-mini" ${attrs} title="${esc(`${label}: ${title}`)}" aria-label="${esc(label)}">${icon}</button>`
const stack = (...tiles: string[]): string => `<div class="rb-stack">${tiles.join('')}</div>`

const ISSUES_URL = 'https://github.com/AustinHouston/OpenTex/issues'
const PLUGIN_HELP_URL = 'https://github.com/AustinHouston/OpenTex#plugins'
/** Ends the name of a menu row that opens the web browser (menu rows have no icon slot for a mark). */
const BROWSER = '(opens your browser)'
/** What a pane gives up, a step at a time, when its tiles don't fit (styles.css says what each step takes away). */
const TIGHT = ['rb-tight-1', 'rb-tight-2', 'rb-tight-3']
const NO_CHANGES = 'No suggested changes in this paper'

export class Ribbon {
  private tab: string
  private reviewCount = 0

  constructor(private root: HTMLElement, private host: RibbonHost) {
    this.tab = ((): string => {
      try {
        let t = localStorage.getItem('ribbon-tab') || 'home'
        if (t === 'file') t = 'home' // File became Home
        // A remembered tab that no longer exists (the old Plugins, Settings and Report Bug tabs) falls back to Home.
        return root.querySelector(`.rb-pane[data-pane="${CSS.escape(t)}"]`) ? t : 'home'
      } catch {
        return 'home'
      }
    })()
    root.querySelectorAll<HTMLButtonElement>('.rb-tab[data-tab]').forEach((t) => {
      t.onclick = () => this.select(t.dataset.tab!, true)
      // The bold label of the open tab is reserved in CSS (.rb-tab::after), so opening a tab doesn't nudge its neighbours.
      t.dataset.label = t.textContent!.trim()
    })
    this.keyboardTabs()
    this.keyboardPanes()
    this.buildTools()
    // Ribbon buttons shouldn't take the keyboard focus away from the editor.
    root.addEventListener('mousedown', (e) => {
      if ((e.target as HTMLElement).closest('button')) e.preventDefault()
    })
    this.buildHome()
    this.renderDesign()
    this.watchReviewCount()
    this.select(this.tab, false)
    this.watchOverflow()
  }

  /** The Settings "tab" (opens the window, never selected), the Help menu and the collapse chevron. */
  private buildTools(): void {
    const help = this.root.querySelector<HTMLButtonElement>('#rb-help')!
    help.onclick = (e) => {
      e.stopPropagation()
      if (help.getAttribute('aria-expanded') === 'true') return closeContextMenu()
      const r = help.getBoundingClientRect()
      const run = (a: string) => () => this.host.run(a)
      // The menu hangs from the button's right edge, since Help sits at the window's right end (180px is .ctx-menu's min-width).
      contextMenu(Math.max(4, r.right - 180), r.bottom + 4, [
        ['Getting Started', run('getting-started'), 'How to write, compile, cite, add figures and tables, and send the paper to a coworker'],
        ['Keyboard Shortcuts', run('keyboard-shortcuts'), 'Every keyboard shortcut in OpenTex'],
        null,
        // Rows that leave the app say so in their name (BROWSER), and in their tooltip.
        [`Report a Bug… ${BROWSER}`, run('report-bug'), 'Tell us what went wrong. OpenTex shows you what it will send, then opens a GitHub issue in your browser.'],
        [`Suggest a Feature… ${BROWSER}`, run('suggest-feature'), 'Something OpenTex should do. Opens a GitHub issue in your browser for you to fill in.'],
        [`See All Issues on GitHub ${BROWSER}`, () => window.open(ISSUES_URL), 'Known bugs and ideas. Opens GitHub in your browser.'],
        null,
        [`How to Make a Plugin ${BROWSER}`, () => window.open(PLUGIN_HELP_URL), 'The plugin guide in the README. Opens GitHub in your browser.'],
        null,
        ['Open the Example Paper', run('open-example'), 'A short paper that shows what OpenTex can do'],
        ['Check for Updates…', run('check-updates')]
      ], { opener: help })
    }
    const settings = this.root.querySelector<HTMLButtonElement>('#rb-settings')!
    settings.onclick = () => this.host.run('settings')
    settings.title = `Settings (${shortcut('Mod+,')})` // the platform's way: ⌘, on a Mac, Ctrl+, elsewhere
    this.root.querySelector<HTMLButtonElement>('#rb-collapse')!.onclick = () => this.setCollapsed(!document.body.classList.contains('ribbon-collapsed'))
    this.setCollapsed(false)
  }

  /** The tablist, by keyboard: Tab enters at the open tab, Left/Right/Home/End move to and open another,
   *  and Tab from the tab goes straight into its buttons (Settings, Help and the chevron come after
   *  them). Inside a pane each group is one Tab stop, and the arrow keys move from tool to tool. */
  private keyboardTabs(): void {
    const list = this.root.querySelector<HTMLElement>('[role=tablist]')!
    list.addEventListener('keydown', (e) => {
      const tabs = [...list.querySelectorAll<HTMLButtonElement>('.rb-tab[data-tab]')]
      const i = tabs.indexOf(document.activeElement as HTMLButtonElement)
      if (i < 0) return
      if (e.key === 'Tab' && !e.shiftKey && !document.body.classList.contains('ribbon-collapsed')) {
        const first = this.tools(this.openPane())[0]
        if (first) {
          e.preventDefault()
          first.focus()
        }
        return
      }
      const to = { ArrowRight: i + 1, ArrowLeft: i - 1, Home: 0, End: tabs.length - 1 }[e.key]
      if (to === undefined) return
      e.preventDefault()
      const t = tabs[(to + tabs.length) % tabs.length]
      this.select(t.dataset.tab!, false)
      t.focus()
    })
  }

  private openPane(): HTMLElement {
    return this.root.querySelector<HTMLElement>(`.rb-pane[data-pane="${this.tab}"]`)!
  }
  /** The tools on show in a pane (or a group of it), in order. */
  private tools(el: HTMLElement): HTMLElement[] {
    return [...el.querySelectorAll<HTMLElement>('button, select, input:not([type=hidden])')].filter((b) => !(b as HTMLButtonElement).disabled && b.getClientRects().length > 0)
  }
  /** Roving focus in the panes: one Tab stop per group (the tool last used in it), arrows within. */
  private keyboardPanes(): void {
    const rove = (pane: HTMLElement, cur: HTMLElement): void => {
      for (const g of pane.querySelectorAll<HTMLElement>('.rb-group')) {
        const items = this.tools(g)
        const keep = items.includes(cur) ? cur : (items.find((b) => b.dataset.rove === 'on') ?? items[0])
        for (const b of items) {
          b.tabIndex = b === keep ? 0 : -1
          if (b === keep) b.dataset.rove = 'on'
          else delete b.dataset.rove
        }
      }
    }
    for (const pane of this.root.querySelectorAll<HTMLElement>('.rb-pane')) {
      pane.addEventListener('focusin', (e) => rove(pane, e.target as HTMLElement))
      pane.addEventListener('keydown', (e) => {
        const t = e.target as HTMLElement
        if (t.matches('select, input') || !['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(e.key)) return
        const all = this.tools(pane)
        const i = all.indexOf(t)
        if (i < 0) return
        const to = { ArrowLeft: Math.max(0, i - 1), ArrowRight: Math.min(all.length - 1, i + 1), Home: 0, End: all.length - 1 }[e.key]!
        e.preventDefault()
        all[to].focus()
        all[to].scrollIntoView({ block: 'nearest', inline: 'nearest' })
      })
    }
  }

  /** Collapse the ribbon to its tab row, or bring the buttons back. */
  private setCollapsed(on: boolean): void {
    document.body.classList.toggle('ribbon-collapsed', on)
    const b = this.root.querySelector<HTMLButtonElement>('#rb-collapse')!
    b.innerHTML = on ? ICON.expand : ICON.collapse
    const label = on ? 'Show the ribbon' : 'Collapse the ribbon to its tabs'
    b.title = label
    b.setAttribute('aria-label', label)
    b.setAttribute('aria-expanded', String(!on))
  }

  /**
   * Make the open pane fit: measured with every label showing, it gives up one step at a time
   * (TIGHT) until nothing is cut, and gets the labels back as soon as there is room. A step depends
   * on what the pane holds, never on the window's width alone, so a short tab keeps its words in a
   * narrow window. Design's note counts as cut when it would end in "…".
   */
  private fit(p: HTMLElement): void {
    if (!p.clientWidth) return // not the open tab, or the ribbon is collapsed
    const fits = (): boolean => {
      if (p.scrollWidth - p.clientWidth > 1) return false
      const note = p.querySelector<HTMLElement>('.ds-note')
      return !note || note.scrollWidth - note.clientWidth <= 1
    }
    const tight = TIGHT.some((c) => p.classList.contains(c))
    if (!tight && fits()) return
    // From the full-label width every time: the same width always gives the same step, so it can't flicker.
    p.classList.remove(...TIGHT)
    for (let n = 0; n < TIGHT.length && !fits(); n++) p.classList.add(TIGHT[n])
  }

  /** A pane still wider than the window scrolls sideways; fade the clipped edge so it doesn't end silently. */
  private watchOverflow(): void {
    const update = (p: HTMLElement): void => {
      const more = p.scrollWidth - p.clientWidth
      p.classList.toggle('clip-right', more > 1 && p.scrollLeft < more - 1)
      p.classList.toggle('clip-left', more > 1 && p.scrollLeft > 1)
    }
    const refit = (p: HTMLElement): void => {
      this.fit(p)
      update(p)
    }
    const panes = [...this.root.querySelectorAll<HTMLElement>('.rb-pane')]
    const ro = new ResizeObserver(() => panes.forEach(refit))
    panes.forEach((p) => {
      // The border box: a step that changes the pane's padding must not count as a resize.
      ro.observe(p, { box: 'border-box' })
      p.addEventListener('scroll', () => update(p), { passive: true })
      new MutationObserver((records) => {
        // Home's font, size and style boxes have fixed widths and change their text as the cursor moves: nothing to refit.
        const fixed = records.every((r) => (r.target instanceof Element ? r.target : r.target.parentElement)?.closest('.hm-box'))
        if (fixed) update(p)
        else refit(p)
      }).observe(p, { childList: true, subtree: true })
    })
  }

  /** Show a tab. Clicking the tab that's already open collapses the ribbon to just its tabs. */
  select(tab: string, fromClick: boolean): void {
    if (fromClick && tab === this.tab) return this.setCollapsed(!document.body.classList.contains('ribbon-collapsed'))
    if (document.body.classList.contains('ribbon-collapsed')) this.setCollapsed(false)
    this.tab = tab
    try {
      localStorage.setItem('ribbon-tab', tab)
    } catch {
      /* the tab just won't be remembered */
    }
    // Roving focus: only the open tab is in the Tab order.
    this.root.querySelectorAll<HTMLElement>('.rb-tab[data-tab]').forEach((t) => {
      const on = t.dataset.tab === tab
      t.classList.toggle('on', on)
      t.setAttribute('aria-selected', String(on))
      t.tabIndex = on ? 0 : -1
    })
    this.root.querySelectorAll<HTMLElement>('.rb-pane').forEach((p) => p.classList.toggle('hidden', p.dataset.pane !== tab))
    if (tab === 'design') this.renderDesign()
    if (tab === 'citations') this.buildCitations()
    if (tab === 'review') this.buildReview()
    this.fit(this.openPane())
  }

  /** Buttons with data-run run that action; data-menu buttons open a drop-down under themselves. */
  private wire(el: HTMLElement, menus: Record<string, (x: number, y: number, opener: HTMLElement) => void> = {}): void {
    // A dimmed tile (Review's, with no suggested changes) says why in the status bar and does nothing else.
    const idle = (b: HTMLElement): boolean => {
      if (b.getAttribute('aria-disabled') !== 'true') return false
      this.host.notice(`${NO_CHANGES}.`)
      return true
    }
    el.querySelectorAll<HTMLButtonElement>('[data-run]').forEach((b) => (b.onclick = () => idle(b) || this.host.run(b.dataset.run!)))
    el.querySelectorAll<HTMLButtonElement>('[data-menu]').forEach((b) => {
      b.onclick = (e) => {
        e.stopPropagation()
        if (idle(b)) return closeContextMenu()
        if (b.getAttribute('aria-expanded') === 'true') return closeContextMenu()
        const r = b.getBoundingClientRect()
        menus[b.dataset.menu!]?.(r.left, r.bottom + 4, b)
      }
    })
  }

  /** Home's File group, kept small; home.ts adds the Font, Paragraph and Styles groups after it. (New
   *  Window is in the app's File menu, Settings at the right of the tab row, Send to Coworker on Review.) */
  private buildHome(): void {
    const el = this.root.querySelector<HTMLElement>('[data-pane=home]')!
    el.innerHTML = `
      <div class="rb-group">
        ${stack(row('data-run="new-project"', ICON.newProject, 'New Project', 'Start a new paper from a blank or example template'), row('data-menu="recent"', ICON.open, 'Open', 'Open a folder: choose one, go back to one you opened recently, open the example paper, or close this folder', true))}
        ${btn('data-run="save"', ICON.save, 'Save', `Save the current file (${shortcut('Mod+S')})`)}
        ${stack(row('data-run="import-word"', ICON.word, 'Import Word', 'Turn a .docx into a LaTeX project'), row('data-run="export-word"', ICON.wordOut, 'Export Word', 'Save the paper as a Word file for co-authors or a journal'))}
      </div>`
    this.wire(el, { recent: (x, y, b) => this.host.recentMenu(x, y, b) })
  }

  private buildCitations(): void {
    const el = this.root.querySelector<HTMLElement>('[data-pane=citations]')!
    if (el.childElementCount) return
    el.innerHTML = `
      <div class="rb-group">
        ${btn('data-cite', ICON.cite, 'Cite', 'Insert \\cite{…} at the cursor and pick a reference from your reference list')}
      </div><div class="rb-sep"></div>
      <div class="rb-group">
        ${btn('data-run="add-stacks"', ICON.stacks, 'From Stacks', 'Pick papers from Stacks, the companion app that keeps your library of papers: they are added to your reference list and cited at the cursor')}
        ${stack(row('data-run="add-doi"', ICON.doi, 'Add by DOI', 'Look up a paper by its DOI or arXiv ID and add it to your reference list'), row('data-run="import-refs"', ICON.refs, 'Import References', 'Add references from EndNote, Zotero or Mendeley'))}
        ${btn('data-menu="bib"', ICON.bib, 'Open Reference List', 'Open your reference list (the project’s .bib file) to look over or edit its entries', true)}
      </div>`
    this.wire(el, { bib: (x, y, b) => this.host.bibMenu(x, y, b) })
    el.querySelector<HTMLButtonElement>('[data-cite]')!.onclick = () => {
      const v = this.host.view()
      if (!v) return this.host.notice('Open a .tex file and put the cursor where the citation goes.')
      insertAtCursor(v, '~\\cite{¦}')
      setTimeout(() => startCompletion(v), 0)
    }
  }

  private buildReview(): void {
    const el = this.root.querySelector<HTMLElement>('[data-pane=review]')!
    if (el.childElementCount) return
    el.innerHTML = `
      <div class="rb-group">
        ${btn('data-run="send-coworker"', ICON.send, 'Send to Coworker', 'Email a Word copy with Track Changes on (or an OpenTex copy, if they have OpenTex); when it comes back, their changes show up for you to accept or reject')}
        ${btn('data-run="send-back"', ICON.reply, 'Send Back', 'This is a review copy of someone else’s paper: send your changes and comments back to them')}
        ${stack(row('data-run="open-returned"', ICON.returned, 'Open Returned File', 'Bring in a Word file or OpenTex file a coworker sent back (you can also drag it onto the window)'), row('data-run="export-review"', ICON.review, 'Review PDF', 'Save a PDF with the comments in the margin and the changes marked, for co-authors'))}
      </div><div class="rb-sep"></div>
      <div class="rb-group">
        ${btn('data-run="toggle-changes"', ICON.tracked, 'Suggestions', 'Show or hide the Suggestions panel: suggested changes from coworkers and AI reviewers, and how they show in the text (Markup)')}
        ${btn('data-menu="accept" data-idle="to accept"', ICON.accept, 'Accept', `Accept this change (${shortcut('Mod+Alt+Return')}), all changes, or all from one person`, true)}
        ${btn('data-menu="reject" data-idle="to reject"', ICON.reject, 'Reject', `Reject this change (${shortcut('Mod+Alt+Backspace')}), all changes, or all from one person`, true)}
        ${stack(mini('data-run="prev-change" data-idle', ICON.prev, 'Previous', 'Go to the previous suggested change'), mini('data-run="next-change" data-idle', ICON.next, 'Next', 'Go to the next suggested change'))}
      </div><div class="rb-sep"></div>
      <div class="rb-group">
        ${btn('data-run="add-comment"', ICON.comment, 'Add Comment', `Comment on the selected text (${shortcut('Mod+Shift+M')})`)}
        ${btn('data-run="toggle-comments"', ICON.comments, 'Comments', 'Show or hide the Comments panel')}
      </div><div class="rb-sep"></div>
      <div class="rb-group">
        ${stack(row('data-run="history"', ICON.history, 'Version History', 'Earlier versions of this file, and what changed in the project'), row('data-run="changes-since"', ICON.changes, 'Compare with Earlier…', 'Everything that changed in the project since a day or version you choose'))}
      </div>`
    // How changes show in the text (Markup) is chosen in the Changes panel, next to the changes themselves.
    this.wire(el, {
      accept: (x, y, b) => this.host.reviewMenu('accept', x, y, b),
      reject: (x, y, b) => this.host.reviewMenu('reject', x, y, b)
    })
    // main.ts keeps these in step with the Comments and Changes panels from here on.
    el.querySelector('[data-run=toggle-comments]')!.setAttribute('aria-pressed', String(!document.body.classList.contains('comments-off')))
    el.querySelector('[data-run=toggle-changes]')!.setAttribute('aria-pressed', String(document.body.classList.contains('changes-shown')))
    this.showReviewCount()
  }

  /**
   * How many suggested changes are still undecided. With none, Accept, Reject, Previous and Next have
   * nothing to act on: they dim, their tooltips say why, and so does a click (wire). They are marked
   * aria-disabled and not disabled, so they stay in reach of the keyboard and a click on one doesn't
   * take the cursor out of the text. The count comes from the status bar (watchReviewCount);
   * main.ts can also call this directly.
   */
  setReviewCount(n: number): void {
    if (n === this.reviewCount) return
    this.reviewCount = n
    this.showReviewCount()
  }

  private showReviewCount(): void {
    const idle = this.reviewCount === 0
    // (Nothing to do until Review is built: buildReview calls this.)
    for (const b of this.root.querySelectorAll<HTMLButtonElement>('[data-pane=review] [data-idle]')) {
      b.dataset.tip ??= b.title
      b.setAttribute('aria-disabled', String(idle))
      // A full tile's tooltip names what there is nothing of; a mini tile's starts with its name, as always.
      b.title = !idle ? b.dataset.tip : b.classList.contains('rb-mini') ? `${b.getAttribute('aria-label')}: ${NO_CHANGES}` : `${NO_CHANGES} ${b.dataset.idle}`
    }
  }

  /** The status bar's "3 suggested changes" item is kept current by the Changes store (hidden when there are none): follow it. */
  private watchReviewCount(): void {
    const st = document.getElementById('st-changes')
    if (!st) return
    const read = (): void => this.setReviewCount(st.classList.contains('hidden') || !st.textContent ? 0 : parseInt(st.textContent.replace(/\D/g, ''), 10) || 1)
    new MutationObserver(read).observe(st, { attributes: true, attributeFilter: ['class'], childList: true, characterData: true, subtree: true })
    read()
  }

  renderDesign(): void {
    const el = this.root.querySelector<HTMLElement>('[data-pane=design]')!
    const { current, hasCustom } = this.host.design()
    // Custom is a full tile (page over name); the presets are small tiles (page beside name), in pairs.
    const card = (id: string, name: string, desc: string, thumb: string, small: boolean, disabled = false): string =>
      `<button class="rb-tile rb-btn ds-card${small ? ' rb-row' : ''}${current === id ? ' on' : ''}" data-design="${id}" ${disabled ? 'disabled' : ''} title="${esc(`${name}: ${desc}`)}" aria-label="${esc(name)}" aria-pressed="${current === id}">${thumb}<span>${esc(name)}</span></button>`
    // Pairs that belong together: general drafts, single-column journals, two-column journals. Any other preset pairs up after them.
    const order = ['article', 'draft', 'nature', 'science', 'physrev', 'ieee']
    const presets = [...PRESETS].sort((a, b) => (order.indexOf(a.id) + 1 || 99) - (order.indexOf(b.id) + 1 || 99))
    const pairs: string[] = []
    for (let i = 0; i < presets.length; i += 2) pairs.push(stack(...presets.slice(i, i + 2).map((p) => card(p.id, p.name, p.desc, designThumb(p.look), true))))
    // The whole story, kept out of the pane: it shows as one line, and in full as the tooltip.
    const about = 'Changes the class, margins, font, line spacing and citation style of the main file. Your text isn’t touched. For a final submission, use the journal’s own template.'
    const note = current === null ? ['Open a project to change its design.', 'Open a project to change its design.'] : ['Changes the look only, never your text', about]
    const customDesc = hasCustom || current === 'custom' ? 'Your own setup. It is saved automatically whenever you switch to a preset, so you can always come back to it.' : 'Your own setup will be saved here automatically when you first pick a preset.'
    el.innerHTML = `
      <div class="rb-group ds-gallery">
        ${card('custom', 'Custom', customDesc, designThumb(null), false, !(hasCustom || current === 'custom'))}
        ${pairs.join('')}
      </div><div class="rb-sep"></div>
      <div class="rb-group">${btn('data-preamble', ICON.code, 'Edit Setup', 'Open the preamble of the main file (everything before \\begin{document}). ' + about)}</div>
      <div class="ds-note" title="${esc(note[1])}">${esc(note[0])}</div>`
    el.querySelectorAll<HTMLButtonElement>('[data-design]').forEach((b) => (b.onclick = () => b.dataset.design !== current && this.host.applyDesign(b.dataset.design!)))
    el.querySelector<HTMLButtonElement>('[data-preamble]')!.onclick = () => this.host.editPreamble()
  }
}
