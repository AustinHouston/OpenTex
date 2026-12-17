// Stacks, the companion citation manager (github.com/AustinHouston/Stacks): find its libraries and read
// their papers, so the Citations tab can add them to a .bib file. A Stacks library is a plain folder
// (stacks.json, items/<key>/item.json, collections.json); Stacks doesn't need to be running.
// BibTeX is written the way Stacks exports it (its src/main/library/bibtex.ts), with Stacks' own keys,
// so \cite keys match in both apps.
import { app, ipcMain } from 'electron'
import { promises as fs } from 'fs'
import { basename, dirname, join, resolve } from 'path'

export interface StacksLibrary {
  root: string
  name: string
  kind: 'main' | 'project'
  count: number
  /** This paper's own library (in its folder). */
  here?: boolean
}

export interface StacksPaper {
  key: string
  type: string // BibTeX entry type
  title: string
  authors: string // for display: "Vaswani, Shazeer, Parmar et al."
  firstAuthor: string // family name, for BibTeX key making
  year: string
  venue: string
  doi: string
  collections: string[]
  starred: boolean
  added: string
  bibtex: string
}

export interface StacksCollection {
  id: string
  name: string
  parent?: string
  row?: string
}

interface Person {
  family: string
  given?: string
}

interface Item {
  key: string
  type: string
  title: string
  authors: Person[]
  year?: number
  journal?: string
  volume?: string
  issue?: string
  pages?: string
  doi?: string
  arxiv?: string
  url?: string
  tags: string[]
  collections: string[]
  added: string
  starred?: boolean
  proposedBy?: string
}

// ---------- Unicode → LaTeX (as Stacks writes it) ----------
const ACCENTS: Record<string, string> = {
  "'": '́', '`': '̀', '^': '̂', '"': '̈', '~': '̃', '=': '̄', '.': '̇',
  u: '̆', v: '̌', H: '̋', c: '̧', k: '̨', r: '̊', d: '̣', b: '̱'
}
const LETTERS: Record<string, string> = {
  ss: 'ß', o: 'ø', O: 'Ø', l: 'ł', L: 'Ł', ae: 'æ', AE: 'Æ', oe: 'œ', OE: 'Œ', aa: 'å', AA: 'Å',
  dh: 'ð', DH: 'Ð', th: 'þ', TH: 'Þ', ng: 'ŋ', NG: 'Ŋ'
}
const GREEK_NAMES = 'alpha beta gamma delta epsilon zeta eta theta iota kappa lambda mu nu xi pi rho sigma tau upsilon phi chi psi omega Gamma Delta Theta Lambda Xi Pi Sigma Phi Psi Omega'.split(' ')
const GREEK_CHARS = 'αβγδεζηθικλμνξπρστυφχψωΓΔΘΛΞΠΣΦΨΩ'
const GREEK: Record<string, string> = Object.fromEntries(GREEK_NAMES.map((n, i) => [GREEK_CHARS[i], `$\\${n}$`]))
const MARKS: Record<string, string> = Object.fromEntries(Object.entries(ACCENTS).map(([k, v]) => [v, k]))
const LETTER_OUT: Record<string, string> = Object.fromEntries(Object.entries(LETTERS).map(([k, v]) => [v, `{\\${k}}`]))
const PUNCT: Record<string, string> = { '—': '---', '–': '--', '“': '``', '”': "''", '‘': '`', '’': "'", ' ': '~' }

/** Plain text to BibTeX that compiles with pdfLaTeX: specials escaped, accents as {\'e}, Greek in math. */
export function unicodeToLatex(s: string): string {
  const chars = [...s.normalize('NFD')]
  let out = ''
  for (let i = 0; i < chars.length; i++) {
    const c = chars[i]
    let t =
      c === '\\' ? '\\textbackslash{}'
      : '&%#_${}'.includes(c) ? `\\${c}`
      : c === '~' ? '\\textasciitilde{}'
      : (LETTER_OUT[c] ?? GREEK[c] ?? PUNCT[c] ?? c)
    while (i + 1 < chars.length && /[̀-ͯ]/.test(chars[i + 1])) {
      const cmd = MARKS[chars[++i]]
      if (!cmd) continue
      const base = t === 'i' ? '\\i' : t
      t = /[A-Za-z]/.test(cmd) ? `{\\${cmd}{${base}}}` : `{\\${cmd}${base}}`
    }
    out += t
  }
  return out
}

