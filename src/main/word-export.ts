// LaTeX project -> Word (.docx), using Pandoc. The project's own files are never changed:
// OpenTex copies the .tex/.bib files to a temporary folder, marks where each comment goes, points
// \includegraphics at the right picture files, runs Pandoc there and saves the result.
import { BrowserWindow, dialog, ipcMain, IpcMainInvokeEvent, nativeImage, shell } from 'electron'
import { existsSync, promises as fs } from 'fs'
import { tmpdir } from 'os'
import { basename, delimiter, dirname, extname, join, relative, resolve, sep } from 'path'
import { findPandoc, pandocVersion, run } from './pandoc'
import type { Project } from './project'
import { markSettings, readDocx, sentIdOf, setText, text as docxText, withLineMarkers, writeDocx } from './docx'
import { lineMark } from '../shared/changes'
import { detectTex, latexmkDirs } from './tex'
import { loadSettings } from './settings'
import { liveBuildDir } from './live-preview'
import {
  type AuxData,
  type BibItem,
  type CiteContext,
  type PaperDesign,
  bibliographyTex,
  CITE_RE,
  citedKeys,
  finishDocx,
  group,
  labelWidth,
  listLabel,
  longDate,
  numericCsl,
  readAux,
  readBbl,
  readDesign,
  referenceDocx,
  replaceCitations
} from './word-style'

export interface ExportComment {
  file: string // project-relative path of the .tex file
  from: number // character offsets of the commented text in that file, as saved on disk
  to: number
  author: string
  date: string
  text: string
  replies: { author: string; date: string; text: string }[]
}

export interface WordExportResult {
  ok: boolean
  out: string
  log: string
  comments: number // placed in the Word file
  commentsMissed: number
  figures: number
  missingFigures: string[] // pictures Word can't show (not found, or a format that couldn't be converted)
  citations: 'text' | 'none' | 'no-bib'
  error?: string // plain-English reason when ok is false
  /** Send to Coworker only: what was sent, so a returned copy can be matched to the source (see SentRecord). */
  sent?: SentInfo
}

export interface ExportOptions {
  /** Send to Coworker: a hidden bookmark at the start of each prose line, Track Changes on, and this id stamped in the file. */
  send?: { id: string }
}

export interface SentInfo {
  /** Every .tex file of the paper, as it was on disk when sent (before any marker went in). */
  files: Record<string, string>
  /** Line marker n → where it went in files[file] (an offset in that original text). */
  lines: Record<string, { file: string; at: number }>
  /** How many line bookmarks made it into the Word file (some lines, e.g. ones Pandoc drops, lose theirs). */
  bookmarks: number
}

type Log = (line: string) => void

const SKIP_DIRS = new Set(['.git', 'node_modules', '.opentex', '.svn', '__pycache__'])
const COPY_EXT = /\.(tex|bib|tikz|pgf|ltx)$/i
const IMAGE_EXTS = ['', '.png', '.jpg', '.jpeg', '.pdf', '.eps', '.svg', '.gif', '.PNG', '.JPG', '.JPEG', '.PDF', '.EPS']

/** Every file worth copying (sources and bibliographies), as project-relative paths. */
async function sourceFiles(root: string): Promise<string[]> {
  const out: string[] = []
  const walk = async (dir: string, depth: number): Promise<void> => {
    if (depth > 8 || out.length > 3000) return
    for (const e of await fs.readdir(dir, { withFileTypes: true }).catch(() => [])) {
      if (e.name.startsWith('.')) continue
      const full = join(dir, e.name)
      if (e.isDirectory()) {
        if (!SKIP_DIRS.has(e.name)) await walk(full, depth + 1)
      } else if (COPY_EXT.test(e.name)) out.push(relative(root, full).split(sep).join('/'))
    }
  }
  await walk(root, 0)
  return out
}

// ---------- Placing comment markers in the copies ----------
// A comment becomes two plain-text markers (XQOTXS7QX ... XQOTXE7QX) that the Lua filter below
// turns into Word comment ranges. The markers must land in ordinary text: not inside math, a
// LaTeX comment, \verb, or the argument of a command like \cite or \label, so they're moved out
// of those first.

const mark = (kind: 'S' | 'E', n: number): string => `XQOTX${kind}${n}QX`

/** Spans of text where a marker must not go: math, % comments and \verb. */
export function noGoZones(text: string): [number, number][] {
  const zones: [number, number][] = []
  const re = /\\verb\*?(.)|\\\\|\\[$%()[\]]|\\begin\{(equation|align|gather|multline|eqnarray|displaymath|math|flalign|alignat)(\*?)\}|\$\$|\$|%/g
  let m: RegExpExecArray | null
  while ((m = re.exec(text))) {
    const a = m.index
    let b = -1
    const tok = m[0]
    if (m[1]) b = text.indexOf(m[1], a + tok.length) + 1 // \verb|...|
    else if (tok === '\\\\' || tok === '\\$' || tok === '\\%') continue
    else if (tok === '\\(') b = text.indexOf('\\)', a + 2) + 2
    else if (tok === '\\[') b = text.indexOf('\\]', a + 2) + 2
    else if (tok === '\\)' || tok === '\\]') continue
    else if (m[2]) {
      const end = `\\end{${m[2]}${m[3]}}`
      const i = text.indexOf(end, a + tok.length)
      b = i < 0 ? -1 : i + end.length
    } else if (tok === '$$') b = text.indexOf('$$', a + 2) + 2
    else if (tok === '$') {
      // the closing $, skipping \$
      let i = a + 1
      while ((i = text.indexOf('$', i)) >= 0 && text[i - 1] === '\\') i++
      b = i < 0 ? -1 : i + 1
    } else if (tok === '%') {
      const i = text.indexOf('\n', a)
      b = i < 0 ? text.length : i
    }
    if (b <= a) b = text.length // unclosed: to the end, so nothing goes in there
    zones.push([a, b])
    re.lastIndex = b
  }
  return zones
}

// Commands whose argument is ordinary text, so a comment may start or end inside it.
const TEXT_COMMANDS = new Set(
  'section subsection subsubsection paragraph subparagraph chapter part caption emph textbf textit textsl textsc textsf textrm textup textmd underline uline mbox title author textnormal'.split(' ')
)

/** The innermost unclosed `{` before p that belongs to a command with a non-text argument. */
function enclosingCommand(text: string, skip: Uint8Array, p: number): { start: number; end: number } | null {
  let depth = 0
  const floor = Math.max(0, p - 4000)
  for (let i = p - 1; i >= floor; i--) {
    if (skip[i]) continue // braces in math, % comments or \verb don't count
    const c = text[i]
    if (text[i - 1] === '\\' && (c === '{' || c === '}')) continue
    if (c === '}') depth++
    else if (c === '{') {
      if (depth > 0) {
        depth--
        continue
      }
      // Walk back over earlier [opt] and {arg} groups to the command name.
      let j = i
      for (;;) {
        while (j > 0 && /\s/.test(text[j - 1])) j--
        const close = text[j - 1]
        if (close !== ']' && close !== '}') break
        const open = close === ']' ? '[' : '{'
        let d = 0
        let k = j - 1
        for (; k >= floor; k--) {
          if (skip[k]) continue
          if (text[k] === close) d++
          else if (text[k] === open && --d === 0) break
        }
        if (k < floor) break
        j = k
      }
      const name = text.slice(Math.max(0, j - 40), j).match(/\\([A-Za-z@]+)\*?$/)
      if (!name) continue // a plain {group}: fine, keep looking outward
      if (TEXT_COMMANDS.has(name[1])) return null
      // Find where this command's arguments end.
      let end = i
      let d = 0
      for (; end < text.length; end++) {
        if (skip[end]) continue
        if (text[end] === '{' && text[end - 1] !== '\\') d++
        else if (text[end] === '}' && text[end - 1] !== '\\' && --d === 0) break
      }
      if (end >= text.length) return null // unbalanced braces: leave the spot alone
      end++
      while (end < text.length && (text[end] === '{' || text[end] === '[')) {
        const open = text[end]
        const close = open === '{' ? '}' : ']'
        let dd = 0
        for (; end < text.length; end++) {
          if (skip[end]) continue
          if (text[end] === open) dd++
          else if (text[end] === close && --dd === 0) break
        }
        end++
      }
      return { start: j - name[0].length, end: Math.min(end, text.length) }
    }
  }
  return null
}

