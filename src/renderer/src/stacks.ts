// Add from Stacks: pick papers from a Stacks library (the companion citation manager) and add them to
// the project's .bib file, citing them at the cursor. Papers keep their Stacks cite keys, so a \cite
// written here matches the paper in Stacks. Writing and citing go through the DOI tool (doi.ts).
import './stacks.css'
import type { DoiTool } from './doi'
import { bibChoices, makeKey, Ref } from './refs-import'
import { whenClosed } from './ui'

interface Library {
  root: string
  name: string
  kind: 'main' | 'project'
  count: number
  here?: boolean
}

interface Paper {
  key: string
  type: string
  title: string
  authors: string
  firstAuthor: string
  year: string
  venue: string
  doi: string
  collections: string[]
  starred: boolean
  added: string
  bibtex: string
}

interface Collection {
  id: string
  name: string
  parent?: string
  row?: string
}

interface Api {
  stacksLibraries: (projectRoot?: string) => Promise<{ installed: boolean; libraries: Library[] }>
  stacksRead: (root: string) => Promise<{ papers: Paper[]; collections: Collection[] }>
}
const api = (): Api => (window as unknown as { opentex: Api }).opentex

export const STACKS_DOWNLOAD = 'https://github.com/AustinHouston/Stacks#download'
const LAST_LIB = 'opentex.stacks.library'

const esc = (s: string): string => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!)
const norm = (t: string, y: string): string => t.normalize('NFKD').replace(/[^A-Za-z0-9]/g, '').toLowerCase().slice(0, 60) + y
const plural = (n: number, w: string): string => `${n} ${w}${n === 1 ? '' : 's'}`

/** How a paper relates to the project's .bib files. */
export type Fit = { state: 'new'; key: string } | { state: 'renamed'; key: string; taken: string } | { state: 'present'; key: string; path: string }

/**
 * Match papers against the .bib files: present (same DOI, or same key and title, or same title and
 * year) is only cited; a key another reference already uses gets a new one; the rest keep their key.
 */
export function fitPapers(papers: Paper[], bibs: { path: string; refs: Ref[] }[]): Map<string, Fit> {
  const byDoi = new Map<string, { key: string; path: string }>()
  const byKey = new Map<string, { key: string; path: string; title: string }>()
  const byTitle = new Map<string, { key: string; path: string }>()
  for (const b of bibs)
    for (const r of b.refs) {
      const at = { key: r.key, path: b.path }
      if (r.fields.doi) byDoi.set(r.fields.doi.toLowerCase(), at)
      byKey.set(r.key.toLowerCase(), { ...at, title: norm(r.fields.title ?? '', '') })
      const t = norm(r.fields.title ?? '', r.fields.year ?? '')
      if (t.length > 8) byTitle.set(t, at)
    }
  const used = new Set(byKey.keys())
  const out = new Map<string, Fit>()
  for (const p of papers) {
    const doi = p.doi && byDoi.get(p.doi.toLowerCase())
    const same = byKey.get(p.key.toLowerCase())
    const title = norm(p.title, p.year)
    const dup = doi || (same && same.title === norm(p.title, '') ? same : null) || (title.length > 8 ? byTitle.get(title) : undefined)
    if (dup) out.set(p.key, { state: 'present', key: dup.key, path: dup.path })
    else if (used.has(p.key.toLowerCase())) {
      const key = makeKey({ type: p.type, key: '', fields: { title: p.title, year: p.year }, authors: [p.firstAuthor] }, used)
      out.set(p.key, { state: 'renamed', key, taken: p.key })
    } else {
      used.add(p.key.toLowerCase())
      out.set(p.key, { state: 'new', key: p.key })
    }
  }
  return out
}

