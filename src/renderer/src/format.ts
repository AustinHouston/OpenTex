// The text side of the Home tab: what formatting applies at the cursor, and the edits that change
// it. Everything here works on plain text and positions (no editor), so it is tested on its own;
// home.ts turns the results into editor transactions.
//
// Inline formatting is a brace group: \textbf{…}, \textcolor{red}{…}, {\large …},
// {\fontfamily{phv}\selectfont …}. Changing part of a group splits it, the way Word does:
// "{\large ab[c]d}" made normal size becomes "{\large ab}c{\large d}".

/** One text change, in the positions of the text before any of the changes. */
export interface Change {
  from: number
  to: number
  insert: string
}
/** Changes to make, and where the selection goes afterwards (positions after the changes). */
export interface Edit {
  changes: Change[]
  anchor?: number
  head?: number
}

// ---------- Sizes ----------
export const SIZES = ['tiny', 'scriptsize', 'footnotesize', 'small', 'normalsize', 'large', 'Large', 'LARGE', 'huge', 'Huge'] as const
export type Size = (typeof SIZES)[number]
/** The point size of each step, for the class's base size (LaTeX's standard classes). */
const POINTS: Record<number, number[]> = {
  10: [5, 7, 8, 9, 10, 12, 14.4, 17.28, 20.74, 24.88],
  11: [6, 8, 9, 10, 10.95, 12, 14.4, 17.28, 20.74, 24.88],
  12: [6, 8, 10, 10.95, 12, 14.4, 17.28, 20.74, 24.88, 24.88]
}
/** The class's base size: 10, 11 or 12 (from \documentclass[11pt]{…}). */
export function baseSize(main: string): 10 | 11 | 12 {
  const opts = main.match(/\\documentclass\s*\[([^\]]*)\]/)?.[1] ?? ''
  const n = Number(opts.match(/\b(1[012])pt\b/)?.[1] ?? 10)
  return (n === 11 || n === 12 ? n : 10) as 10 | 11 | 12
}
/** "12" for \large in an 11pt paper: the size as Word would show it. */
export const pointsOf = (size: Size, base: 10 | 11 | 12): string => String(Math.round(POINTS[base][SIZES.indexOf(size)]))

// ---------- Fonts ----------
export interface Font {
  id: string
  name: string // as the menu shows it
  like?: string // the Word font it stands in for
  family?: string // \fontfamily{…} (no family: one of the built-in Computer Modern styles)
  cmd?: 'textrm' | 'textsf' | 'texttt'
  css: string // the nearest system font, to draw the name in the menu
  pkg?: string // TeX Live package with its files
  file?: string // a font file that's there once it is installed
}
export const FONTS: Font[] = [
  { id: 'rm', name: 'Computer Modern', cmd: 'textrm', css: '"Latin Modern Roman", "CMU Serif", Georgia, serif' },
  { id: 'sf', name: 'Computer Modern Sans', cmd: 'textsf', css: '"Latin Modern Sans", "CMU Sans Serif", "Helvetica Neue", sans-serif' },
  { id: 'tt', name: 'Computer Modern Mono', cmd: 'texttt', css: '"Latin Modern Mono", "CMU Typewriter Text", Menlo, monospace' },
  { id: 'ptm', name: 'Times', like: 'Times New Roman', family: 'ptm', css: '"Times New Roman", Times, serif', pkg: 'times', file: 'ptmr7t.tfm' },
  { id: 'phv', name: 'Helvetica', like: 'Arial', family: 'phv', css: 'Helvetica, Arial, sans-serif', pkg: 'helvetic', file: 'phvr7t.tfm' },
  { id: 'pcr', name: 'Courier', like: 'Courier New', family: 'pcr', css: '"Courier New", Courier, monospace', pkg: 'courier', file: 'pcrr7t.tfm' },
  { id: 'ppl', name: 'Palatino', family: 'ppl', css: 'Palatino, "Palatino Linotype", "Book Antiqua", serif', pkg: 'palatino', file: 'pplr7t.tfm' },
  { id: 'pbk', name: 'Bookman', like: 'Bookman Old Style', family: 'pbk', css: '"Bookman Old Style", Bookman, serif', pkg: 'bookman', file: 'pbkl7t.tfm' },
  { id: 'pnc', name: 'Century Schoolbook', family: 'pnc', css: '"Century Schoolbook", "New Century Schoolbook", serif', pkg: 'ncntrsbk', file: 'pncr7t.tfm' },
  { id: 'pag', name: 'Avant Garde', like: 'Century Gothic', family: 'pag', css: '"Avant Garde", "Century Gothic", Futura, sans-serif', pkg: 'avantgar', file: 'pagk7t.tfm' },
  { id: 'bch', name: 'Charter', family: 'bch', css: 'Charter, "Bitstream Charter", Georgia, serif', pkg: 'charter', file: 'bchr7t.tfm' },
  { id: 'pzc', name: 'Zapf Chancery', family: 'pzc', css: '"Apple Chancery", "Zapf Chancery", cursive', pkg: 'zapfchan', file: 'pzcmi7t.tfm' }
]
const MATH_FONT: Record<string, string> = { textrm: 'mathrm', textsf: 'mathsf', texttt: 'mathtt' }