/** Move a marker position out of places where it would break the LaTeX or get lost. */
export function safeSpot(text: string, zones: [number, number][], skip: Uint8Array, p: number, isEnd: boolean): number {
  for (let guard = 0; guard < 12; guard++) {
    const before = p
    // Not between a backslash and the character it escapes (\%, \&…), nor inside a command name,
    // nor between a command and its arguments.
    const name = text.slice(Math.max(0, p - 40), p).match(/\\[A-Za-z@]+$/)
    if (name && /[A-Za-z@{[*]/.test(text[p] ?? '')) p -= name[0].length
    else if (text[p - 1] === '\\' && !/\\\\$/.test(text.slice(Math.max(0, p - 2), p))) p--
    // A comment that starts at a heading or caption starts inside it, not in an empty paragraph before it.
    const head = isEnd ? null : text.slice(p, p + 40).match(/^\\(?:section|subsection|subsubsection|paragraph|chapter|caption)\*?\s*\{/)
    if (head) p += head[0].length
    const zone = zones.find(([a, b]) => p > a && p < b)
    if (zone) p = isEnd && text[zone[0]] !== '%' ? zone[1] : zone[0]
    const cmd = enclosingCommand(text, skip, p)
    if (cmd) p = isEnd ? cmd.end : cmd.start
    if (p === before) break
  }
  return p
}

/** Insert the markers for the comments in one file, and (Send to Coworker) the line markers, whose spots are already safe. */
export function insertMarkers(text: string, marks: { n: number; from: number; to: number }[], lines: { n: number; at: number }[] = []): string {
  const zones = noGoZones(text)
  const skip = new Uint8Array(text.length)
  for (const [a, b] of zones) skip.fill(1, a, b)
  const inserts: { at: number; s: string; order: number }[] = []
  for (const m of marks) {
    if (m.from < 0 || m.to > text.length || m.from > m.to) continue
    const from = safeSpot(text, zones, skip, m.from, false)
    const to = Math.max(from, safeSpot(text, zones, skip, m.to, true))
    inserts.push({ at: from, s: mark('S', m.n), order: 0 }, { at: to, s: mark('E', m.n), order: 1 })
  }
  // At one spot the text reads: comment ends, then the line marker, then comment starts.
  for (const l of lines) if (l.at >= 0 && l.at <= text.length) inserts.push({ at: l.at, s: lineMark(l.n), order: 0.5 })
  // Insert from the end so earlier offsets stay valid. At the same spot, ends go before starts.
  inserts.sort((a, b) => b.at - a.at || a.order - b.order)
  let out = text
  for (const ins of inserts) {
    // After a command name (\LaTeX|), an empty group keeps the marker from joining the name.
    const glue = /\\[A-Za-z@]+$/.test(out.slice(Math.max(0, ins.at - 40), ins.at)) ? '{}' : ''
    out = out.slice(0, ins.at) + glue + ins.s + out.slice(ins.at)
  }
  return out
}

// ---------- Line markers (Send to Coworker) ----------
// Each prose line of the paper's body gets a marker at its start (XQOTXL<n>QX), which the Lua
// filter turns into an empty, hidden Word bookmark (_ot<n>). When the copy comes back, the text
// between two bookmarks is compared with the source between the two spots, line by line.
// Markers go only where they can't change the document: never in the preamble, math, comments,
// verbatim, tables, pictures or the arguments of commands like \label; in a figure or table only
// inside the caption; in a heading or caption just after its opening brace; after \item.

/** Environments whose lines get no markers at all. */
const NO_LINE_ENVS = /^(tabular|tabularx|tabulary|tabu|longtable|longtabu|array|tikzpicture|pgfpicture|picture|circuitikz|forest|axis|verbatim|Verbatim|BVerbatim|LVerbatim|lstlisting|minted|alltt|comment|filecontents|thebibliography|algorithmic|algorithmicx|tcolorbox)\*?$/
/** Floats: only their caption lines get markers. */
const FLOAT_ENVS = /^(figure|table|wrapfigure|wraptable|sidewaysfigure|sidewaystable|SCfigure|SCtable|algorithm|subfigure|subtable|floatrow)\*?$/
/** A line starting with one of these isn't prose: no marker. */
const NOT_PROSE = new Set(
  ('begin end label centering raggedright raggedleft includegraphics maketitle tableofcontents listoffigures listoftables bibliography bibliographystyle ' +
    'printbibliography addbibresource newpage clearpage cleardoublepage pagebreak nopagebreak newline linebreak vspace vskip hspace hfill vfill usepackage ' +
    'documentclass newcommand renewcommand providecommand newenvironment renewenvironment def let gdef edef xdef setlength addtolength setcounter addtocounter ' +
    'stepcounter input include includeonly subfile import subimport appendix hline cline toprule midrule bottomrule small footnotesize scriptsize tiny large Large ' +
    'LARGE huge Huge normalsize par medskip bigskip smallskip frontmatter mainmatter backmatter title author date affiliation address email thanks keywords ' +
    'graphicspath bibitem nocite hypersetup pagestyle thispagestyle numberwithin theoremstyle newtheorem DeclareMathOperator captionsetup sisetup tikzset ' +
    'pgfplotsset FloatBarrier balance onecolumn twocolumn makeatletter makeatother setcitestyle addcontentsline phantomsection'
  ).split(' ')
)
const HEADING_START = /^\\(?:part|chapter|section|subsection|subsubsection|paragraph|subparagraph)\*?\s*(?:\[[^\]\n]*\])?\s*\{/
const CAPTION_START = /^\\caption\*?\s*(?:\[[^\]\n]*\])?\s*\{/
const ITEM_START = /^\\item\b\s*(?:\[[^\]\n]*\])?[ \t]*/

/** Ranges of \begin{…}…\end{…} environments whose names match. */
function envRanges(text: string, skip: Uint8Array, re: RegExp): [number, number][] {
  const out: [number, number][] = []
  const stack: { name: string; at: number }[] = []
  const tag = /\\(begin|end)\s*\{([^}\n]+)\}/g
  for (let m = tag.exec(text); m; m = tag.exec(text)) {
    if (skip[m.index]) continue
    const name = m[2].trim()
    if (m[1] === 'begin') stack.push({ name, at: m.index })
    else {
      const i = stack.map((e) => e.name).lastIndexOf(name)
      if (i < 0) continue
      const open = stack[i]
      stack.length = i
      if (re.test(name)) out.push([open.at, m.index + m[0].length])
    }
  }
  for (const open of stack) if (re.test(open.name)) out.push([open.at, text.length]) // unclosed: to the end
  return out
}

const inRanges = (ranges: [number, number][], p: number): boolean => ranges.some(([a, b]) => p >= a && p < b)

/** Marker spots in text between a and b (offsets in text), one per prose line at most. */
function spotsIn(text: string, a: number, b: number): number[] {
  const zones = noGoZones(text)
  const skip = new Uint8Array(text.length)
  for (const [x, y] of zones) skip.fill(1, x, y)
  const noLines = envRanges(text, skip, NO_LINE_ENVS)
  const floats = envRanges(text, skip, FLOAT_ENVS)
  const out: number[] = []
  for (let ls = a; ls < b; ) {
    const nl = text.indexOf('\n', ls)
    const le = Math.min(b, nl < 0 ? text.length : nl)
    let p = ls
    while (p < le && (text[p] === ' ' || text[p] === '\t')) p++
    ls = le + 1
    if (p >= le || text[p] === '\r' || text[p] === '%') continue
    // Inside math, a comment or \verb, or at the start of display math: no.
    const zone = zones.find(([x, y]) => p >= x && p < y)
    if (zone && (zone[0] < p || !/^(\$(?!\$)|\\\(|\\verb)/.test(text.slice(p, p + 6)))) continue
    if (inRanges(noLines, p)) continue
    const rest = text.slice(p, Math.min(le, p + 200))
    let spot = p
    const head = rest.match(HEADING_START) ?? rest.match(CAPTION_START)
    if (inRanges(floats, p) && !rest.match(CAPTION_START)) continue
    if (head) spot = p + head[0].length
    else if (ITEM_START.test(rest)) spot = p + rest.match(ITEM_START)![0].length
    else if (/^\\noindent\b\s*/.test(rest)) spot = p + rest.match(/^\\noindent\b\s*/)![0].length
    else {
      const cmd = rest.match(/^\\([A-Za-z@]+)/)
      if (cmd && NOT_PROSE.has(cmd[1])) continue
      if (/^(\\\\|[}&])/.test(rest)) continue
    }
    if (spot >= le || /[\s%}]/.test(text[spot]) || (skip[spot] && !/^(\$(?!\$)|\\\(|\\verb)/.test(text.slice(spot, spot + 6)))) continue
    // Not inside the argument of a command whose argument isn't text (\label{…}, \textcolor{red}{…}), except a footnote.
    const enclosing = enclosingCommand(text, skip, spot)
    if (enclosing && !/^\\footnote\b/.test(text.slice(enclosing.start, enclosing.start + 10))) continue
    if (!enclosing && safeSpot(text, zones, skip, spot, false) !== spot) continue
    out.push(spot)
  }
  return out
}

/**
 * Where Send to Coworker puts line markers: the prose lines of the paper's body (after
 * \begin{document}, and in the files \input or \include'd there), in reading order.
 * resolveInclude turns an \input argument into a project-relative path.
 */
export function lineSpots(texts: Map<string, string>, mainRel: string, resolveInclude: (name: string) => string): { file: string; at: number }[] {
  const out: { file: string; at: number }[] = []
  const seen = new Set<string>()
  const walk = (rel: string, depth: number): void => {
    if (seen.has(rel) || depth > 20) return
    const text = texts.get(rel)
    if (text === undefined || !rel.endsWith('.tex')) return
    seen.add(rel)
    const zones = noGoZones(text)
    const skip = new Uint8Array(text.length)
    for (const [x, y] of zones) skip.fill(1, x, y)
    // The body: after \begin{document} when the file has one (the main file, a subfile), else all of it.
    let a = 0
    let b = text.length
    for (const m of text.matchAll(/\\begin\s*\{document\}/g)) {
      if (skip[m.index!]) continue
      a = m.index! + m[0].length
      const end = [...text.matchAll(/\\end\s*\{document\}/g)].find((e) => !skip[e.index!] && e.index! > a)
      if (end) b = end.index!
      break
    }
    const spots = spotsIn(text, a, b)
    let i = 0
    for (const m of text.slice(0, b).matchAll(/\\(?:input|include|subfile)\s*\{([^}]+)\}/g)) {
      if (m.index! < a || skip[m.index!]) continue
      while (i < spots.length && spots[i] < m.index!) out.push({ file: rel, at: spots[i++] })
      walk(resolveInclude(m[1].trim()), depth + 1)
    }
    while (i < spots.length) out.push({ file: rel, at: spots[i++] })
  }
  walk(mainRel, 0)
  return out
}