const BIB_TYPE: Record<string, string> = {
  article: 'article', book: 'book', inproceedings: 'inproceedings', incollection: 'incollection',
  thesis: 'phdthesis', report: 'techreport', preprint: 'misc', misc: 'misc'
}

const nameOut = (p: Person): string => {
  const fam = unicodeToLatex(p.family)
  const family = !p.given && /\s/.test(p.family) ? `{${fam}}` : fam
  return p.given ? `${family}, ${unicodeToLatex(p.given)}` : family
}

/** One BibTeX entry for a Stacks item. */
export function itemToBibtex(it: Item): string {
  const f: [string, string][] = []
  const add = (k: string, v: string | number | undefined, raw = false): void => {
    if (v === undefined || v === '') return
    f.push([k, raw ? String(v) : unicodeToLatex(String(v))])
  }
  if (it.authors.length) f.push(['author', it.authors.map(nameOut).join(' and ')])
  if (it.title) f.push(['title', `{${unicodeToLatex(it.title)}}`])
  const venue = it.journal && !(it.type === 'preprint' && /^arxiv$/i.test(it.journal)) ? it.journal : undefined
  const venueField: Record<string, string> = { article: 'journal', inproceedings: 'booktitle', incollection: 'booktitle', book: 'publisher', thesis: 'school', report: 'institution', preprint: 'journal', misc: 'howpublished' }
  add(venueField[it.type] ?? 'howpublished', venue)
  add('year', it.year, true)
  add('volume', it.volume)
  add('number', it.issue)
  add('pages', it.pages?.replace(/\s*[–—-]+\s*/g, '--'), true)
  add('doi', it.doi, true)
  if (it.arxiv) {
    add('eprint', it.arxiv, true)
    add('archiveprefix', 'arXiv', true)
    if (it.type === 'preprint' && !venue) add('howpublished', `arXiv:${it.arxiv}`, true)
  }
  add('url', it.url, true)
  if (it.tags.length) add('keywords', it.tags.join(', '))
  const width = Math.max(0, ...f.map(([k]) => k.length))
  const lines = f.map(([k, v]) => `  ${k.padEnd(width)} = {${v}}`)
  return `@${BIB_TYPE[it.type] ?? 'misc'}{${it.key},\n${lines.join(',\n')}\n}`
}

// ---------- Reading a library ----------
const str = (v: unknown): string => (typeof v === 'string' ? v : '')

/** An item.json, read defensively (another tool may have written it). */
export function parseItem(key: string, text: string): Item | null {
  let j: Record<string, unknown>
  try {
    j = JSON.parse(text) as Record<string, unknown>
  } catch {
    return null
  }
  if (!j || typeof j !== 'object') return null
  const people = Array.isArray(j.authors) ? (j.authors as unknown[]) : []
  const authors = people
    .map((p): Person | null => (p && typeof p === 'object' ? { family: str((p as Person).family), given: str((p as Person).given) || undefined } : null))
    .filter((p): p is Person => !!p && !!p.family)
  const year = typeof j.year === 'number' ? j.year : Number.parseInt(str(j.year), 10) || undefined
  return {
    key: str(j.key) || key,
    type: str(j.type) || 'misc',
    title: str(j.title),
    authors,
    year,
    journal: str(j.journal) || undefined,
    volume: str(j.volume) || undefined,
    issue: str(j.issue) || undefined,
    pages: str(j.pages) || undefined,
    doi: str(j.doi) || undefined,
    arxiv: str(j.arxiv) || undefined,
    url: str(j.url) || undefined,
    tags: Array.isArray(j.tags) ? (j.tags as unknown[]).filter((t): t is string => typeof t === 'string') : [],
    collections: Array.isArray(j.collections) ? (j.collections as unknown[]).filter((t): t is string => typeof t === 'string') : [],
    added: str(j.added),
    starred: j.starred === true,
    proposedBy: str(j.proposedBy) || undefined
  }
}

const authorLine = (a: Person[]): string =>
  a.length === 0 ? '' : a.length === 1 ? a[0].family : a.length === 2 ? `${a[0].family} & ${a[1].family}` : `${a[0].family} et al.`

export function toPaper(it: Item): StacksPaper {
  return {
    key: it.key,
    type: BIB_TYPE[it.type] ?? 'misc',
    title: it.title,
    authors: authorLine(it.authors),
    firstAuthor: it.authors[0]?.family ?? '',
    year: it.year ? String(it.year) : '',
    venue: it.journal ?? '',
    doi: it.doi ?? '',
    collections: it.collections,
    starred: !!it.starred,
    added: it.added,
    bibtex: itemToBibtex(it)
  }
}