// ---------- Colors ----------
export const COLORS: { id: string; name: string; hex: string }[] = [
  // xcolor's own names, the ones that read well on white paper, in two rows: grays and warm, then cool.
  { id: 'black', name: 'Black', hex: '#000000' },
  { id: 'darkgray', name: 'Dark gray', hex: '#404040' },
  { id: 'gray', name: 'Gray', hex: '#808080' },
  { id: 'brown', name: 'Brown', hex: '#bf8040' },
  { id: 'red', name: 'Red', hex: '#ff0000' },
  { id: 'orange', name: 'Orange', hex: '#ff8000' },
  { id: 'olive', name: 'Olive', hex: '#808000' },
  { id: 'teal', name: 'Teal', hex: '#008080' },
  { id: 'blue', name: 'Blue', hex: '#0000ff' },
  { id: 'violet', name: 'Violet', hex: '#800080' },
  { id: 'purple', name: 'Purple', hex: '#bf0040' },
  { id: 'magenta', name: 'Magenta', hex: '#ff00ff' }
]
/** A color as the menu or \textcolor takes it: an xcolor name, or a hex code like "1F6FD0". */
export const colorOpener = (c: string): string => (/^[0-9A-Fa-f]{6}$/.test(c) ? `\\textcolor[HTML]{${c.toUpperCase()}}{` : `\\textcolor{${c}}{`)
/** The CSS color for a color name or hex code (for the bar under the color button). */
export const cssColor = (c: string): string => (/^[0-9A-Fa-f]{6}$/.test(c) ? `#${c}` : (COLORS.find((x) => x.id === c)?.hex ?? c))

// ---------- Brace groups ----------
export type Kind = 'bold' | 'italic' | 'sup' | 'sub' | 'size' | 'font' | 'color' | 'other'
export interface Group {
  kind: Kind
  value: string // the size, font id or color; '' when there's nothing to tell
  start: number // where the opener starts
  open: number // where the content starts
  close: number // the closing brace
  opener: string // text from start to open
}

/** A brace at i that isn't \{ (an even number of backslashes before it). */
function realBrace(text: string, i: number): boolean {
  let n = 0
  while (i - n - 1 >= 0 && text[i - n - 1] === '\\') n++
  return n % 2 === 0
}

/** The brace that closes the one at `b`, or -1. */
export function closingBrace(text: string, b: number, limit = text.length): number {
  let depth = 0
  for (let i = b; i < limit; i++) {
    const c = text[i]
    if (c === '%' && realBrace(text, i)) {
      const nl = text.indexOf('\n', i)
      if (nl < 0) return -1
      i = nl
      continue
    }
    if ((c === '{' || c === '}') && realBrace(text, i)) {
      depth += c === '{' ? 1 : -1
      if (depth === 0) return i
    }
  }
  return -1
}

const SIZE_RE = new RegExp(`^\\\\(${SIZES.join('|')})(?![A-Za-z])\\s*`)
const FAMILY_RE = /^\\fontfamily\{([A-Za-z0-9]+)\}\\selectfont(?![A-Za-z])\s*/