// ---------- The Lua filter ----------
const luaString = (s: string): string =>
  '"' + s.replace(/[\\"]/g, (c) => '\\' + c).replace(/[\x00-\x1f]/g, (c) => '\\' + String(c.charCodeAt(0)).padStart(3, '0')) + '"'

/** A Word comment date: Word wants a full date-time. */
const wordDate = (d: string): string => (/^\d{4}-\d{2}-\d{2}$/.test(d) ? `${d}T00:00:00Z` : /^\d{4}-\d{2}-\d{2}T/.test(d) ? d : '')

function luaComments(comments: ExportComment[]): string {
  let id = 0
  const entries = comments.map((c, n) => {
    const parts = [{ author: c.author, date: c.date, text: c.text }, ...c.replies].map(
      (p) => `{ id = "${++id}", author = ${luaString(p.author || 'OpenTex')}, date = ${luaString(wordDate(p.date))}, text = ${luaString(p.text || '')} }`
    )
    return `  [${n + 1}] = { ${parts.join(', ')} }`
  })
  return `COMMENTS = {\n${entries.join(',\n')}\n}\n`
}

/** PAPER: what the filter needs to number things as the PDF does (see word-style.ts). */
function luaPaper(d: PaperDesign, aux: AuxData | null, bib: { key: string; label: string }[]): string {
  const off = d.hasChapters ? 1 : 0
  const eqLevel = d.eqWithin === 'chapter' ? (d.hasChapters ? 1 : null) : d.eqWithin === 'section' ? 1 + off : null
  const toc = aux
    ? `{\n${aux.toc.map((e) => `  { level = ${e.depth + off}${e.num !== null ? `, num = ${luaString(e.num)}` : ''}, title = ${luaString(e.title)} }`).join(',\n')}\n}`
    : 'nil'
  const labels = aux ? Object.entries(aux.labels).map(([k, v]) => `  [${luaString(k)}] = { num = ${luaString(v.num)}, kind = ${luaString(v.kind)} }`) : []
  return (
    `PAPER = {\n  kind = ${luaString(d.kind === 'report' ? 'report' : d.kind)}, chapters = ${d.hasChapters}, secnumdepth = ${d.secnumdepth}, eqLevel = ${eqLevel ?? 'nil'},\n` +
    `  refname = ${luaString(d.refname)}, abstractname = ${luaString(d.abstractname)},\n` +
    `  toc = ${toc},\n  labels = {\n${labels.join(',\n')}\n  },\n` +
    `  bib = { ${bib.map((b) => `{ key = ${luaString(b.key)}, label = ${luaString(b.label)} }`).join(', ')} }\n}\n`
  )
}

/** Each match of re outside zones (comments, verbatim, math) replaced. */
function replaceOutside(text: string, re: RegExp, fn: (m: RegExpExecArray) => string): string {
  const zones = noGoZones(text)
  return text.replace(re, (...args) => {
    const at = args[args.length - 2] as number
    if (zones.some(([a, b]) => at >= a && at < b)) return args[0] as string
    return fn(args as unknown as RegExpExecArray)
  })
}

/** The newest .aux of the paper (from a compile, or the live preview's last build), with the .aux
 *  files it \@input's spliced in, and the .bbl next to it. */
async function latexOutput(root: string, main: string): Promise<{ aux: string; bbl: string | null } | null> {
  const mainDir = dirname(main)
  const stem = basename(main).replace(/\.tex$/i, '')
  const dirs: { dir: string; base: string }[] = [
    { dir: mainDir, base: stem },
    { dir: liveBuildDir(root, mainDir), base: stem }
  ]
  // latexmk may put them in a build folder (.latexmkrc): ask it where.
  if (['latexmkrc', '.latexmkrc'].some((f) => existsSync(join(mainDir, f)) || existsSync(join(root, f)))) {
    const settings = await loadSettings()
    const tex = detectTex(settings.texPath)
    if (tex.binDir && tex.latexmk) {
      const d = await latexmkDirs(mainDir, basename(main), tex.binDir, settings.engine).catch(() => null)
      if (d) dirs.unshift({ dir: resolve(mainDir, d.auxDir), base: d.base })
    }
  }
  let best: { dir: string; base: string; at: number } | null = null
  for (const d of dirs) {
    const st = await fs.stat(join(d.dir, `${d.base}.aux`)).catch(() => null)
    if (st && st.size > 0 && (!best || st.mtimeMs > best.at)) best = { ...d, at: st.mtimeMs }
  }
  if (!best) return null
  const dir = best.dir
  const read = async (file: string, depth: number): Promise<string> => {
    const t = await fs.readFile(file, 'utf8').catch(() => '')
    if (depth > 4) return t
    let out = ''
    let last = 0
    for (const m of t.matchAll(/\\@input\{([^}]+)\}/g)) {
      out += t.slice(last, m.index) + (await read(resolve(dir, m[1]), depth + 1))
      last = m.index! + m[0].length
    }
    return out + t.slice(last)
  }
  // xr / xr-hyper: \externaldocument[prefix]{file} gives \ref{prefix<label>} the other document's numbers (a
  // supplement's "Figure S3"). LaTeX reads them from file.aux at each compile; so does the export, with the prefix.
  let external = ''
  const mainTex = (await fs.readFile(main, 'utf8').catch(() => '')).replace(/(^|[^\\])%.*$/gm, '$1')
  for (const m of mainTex.matchAll(/\\externaldocument\s*(?:\[([^\]]*)\])?\s*\{([^}]+)\}/g)) {
    const prefix = (m[1] ?? '').trim()
    const name = m[2].trim().replace(/\.(tex|aux)$/i, '')
    const other = await read(resolve(mainDir, `${name}.aux`), 1)
    for (const l of other.matchAll(/\\newlabel\s*(?=\{)/g)) {
      const label = group(other, l.index! + l[0].length)
      const value = label && group(other, label.end)
      if (value) external += `\\newlabel{${prefix}${label.body}}{${value.body}}\n`
    }
  }
  return {
    aux: (await read(join(dir, `${best.base}.aux`), 0)) + external,
    bbl: await fs.readFile(join(dir, `${best.base}.bbl`), 'utf8').catch(() => null)
  }
}