async function readJson(path: string): Promise<Record<string, unknown> | null> {
  try {
    return JSON.parse(await fs.readFile(path, 'utf8')) as Record<string, unknown>
  } catch {
    return null
  }
}

async function peek(root: string): Promise<StacksLibrary | null> {
  const f = await readJson(join(root, 'stacks.json'))
  if (!f || f.stacks !== 1) return null
  const items = await fs.readdir(join(root, 'items'), { withFileTypes: true }).catch(() => [])
  const fallback = /^library$/i.test(basename(root)) ? basename(dirname(root)) : basename(root)
  return {
    root,
    name: str(f.name) || fallback || 'Stacks',
    kind: f.kind === 'project' ? 'project' : 'main',
    count: items.filter((d) => d.isDirectory() && !d.name.startsWith('.')).length
  }
}

/** Where Stacks keeps its settings: the library it last had open and the main one. */
const settingsFile = (): string => join(app.getPath('appData'), 'Stacks', 'stacks-settings.json')

/** Every library OpenTex can see: the paper's own (its folder or <paper>/library) first, then Stacks' main, last-open and project libraries. */
export async function findLibraries(projectRoot?: string, settingsPath = settingsFile()): Promise<StacksLibrary[]> {
  const out: StacksLibrary[] = []
  const seen = new Set<string>()
  const tryAdd = async (root: string | undefined, here = false): Promise<void> => {
    if (!root) return
    const r = resolve(root)
    if (seen.has(r)) return
    seen.add(r)
    const lib = await peek(r)
    if (lib) out.push(here ? { ...lib, here } : lib)
  }
  if (projectRoot) {
    await tryAdd(join(projectRoot, 'library'), true)
    await tryAdd(projectRoot, true)
  }
  const s = await readJson(settingsPath)
  const main = str(s?.main)
  await tryAdd(main)
  await tryAdd(str(s?.last))
  const mf = main ? await readJson(join(main, 'stacks.json')) : null
  for (const p of Array.isArray(mf?.projects) ? (mf!.projects as unknown[]) : []) if (typeof p === 'string') await tryAdd(p)
  return out
}

/** Whether Stacks has ever run on this computer (its settings file exists). */
export async function stacksInstalled(settingsPath = settingsFile()): Promise<boolean> {
  return fs.access(settingsPath).then(() => true, () => false)
}

/** A library's papers (not ones an agent proposed and nobody accepted yet) and its collections. */
export async function readLibrary(root: string): Promise<{ papers: StacksPaper[]; collections: StacksCollection[] }> {
  const dirs = await fs.readdir(join(root, 'items'), { withFileTypes: true }).catch(() => [])
  const items = await Promise.all(
    dirs
      .filter((d) => d.isDirectory() && !d.name.startsWith('.'))
      .map(async (d) => {
        const text = await fs.readFile(join(root, 'items', d.name, 'item.json'), 'utf8').catch(() => null)
        return text === null ? null : parseItem(d.name, text)
      })
  )
  const papers = items.filter((i): i is Item => !!i && !i.proposedBy && !!i.title).map(toPaper)
  papers.sort((a, b) => b.added.localeCompare(a.added))
  const cj = await readJson(join(root, 'collections.json'))
  const list = Array.isArray(cj?.collections) ? (cj!.collections as unknown[]) : Array.isArray(cj) ? (cj as unknown as unknown[]) : []
  const collections = list
    .map((c) => (c && typeof c === 'object' ? (c as Record<string, unknown>) : null))
    .filter((c): c is Record<string, unknown> => !!c && typeof c.id === 'string' && typeof c.name === 'string')
    .map((c) => ({ id: c.id as string, name: c.name as string, parent: str(c.parent) || undefined, row: str(c.row) || undefined }))
  return { papers, collections }
}

export function registerStacksIpc(): void {
  // The renderer may only read a library this module found, not any folder it names.
  let known = new Set<string>()
  ipcMain.handle('stacks:libraries', async (_e, projectRoot?: string) => {
    const libs = await findLibraries(typeof projectRoot === 'string' ? projectRoot : undefined)
    known = new Set(libs.map((l) => l.root))
    return { installed: libs.length > 0 || (await stacksInstalled()), libraries: libs }
  })
  ipcMain.handle('stacks:read', async (_e, root: string) => {
    if (typeof root !== 'string' || !known.has(resolve(root))) throw new Error('That isn’t a Stacks library OpenTex found.')
    return readLibrary(resolve(root))
  })
}