/** What kind of group a brace at `b` opens (with the content's start), or null for a plain one we don't track. */
function readGroup(text: string, b: number): Omit<Group, 'close'> | null {
  const before = text.slice(Math.max(0, b - 40), b)
  const after = text.slice(b + 1, b + 60)
  let m: RegExpMatchArray | null
  // {\large …}, {\fontfamily{x}\selectfont …}: the command is inside the braces.
  if ((m = after.match(SIZE_RE))) return { kind: 'size', value: m[1], start: b, open: b + 1 + m[0].length, opener: '{' + m[0] }
  if ((m = after.match(FAMILY_RE))) return { kind: 'font', value: m[1], start: b, open: b + 1 + m[0].length, opener: '{' + m[0] }
  // \textcolor{red}{…} / \textcolor[HTML]{1F6FD0}{…}
  if ((m = before.match(/\\textcolor(\[HTML\])?\{([^{}]*)\}\s*$/))) {
    const start = b - m[0].length
    return { kind: 'color', value: m[2], start, open: b + 1, opener: text.slice(start, b + 1) }
  }
  if ((m = before.match(/\\(textbf|mathbf|boldsymbol|emph|textit|mathit|textsuperscript|textsubscript|textrm|textsf|texttt|mathrm|mathsf|mathtt|[A-Za-z]+)\s*$/))) {
    const start = b - m[0].length
    const kind: Kind =
      m[1] === 'textbf' || m[1] === 'mathbf' || m[1] === 'boldsymbol' ? 'bold'
      : m[1] === 'emph' || m[1] === 'textit' || m[1] === 'mathit' ? 'italic'
      : m[1] === 'textsuperscript' ? 'sup'
      : m[1] === 'textsubscript' ? 'sub'
      : /^(text|math)(rm|sf|tt)$/.test(m[1]) ? 'font'
      : 'other'
    const value = kind === 'font' ? m[1].slice(-2) : m[1]
    return { kind, value, start, open: b + 1, opener: text.slice(start, b + 1) }
  }
  if (/\^\s*$/.test(before)) return { kind: 'sup', value: '^', start: b - (before.length - before.trimEnd().length) - 1, open: b + 1, opener: text.slice(b - (before.length - before.trimEnd().length) - 1, b + 1) }
  if (/_\s*$/.test(before)) return { kind: 'sub', value: '_', start: b - (before.length - before.trimEnd().length) - 1, open: b + 1, opener: text.slice(b - (before.length - before.trimEnd().length) - 1, b + 1) }
  return { kind: 'other', value: '', start: b, open: b + 1, opener: '{' }
}

/** The start of the paragraph holding `pos` (just after the last blank line), at most 6000 characters back. */
export function paragraphStart(text: string, pos: number): number {
  const lo = Math.max(0, pos - 6000)
  const m = [...text.slice(lo, pos).matchAll(/\n[ \t]*\n/g)].pop()
  return m ? lo + m.index! + m[0].length : lo
}
/** The end of the paragraph holding `pos` (just before the next blank line). */
export function paragraphEnd(text: string, pos: number): number {
  const m = /\n[ \t]*\n/.exec(text.slice(pos, pos + 6000))
  return m ? pos + m.index : Math.min(text.length, pos + 6000)
}

/** The brace groups around `from`–`to`, innermost first (only groups that hold all of it). */
export function groupsAround(text: string, from: number, to = from): Group[] {
  const lo = paragraphStart(text, from)
  const hi = paragraphEnd(text, to)
  const out: Group[] = []
  let depth = 0
  for (let i = from - 1; i >= lo; i--) {
    const c = text[i]
    if ((c !== '{' && c !== '}') || !realBrace(text, i)) continue
    // Skip braces in a comment: a % earlier on the same line.
    const ls = text.lastIndexOf('\n', i) + 1
    if (/(^|[^\\])%/.test(text.slice(ls, i))) continue
    if (c === '}') depth++
    else if (depth > 0) depth--
    else {
      const g = readGroup(text, i)
      const close = closingBrace(text, i, hi)
      if (!g || close < 0 || close < to) continue
      // The selection must be in the content, not in the opener (\textcolor{re|d}).
      if (from < g.open) continue
      out.push({ ...g, close })
    }
  }
  return out
}