const FILTER = String.raw`
-- Written by OpenTex for one export; deleted afterwards.
-- 1. Comment markers -> Word comment ranges, line markers (Send to Coworker) -> hidden bookmarks.
-- 2. Heading, equation and reference numbers; the reference list.  3. Tidy up.  4. Paragraph styles.
local MARK = 'XQOTX([SEL])(%d+)QX'
local seenS, seenE = {}, {}
local partOf = {}
for n, parts in pairs(COMMENTS) do for _, p in ipairs(parts) do partOf[p.id] = n end end

local function lines(text)
  local out = pandoc.Inlines{}
  local first = true
  for line in (text .. '\n'):gmatch('(.-)\r?\n') do
    if not first then out:insert(pandoc.LineBreak()) end
    first = false
    out:extend(pandoc.Inlines(line))
  end
  return out
end

local function spans(kind, n)
  local out = pandoc.Inlines{}
  for _, p in ipairs(COMMENTS[n] or {}) do
    if kind == 'S' then
      local attrs = { author = p.author }
      if p.date ~= '' then attrs.date = p.date end
      out:insert(pandoc.Span(lines(p.text), pandoc.Attr(p.id, {'comment-start'}, attrs)))
    else
      out:insert(pandoc.Span({}, pandoc.Attr(p.id, {'comment-end'}, {})))
    end
  end
  return out
end

-- A line marker: an empty span with an id, which Pandoc writes as a hidden bookmark (_ot<n>).
local function isLine(el)
  return el.t == 'Span' and el.identifier:match('^ot%d+$') ~= nil and #el.content == 0
end

local function note(kind, n)
  if kind == 'L' then return pandoc.Inlines{ pandoc.Span({}, pandoc.Attr('ot' .. n)) } end
  if kind == 'S' then seenS[n] = true else seenE[n] = true end
  return spans(kind, n)
end

-- Headings get ids from their text, markers included ("xqotxl3qxmethods"): take the markers out.
local function headingIds(doc)
  local used = {}
  local function collect(el) if el.identifier ~= '' and not el.identifier:find('xqotx', 1, true) then used[el.identifier] = true end end
  doc:walk({ Header = collect, Div = collect, Span = collect })
  return doc:walk({
    Header = function(el)
      if not el.identifier:find('xqotx', 1, true) then return nil end
      local id = el.identifier:gsub('xqotx[sel]%d+qx', '')
      id = id:gsub('^[-_.]+', ''):gsub('[-_.]+$', '')
      if id == '' then id = 'section' end
      local base, k = id, 0
      while used[id] do k = k + 1 id = base .. '-' .. k end
      used[id] = true
      el.identifier = id
      return el
    end
  })
end

-- Split a piece of text at the markers; make(text) rebuilds the pieces in between.
local function split(s, make)
  if not s:find('XQOTX', 1, true) then return nil end
  local out = pandoc.Inlines{}
  local pos = 1
  while true do
    local a, b, kind, n = s:find(MARK, pos)
    if not a then break end
    if a > pos then out:insert(make(s:sub(pos, a - 1))) end
    out:extend(note(kind, tonumber(n)))
    pos = b + 1
  end
  if pos <= #s then out:insert(make(s:sub(pos))) end
  return out
end

-- Markers that ended up inside something without text (math, raw LaTeX): put them around it.
local function around(el, field)
  local s = el[field]
  if not s:find('XQOTX', 1, true) then return nil end
  local starts, ends = pandoc.Inlines{}, pandoc.Inlines{}
  el[field] = s:gsub(MARK, function(kind, n)
    if kind == 'E' then ends:extend(note(kind, tonumber(n))) else starts:extend(note(kind, tonumber(n))) end
    return ''
  end)
  local out = pandoc.Inlines{}
  out:extend(starts)
  out:insert(el)
  out:extend(ends)
  return out
end

local markers = {
  Str = function(el) return split(el.text, pandoc.Str) end,
  Code = function(el) return split(el.text, function(t) return pandoc.Code(t, el.attr) end) end,
  Math = function(el) return around(el, 'text') end,
  RawInline = function(el) return around(el, 'text') end,
  CodeBlock = function(el) el.text = el.text:gsub(MARK, '') return el end,
  RawBlock = function(el) el.text = el.text:gsub(MARK, '') return el end,
}

-- 2. The paper's numbers, as in the PDF (PAPER, written by OpenTex before this filter, says how).
-- Headings: from LaTeX's own table of contents in the .aux when it matches the headings here,
-- else counted the way the class counts them. Equations: "(1)" after each numbered one, which Word
-- doesn't add by itself. References (\ref, \eqref…): the numbers of those labels.
local NUMBERED = { equation = true, align = true, gather = true, multline = true, eqnarray = true, flalign = true, alignat = true }
local count = 0
local eqPrefix = nil
local labels = {} -- equation label -> number, as numbered here
local secnum = {} -- heading id -> number, as numbered here
local useAux = false

local function alph(n) local s = '' while n > 0 do local r = (n - 1) % 26 s = string.char(65 + r) .. s n = (n - 1) // 26 end return s end
local function roman(n)
  local vals = { {1000,'M'},{900,'CM'},{500,'D'},{400,'CD'},{100,'C'},{90,'XC'},{50,'L'},{40,'XL'},{10,'X'},{9,'IX'},{5,'V'},{4,'IV'},{1,'I'} }
  local s = '' for _, v in ipairs(vals) do while n >= v[1] do s = s .. v[2] n = n - v[1] end end return s
end

-- A heading's words, without comment and line marks.
local function plainText(ils)
  local clean = pandoc.Inlines(ils):walk({ Span = function(s)
    if s.classes:includes('comment-start') or s.classes:includes('comment-end') or isLine(s) then return {} end
  end })
  return pandoc.utils.stringify(clean)
end
local function norm(s)
  s = s:gsub('\\[%a@]+%*?', ''):gsub('\\.', '')
  return (s:lower():gsub('[^%l%d]', ''))
end
local function similar(a, b)
  if a == b then return true end
  local n = math.min(#a, #b, 12)
  return n > 0 and a:sub(1, n) == b:sub(1, n)
end

-- Which LaTeX number goes with each heading (false: none), or nil when the .aux doesn't fit.
local function alignToc(heads)
  if not PAPER.toc then return nil end
  local map, j = {}, 1
  for i, h in ipairs(heads) do
    if h.level >= 1 and not h.classes:includes('unnumbered') then
      local title, found = norm(plainText(h.content)), nil
      for k = j, math.min(#PAPER.toc, j + 8) do
        local e = PAPER.toc[k]
        if e.level == h.level and similar(e.title, title) then found = k break end
        if e.num then break end -- LaTeX numbered a heading that isn't here: the .aux is from another version
      end
      if not found then return nil end
      map[i] = PAPER.toc[found].num or false
      j = found + 1
    end
  end
  for k = j, #PAPER.toc do if PAPER.toc[k].num then return nil end end
  return map
end

local OFF = PAPER.chapters and 1 or 0
local counters = {}
local appendix = false

-- The number \ref shows, counted the way the class counts.
local function computed(level)
  local c = counters
  local top = c[1] or 0
  top = appendix and alph(top) or ((PAPER.kind == 'ieee' or PAPER.kind == 'revtex') and roman(top) or tostring(top))
  local r = top
  if PAPER.kind == 'ieee' then
    if level >= 2 then r = r .. '-' .. alph(c[2] or 0) end
    if level >= 3 then r = r .. tostring(c[3] or 0) end
    if level >= 4 then r = r .. alph(c[4] or 0):lower() end
  else
    for l = 2, level do r = r .. '.' .. ((PAPER.kind == 'revtex' and l == 2) and alph(c[l] or 0) or tostring(c[l] or 0)) end
  end
  return r
end

-- The number as the heading shows it ("2", "II.", "A.", "1)").
local function shown(level, ref)
  local k = PAPER.kind
  if k == 'ieee' or k == 'revtex' then
    local close = (k == 'ieee' and level >= 3) and ')' or '.'
    if level == 1 then return ref .. '.' end
    if level == 2 then return (ref:match('(%u+)$') or ref) .. '.' end
    if level == 3 then return (ref:match('(%d+)$') or ref) .. close end
    return (ref:match('(%l+)$') or ref) .. close
  elseif k == 'ams' then return ref .. '.' end
  return ref
end

local function numberHeader(h, ref)
  local ils = pandoc.Inlines{}
  if PAPER.chapters and h.level == 1 then
    ils:insert(pandoc.Str((appendix and 'Appendix' or 'Chapter') .. '\u{a0}' .. ref))
    ils:insert(pandoc.LineBreak())
  else
    ils:insert(pandoc.Str(shown(h.level, ref)))
    if PAPER.kind == 'article' or PAPER.kind == 'report' then ils:insert(pandoc.Str('\u{2003}')) else ils:insert(pandoc.Space()) end
  end
  ils:extend(h.content)
  h.content = ils
end

-- Split at \\ that isn't inside braces or a nested environment.
local function rows(body)
  local out, depth, env, start, i = {}, 0, 0, 1, 1
  while i <= #body do
    local c = body:sub(i, i)
    if c == '\\' then
      local nxt = body:sub(i + 1, i + 1)
      if nxt == '\\' and depth == 0 and env == 0 then
        out[#out + 1] = body:sub(start, i - 1)
        start = i + 2
        i = i + 2
      elseif body:sub(i, i + 6) == '\\begin{' then env = env + 1 i = i + 7
      elseif body:sub(i, i + 4) == '\\end{' then env = env - 1 i = i + 5
      else i = i + 2 end
    else
      if c == '{' then depth = depth + 1 elseif c == '}' then depth = depth - 1 end
      i = i + 1
    end
  end
  out[#out + 1] = body:sub(start)
  return out
end

local function numberRow(row, all)
  if all and row:match('^%s*$') then return row, {} end
  local tag = row:match('\\tag%*?%s*(%b{})')
  local skip = row:find('\\nonumber', 1, true) or row:find('\\notag', 1, true)
  local labs = {}
  for l in row:gmatch('\\label%s*(%b{})') do labs[#labs + 1] = l:sub(2, -2) end
  local num
  if tag then num = tag:sub(2, -2)
  elseif not skip then
    count = count + 1
    num = (eqPrefix and (eqPrefix .. '.') or '') .. count
    -- LaTeX's own number for this equation, when the .aux fits.
    local aux = useAux and labs[1] and PAPER.labels[labs[1]]
    if aux then
      num = aux.num
      -- Follow LaTeX's numbering from here: "2.3" sets the prefix and the count, "7" the count.
      local p, n = num:match('^(.-)[%.%-](%d+)$')
      if p and p ~= '' then eqPrefix = p count = tonumber(n)
      elseif num:match('^%d+$') then eqPrefix = nil count = tonumber(num) end
    end
  end
  if num then for _, l in ipairs(labs) do labels[l] = num end end
  row = row:gsub('\\label%s*%b{}', ''):gsub('\\tag%*?%s*%b{}', ''):gsub('\\nonumber', ''):gsub('\\notag', '')
  if num then row = row:gsub('%s*$', '') .. ' \\qquad (' .. num .. ')' end
  return row, labs
end

local function numberMath(el)
  if el.mathtype ~= 'DisplayMath' then return nil end
  local t = el.text
  local env, star = t:match('^%s*\\begin{(%a+)(%*?)}')
  if not env or not NUMBERED[env] or star == '*' then
    el.text = t:gsub('\\label%s*%b{}', '')
    return el, false
  end
  local head = t:match('^%s*\\begin{' .. env .. '}')
  if env == 'alignat' then head = t:match('^%s*\\begin{alignat}%s*%b{}') or head end
  local tail = '\\end{' .. env .. '}'
  local stop = t:find(tail, #head + 1, true)
  if not stop then return nil end
  local body = t:sub(#head + 1, stop - 1)
  local ids = {}
  if env == 'equation' or env == 'multline' then
    local whole, labs = numberRow(body, false)
    body = whole
    ids = labs
  else
    local parts = rows(body)
    for k, row in ipairs(parts) do
      local r, labs = numberRow(row, true)
      parts[k] = r
      for _, l in ipairs(labs) do ids[#ids + 1] = l end
    end
    body = table.concat(parts, '\\\\')
  end
  el.text = head .. body .. tail .. t:sub(stop + #tail)
  -- A bookmark for each label, so the equation's references link to it in Word.
  local out = el
  for _, l in ipairs(ids) do out = pandoc.Span({ out }, pandoc.Attr(l)) end
  return out, false -- don't number it again inside the span
end

local function fixRef(el)
  local kind = el.attributes['reference-type']
  local key = el.attributes['reference'] or ''
  if not kind then return nil end
  local aux = useAux and PAPER.labels[key]
  local num = (aux and aux.num) or labels[key] or secnum[key]
  if not num then return nil end
  local isEq = labels[key] ~= nil or (aux and aux.kind == 'equation')
  if kind == 'eqref' then el.content = { pandoc.Str('(' .. num .. ')') }
  elseif kind == 'ref' then el.content = { pandoc.Str(num) }
  elseif isEq then el.content = { pandoc.Str('Equation\u{a0}' .. num) }
  else
    -- \autoref, \cref: keep Pandoc's word ("Section", "Figure"…) and put LaTeX's number in.
    local last = nil
    for i, x in ipairs(el.content) do if x.t == 'Str' and x.text:match('%d') then last = i end end
    if last then el.content[last] = pandoc.Str(num) else return nil end
  end
  return el
end

-- The reference list made from LaTeX's .bbl: a heading, then each entry with its label and a
-- bookmark (ref-<key>) the citations link to.
local function bibliography(doc)
  return doc:walk({ Div = function(div)
    -- A list made by citeproc (when LaTeX's can't be used): a tab after the label, for the hanging indent.
    if div.classes:includes('csl-entry') then
      for _, b in ipairs(div.content) do
        local c = (b.t == 'Para' or b.t == 'Plain') and b.content
        if c and c[1] and c[1].t == 'Str' and (c[1].text:match('^%[[^%]]+%]$') or c[1].text:match('^%d+%.$')) and c[2] and c[2].t == 'Space' then c[2] = pandoc.Str('\t') end
      end
      return div
    end
    if not div.classes:includes('otbibliography') then return nil end
    local out = pandoc.Blocks{}
    out:insert(pandoc.Header(1, pandoc.Inlines(PAPER.refname), pandoc.Attr('references', { 'unnumbered' })))
    for _, b in ipairs(div.content) do
      local first = (b.t == 'Para' or b.t == 'Plain') and b.content[1]
      local n = first and first.t == 'Str' and first.text:match('^XQOTXB(%d+)QX$')
      local item = n and PAPER.bib[tonumber(n)]
      if item then
        local rest = pandoc.Inlines{}
        for k = 2, #b.content do rest:insert(b.content[k]) end
        while rest[1] and (rest[1].t == 'Space' or rest[1].t == 'SoftBreak') do rest:remove(1) end
        local ils = pandoc.Inlines{ pandoc.Span(item.label ~= '' and { pandoc.Str(item.label) } or {}, pandoc.Attr('ref-' .. item.key)) }
        if item.label ~= '' then ils:insert(pandoc.Str('\t')) end
        ils:extend(rest)
        out:insert(pandoc.Div({ pandoc.Para(ils) }, pandoc.Attr('', {}, { { 'custom-style', 'Bibliography' } })))
      elseif b.t ~= 'Para' or #b.content > 0 then
        out:insert(b)
      end
    end
    return out
  end })
end

-- IEEE: "Abstract—" and "Index Terms—" run into their text, in the body (not as a titled block).
local function ieeeFront(doc)
  if PAPER.kind ~= 'ieee' then return doc end
  local function runIn(blocks, label)
    local first = blocks[1]
    if first and (first.t == 'Para' or first.t == 'Plain') then
      local c = pandoc.Inlines{ pandoc.Emph({ pandoc.Str(label) }), pandoc.Str('—') }
      c:extend(first.content)
      first.content = c
    end
    return pandoc.Div(blocks, pandoc.Attr('', {}, { { 'custom-style', 'Abstract' } }))
  end
  local ab = doc.meta.abstract
  if ab then
    local blocks = pandoc.utils.type(ab) == 'Inlines' and pandoc.Blocks{ pandoc.Para(ab) } or pandoc.Blocks(ab)
    doc.blocks:insert(1, runIn(blocks, PAPER.abstractname))
    doc.meta.abstract = nil
  end
  return doc:walk({ Div = function(d)
    if d.classes:includes('IEEEkeywords') then return runIn(d.content, 'Index Terms') end
  end })
end

local function layout(doc)
  doc = bibliography(doc)
  doc = ieeeFront(doc)
  if PAPER.kind == 'ieee' then doc.meta.date = nil end -- IEEEtran's title block has no date
  local heads = {}
  doc:walk({ Header = function(h) heads[#heads + 1] = h end })
  local map = alignToc(heads)
  useAux = map ~= nil
  local i = 0
  doc = doc:walk({
    traverse = 'topdown',
    Div = function(d)
      if d.classes:includes('otappendix') or d.classes:includes('appendices') then
        if not appendix then appendix = true counters[1] = 0 end
      end
    end,
    Header = function(h)
      i = i + 1
      if h.level < 1 or h.classes:includes('unnumbered') then return nil end
      local ref
      if map then ref = map[i] or nil
      elseif h.level - OFF <= PAPER.secnumdepth and h.level - OFF >= 0 then
        counters[h.level] = (counters[h.level] or 0) + 1
        for l = h.level + 1, 9 do counters[l] = 0 end
        ref = computed(h.level)
      end
      if not ref then return nil end
      if h.identifier ~= '' then secnum[h.identifier] = ref end
      if PAPER.eqLevel then
        if h.level == PAPER.eqLevel then eqPrefix = ref count = 0 elseif h.level < PAPER.eqLevel then eqPrefix = nil count = 0 end
      end
      numberHeader(h, ref)
      return h
    end,
    Math = numberMath
  })
  doc = doc:walk({ Link = fixRef })
  return doc:walk({ Div = function(d) if d.classes:includes('otappendix') then return {} end end })
end

-- A comment whose end marker was lost becomes a comment at one spot; a lone end is dropped.
local function tidy(doc)
  local placed, missed = 0, 0
  for n, _ in pairs(COMMENTS) do
    if seenS[n] then placed = placed + 1 else missed = missed + 1 end
  end
  io.stderr:write('OPENTEX-COMMENTS ' .. placed .. ' ' .. missed .. '\n')
  doc = doc:walk({
    Inlines = function(ils)
      local out = pandoc.Inlines{}
      local changed = false
      for i, el in ipairs(ils) do
        local n = el.t == 'Span' and partOf[el.identifier]
        if n and el.classes:includes('comment-end') and not seenS[n] then
          changed = true
        else
          out:insert(el)
          if n and el.classes:includes('comment-start') and not seenE[n] then
            local nextEl = ils[i + 1]
            local lastOfThread = not (nextEl and nextEl.t == 'Span' and partOf[nextEl.identifier] == n and nextEl.classes:includes('comment-start'))
            if lastOfThread then out:extend(spans('E', n)) changed = true end
          end
        end
      end
      if changed then return out end
    end
  })
  -- A paragraph holding nothing but comment marks (a comment that starts just before a figure,
  -- say) would show as an empty line in Word: move the marks into the next paragraph.
  -- A paragraph holding only line markers (a line Pandoc turned into nothing) is dropped.
  local function onlyMarks(b)
    if b.t ~= 'Para' and b.t ~= 'Plain' then return false end
    local any = false
    for _, el in ipairs(b.content) do
      if el.t == 'Span' and (partOf[el.identifier] or isLine(el)) then any = true
      elseif el.t ~= 'Space' and el.t ~= 'SoftBreak' then return false end
    end
    return any
  end
  return doc:walk({
    Blocks = function(blocks)
      local out = pandoc.Blocks{}
      local carry = nil
      for _, b in ipairs(blocks) do
        if onlyMarks(b) then
          for _, el in ipairs(b.content) do
            if el.t == 'Span' and partOf[el.identifier] then
              carry = carry or pandoc.Inlines{}
              carry:insert(el)
            end
          end
        else
          if carry and (b.t == 'Para' or b.t == 'Plain' or b.t == 'Header') then
            local c = pandoc.Inlines{}
            c:extend(carry)
            c:extend(b.content)
            b.content = c
          elseif carry then
            out:insert(pandoc.Para(carry))
          end
          carry = nil
          out:insert(b)
        end
      end
      if carry then out:insert(pandoc.Para(carry)) end
      return out
    end
  })
end

-- 4. Paragraph styles as LaTeX indents: text that continues a paragraph after a display equation
-- isn't indented, a new paragraph is (Pandoc's Word writer gets both wrong), and each equation gets
-- its own spaced, centred paragraph.
local function isDisplay(el)
  if el.t == 'Math' then return el.mathtype == 'DisplayMath' end
  if el.t == 'Span' and #el.content == 1 then return isDisplay(el.content[1]) end
  return false
end
local function isMark(el)
  return (el.t == 'Span' and (partOf[el.identifier] ~= nil or isLine(el))) or el.t == 'Space' or el.t == 'SoftBreak' or el.t == 'LineBreak'
end
local function onlyMarkInlines(ils)
  for _, el in ipairs(ils) do if not isMark(el) then return false end end
  return true
end
local function trim(ils)
  while ils[1] and (ils[1].t == 'Space' or ils[1].t == 'SoftBreak') do ils:remove(1) end
  while #ils > 0 and (ils[#ils].t == 'Space' or ils[#ils].t == 'SoftBreak') do ils:remove(#ils) end
  return ils
end
local function styled(b, name) return pandoc.Div({ b }, pandoc.Attr('', {}, { { 'custom-style', name } })) end
local function plainDiv(d)
  if d.attributes['custom-style'] or d.identifier == 'refs' then return false end
  for _, c in ipairs({ 'references', 'csl-bib-body', 'csl-entry' }) do if d.classes:includes(c) then return false end end
  return true
end

local function styleBlocks(blocks, prev)
  local out = pandoc.Blocks{}
  for _, b in ipairs(blocks) do
    if b.t == 'Para' then
      local hasMath = false
      for _, el in ipairs(b.content) do if isDisplay(el) then hasMath = true break end end
      if not hasMath then
        out:insert((prev == nil or prev == 'head') and b or styled(b, 'Body Text'))
        prev = 'para'
      else
        local pieces, cur = {}, pandoc.Inlines{}
        for _, el in ipairs(b.content) do
          if isDisplay(el) then
            pieces[#pieces + 1] = { math = false, ils = cur }
            pieces[#pieces + 1] = { math = true, ils = pandoc.Inlines{ el } }
            cur = pandoc.Inlines{}
          else cur:insert(el) end
        end
        pieces[#pieces + 1] = { math = false, ils = cur }
        -- Comment and line marks alone between equations go into the next piece of text (or the last).
        local kept, carry = {}, pandoc.Inlines{}
        for _, p in ipairs(pieces) do
          if not p.math and onlyMarkInlines(p.ils) then
            for _, el in ipairs(p.ils) do if el.t == 'Span' then carry:insert(el) end end
          else
            if not p.math and #carry > 0 then
              local c = pandoc.Inlines{}
              c:extend(carry)
              c:extend(p.ils)
              p.ils = c
              carry = pandoc.Inlines{}
            end
            kept[#kept + 1] = p
          end
        end
        if #carry > 0 then
          local host = nil
          for k = #kept, 1, -1 do if not kept[k].math then host = kept[k] break end end
          if host then host.ils:extend(carry) else kept[#kept + 1] = { math = false, ils = carry } end
        end
        for k, p in ipairs(kept) do
          local para = pandoc.Para(trim(p.ils))
          if p.math then
            out:insert(styled(para, 'Display Math'))
            prev = 'math'
          else
            if k > 1 and kept[k - 1].math then out:insert(styled(para, 'First Paragraph'))
            elseif prev == nil or prev == 'head' then out:insert(para)
            else out:insert(styled(para, 'Body Text')) end
            prev = 'para'
          end
        end
      end
    elseif b.t == 'Div' and plainDiv(b) then
      b.content = styleBlocks(b.content, prev)
      out:insert(b)
      prev = 'other'
    else
      out:insert(b)
      prev = b.t == 'Header' and 'head' or 'other'
    end
  end
  return out
end

local function paragraphs(doc)
  doc.blocks = styleBlocks(doc.blocks, nil)
  return doc
end

return { { Pandoc = headingIds }, markers, { Pandoc = layout }, { Pandoc = tidy }, { Pandoc = paragraphs } }
`

