import type { TreeNode } from '../../shared/types'

export interface TreeHooks {
  open: (path: string) => void
  contextMenu: (node: TreeNode, x: number, y: number) => void
  decorate?: (row: HTMLElement, node: TreeNode) => void // e.g. drag and drop (fileops.ts)
  toggled?: () => void // a folder was opened or closed
  rename?: (node: TreeNode) => void // F2 on a row
  remove?: (node: TreeNode) => void // Delete on a row (Cmd+Backspace on a Mac)
}

/** Folders start closed; these are the ones opened (main.ts keeps them per project). */
const expanded = new Set<string>()
export const expandedFolders = (): string[] => [...expanded]
export function setExpandedFolders(paths: string[]): void {
  expanded.clear()
  for (const p of paths) expanded.add(p)
}
const TEXT_LIKE = /\.(tex|bib|sty|cls|bst|txt|md|cfg|def|ltx|dtx|bbx|cbx|lbx|csv|json|latexmkrc)$|^\.latexmkrc$/i

type Kind = 'main' | 'tex' | 'pdf' | 'refs' | 'img' | 'style' | 'other'
function kindOf(name: string): Kind {
  if (/\.tex$/i.test(name)) return 'tex'
  if (/\.pdf$/i.test(name)) return 'pdf'
  if (/\.bib$/i.test(name)) return 'refs'
  if (/\.(png|jpe?g|gif|svg|eps|tiff?|bmp|webp)$/i.test(name)) return 'img'
  if (/\.(sty|cls|bst)$/i.test(name)) return 'style'
  return 'other'
}
const BADGE: Record<Kind, string> = { main: 'main', tex: 'tex', pdf: 'pdf', refs: 'refs', img: 'img', style: 'style', other: '' }

const ICON = {
  folder: '<path d="M2.5 5.5a1 1 0 0 1 1-1h4l1.5 1.8h7.5a1 1 0 0 1 1 1v7.7a1 1 0 0 1-1 1h-13a1 1 0 0 1-1-1z"/>',
  folderOpen: '<path d="M2.5 15V5.5a1 1 0 0 1 1-1h4l1.5 1.8h6.5a1 1 0 0 1 1 1V8.5"/><path d="M2.5 15l2.2-6.5h13l-2.2 6.5z"/>',
  file: '<path d="M5 2.5h6.5L15.5 6.5V17a.5.5 0 0 1-.5.5H5a.5.5 0 0 1-.5-.5V3a.5.5 0 0 1 .5-.5z"/><path d="M11.5 2.5v4h4"/>',
  img: '<rect x="3" y="4" width="14" height="12" rx="1.5"/><circle cx="7.5" cy="8.3" r="1.4"/><path d="M3.5 14.5l4-4 3 3 2-2 4 3.5"/>',
  refs: '<path d="M4 3.5h9.5a1.5 1.5 0 0 1 1.5 1.5v11.5H5.5A1.5 1.5 0 0 1 4 15z"/><path d="M4 15a1.5 1.5 0 0 1 1.5-1.5H15M7.5 6.5h4.5M7.5 9h3"/>',
  pdf: '<path d="M5 2.5h6.5L15.5 6.5V17a.5.5 0 0 1-.5.5H5a.5.5 0 0 1-.5-.5V3a.5.5 0 0 1 .5-.5z"/><path d="M7 13.5h6M7 11h6"/>'
}
const svg = (inner: string): string => `<svg viewBox="0 0 20 20" aria-hidden="true">${inner}</svg>`

/** The drawn caret of a row that opens and closes (the ribbon's caret shape); CSS turns it for "closed". */
export const CHEVRON = '<svg viewBox="0 0 8 8" aria-hidden="true"><path d="M1.75 3l2.25 2.25L6.25 3"/></svg>'

/**
 * Type-ahead for a list of rows: letters typed within 0.6 s of each other find the next row whose
 * name starts with them. Returns the row's index, or -1.
 */
export function typeAhead(): (key: string, names: string[], from: number) => number {
  let typed = ''
  let at = 0
  return (key, names, from) => {
    const now = Date.now()
    typed = now - at < 600 ? typed + key.toLowerCase() : key.toLowerCase()
    at = now
    // The same letter again steps through the rows that start with it.
    const want = [...typed].every((c) => c === typed[0]) ? typed[0] : typed
    const first = want.length > 1 ? from : from + 1
    for (let k = 0; k < names.length; k++) {
      const i = (first + k + names.length) % names.length
      if (names[i].toLowerCase().startsWith(want)) return i
    }
    return -1
  }
}