// ---------- What applies at the cursor ----------
export type Align = 'left' | 'center' | 'right' | 'justify'
export type Style = 'normal' | 'title' | 'part' | 'chapter' | 'section' | 'subsection' | 'subsubsection' | 'paragraph'
export interface FormatState {
  bold: boolean
  italic: boolean
  sup: boolean
  sub: boolean
  size: Size | null // null: the normal size
  font: string | null // a FONTS id; null: the class's font
  color: string | null // null: automatic
  align: Align
  style: Style
  quote: boolean // inside \begin{quote} or {quotation}
}

export function formatAt(text: string, from: number, to = from): FormatState {
  const gs = groupsAround(text, from, to)
  const first = <K extends Kind>(k: K): Group | undefined => gs.find((g) => g.kind === k)
  const font = first('font')
  return {
    bold: !!first('bold'),
    italic: !!first('italic'),
    sup: !!first('sup'),
    sub: !!first('sub'),
    size: (first('size')?.value as Size | undefined) ?? null,
    font: font ? (FONTS.find((f) => f.family === font.value || f.id === font.value)?.id ?? font.value) : null,
    color: first('color')?.value ?? null,
    align: alignAt(text, from),
    style: styleAt(text, from),
    quote: envsAround(text, from).some((e) => QUOTES.test(e.name))
  }
}

// ---------- Changing inline formatting ----------
/** True if the braces in `s` pair up (ignoring \{ and \}). */
export function balanced(s: string): boolean {
  let depth = 0
  for (let i = 0; i < s.length; i++) {
    const c = s[i]
    if ((c === '{' || c === '}') && realBrace(s, i)) {
      if (c === '{') depth++
      else if (--depth < 0) return false
    }
  }
  return depth === 0
}

/** The opener for a kind and value: "{\large ", "\textcolor{red}{", "{\fontfamily{phv}\selectfont ". */
export function openerFor(kind: 'size' | 'font' | 'color', value: string, math = false): string {
  if (kind === 'size') return `{\\${value} `
  if (kind === 'color') return colorOpener(value)
  const f = FONTS.find((x) => x.id === value)
  if (f?.cmd) return `\\${math ? MATH_FONT[f.cmd] : f.cmd}{`
  return `{\\fontfamily{${f?.family ?? value}}\\selectfont `
}

/** Take out every group of this kind inside `s` (which starts at text position `at`), keeping its content. */
function stripKind(text: string, from: number, to: number, kind: Kind): Change[] {
  const out: Change[] = []
  for (let i = from; i < to; i++) {
    if (text[i] !== '{' || !realBrace(text, i)) continue
    const g = readGroup(text, i)
    const close = closingBrace(text, i, to)
    if (!g || close < 0 || g.kind !== kind || g.start < from) continue
    out.push({ from: g.start, to: g.open, insert: '' }, { from: close, to: close + 1, insert: '' })
  }
  return out
}

/** Apply changes (given in the original positions, not overlapping) to text. */
export function applyChanges(text: string, changes: Change[]): string {
  let out = text
  for (const c of [...changes].sort((a, b) => b.from - a.from)) out = out.slice(0, c.from) + c.insert + out.slice(c.to)
  return out
}
/**
 * Set a size, font or color on `from`–`to` (value null: take it off). Bold, italic, superscript and
 * subscript use it too, with their opener (`open`, like "\\textbf{"). Inside a group of the same
 * kind the group is split, so only the selection changes. With nothing selected, the cursor goes
 * inside a new empty group, or (taking it off) out of the group it's in. Returns null when the
 * selection cuts a command in half.
 */