// ---------- Tables ----------
/** Pandoc misreads some table code (the kind its own Word import writes): simplify it in the copy. */
function simplifyTables(text: string): string {
  return (
    text
      // >{\raggedright\arraybackslash}p{…} makes Pandoc drop every cell after the first in a row.
      .replace(/>\{\\(?:raggedright|raggedleft|centering)\\arraybackslash\}/g, '')
      // p{(\linewidth - 2\tabcolsep) * \real{0.42}} -> p{0.42\linewidth}
      .replace(/p\{\([^{}]*\)\s*\*\s*\\real\{([\d.]+)\}\}/g, 'p{$1\\linewidth}')
      // A longtable's repeated page header would show up as a second header row.
      .replace(/\\endfirsthead[\s\S]*?\\endhead/g, '\\endhead')
  )
}

// ---------- Figures ----------
/** \graphicspath{{figures/}{img/}} folders, absolute. */
function graphicsPaths(texts: string[], mainDir: string): string[] {
  const out: string[] = []
  for (const t of texts) {
    for (const m of t.matchAll(/^[^%\n]*\\graphicspath\s*\{((?:\s*\{[^}]*\})+)\s*\}/gm)) {
      for (const g of m[1].matchAll(/\{([^}]*)\}/g)) out.push(resolve(mainDir, g[1].trim()))
    }
  }
  return out
}