// ---------- Keyboard: one Tab stop, arrow keys inside ----------
interface Row {
  el: HTMLElement
  node: TreeNode
  parent: Row | null
}
let drawn: Row[] = [] // the rows on screen, top to bottom
let cursor: string | null = null // the row the arrow keys are on: the tree's one Tab stop
let lastActive: string | null = null
const find = typeAhead()
const parentOf = (p: string): string => (p.includes('/') ? p.slice(0, p.lastIndexOf('/')) : '')

/** The menu ui.ts's contextMenu() draws, when it is showing. */
function openMenu(): HTMLElement | null {
  const m = document.getElementById('ctx-menu')
  return m && !m.classList.contains('hidden') ? m : null
}

/**
 * A row's menu opened from the keyboard: the focus goes to its first item, and comes back to the row
 * when the menu closes (before an item runs, so a dialog it opens hands the focus back to the tree).
 */
function keyboardMenu(row: Row, hooks: TreeHooks): void {
  const path = row.node.path
  const r = (row.el.querySelector('.fname') ?? row.el).getBoundingClientRect()
  hooks.contextMenu(row.node, Math.round(r.left), Math.round(r.bottom + 2))
  const menu = openMenu()
  if (!menu) return
  const first = (): void => menu.querySelector<HTMLElement>('button:not(:disabled)')?.focus()
  const back = (): void => drawn.find((x) => x.node.path === path)?.el.focus({ preventScroll: true })
  const seen = new MutationObserver(() => {
    if (!menu.classList.contains('hidden')) {
      if (!menu.contains(document.activeElement)) first() // an item opened another menu in its place
      return
    }
    seen.disconnect()
    menu.removeEventListener('click', back, true)
    if (document.activeElement === document.body || menu.contains(document.activeElement)) back()
  })
  seen.observe(menu, { attributes: true, attributeFilter: ['class'] })
  menu.addEventListener('click', back, true)
  first()
}