export function setInline(text: string, from: number, to: number, kind: Kind, value: string | null, math = false, open?: string): Edit | null {
  if (!balanced(text.slice(from, to))) return null
  const g = groupsAround(text, from, to).find((x) => x.kind === kind)
  const opener = value === null ? '' : (open ?? openerFor(kind as 'size', value, math))
  if (from === to) {
    if (value !== null) return g && g.opener === opener ? { changes: [] } : { changes: [{ from, to, insert: opener + '}' }], anchor: from + opener.length }
    if (!g) return { changes: [] }
    if (g.open === g.close) return { changes: [{ from: g.start, to: g.close + 1, insert: '' }], anchor: g.start }
    if (from === g.close) return { changes: [], anchor: g.close + 1 }
    if (from === g.open) return { changes: [], anchor: g.start }
    return { changes: [{ from, to, insert: '}' + g.opener }], anchor: from + 1 }
  }
  // The selection without any groups of this kind inside it.
  const inner = (a: number, b: number): string =>
    applyChanges(text.slice(a, b), stripKind(text, a, b, kind).map((c) => ({ ...c, from: c.from - a, to: c.to - a })))
  const mid = inner(from, to)
  const midText = value === null ? mid : opener + mid + '}'
  if (!g) {
    const anchor = from + opener.length
    return { changes: [{ from, to, insert: midText }], anchor, head: anchor + mid.length }
  }
  const left = text.slice(g.open, from)
  const right = text.slice(to, g.close)
  const before = left ? g.opener + left + '}' : ''
  const out = before + midText + (right ? g.opener + right + '}' : '')
  const anchor = g.start + before.length + opener.length
  return { changes: [{ from: g.start, to: g.close + 1, insert: out }], anchor, head: anchor + mid.length }
}

// ---------- Alignment ----------
const ALIGN_ENV: Record<string, Align> = { flushleft: 'left', center: 'center', flushright: 'right' }
const ENV_OF: Record<Align, string> = { left: 'flushleft', center: 'center', right: 'flushright', justify: '' }
const DECL: Record<Align, string> = { left: '\\raggedright', center: '\\centering', right: '\\raggedleft', justify: '' }
const FLOATS = /^(figure|table|wrapfigure|wraptable|subfigure)\*?$/

interface EnvSpan {
  name: string
  begin: number // where \begin{…} starts
  bodyStart: number // just after \begin{…} (and its options)
  endStart: number // where \end{…} starts
  end: number // just after \end{…}
}

/** The environments around `pos`, innermost first. */
export function envsAround(text: string, pos: number): EnvSpan[] {
  const lo = Math.max(0, pos - 40000)
  const before = text.slice(lo, pos)
  const stack: { name: string; begin: number; bodyStart: number }[] = []
  for (const m of before.matchAll(/\\(begin|end)\s*\{([^}]+)\}/g)) {
    const at = lo + m.index!
    const ls = text.lastIndexOf('\n', at) + 1
    if (/(^|[^\\])%/.test(text.slice(ls, at))) continue
    if (m[1] === 'begin') {
      let bodyStart = at + m[0].length
      const opt = /^\s*\[[^\]]*\]/.exec(text.slice(bodyStart, bodyStart + 80))
      if (opt && /^(figure|table)/.test(m[2])) bodyStart += opt[0].length
      stack.push({ name: m[2], begin: at, bodyStart })
    } else {
      const i = stack.map((s) => s.name).lastIndexOf(m[2])
      if (i >= 0) stack.splice(i)
    }
  }
  const out: EnvSpan[] = []
  for (const s of stack.reverse()) {
    const end = matchingEnd(text, s.name, s.bodyStart)
    if (!end) continue
    out.push({ ...s, endStart: end.at, end: end.at + end.len })
  }
  return out
}
/** The \end{name} that closes a \begin{name} whose body starts at `from`. */
function matchingEnd(text: string, name: string, from: number): { at: number; len: number } | null {
  const re = new RegExp(`\\\\(begin|end)\\s*\\{${name.replace(/[*]/g, '\\*')}\\}`, 'g')
  re.lastIndex = from
  let depth = 0
  for (let m = re.exec(text); m; m = re.exec(text)) {
    if (m[1] === 'begin') depth++
    else if (depth-- === 0) return { at: m.index, len: m[0].length }
  }
  return null
}

export function alignAt(text: string, pos: number): Align {
  for (const e of envsAround(text, pos)) {
    if (ALIGN_ENV[e.name]) return ALIGN_ENV[e.name]
    if (FLOATS.test(e.name)) {
      const body = text.slice(e.bodyStart, e.endStart)
      const d = body.match(/\\(centering|raggedright|raggedleft)(?![A-Za-z])/)
      return d ? ({ centering: 'center', raggedright: 'left', raggedleft: 'right' } as Record<string, Align>)[d[1]] : 'justify'
    }
  }
  return 'justify'
}