/** Find the picture file LaTeX would use for \includegraphics{name}. */
function findImage(name: string, dirs: string[]): string | null {
  for (const dir of dirs) for (const ext of IMAGE_EXTS) {
    const p = resolve(dir, name + ext)
    if (ext === '' && !extname(name)) continue
    if (existsSync(p)) return p
  }
  return null
}

/** Word can't show PDF or EPS pictures: turn them into PNG. The system's thumbnail maker does it on
 *  macOS; Windows has none for PDFs unless Adobe Reader is installed, so then use the Ghostscript
 *  that comes with TeX Live and TinyTeX on Windows (rungs). */
async function toPng(src: string, dest: string): Promise<boolean> {
  try {
    const img = await nativeImage.createThumbnailFromPath(src, { width: 2000, height: 2000 })
    if (!img.isEmpty()) {
      await fs.writeFile(dest, img.toPNG())
      return true
    }
  } catch {
    /* no thumbnail maker for this file type: try Ghostscript */
  }
  const binDir = detectTex((await loadSettings()).texPath).binDir
  const gs = binDir && [join(binDir, process.platform === 'win32' ? 'rungs.exe' : 'rungs')].find((p) => existsSync(p))
  if (!gs) return false
  const r = await run(gs, ['-q', '-dSAFER', '-dBATCH', '-dNOPAUSE', '-sDEVICE=png16m', '-r220', '-dTextAlphaBits=4', '-dGraphicsAlphaBits=4', '-dFirstPage=1', '-dLastPage=1', '-dEPSCrop', `-sOutputFile=${dest}`, src])
  return r.code === 0 && existsSync(dest)
}