export function renderTree(host: HTMLElement, nodes: TreeNode[], active: string | null, main: string | null, hooks: TreeHooks): void {
  const rows: Row[] = []
  const toggle = (n: TreeNode): void => {
    expanded.has(n.path) ? expanded.delete(n.path) : expanded.add(n.path)
    renderTree(host, nodes, active, main, hooks)
    hooks.toggled?.()
  }
  const build = (ns: TreeNode[], depth: number, parent: Row | null): HTMLUListElement => {
    const ul = document.createElement('ul')
    ul.setAttribute('role', parent ? 'group' : 'tree')
    if (!parent) ul.setAttribute('aria-label', 'Project files')
    ns.forEach((n, i) => {
      const li = document.createElement('li')
      li.setAttribute('role', 'none')
      const row = document.createElement('div')
      row.className = 'row'
      row.title = n.path
      row.style.paddingLeft = `${8 + depth * 14}px`
      const isOpen = n.dir && expanded.has(n.path)
      const kind: Kind = n.dir ? 'other' : n.path === main ? 'main' : kindOf(n.name)
      const icon = n.dir ? (isOpen ? ICON.folderOpen : ICON.folder) : kind === 'img' ? ICON.img : kind === 'refs' ? ICON.refs : kind === 'pdf' ? ICON.pdf : ICON.file
      // Only "main" says something the name doesn't; the other badges repeat the extension.
      row.innerHTML = `<span class="caret" aria-hidden="true">${n.dir ? CHEVRON : ''}</span><span class="ficon ${n.dir ? 'dir' : 'k-' + kind}">${svg(icon)}</span><span class="fname"></span>${
        BADGE[kind] && !n.dir ? `<span class="badge b-${kind}"${kind === 'main' ? '' : ' aria-hidden="true"'}>${BADGE[kind]}</span>` : ''
      }`
      row.querySelector('.fname')!.textContent = n.name
      if (!n.dir && kind === 'other' && !TEXT_LIKE.test(n.name)) row.classList.add('dim')
      if (n.path === active) row.classList.add('active')
      row.setAttribute('role', 'treeitem')
      row.setAttribute('aria-level', String(depth + 1))
      row.setAttribute('aria-setsize', String(ns.length))
      row.setAttribute('aria-posinset', String(i + 1))
      if (n.dir) row.setAttribute('aria-expanded', String(isOpen))
      else row.setAttribute('aria-selected', String(n.path === active))
      row.tabIndex = -1
      row.addEventListener('click', () => (n.dir ? toggle(n) : hooks.open(n.path)))
      row.addEventListener('contextmenu', (e) => {
        e.preventDefault()
        e.stopPropagation()
        hooks.contextMenu(n, e.clientX, e.clientY)
      })
      li.appendChild(row)
      hooks.decorate?.(row, n)
      const me: Row = { el: row, node: n, parent }
      rows.push(me)
      if (isOpen && n.children?.length) li.appendChild(build(n.children, depth + 1, me))
      ul.appendChild(li)
    })
    return ul
  }
  const root = build(nodes, 0, null)

  /** Make this row the Tab stop; `focus` also puts the focus on it, `reveal` scrolls it into view. */
  const stopAt = (r: Row, focus: boolean, reveal = false): void => {
    for (const x of rows) x.el.tabIndex = x === r ? 0 : -1
    cursor = r.node.path
    if (focus) r.el.focus({ preventScroll: true })
    if (reveal) r.el.scrollIntoView({ block: 'nearest' })
  }
  root.addEventListener('focusin', (e) => {
    const r = rows.find((x) => x.el === e.target)
    if (r && cursor !== r.node.path) stopAt(r, false)
  })
  root.addEventListener('keydown', (e) => {
    if (e.defaultPrevented || openMenu()) return // an open menu has the keys
    const at = rows.findIndex((x) => x.el === e.target)
    if (at < 0) return
    const r = rows[at]
    const n = r.node
    const open = n.dir && expanded.has(n.path)
    const mod = e.ctrlKey || e.metaKey || e.altKey
    let to: Row | undefined
    let done = true
    if (e.key === 'ContextMenu' || (e.key === 'F10' && e.shiftKey && !mod)) keyboardMenu(r, hooks)
    else if (e.key === 'Delete' && !mod && hooks.remove) hooks.remove(n)
    else if (e.key === 'Backspace' && e.metaKey && !e.ctrlKey && !e.altKey && hooks.remove) hooks.remove(n)
    else if (mod) done = false
    else if (e.key === 'ArrowDown') to = rows[at + 1]
    else if (e.key === 'ArrowUp') to = rows[at - 1]
    else if (e.key === 'Home') to = rows[0]
    else if (e.key === 'End') to = rows[rows.length - 1]
    else if (e.key === 'ArrowRight') {
      if (n.dir && !open) toggle(n)
      else if (open && rows[at + 1]?.parent === r) to = rows[at + 1]
    } else if (e.key === 'ArrowLeft') {
      if (open) toggle(n)
      else to = r.parent ?? undefined
    } else if (e.key === 'Enter' || e.key === ' ') n.dir ? toggle(n) : hooks.open(n.path)
    else if (e.key === 'F2' && hooks.rename) hooks.rename(n)
    else if (e.key.length === 1) {
      to = rows[find(e.key, rows.map((x) => x.node.name), at)]
    } else done = false
    if (!done) return
    e.preventDefault()
    if (to) stopAt(to, true, true)
  })

  // Drawing replaces every row: keep the scroll position, the Tab stop and (if the tree had it) the focus.
  const hadFocus = host.contains(document.activeElement)
  const before = drawn.map((x) => x.node.path)
  const scroll = host.scrollTop
  host.replaceChildren(root)
  host.scrollTop = scroll
  drawn = rows
  if (active !== lastActive) {
    lastActive = active
    if (!hadFocus) cursor = active // the tree follows the file being edited, unless you are in the tree
  }
  let stop = rows.find((x) => x.node.path === cursor)
  if (!stop && hadFocus && cursor !== null) {
    // The focused row is gone. Renamed: it is the one new row in the same folder. Otherwise (deleted,
    // moved away) the focus stays at the same place in the list.
    const dir = parentOf(cursor)
    const fresh = rows.filter((x) => !before.includes(x.node.path) && parentOf(x.node.path) === dir)
    stop = fresh.length === 1 ? fresh[0] : rows[Math.min(Math.max(before.indexOf(cursor), 0), rows.length - 1)]
  }
  stop ??= rows.find((x) => x.node.path === active) ?? rows[0]
  if (stop) stopAt(stop, hadFocus)
}

export function isTextFile(path: string): boolean {
  return TEXT_LIKE.test(path.split('/').pop() ?? '')
}

export function allFiles(nodes: TreeNode[], test: (p: string) => boolean): string[] {
  const out: string[] = []
  const walk = (ns: TreeNode[]): void => ns.forEach((n) => (n.dir ? walk(n.children ?? []) : test(n.path) && out.push(n.path)))
  walk(nodes)
  return out
}