/** Remove a \begin or \end line: with its line break when it sits alone on its line. */
function dropLine(text: string, from: number, to: number): Change {
  const ls = text.lastIndexOf('\n', from - 1) + 1
  const le = text.indexOf('\n', to)
  const lineEnd = le < 0 ? text.length : le
  if (!text.slice(ls, from).trim() && !text.slice(to, lineEnd).trim()) return { from: ls, to: le < 0 ? lineEnd : le + 1, insert: '' }
  return { from, to, insert: '' }
}

export function setAlign(text: string, from: number, to: number, align: Align): Edit {
  for (const e of envsAround(text, from)) {
    if (e.end < to) break
    if (ALIGN_ENV[e.name]) {
      if (ALIGN_ENV[e.name] === align) return { changes: [] }
      if (align === 'justify') return { changes: [dropLine(text, e.begin, e.bodyStart), dropLine(text, e.endStart, e.end)] }
      const env = ENV_OF[align]
      return {
        changes: [
          { from: e.begin, to: e.bodyStart, insert: `\\begin{${env}}` },
          { from: e.endStart, to: e.end, insert: `\\end{${env}}` }
        ]
      }
    }
    if (FLOATS.test(e.name)) {
      const body = text.slice(e.bodyStart, e.endStart)
      const d = /\\(centering|raggedright|raggedleft)(?![A-Za-z])/.exec(body)
      if (d) {
        const at = e.bodyStart + d.index
        if (align === 'justify') return { changes: [dropLine(text, at, at + d[0].length)] }
        return { changes: [{ from: at, to: at + d[0].length, insert: DECL[align] }] }
      }
      if (align === 'justify') return { changes: [] }
      const indent = text.slice(e.begin - (e.begin - (text.lastIndexOf('\n', e.begin - 1) + 1)), e.begin).match(/^[ \t]*/)?.[0] ?? ''
      return { changes: [{ from: e.bodyStart, to: e.bodyStart, insert: `\n${indent}  ${DECL[align]}` }] }
    }
  }
  if (align === 'justify') return { changes: [] }
  // Plain paragraphs: wrap the paragraph(s) in the environment, each on its own line.
  const env = ENV_OF[align]
  let a = paragraphStart(text, from)
  let b = paragraphEnd(text, to)
  while (a < b && /\s/.test(text[a])) a++
  while (b > a && /\s/.test(text[b - 1])) b--
  return { changes: [{ from: a, to: a, insert: `\\begin{${env}}\n` }, { from: b, to: b, insert: `\n\\end{${env}}` }] }
}

// ---------- Block quote ----------
const QUOTES = /^(quote|quotation)$/

/** Paragraph → Quote: wrap the paragraph(s) in \begin{quote}, or take the quote off when inside one. */
export function toggleQuote(text: string, from: number, to: number): Edit {
  const q = envsAround(text, from).find((e) => QUOTES.test(e.name) && e.end >= to)
  if (q) return { changes: [dropLine(text, q.begin, q.bodyStart), dropLine(text, q.endStart, q.end)] }
  let a = paragraphStart(text, from)
  let b = paragraphEnd(text, to)
  while (a < b && /\s/.test(text[a])) a++
  while (b > a && /\s/.test(text[b - 1])) b--
  if (a === b) return { changes: [{ from, to: from, insert: '\\begin{quote}\n\n\\end{quote}' }], anchor: from + 14 }
  return { changes: [{ from: a, to: a, insert: '\\begin{quote}\n' }, { from: b, to: b, insert: '\n\\end{quote}' }] }
}