// ---------- The export ----------
export async function exportWord(project: Project, mainFile: string, out: string, comments: ExportComment[], log: Log, opts: ExportOptions = {}): Promise<WordExportResult> {
  const result: WordExportResult = { ok: false, out, log: '', comments: 0, commentsMissed: comments.length, figures: 0, missingFigures: [], citations: 'none' }
  const pandoc = await findPandoc()
  if (!pandoc) return { ...result, error: 'Pandoc isn’t installed, so OpenTex can’t make Word files yet.' }
  const version = (await pandocVersion(pandoc)) ?? '0'
  const modern = Number(version.split('.')[0]) >= 3 // Lua filter features used below
  if (opts.send && !modern) return { ...result, error: `Sending a copy for review needs Pandoc 3 or newer (this computer has Pandoc ${version}). Install the newest Pandoc from pandoc.org, then try again.` }
  const main = project.abs(mainFile)
  if (!existsSync(main)) return { ...result, error: `The main file (${mainFile}) can’t be found.` }
  const tmp = await fs.mkdtemp(join(tmpdir(), 'opentex-export-'))
  try {
    log('Collecting the paper’s files…')
    const root = project.root
    const mirror = join(tmp, 'project')
    const rels = await sourceFiles(root)
    const texts = new Map<string, string>()
    for (const rel of rels) {
      const text = await fs.readFile(join(root, rel), 'utf8').catch(() => null)
      if (text !== null) texts.set(rel, text)
    }
    const original = new Map(texts)
    const mainRel = relative(root, main).split(sep).join('/')
    const includePath = (name: string): string => {
      const base = relative(root, resolve(dirname(main), name)).split(sep).join('/')
      return /\.tex$/i.test(base) ? base : `${base}.tex`
    }

    // Send to Coworker: a marker at the start of each prose line.
    const lineMarks = new Map<string, { n: number; at: number }[]>()
    const sentLines: Record<string, { file: string; at: number }> = {}
    if (opts.send) {
      lineSpots(texts, mainRel, includePath).forEach((spot, i) => {
        sentLines[String(i + 1)] = spot
        lineMarks.set(spot.file, [...(lineMarks.get(spot.file) ?? []), { n: i + 1, at: spot.at }])
      })
    }

    // Comments: mark their places in the copies.
    if (modern) {
      const byFile = new Map<string, { n: number; from: number; to: number }[]>()
      comments.forEach((c, i) => {
        if (!texts.has(c.file)) return
        byFile.set(c.file, [...(byFile.get(c.file) ?? []), { n: i + 1, from: c.from, to: c.to }])
      })
      for (const rel of new Set([...byFile.keys(), ...lineMarks.keys()])) texts.set(rel, insertMarkers(texts.get(rel)!, byFile.get(rel) ?? [], lineMarks.get(rel)))
    }

    for (const [rel, text] of texts) if (rel.endsWith('.tex') && /\\begin\{(longtable|tabular)/.test(text)) texts.set(rel, simplifyTables(text))

    // Figures: copy each picture to a short path and point \includegraphics at it.
    const mainDir = dirname(main)
    const all = [...texts.values()]
    const dirs = [mainDir, ...graphicsPaths(all, mainDir), root]
    const imgDir = join(tmp, 'img')
    await fs.mkdir(imgDir, { recursive: true })
    const done = new Map<string, string | null>() // source picture -> copy (null: unusable)
    // Only the files this paper includes: another document in the folder (a supplement, say) has
    // its own figures, which shouldn't be converted, counted or reported missing here.
    const inPaper = new Set<string>()
    const visit = (rel: string): void => {
      if (inPaper.has(rel) || !texts.has(rel)) return
      inPaper.add(rel)
      const text = texts.get(rel)!.replace(/(^|[^\\])%.*$/gm, '$1')
      for (const m of text.matchAll(/\\(?:input|include|subfile)\s*\{([^}]+)\}/g)) {
        const name = m[1].trim()
        const base = relative(root, resolve(mainDir, name)).split(sep).join('/')
        visit(/\.tex$/i.test(base) ? base : `${base}.tex`)
      }
    }
    visit(mainRel)
    for (const [rel, text] of texts) {
      if (!rel.endsWith('.tex') || !inPaper.has(rel)) continue
      const re = /\\includegraphics(\s*\[[^\]]*\])?\s*\{([^}]*)\}/g
      let next = ''
      let last = 0
      for (let m = re.exec(text); m; m = re.exec(text)) {
        const name = m[2].trim().replace(/^"(.*)"$/, '$1')
        let src = findImage(name, [...dirs, join(root, dirname(rel))])
        // For a PDF or EPS picture, a PNG or JPEG of the same name next to it is the better choice.
        const raster = src && /\.(pdf|eps)$/i.test(src) ? ['.png', '.jpg', '.jpeg'].map((x) => src!.replace(/\.(pdf|eps)$/i, x)).find((p) => existsSync(p)) : undefined
        if (raster) src = raster
        let copy: string | null = null
        if (src && done.has(src)) copy = done.get(src)!
        else if (src) {
          const ext = extname(src).toLowerCase()
          const dest = join(imgDir, `fig${done.size + 1}${ext === '.pdf' || ext === '.eps' ? '.png' : ext}`)
          copy = ext === '.pdf' || ext === '.eps' ? ((await toPng(src, dest)) ? dest : null) : await fs.copyFile(src, dest).then(() => dest, () => null)
          done.set(src, copy)
        }
        if (!copy) result.missingFigures.push(src ? relative(root, src).split(sep).join('/') : name)
        next += text.slice(last, m.index) + `\\includegraphics${m[1] ?? ''}{${(copy ?? name).split(sep).join('/')}}`
        last = m.index + m[0].length
      }
      if (last) texts.set(rel, next + text.slice(last))
    }
    result.figures = new Set([...done.values()].filter(Boolean)).size
    result.missingFigures = [...new Set(result.missingFigures)]

    // The paper's look, from its preamble (and the files that preamble \input's).
    const mainOrig = original.get(mainRel) ?? ''
    const beginAt = mainOrig.search(/\\begin\s*\{document\}/)
    let preamble = beginAt < 0 ? mainOrig : mainOrig.slice(0, beginAt)
    for (const m of preamble.replace(/(^|[^\\])%.*$/gm, '$1').matchAll(/\\(?:input|include)\s*\{([^}]+)\}/g)) preamble += '\n' + (original.get(includePath(m[1].trim())) ?? '')
    const paperRels = [...inPaper].filter((r) => r.endsWith('.tex'))
    const paperTexts = paperRels.map((r) => original.get(r) ?? '')
    const bodyText = (beginAt < 0 ? '' : mainOrig.slice(beginAt)) + '\n' + paperRels.filter((r) => r !== mainRel).map((r) => original.get(r) ?? '').join('\n')
    const design = readDesign(preamble, bodyText)
    const edit = (fn: (text: string, rel: string) => string): void => {
      for (const rel of paperRels) if (texts.has(rel)) texts.set(rel, fn(texts.get(rel)!, rel))
    }

    // What LaTeX wrote at the last compile: heading and label numbers, citation labels, the reference list.
    const latex = modern ? await latexOutput(root, main) : null
    const aux = latex ? readAux(latex.aux) : null

    // Citations: the .bib files the paper names, or else any in the project.
    const named: string[] = []
    for (const t of all) {
      for (const m of t.matchAll(/^[^%\n]*\\(?:bibliography|addbibresource)\s*(?:\[[^\]]*\])?\s*\{([^}]*)\}/gm)) {
        for (const b of m[1].split(',')) {
          const p = resolve(mainDir, b.trim().endsWith('.bib') ? b.trim() : `${b.trim()}.bib`)
          if (b.trim() && existsSync(p)) named.push(p)
        }
      }
    }
    const bibs = named.length ? [...new Set(named)] : rels.filter((r) => r.endsWith('.bib')).map((r) => join(root, r))
    const cites = paperTexts.some((t) => /\\[A-Za-z]*cite[A-Za-z]*\*?\s*[[{]/.test(t.replace(/(^|[^\\])%.*$/gm, '$1')))
    // As the PDF has them when LaTeX's own labels and list cover every citation; else formatted from
    // the .bib files by Pandoc (citeproc); else, with no .bib file either, the keys in brackets.
    const keys = citedKeys(paperTexts, noGoZones)
    const manualRel = paperRels.find((r) => /^[^%\n]*\\begin\s*\{thebibliography\}/m.test(original.get(r) ?? ''))
    const listFrom = (t: string | null | undefined): BibItem[] | null => (t ? (readBbl(t)?.items ?? null) : null)
    let items: BibItem[] | null = null
    let ctx: CiteContext | null = null
    if (modern && design.cite.pkg !== 'biblatex') {
      const list = listFrom(latex?.bbl) ?? listFrom(manualRel ? original.get(manualRel) : null)
      const listed = new Set(list?.map((it) => it.key))
      if (aux && list && [...keys].every((k) => aux.bibcite[k] && listed.has(k))) {
        items = list
        ctx = { style: design.cite, bib: aux.bibcite }
      } else if (!aux && manualRel && list && [...keys].every((k) => listed.has(k))) {
        // A reference list written in the paper, never compiled: numbered in order.
        items = list
        ctx = { style: { ...design.cite, mode: 'numeric' }, bib: Object.fromEntries(list.map((it, i) => [it.key, { num: it.label ?? String(i + 1), year: '', short: '', long: '' }])) }
      }
    }
    const useCiteproc = !items && cites && bibs.length > 0
    result.citations = !cites ? 'none' : items || useCiteproc ? 'text' : 'no-bib'
    let bibLabels: { key: string; label: string }[] = []
    if (items && ctx) {
      const c = ctx
      bibLabels = items.map((it, i) => ({ key: it.key, label: listLabel(c.bib[it.key]?.num ?? it.label ?? String(i + 1), c.style) }))
      const widest = bibLabels.reduce((w, b) => (b.label.length > w.length ? b.label : w), '')
      design.bibHang = c.style.mode === 'authoryear' ? design.size : labelWidth(widest, design)
      edit((t) => replaceCitations(t, noGoZones(t), c))
      // The reference list where \bibliography{…} (or a thebibliography of the paper's own) was.
      const block = bibliographyTex(items)
      let placed = false
      edit((t) => {
        let out = t.replace(/^([^%\n]*?)\\begin\s*\{thebibliography\}[\s\S]*?\\end\s*\{thebibliography\}/m, (_, pre: string) => {
          if (placed) return pre
          placed = true
          return pre + block
        })
        out = out.replace(/^([^%\n]*?)\\(?:bibliography\s*\{[^}]*\}|input\s*\{[^}]*\.bbl\})/gm, (_, pre: string) => {
          if (placed) return pre
          placed = true
          return pre + block
        })
        return out
      })
      if (!placed && texts.has(mainRel)) texts.set(mainRel, texts.get(mainRel)!.replace(/\\end\s*\{document\}/, (e) => `${block}${e}`))
    } else if (cites && !useCiteproc) {
      // No .bib file: the keys, so the reader at least sees which work is meant.
      const esc = (k: string): string => k.replace(/[_&%#$]/g, (c) => `\\${c}`)
      edit((t) => replaceOutside(t, new RegExp(CITE_RE.source, 'g'), (m) => (m[1] === 'nocite' ? '' : `[${m[5].split(',').map((k) => esc(k.trim())).filter(Boolean).join(', ')}]`)))
    } else if (useCiteproc) design.bibHang = design.cite.mode === 'authoryear' ? design.size : labelWidth('[99]', design)

    // \today as LaTeX writes it, and the date \maketitle prints when the paper gives none.
    const today = longDate(new Date())
    edit((t) => replaceOutside(t, /\\today(?![A-Za-z@])/g, () => today))
    const noComments = (t: string): string => t.replace(/(^|[^\\])%.*$/gm, '$1')
    if (design.titleDate && /\\maketitle\b/.test(noComments(bodyText)) && !/\\date\s*[[{]/.test(noComments(preamble + bodyText)) && texts.has(mainRel))
      texts.set(mainRel, texts.get(mainRel)!.replace(/\\begin\s*\{document\}/, (b) => `\\date{${today}}\n${b}`))
    // Where the appendices start, which Pandoc would otherwise forget.
    edit((t) => t.replace(/^([^%\n]*?)\\(appendix|appendices)(?![A-Za-z@])/gm, '$1\\$2\\begin{otappendix}\\end{otappendix}'))

    for (const [rel, text] of texts) {
      await fs.mkdir(dirname(join(mirror, rel)), { recursive: true })
      await fs.writeFile(join(mirror, rel), text)
    }

    const filter = join(tmp, 'opentex-export.lua')
    await fs.writeFile(filter, luaPaper(design, aux, bibLabels) + luaComments(comments) + FILTER)
    const cwd = join(mirror, relative(root, mainDir))
    const docx = join(tmp, 'out.docx')
    const args = [basename(main), '-f', 'latex', '-t', 'docx+native_numbering', '-o', docx, '--resource-path', [cwd, mainDir, root, imgDir].join(delimiter)]
    if (opts.send) args.push('-M', `OpenTexSent=${opts.send.id}`) // a second copy of the id, as a document property
    // The filter numbers headings as the PDF does; older Pandoc can only number them its own way.
    if (!modern && all.some((t) => /^[^%\n]*\\(section|chapter)\s*\{/m.test(t))) args.push('--number-sections')
    if (design.abstractname !== 'Abstract') args.push('-M', `abstract-title=${design.abstractname}`)
    if (useCiteproc) {
      args.push('--citeproc', '-M', 'link-citations=true', '-M', `reference-section-title=${design.refname}`)
      if (design.cite.mode !== 'authoryear') {
        const csl = join(tmp, 'numeric.csl')
        await fs.writeFile(csl, numericCsl(design.cite))
        args.push(`--csl=${csl}`)
      }
      for (const b of bibs) args.push(`--bibliography=${b}`)
    }
    // After citeproc (Pandoc runs them in this order), so the filter sees its reference list too.
    if (modern) args.push('--lua-filter', filter)
    // Word styles and page setup made from the paper's design.
    const refDoc = join(tmp, 'reference.docx')
    const made = await run(pandoc, ['-o', refDoc, '--print-default-data-file', 'reference.docx'], tmp)
    if (made.code === 0 && existsSync(refDoc)) {
      await fs.writeFile(refDoc, writeDocx(referenceDocx(readDocx(await fs.readFile(refDoc)), design)))
      args.push('--reference-doc', refDoc)
    }
    log('Converting with Pandoc…')
    let r = await run(pandoc, args, cwd)
    if (r.code !== 0 && /native_numbering/.test(r.out)) r = await run(pandoc, args.map((a) => (a === 'docx+native_numbering' ? 'docx' : a)), cwd)
    const counted = r.out.match(/OPENTEX-COMMENTS (\d+) (\d+)/)
    if (counted) {
      result.comments = Number(counted[1])
      result.commentsMissed = Number(counted[2])
    } else if (!modern) result.commentsMissed = comments.length
    result.log = r.out
      .replace(/OPENTEX-COMMENTS.*\n?/g, '')
      .split(tmp)
      .join('…')
      .trim()
    if (r.code !== 0 || !existsSync(docx)) return { ...result, error: 'Pandoc couldn’t convert this paper. The details below may say which part it stumbled on.' }

    const files = readDocx(await fs.readFile(docx))
    finishDocx(files, design)
    const body = docxText(files, 'word/document.xml')
    if (body !== null && /XQOTXB\d+QX/.test(body)) setText(files, 'word/document.xml', body.replace(/XQOTXB\d+QX ?/g, ''))
    if (opts.send) {
      log('Turning on Track Changes…')
      const settings = docxText(files, 'word/settings.xml')
      if (settings === null) return { ...result, error: 'The Word file Pandoc made has no settings part, so Track Changes couldn’t be turned on.' }
      setText(files, 'word/settings.xml', markSettings(settings, opts.send.id))
      if (sentIdOf(files) !== opts.send.id) return { ...result, error: 'OpenTex couldn’t mark the Word file as yours, so a returned copy couldn’t be recognised.' }
      const bookmarks = withLineMarkers(files).count
      // Leftover marker text would show in Word: there should be none.
      const leftovers = ['word/document.xml', 'word/footnotes.xml'].reduce((n, f) => n + ((docxText(files, f) ?? '').match(/XQOTX[SELIJDKB]\d+QX/g)?.length ?? 0), 0)
      if (leftovers) result.log += `\n${leftovers} marker(s) left as text in the Word file.`
      const sentFiles: Record<string, string> = {}
      for (const rel of inPaper) if (rel.endsWith('.tex') && original.has(rel)) sentFiles[rel] = original.get(rel)!
      result.sent = { files: sentFiles, lines: sentLines, bookmarks }
      log(`Marked ${bookmarks} of ${Object.keys(sentLines).length} lines for matching changes later.`)
    }
    await fs.writeFile(docx, writeDocx(files))

    log('Saving the Word file…')
    try {
      await fs.copyFile(docx, out)
    } catch (e) {
      const code = (e as NodeJS.ErrnoException).code
      return {
        ...result,
        error:
          code === 'EBUSY' || code === 'EPERM' || code === 'EACCES'
            ? `OpenTex couldn’t save “${basename(out)}”. If it’s open in Word, close it there and export again, or choose another name.`
            : `OpenTex couldn’t save “${basename(out)}” (${(e as Error).message}).`
      }
    }
    return { ...result, ok: true }
  } finally {
    await fs.rm(tmp, { recursive: true, force: true }).catch(() => {})
  }
}

/** IPC for File → Export to Word…. `need` gives the window's open project. */
export function registerWordExportIpc(need: (e: IpcMainInvokeEvent) => Project): void {
  const chosen = new Map<number, string>() // per window: the file the user picked in the Save dialog
  ipcMain.handle('word:exportChoose', async (e) => {
    const project = need(e)
    const win = BrowserWindow.fromWebContents(e.sender)
    const name = basename(project.root).replace(/[\\/:*?"<>|]+/g, '-') || 'paper'
    const opts = { title: 'Export to Word', buttonLabel: 'Export', defaultPath: join(project.root, `${name}.docx`), filters: [{ name: 'Word document', extensions: ['docx'] }] }
    // OPENTEX_TEST_EXPORT_PATH answers the Save dialog in automated tests only.
    const test = process.env.OPENTEX_TEST_EXPORT_PATH
    const r = test ? { canceled: false, filePath: test } : win ? await dialog.showSaveDialog(win, opts) : await dialog.showSaveDialog(opts)
    if (r.canceled || !r.filePath) return null
    const file = /\.docx$/i.test(r.filePath) ? r.filePath : `${r.filePath}.docx`
    chosen.set(e.sender.id, file)
    return file
  })
  ipcMain.handle('word:export', async (e, mainFile: string, comments: ExportComment[]) => {
    const out = chosen.get(e.sender.id)
    if (!out) throw new Error('Choose where to save the Word file first.')
    return exportWord(need(e), mainFile, out, Array.isArray(comments) ? comments : [], (line) => !e.sender.isDestroyed() && e.sender.send('tex:progress', line))
  })
  ipcMain.handle('word:revealExport', (e) => {
    const out = chosen.get(e.sender.id)
    if (out && existsSync(out)) shell.showItemInFolder(out)
  })
}