/** A paper's BibTeX under another key. */
const rekey = (bibtex: string, key: string): string => bibtex.replace(/^(@\w+\{)[^,]*,/, `$1${key},`)

export interface StacksHost {
  projectRoot: () => string | null
  doi: DoiTool
}

export function setupStacks(host: StacksHost): { open: () => Promise<void> } {
  let lastBib = ''

  async function open(): Promise<void> {
    const root = host.projectRoot()
    const target = host.doi.target()
    if (!root || !target) {
      await host.doi.needFolder('add references to it')
      return
    }
    const found = await api().stacksLibraries(root).catch(() => ({ installed: false, libraries: [] as Library[] }))
    const d = document.getElementById('modal') as HTMLDialogElement

    if (!found.libraries.length) {
      d.innerHTML = `<div class="modal-body stk-dialog stk-empty">
        <h2 class="modal-title" id="modal-title">Add from Stacks</h2>
        ${
          found.installed
            ? `<p>OpenTex couldn’t find a Stacks library. Open Stacks once so it remembers your library, then try again.</p>`
            : `<p><b>Stacks</b> is a free companion app for keeping your papers: one folder of PDFs, notes and reference details that OpenTex can read. Pick papers from it here and they’re added to your <code>.bib</code> file and cited.</p>
               <p class="hint">After installing, open Stacks once and add a few papers.</p>`
        }
      </div><div class="modal-actions"><button data-close>${found.installed ? 'OK' : 'Not now'}</button>${found.installed ? '' : `<button class="primary" data-get title="Opens the Stacks download page in your browser">Get Stacks</button>`}</div>`
      d.querySelector('[data-close]')!.addEventListener('click', () => d.close())
      d.querySelector('[data-get]')?.addEventListener('click', () => {
        window.open(STACKS_DOWNLOAD, '_blank')
        d.close()
      })
      d.removeAttribute('aria-label') // a message dialog before this one may have left its own name on the shared #modal
      d.setAttribute('aria-labelledby', 'modal-title')
      d.showModal()
      return
    }

    const libs = found.libraries
    const saved = localStorage.getItem(LAST_LIB)
    let lib = libs.find((l) => l.here) ?? libs.find((l) => l.root === saved) ?? libs[0]
    let papers: Paper[] = []
    let collections: Collection[] = []
    let fits = new Map<string, Fit>()
    const chosen = new Set<string>()
    let filter = 'all'
    let query = ''
    const bibFiles = await host.doi.library()

    const libLabel = (l: Library): string => `${l.name}${l.here ? ' (this paper)' : ''} · ${plural(l.count, 'paper')}`
    const preferred = [lastBib, target.preferred].find((b) => b && (b === '__new' || target.bibs.includes(b))) ?? '__new'
    d.innerHTML = `<div class="modal-body stk-dialog">
      <div class="stk-head">
        <h2 class="modal-title" id="modal-title">Add from Stacks</h2>
        ${libs.length > 1 ? `<select data-lib aria-label="Stacks library">${libs.map((l) => `<option value="${esc(l.root)}">${esc(libLabel(l))}</option>`).join('')}</select>` : `<span class="stk-lib">${esc(libLabel(lib))}</span>`}
      </div>
      <div class="stk-bar">
        <input type="search" data-q placeholder="Search titles, authors, years" aria-label="Search papers" spellcheck="false" />
        <select data-filter aria-label="Show"></select>
      </div>
      <div class="stk-list" data-list role="group" aria-label="Papers"></div>
      <div class="doi-opts">
        <label>Add to <select data-target>${bibChoices(target.bibs).map((c) => `<option value="${esc(c.value)}">${esc(c.label)}</option>`).join('')}</select></label>
        ${target.canCite ? `<label><input type="checkbox" data-cite checked /> Cite at the cursor in ${esc(target.citeIn)}</label>` : ''}
      </div>
    </div>
    <div class="modal-actions"><span class="stk-count" data-count aria-live="polite"></span><button data-cancel>Cancel</button><button class="primary" data-go disabled>Add</button></div>`
    const list = d.querySelector<HTMLElement>('[data-list]')!
    const q = d.querySelector<HTMLInputElement>('[data-q]')!
    const sel = d.querySelector<HTMLSelectElement>('[data-filter]')!
    const go = d.querySelector<HTMLButtonElement>('[data-go]')!
    const count = d.querySelector<HTMLElement>('[data-count]')!
    const targetSel = d.querySelector<HTMLSelectElement>('[data-target]')!
    targetSel.value = preferred
    const libSel = d.querySelector<HTMLSelectElement>('[data-lib]')
    if (libSel) libSel.value = lib.root

    /** A collection and everything nested in it. */
    const within = (id: string): Set<string> => {
      const out = new Set([id])
      for (let grew = true; grew; ) {
        grew = false
        for (const c of collections) if (c.parent && out.has(c.parent) && !out.has(c.id)) out.add(c.id), (grew = true)
      }
      return out
    }

    function shown(): Paper[] {
      const words = query.toLowerCase().split(/\s+/).filter(Boolean)
      const inCol = filter.startsWith('c:') ? within(filter.slice(2)) : null
      return papers.filter((p) => {
        if (filter === 'starred' && !p.starred) return false
        if (inCol && !p.collections.some((c) => inCol.has(c))) return false
        const hay = `${p.title} ${p.authors} ${p.year} ${p.venue} ${p.key}`.toLowerCase()
        return words.every((w) => hay.includes(w))
      })
    }

    function renderFilter(): void {
      const opts = [`<option value="all">All papers (${papers.length})</option>`]
      const starred = papers.filter((p) => p.starred).length
      if (starred) opts.push(`<option value="starred">Starred (${starred})</option>`)
      const depth = (c: Collection): number => (c.parent ? 1 + depth(collections.find((x) => x.id === c.parent) ?? { id: '', name: '' }) : 0)
      const ordered: Collection[] = []
      const walk = (parent: string | undefined): void => {
        for (const c of collections.filter((x) => (x.parent ?? undefined) === parent && (parent || !x.parent || !collections.some((y) => y.id === x.parent)))) {
          ordered.push(c)
          walk(c.id)
        }
      }
      walk(undefined)
      if (ordered.length) opts.push(`<optgroup label="Collections">${ordered.map((c) => `<option value="c:${esc(c.id)}">${' '.repeat(depth(c))}${esc(c.name)}</option>`).join('')}</optgroup>`)
      sel.innerHTML = opts.join('')
      sel.value = [...sel.options].some((o) => o.value === filter) ? filter : 'all'
      filter = sel.value
    }

    function render(): void {
      const rows = shown()
      list.replaceChildren()
      if (!papers.length) {
        list.innerHTML = `<p class="stk-none">This library has no papers yet. Add some in Stacks, then come back.</p>`
      } else if (!rows.length) {
        list.innerHTML = `<p class="stk-none">No papers match.</p>`
      }
      for (const p of rows) {
        const fit = fits.get(p.key)!
        const label = document.createElement('label')
        label.className = `stk-row${fit.state === 'present' ? ' present' : ''}`
        label.innerHTML = `<input type="checkbox" /><span class="stk-text"><span class="stk-title"></span><span class="stk-meta"></span></span><span class="stk-key"></span>`
        const box = label.querySelector('input')!
        box.checked = chosen.has(p.key)
        box.dataset.key = p.key
        label.querySelector('.stk-title')!.textContent = p.title
        label.querySelector('.stk-meta')!.textContent = [p.authors, p.year, p.venue].filter(Boolean).join(' · ')
        const keyEl = label.querySelector<HTMLElement>('.stk-key')!
        keyEl.textContent = fit.state === 'present' ? `in ${fit.path.split('/').pop()}` : fit.key
        keyEl.title =
          fit.state === 'present' ? `Already in ${fit.path} as ${fit.key}, so it’s only cited`
          : fit.state === 'renamed' ? `Your .bib already uses ${fit.taken} for another paper, so this one is added as ${fit.key}`
          : `Added as ${fit.key}, its key in Stacks`
        box.onchange = () => {
          if (box.checked) chosen.add(p.key)
          else chosen.delete(p.key)
          update()
        }
        list.append(label)
      }
      update()
    }

    function update(): void {
      const picked = papers.filter((p) => chosen.has(p.key))
      const add = picked.filter((p) => fits.get(p.key)!.state !== 'present').length
      const cite = target!.canCite && (d.querySelector<HTMLInputElement>('[data-cite]')?.checked ?? false)
      go.disabled = !picked.length
      go.textContent = add ? `Add ${plural(add, 'reference')}` : picked.length && cite ? `Cite ${picked.length}` : 'Add'
      if (picked.length && !add && !cite) go.disabled = true
      count.textContent = picked.length ? `${picked.length} selected` : ''
    }

    async function load(l: Library): Promise<void> {
      lib = l
      localStorage.setItem(LAST_LIB, l.root)
      list.innerHTML = `<p class="stk-none">Reading ${esc(l.name)}…</p>`
      try {
        ;({ papers, collections } = await api().stacksRead(l.root))
      } catch (e) {
        papers = []
        collections = []
        list.innerHTML = `<p class="stk-none err">Couldn’t read this library: ${esc((e as Error).message.replace(/^.*Error: /, ''))}</p>`
        return
      }
      fits = fitPapers(papers, bibFiles)
      chosen.clear()
      renderFilter()
      render()
    }

    q.addEventListener('input', () => {
      query = q.value
      render()
    })
    sel.addEventListener('change', () => {
      filter = sel.value
      render()
    })
    libSel?.addEventListener('change', () => void load(libs.find((l) => l.root === libSel.value)!))
    d.querySelector('[data-cite]')?.addEventListener('change', update)
    // Arrow keys move between papers; Space ticks (the checkbox's own behaviour).
    list.addEventListener('keydown', (e) => {
      if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return
      const boxes = [...list.querySelectorAll<HTMLInputElement>('input[type=checkbox]')]
      const i = boxes.indexOf(document.activeElement as HTMLInputElement)
      const next = boxes[Math.max(0, Math.min(boxes.length - 1, i + (e.key === 'ArrowDown' ? 1 : -1)))]
      if (next) {
        e.preventDefault()
        next.focus()
        next.scrollIntoView({ block: 'nearest' })
      }
    })
    q.addEventListener('keydown', (e) => {
      if (e.key === 'ArrowDown') {
        e.preventDefault()
        list.querySelector<HTMLInputElement>('input[type=checkbox]')?.focus()
      }
    })
    d.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && (e.metaKey || e.ctrlKey) && !go.disabled) go.click()
    })
    d.querySelector<HTMLButtonElement>('[data-cancel]')!.onclick = () => d.close()
    const done = new Promise<boolean>((resolve) => {
      go.onclick = () => {
        resolve(true)
        d.close()
      }
      whenClosed(d, () => resolve(false))
    })
    d.removeAttribute('aria-label') // a message dialog before this one may have left its own name on the shared #modal
    d.setAttribute('aria-labelledby', 'modal-title')
    d.showModal()
    q.focus()
    await load(lib)
    if (!(await done)) return

    const picked = papers.filter((p) => chosen.has(p.key))
    const adding: Ref[] = []
    for (const p of picked) {
      const fit = fits.get(p.key)!
      if (fit.state === 'present') continue
      adding.push({ type: p.type, key: fit.key, fields: { title: p.title, year: p.year, doi: p.doi }, authors: [p.firstAuthor], raw: fit.state === 'renamed' ? rekey(p.bibtex, fit.key) : p.bibtex })
    }
    lastBib = targetSel.value
    await host.doi.add({
      adding,
      citeKeys: picked.map((p) => fits.get(p.key)!.key),
      bibPath: targetSel.value,
      wantCite: target.canCite && (d.querySelector<HTMLInputElement>('[data-cite]')?.checked ?? false)
    })
  }

  return { open }
}