// ---------- Styles (headings) ----------
const HEADINGS = ['part', 'chapter', 'section', 'subsection', 'subsubsection', 'paragraph'] as const
const HEADING_RE = /^([ \t]*)\\(part|chapter|section|subsection|subsubsection|paragraph|subparagraph)(\*?)\s*(\[[^\]]*\])?\s*\{/

/** Promote (-1) or demote (+1) a heading one level, or null at the end of the range (or not a heading). */
export function shiftHeading(style: Style, chapters: boolean, by: 1 | -1): Style | null {
  const levels: Style[] = [...(chapters ? (['chapter'] as const) : []), 'section', 'subsection', 'subsubsection', 'paragraph']
  const i = levels.indexOf(style)
  if (i < 0) return null
  return levels[i + by] ?? null
}

export function styleAt(text: string, pos: number): Style {
  const ls = text.lastIndexOf('\n', pos - 1) + 1
  const le = text.indexOf('\n', pos)
  const line = text.slice(ls, le < 0 ? text.length : le)
  const m = line.match(HEADING_RE)
  if (m) return m[2] === 'subparagraph' ? 'paragraph' : (m[2] as Style)
  if (/^\s*\\title\s*\{/.test(line)) return 'title'
  return 'normal'
}

/**
 * Turn the line at `pos` into a heading (or back into a plain paragraph with 'normal'). A heading
 * keeps its star and its title; a plain line becomes the title. An empty line gets an empty heading
 * with the cursor inside. ('title' is handled by home.ts, since it edits the main file's preamble.)
 */
export function setStyle(text: string, pos: number, style: Exclude<Style, 'title'>): Edit {
  const ls = text.lastIndexOf('\n', pos - 1) + 1
  const le0 = text.indexOf('\n', pos)
  const le = le0 < 0 ? text.length : le0
  const line = text.slice(ls, le)
  const m = line.match(HEADING_RE)
  if (m) {
    const open = ls + m[0].length - 1
    const close = closingBrace(text, open)
    if (close < 0) return { changes: [] }
    if (style === 'normal') {
      // "\section{Title}" → "Title" (anything after it on the line, like \label{…}, stays).
      return { changes: [{ from: ls + m[1].length, to: open + 1, insert: '' }, { from: close, to: close + 1, insert: '' }] }
    }
    const cmdFrom = ls + m[1].length + 1
    return { changes: [{ from: cmdFrom, to: cmdFrom + m[2].length, insert: style }] }
  }
  if (style === 'normal') return { changes: [] }
  const indent = line.match(/^[ \t]*/)![0]
  const body = line.slice(indent.length).replace(/\s+$/, '')
  if (!body) return { changes: [{ from: ls + indent.length, to: le, insert: `\\${style}{}` }], anchor: ls + indent.length + style.length + 2 }
  return { changes: [{ from: ls + indent.length, to: ls + indent.length, insert: `\\${style}{` }, { from: ls + indent.length + body.length, to: ls + indent.length + body.length, insert: '}' }] }
}

/** True if the class has chapters (book, report and the like). */
export const hasChapters = (main: string): boolean => /\\documentclass\s*(\[[^\]]*\])?\s*\{\s*(book|report|memoir|scrbook|scrreprt|thesis|[A-Za-z]*thesis)\s*\}/.test(main)

/** The text of the line at `pos` without a heading command: what becomes the title. */
export function lineTitle(text: string, pos: number): { from: number; to: number; title: string } {
  const ls = text.lastIndexOf('\n', pos - 1) + 1
  const le0 = text.indexOf('\n', pos)
  const le = le0 < 0 ? text.length : le0
  const line = text.slice(ls, le)
  const m = line.match(HEADING_RE)
  if (m) {
    const close = closingBrace(text, ls + m[0].length - 1)
    if (close >= 0) return { from: ls, to: le, title: text.slice(ls + m[0].length, close) }
  }
  return { from: ls, to: le, title: line.trim() }
}

/** Changes to the main file that set \title{…} (and make sure \maketitle prints it). */
export function titleChanges(main: string, title: string): Change[] {
  const changes: Change[] = []
  const t = /\\title\s*\{/.exec(main)
  if (t) {
    const close = closingBrace(main, t.index + t[0].length - 1)
    if (close >= 0) changes.push({ from: t.index + t[0].length, to: close, insert: title })
  } else {
    const doc = main.indexOf('\\begin{document}')
    if (doc < 0) return []
    changes.push({ from: doc, to: doc, insert: `\\title{${title}}\n\n` })
  }
  if (!/\\maketitle\b/.test(main)) {
    const doc = /\\begin\{document\}[^\n]*\n?/.exec(main)
    if (doc) changes.push({ from: doc.index + doc[0].length, to: doc.index + doc[0].length, insert: '\\maketitle\n\n' })
  }
  return changes
}

export { HEADINGS }
