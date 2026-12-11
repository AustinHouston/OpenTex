// Export to Word: make the .docx look like the compiled paper, not like Pandoc's default
// (blue Aptos headings, spaced paragraphs, author–date citations, its own section numbers).
//   1. readDesign: the paper's look, from its preamble (class and size, paper and margins, columns,
//      font, line spacing, paragraph indent, link colour, numbering depth, citation package…).
//   2. referenceDocx: Pandoc's default reference.docx with Word styles made from that design, the
//      page set up the same way and page numbers in the footer.
//   3. readAux / readBbl: what LaTeX itself wrote at the last compile: heading numbers (the table of
//      contents), label numbers, citation labels and the formatted reference list. With them the
//      Word file shows the numbers and citations of the PDF, whatever the class or style.
//   4. citeText / bibliographyTex: citations and the reference list written into the copies as
//      plain LaTeX, so Pandoc shows them as they are in the PDF.
//   5. finishDocx: what can only be done in the finished file (two-column section break, captions).
// Pure functions, no Electron: see word-style.test.ts.

import type { Docx } from './docx'
import { setText, text } from './docx'

// ---------- Lengths ----------
// Lengths are in TeX points (1/72.27 in) until they're written to Word.

const UNIT: Record<string, number> = { pt: 1, bp: 72.27 / 72, in: 72.27, cm: 72.27 / 2.54, mm: 72.27 / 25.4, pc: 12, dd: 1238 / 1157, cc: (12 * 1238) / 1157, sp: 1 / 65536 }

/** A TeX length ("1in", "2.5cm", "1.5em") in points, or null. */
export function dim(s: string, em = 10): number | null {
  const m = /^\s*(-?\d*\.?\d+)\s*(pt|bp|in|cm|mm|pc|dd|cc|sp|em|ex)(?![A-Za-z])/.exec(s)
  if (!m) return null
  const v = parseFloat(m[1])
  if (m[2] === 'em') return v * em
  if (m[2] === 'ex') return v * em * 0.43
  return v * UNIT[m[2]]
}

/** Twentieths of a Word point. */
const tw = (pt: number): number => Math.round((pt * 20 * 72) / 72.27)
/** Half points, Word's font sizes. */
const hp = (pt: number): number => Math.max(2, Math.round((pt * 2 * 72) / 72.27))

const PAPERS: Record<string, { w: number; h: number }> = {
  letter: { w: 614.295, h: 794.97 },
  a4: { w: 597.51, h: 845.05 },
  a5: { w: 421.1, h: 597.51 },
  b5: { w: 500.75, h: 711.32 },
  legal: { w: 614.295, h: 1011.78 },
  executive: { w: 524.05, h: 758.84 }
}

// Font sizes of the standard classes (size10/11/12.clo).
const SIZES: Record<number, Record<string, number>> = {
  10: { footnotesize: 8, small: 9, normalsize: 10, large: 12, Large: 14.4, LARGE: 17.28, huge: 20.74, Huge: 24.88 },
  11: { footnotesize: 9, small: 10, normalsize: 10.95, large: 12, Large: 14.4, LARGE: 17.28, huge: 20.74, Huge: 24.88 },
  12: { footnotesize: 10, small: 10.95, normalsize: 12, large: 14.4, Large: 17.28, LARGE: 20.74, huge: 24.88, Huge: 24.88 }
}
const BASELINE: Record<number, number> = { 10: 12, 11: 13.6, 12: 14.5 }
// setspace's \onehalfspacing and \doublespacing stretch, by size.
const ONEHALF: Record<number, number> = { 10: 1.25, 11: 1.213, 12: 1.241 }
const DOUBLE: Record<number, number> = { 10: 1.667, 11: 1.618, 12: 1.655 }

// ---------- 1. The paper's design ----------

export type ClassKind = 'article' | 'report' | 'ieee' | 'revtex' | 'ams'
export type CiteMode = 'numeric' | 'super' | 'authoryear'

export interface CiteStyle {
  pkg: 'none' | 'cite' | 'natbib' | 'biblatex'
  mode: CiteMode
  round: boolean // ( ) instead of [ ]
  sort: boolean
  compress: boolean
  /** Each number in its own brackets: [1], [3], [5]–[7] (IEEEtran). */
  separate: boolean
  /** The reference list is sorted by author (plain, abbrv, alpha…), not in the order cited. */
  sortedList: boolean
  /** The style names a numeric format (for when LaTeX's own output can't be used). */
  bst: string
  /** A superscript citation goes after the punctuation that follows it (cite.sty's default). */
  movePunct: boolean
}

export interface PaperDesign {
  cls: string
  kind: ClassKind
  size: 10 | 11 | 12
  font: string
  paper: { w: number; h: number }
  margins: { top: number; bottom: number; left: number; right: number }
  cols: 1 | 2
  colSep: number
  stretch: number
  parindent: number
  parskip: number
  linkColor: string | null // hex RRGGBB, null: black like the text
  pageNumbers: boolean
  secnumdepth: number // LaTeX's: chapter 0, section 1, subsection 2…
  hasChapters: boolean
  eqWithin: 'chapter' | 'section' | null
  refname: string
  abstractname: string
  cite: CiteStyle
  /** \maketitle prints today's date when there is no \date. */
  titleDate: boolean
  /** Hanging indent of the reference list, set once the labels are known. */
  bibHang: number
}

const stripComments = (t: string): string => t.replace(/(^|[^\\])%.*$/gm, '$1')

/** Split "a,b={c,d},e" at the commas outside braces. */
export function splitOptions(s: string): string[] {
  const out: string[] = []
  let depth = 0
  let cur = ''
  for (const c of s) {
    if (c === '{') depth++
    else if (c === '}') depth = Math.max(0, depth - 1)
    if (c === ',' && depth === 0) {
      out.push(cur.trim())
      cur = ''
    } else cur += c
  }
  if (cur.trim()) out.push(cur.trim())
  return out.filter(Boolean)
}

const unbrace = (s: string): string => s.trim().replace(/^\{([\s\S]*)\}$/, '$1').trim()

/** key=value options of every \usepackage[…]{pkg} and \pkgsetup-style command. */
function packageOptions(pre: string, pkg: string, setup?: string): Map<string, string> {
  const out = new Map<string, string>()
  const add = (list: string): void => {
    for (const o of splitOptions(list)) {
      const i = o.indexOf('=')
      if (i < 0) out.set(o.trim(), 'true')
      else out.set(o.slice(0, i).trim(), unbrace(o.slice(i + 1)))
    }
  }
  for (const m of pre.matchAll(/\\(?:usepackage|RequirePackage)\s*(?:\[([^\]]*)\])?\s*\{([^}]*)\}/g)) {
    if (m[1] && m[2].split(',').some((p) => p.trim() === pkg)) add(m[1])
  }
  if (setup) for (const m of pre.matchAll(new RegExp(`\\\\${setup}\\s*\\{((?:[^{}]|\\{[^{}]*\\})*)\\}`, 'g'))) add(m[1])
  return out
}

const usesPackage = (pre: string, pkg: RegExp): boolean =>
  [...pre.matchAll(/\\(?:usepackage|RequirePackage)\s*(?:\[[^\]]*\])?\s*\{([^}]*)\}/g)].some((m) => m[1].split(',').some((p) => pkg.test(p.trim())))

// xcolor's base names, and what hyperref's colorlinks uses by default.
const COLORS: Record<string, string> = {
  red: 'FF0000', green: '00FF00', blue: '0000FF', cyan: '00FFFF', magenta: 'FF00FF', yellow: 'FFFF00', black: '000000', white: 'FFFFFF',
  gray: '808080', darkgray: '404040', lightgray: 'BFBFBF', brown: 'BF8040', lime: 'BFFF00', olive: '808000', orange: 'FF8000',
  pink: 'FFBFBF', purple: 'BF0040', teal: '008080', violet: '800080'
}

function colorHex(spec: string, defined: Map<string, string>): string | null {
  const parts = spec.replace(/\s/g, '').split('!')
  const base = (n: string): string | null => defined.get(n) ?? COLORS[n] ?? null
  let hex = base(parts[0])
  if (!hex) return null
  // red!50!black: 50 % red, 50 % black; red!50: 50 % red on white.
  for (let i = 1; i < parts.length; i += 2) {
    const pct = Math.min(100, Math.max(0, Number(parts[i]))) / 100
    const other = parts[i + 1] ? base(parts[i + 1]) : 'FFFFFF'
    if (!other || Number.isNaN(pct)) return hex
    const mix = (k: number): number => Math.round(parseInt(hex!.slice(k, k + 2), 16) * pct + parseInt(other.slice(k, k + 2), 16) * (1 - pct))
    hex = [0, 2, 4].map((k) => mix(k).toString(16).padStart(2, '0')).join('').toUpperCase()
  }
  return hex
}

/** \definecolor{name}{HTML|rgb|RGB|gray}{…} in the preamble. */
function definedColors(pre: string): Map<string, string> {
  const out = new Map<string, string>()
  for (const m of pre.matchAll(/\\definecolor\s*\{([^}]+)\}\s*\{([^}]+)\}\s*\{([^}]+)\}/g)) {
    const [name, model, v] = [m[1].trim(), m[2].trim(), m[3].trim()]
    const nums = v.split(',').map((x) => Number(x.trim()))
    const hex = (rgb: number[]): string => rgb.map((x) => Math.round(Math.min(255, Math.max(0, x))).toString(16).padStart(2, '0')).join('').toUpperCase()
    if (model === 'HTML' && /^[0-9A-Fa-f]{6}$/.test(v)) out.set(name, v.toUpperCase())
    else if (model === 'rgb' && nums.length === 3) out.set(name, hex(nums.map((x) => x * 255)))
    else if (model === 'RGB' && nums.length === 3) out.set(name, hex(nums))
    else if (model === 'gray' && nums.length === 1) out.set(name, hex([nums[0] * 255, nums[0] * 255, nums[0] * 255]))
  }
  return out
}

/** The Word font closest to the paper's text font. Word has no Computer Modern, so a paper in the
 *  default font gets Times New Roman: a serif every Word, Pages and Google Docs has. */
function fontOf(pre: string): string {
  const main = /\\setmainfont\s*(?:\[[^\]]*\])?\s*\{([^}]+)\}/.exec(pre)
  if (main) return main[1].trim()
  const rm = /\\renewcommand\s*\{?\\rmdefault\}?\s*\{(\w+)\}/.exec(pre)?.[1] ?? ''
  const sans = /\\renewcommand\s*\{?\\familydefault\}?\s*\{?\\sfdefault\}?/.test(pre)
  if (sans) return 'Arial'
  const has = (re: RegExp): boolean => usesPackage(pre, re)
  if (has(/^(mathpazo|palatino|newpxtext|pxfonts|tgpagella|mathpple|qpalatin)$/) || /^(ppl|pplx|pplj)$/.test(rm)) return 'Palatino Linotype'
  if (has(/^(bookman|tgbonum|kmath)$/) || rm === 'pbk') return 'Bookman Old Style'
  if (has(/^(newcent|tgschola|fouriernc|qcentury)$/) || rm === 'pnc') return 'Century Schoolbook'
  if (has(/^(ebgaramond|garamondx|garamond|EBGaramond|cormorantgaramond)$/)) return 'Garamond'
  if (/^(phv|qhv)$/.test(rm)) return 'Arial'
  // Times (and IEEEtran, which is set in Times), and the default Computer Modern.
  return 'Times New Roman'
}

/** LaTeX's own text block for the standard classes when nothing else sets the margins (size1x.clo). */
function classMargins(size: 10 | 11 | 12, paper: { w: number; h: number }, cols: 1 | 2): PaperDesign['margins'] {
  const width0 = { 10: 345, 11: 360, 12: 390 }[size]
  const avail = paper.w - 2 * 72.27
  const textwidth = cols === 2 ? Math.min(avail, 2 * width0) : Math.min(avail, width0)
  const bs = BASELINE[size]
  const textheight = Math.floor((paper.h - 3.5 * 72.27) / bs) * bs + size
  const topmargin = (paper.h - 2 * 72.27 - 12 - 25 - textheight - 30) / 2
  const top = 72.27 + topmargin + 12 + 25
  const side = (paper.w - textwidth) / 2
  return { top, bottom: paper.h - top - textheight, left: side, right: side }
}

/** Read the paper's look from its preamble (everything before \begin{document}, with the files it
 *  \input's) and the start of its body. */
export function readDesign(preamble: string, body = ''): PaperDesign {
  const pre = stripComments(preamble)
  const start = stripComments(body).split(/\\(?:section|chapter)\*?\s*[[{]/)[0]
  const both = pre + '\n' + start
  const dc = /\\documentclass\s*(?:\[([^\]]*)\])?\s*\{([^}]*)\}/.exec(pre)
  const opts = splitOptions(dc?.[1] ?? '')
  const cls = (dc?.[2] ?? 'article').trim()
  const kind: ClassKind = /^IEEEtran$/.test(cls)
    ? 'ieee'
    : /^revtex4/.test(cls)
      ? 'revtex'
      : /^ams(art|proc)$/.test(cls)
        ? 'ams'
        : /^(report|book|memoir|scrreprt|scrbook|amsbook)$/.test(cls)
          ? 'report'
          : 'article'
  const sizeOpt = opts.map((o) => /^(\d+(?:\.\d+)?)pt$/.exec(o)?.[1]).find(Boolean)
  const n = sizeOpt ? Number(sizeOpt) : cls === 'elsarticle' ? 12 : 10
  const size: 10 | 11 | 12 = n < 10.5 ? 10 : n < 11.5 ? 11 : 12
  const em = SIZES[size].normalsize

  // Paper and margins.
  const geo = packageOptions(pre, 'geometry', 'geometry')
  const paperName = (o: string): string | null => /^(a4|a5|b5|letter|legal|executive)paper$/.exec(o)?.[1] ?? null
  let paperKey = opts.map(paperName).find(Boolean) ?? (kind === 'ieee' && opts.includes('a4paper') ? 'a4' : 'letter')
  for (const [k, v] of geo) {
    const p = paperName(k) ?? (k === 'paper' || k === 'papername' ? paperName(v) : null)
    if (p) paperKey = p
  }
  let paper = { ...PAPERS[paperKey] }
  if (geo.has('landscape') || opts.includes('landscape')) paper = { w: paper.h, h: paper.w }
  const twocolumn =
    kind === 'ieee' ? !opts.some((o) => /^(onecolumn|draftcls|draftclsnofoot)$/.test(o)) : opts.includes('twocolumn') || (kind === 'revtex' && opts.includes('reprint'))
  const cols: 1 | 2 = twocolumn && !geo.has('onecolumn') ? 2 : 1

  let margins: PaperDesign['margins']
  let colSep = kind === 'ieee' || kind === 'revtex' ? 18 : 10
  if (kind === 'ieee') {
    const side = Math.max(36, (paper.w - 7.125 * 72.27) / 2)
    margins = { top: 0.75 * 72.27, bottom: 1 * 72.27, left: side, right: side }
    colSep = 0.25 * 72.27
  } else if (kind === 'revtex') {
    const side = (paper.w - (cols === 2 ? 7 : 6.5) * 72.27) / 2
    margins = { top: 0.75 * 72.27, bottom: 1 * 72.27, left: side, right: side }
  } else margins = classMargins(size, paper, cols)
  if (usesPackage(pre, /^fullpage$/)) margins = { top: 72.27, bottom: 72.27, left: 72.27, right: 72.27 }
  if (usesPackage(pre, /^geometry$/) || geo.size) {
    const get = (...keys: string[]): number | null => {
      for (const k of keys) {
        const v = geo.get(k)
        const d = v !== undefined ? dim(v, em) : null
        if (d !== null) return d
      }
      return null
    }
    const pair = (key: string): [number | null, number | null] => {
      const v = geo.get(key)
      if (v === undefined) return [null, null]
      const parts = splitOptions(v)
      const a = dim(parts[0] ?? '', em)
      return [a, parts[1] !== undefined ? dim(parts[1], em) : a]
    }
    const all = get('margin')
    const [hl, hr] = pair('hmargin')
    const [vt, vb] = pair('vmargin')
    let left = get('left', 'lmargin', 'inner') ?? hl ?? all
    let right = get('right', 'rmargin', 'outer') ?? hr ?? all
    let top = get('top', 'tmargin') ?? vt ?? all
    let bottom = get('bottom', 'bmargin') ?? vb ?? all
    const width = get('textwidth', 'width')
    const height = get('textheight', 'height')
    const [tw0, th0] = pair('total')
    const scale = (key: string): number | null => (geo.has(key) ? Number(geo.get(key)) || null : null)
    const textW = width ?? tw0 ?? (left === null && right === null ? paper.w * (scale('hscale') ?? scale('scale') ?? 0.7) : null)
    const textH = height ?? th0 ?? (top === null && bottom === null ? paper.h * (scale('vscale') ?? scale('scale') ?? 0.7) : null)
    if (left === null && right === null) left = right = (paper.w - textW!) / 2
    else if (left === null) left = textW !== null ? paper.w - textW - right! : right
    else if (right === null) right = textW !== null ? paper.w - textW - left : left
    if (top === null && bottom === null) top = bottom = (paper.h - textH!) / 2
    else if (top === null) top = textH !== null ? paper.h - textH - bottom! : bottom
    else if (bottom === null) bottom = textH !== null ? paper.h - textH - top : top
    margins = { left: left!, right: right!, top: top!, bottom: bottom! }
    colSep = get('columnsep') ?? colSep
  }
  const cs = /\\setlength\s*\{?\\columnsep\}?\s*\{?([^}\n]+)\}?/.exec(pre)
  if (cs) colSep = dim(cs[1], em) ?? colSep

  // Line spacing.
  let stretch = 1
  const ss = packageOptions(pre, 'setspace')
  const spacing = /\\(onehalfspacing|doublespacing|singlespacing)\b|\\setstretch\s*\{([\d.]+)\}|\\linespread\s*\{([\d.]+)\}|\\renewcommand\s*\{?\\baselinestretch\}?\s*\{([\d.]+)\}/.exec(both)
  if (ss.has('onehalfspacing')) stretch = ONEHALF[size]
  if (ss.has('doublespacing')) stretch = DOUBLE[size]
  if (spacing) {
    if (spacing[1] === 'onehalfspacing') stretch = ONEHALF[size]
    else if (spacing[1] === 'doublespacing') stretch = DOUBLE[size]
    else if (spacing[1] === 'singlespacing') stretch = 1
    else stretch = Number(spacing[2] ?? spacing[3] ?? spacing[4]) || 1
  }

  // Paragraphs.
  let parindent = kind === 'ieee' || kind === 'revtex' || cols === 2 ? em : { 10: 15, 11: 17, 12: 18 }[size]
  let parskip = 0
  if (usesPackage(pre, /^parskip$/)) {
    parindent = 0
    parskip = 0.5 * BASELINE[size] * stretch
  }
  const length = (name: string): string | null =>
    new RegExp(`\\\\setlength\\s*\\{?\\\\${name}\\}?\\s*\\{([^}]*)\\}|\\\\${name}\\s*=?\\s*(-?[\\d.]+\\s*[a-z]{2})`).exec(both)?.slice(1).find(Boolean) ?? null
  const pi = length('parindent')
  if (pi !== null) parindent = dim(pi, em) ?? (/^\s*0\s*$/.test(pi) ? 0 : parindent)
  const ps = length('parskip')
  if (ps !== null) {
    const rel = /^\s*([\d.]*)\s*\\baselineskip/.exec(ps)
    const named: Record<string, number> = { smallskipamount: 3, medskipamount: 6, bigskipamount: 12 }
    const nm = /^\s*\\(smallskipamount|medskipamount|bigskipamount)/.exec(ps)
    parskip = rel ? (Number(rel[1]) || 1) * BASELINE[size] * stretch : nm ? named[nm[1]] : (dim(ps, em) ?? (/^\s*0\s*$/.test(ps) ? 0 : parskip))
  }

  // Links: black unless colorlinks.
  const hyper = packageOptions(pre, 'hyperref', 'hypersetup')
  const colorlinks = (hyper.get('colorlinks') ?? 'false') !== 'false' && !hyper.has('hidelinks')
  const linkColor = colorlinks ? colorHex(hyper.get('linkcolor') ?? hyper.get('allcolors') ?? 'red', definedColors(pre)) : null

  const styleMatch = /\\pagestyle\s*\{(\w+)\}/.exec(both)
  const pageNumbers = styleMatch ? styleMatch[1] !== 'empty' : !(kind === 'ieee' && opts.includes('conference'))

  const hasChapters = kind === 'report' && cls !== 'amsbook' ? true : /\\chapter\*?\s*[[{]/.test(body)
  const depth = /\\setcounter\s*\{secnumdepth\}\s*\{(-?\d+)\}/.exec(pre)
  const secnumdepth = depth ? Number(depth[1]) : kind === 'report' ? 2 : kind === 'ieee' ? 4 : 3
  const within = /\\(?:numberwithin|counterwithin\*?)\s*\{equation\}\s*\{(section|chapter)\}/.exec(pre)
  const eqWithin = within ? (within[1] as 'section' | 'chapter') : kind === 'report' ? 'chapter' : null
  const renamed = (name: string): string | null => {
    const m = new RegExp(`\\\\renewcommand\\s*\\{?\\\\${name}\\}?\\s*\\{([^{}]*)\\}`).exec(both)
    return m ? m[1].trim() : null
  }
  const refname = (kind === 'report' ? renamed('bibname') : null) ?? renamed('refname') ?? (kind === 'report' ? 'Bibliography' : 'References')
  const abstractname = renamed('abstractname') ?? 'Abstract'

  return {
    cls,
    kind,
    size,
    font: fontOf(pre),
    paper,
    margins,
    cols,
    colSep,
    stretch,
    parindent,
    parskip,
    linkColor,
    pageNumbers,
    secnumdepth,
    hasChapters,
    eqWithin,
    refname,
    abstractname,
    cite: citeStyle(pre, body, kind),
    titleDate: kind === 'article' || kind === 'report',
    bibHang: 0
  }
}

/** The citation package, its options and the bibliography style. */
export function citeStyle(pre: string, body: string, kind: ClassKind): CiteStyle {
  const bst = /\\bibliographystyle\s*\{([^}]+)\}/.exec(stripComments(pre + '\n' + body))?.[1].trim() ?? ''
  const sortedList = /^(plain|abbrv|alpha|plainnat|abbrvnat|siam|acm|apalike|amsplain|amsalpha|plainurl|abbrvurl|alphaurl|ieeetr_sorted)$/.test(bst)
  const numericBst = /^(plain|unsrt|abbrv|alpha|ieeetr|IEEEtran|IEEEtranS|siam|acm|naturemag|nature|science|apsrev.*|achemso|rsc|vancouver|ama|unsrturl|plainurl|abbrvurl|amsplain|phjcp|aipnum.*|unsrtnat|plainnat|abbrvnat)$/.test(bst)
  const base: CiteStyle = { pkg: 'none', mode: 'numeric', round: false, sort: false, compress: false, separate: kind === 'ieee', sortedList, bst, movePunct: false }
  if (usesPackage(pre, /^biblatex$/)) {
    const o = packageOptions(pre, 'biblatex')
    const style = o.get('citestyle') ?? o.get('style') ?? 'numeric'
    const ay = /authoryear|apa|chicago|mla|harvard|verbose|authortitle/.test(style)
    const super_ = /nature|science|chem-acs|chem-rsc/.test(style)
    const sortedList = ay || /^(numeric|numeric-comp|numeric-verb|alphabetic|alphabetic-verb)$/.test(o.get('sorting') ? 'x' : style) || /^(nyt|nty|nyvt|anyt|anyvt|ynt|ydnt)$/.test(o.get('sorting') ?? '')
    return { ...base, pkg: 'biblatex', mode: ay ? 'authoryear' : super_ ? 'super' : 'numeric', sort: !ay, compress: /comp|nature|science|phys|chem/.test(style), sortedList }
  }
  if (kind === 'revtex' || usesPackage(pre, /^natbib$/)) {
    const o = packageOptions(pre, 'natbib', 'setcitestyle')
    for (const m of pre.matchAll(/\\citestyle\s*\{([^}]+)\}/g)) o.set(m[1].trim(), 'true')
    const super_ = o.has('super')
    const numbers = super_ || o.has('numbers') || kind === 'revtex' || (!o.has('authoryear') && numericBst && !/nat$/.test(bst))
    return {
      ...base,
      pkg: 'natbib',
      mode: super_ ? 'super' : numbers ? 'numeric' : 'authoryear',
      round: numbers ? o.has('round') : !o.has('square'),
      sort: o.has('sort') || o.has('sort&compress') || kind === 'revtex',
      compress: o.has('compress') || o.has('sort&compress') || kind === 'revtex'
    }
  }
  if (usesPackage(pre, /^cite$/)) {
    const o = packageOptions(pre, 'cite')
    const sup = o.has('super') || o.has('superscript')
    return { ...base, pkg: 'cite', mode: sup ? 'super' : 'numeric', sort: !o.has('nosort'), compress: !o.has('nocompress') && !o.has('nosort'), movePunct: sup && !o.has('nomove') }
  }
  return base
}

// ---------- 2. The reference document ----------

interface Para {
  jc?: 'both' | 'center' | 'left' | 'right'
  before?: number
  after?: number
  line?: number // at least, in points
  left?: number
  right?: number
  firstLine?: number
  hanging?: number
  tab?: number
  keepNext?: boolean
  keepLines?: boolean
  outline?: number
}
interface Run {
  size?: number
  b?: boolean
  i?: boolean
  caps?: boolean
  smallCaps?: boolean
  color?: string
  font?: string
  vanish?: boolean
  superscript?: boolean
  noUnderline?: boolean
}

function pPr(p: Para): string {
  let x = ''
  if (p.keepNext) x += '<w:keepNext/>'
  if (p.keepLines) x += '<w:keepLines/>'
  if (p.tab !== undefined) x += `<w:tabs><w:tab w:val="left" w:pos="${tw(p.tab)}"/></w:tabs>`
  const sp: string[] = []
  if (p.before !== undefined) sp.push(`w:before="${tw(p.before)}"`)
  if (p.after !== undefined) sp.push(`w:after="${tw(p.after)}"`)
  if (p.line !== undefined) sp.push(`w:line="${tw(p.line)}" w:lineRule="atLeast"`)
  if (sp.length) x += `<w:spacing ${sp.join(' ')}/>`
  const ind: string[] = []
  if (p.left !== undefined) ind.push(`w:left="${tw(p.left)}"`)
  if (p.right !== undefined) ind.push(`w:right="${tw(p.right)}"`)
  if (p.hanging !== undefined) ind.push(`w:hanging="${tw(p.hanging)}"`)
  else if (p.firstLine !== undefined) ind.push(`w:firstLine="${tw(p.firstLine)}"`)
  if (ind.length) x += `<w:ind ${ind.join(' ')}/>`
  if (p.jc) x += `<w:jc w:val="${p.jc}"/>`
  if (p.outline !== undefined) x += `<w:outlineLvl w:val="${p.outline}"/>`
  return x ? `<w:pPr>${x}</w:pPr>` : ''
}

function rPr(r: Run): string {
  let x = ''
  if (r.font) x += `<w:rFonts w:ascii="${r.font}" w:hAnsi="${r.font}" w:eastAsia="${r.font}" w:cs="${r.font}"/>`
  if (r.b !== undefined) x += r.b ? '<w:b/><w:bCs/>' : '<w:b w:val="0"/><w:bCs w:val="0"/>'
  if (r.i !== undefined) x += r.i ? '<w:i/><w:iCs/>' : '<w:i w:val="0"/><w:iCs w:val="0"/>'
  if (r.caps) x += '<w:caps/>'
  if (r.smallCaps) x += '<w:smallCaps/>'
  if (r.vanish) x += '<w:vanish/>'
  if (r.color) x += `<w:color w:val="${r.color}"/>`
  if (r.size !== undefined) x += `<w:sz w:val="${hp(r.size)}"/><w:szCs w:val="${hp(r.size)}"/>`
  if (r.noUnderline) x += '<w:u w:val="none"/>'
  if (r.superscript) x += '<w:vertAlign w:val="superscript"/>'
  return x ? `<w:rPr>${x}</w:rPr>` : ''
}

const escXml = (s: string): string => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!)

function paraStyle(id: string, name: string, based: string | null, p: Para, r: Run = {}, opts: { next?: string; qFormat?: boolean } = {}): string {
  return (
    `<w:style w:type="paragraph"${id === 'Normal' ? ' w:default="1"' : ''}${/^(Normal|Heading\d|Title|Subtitle|Caption|FootnoteText|BodyText|BlockText|TOCHeading|Bibliography)$/.test(id) ? '' : ' w:customStyle="1"'} w:styleId="${id}">` +
    `<w:name w:val="${escXml(name)}"/>${based ? `<w:basedOn w:val="${based}"/>` : ''}${opts.next ? `<w:next w:val="${opts.next}"/>` : ''}${opts.qFormat === false ? '' : '<w:qFormat/>'}` +
    pPr(p) +
    rPr(r) +
    '</w:style>'
  )
}

const charStyle = (id: string, name: string, r: Run, based = 'DefaultParagraphFont'): string =>
  `<w:style w:type="character"${id === 'DefaultParagraphFont' ? ' w:default="1"' : ' w:customStyle="1"'} w:styleId="${id}"><w:name w:val="${name}"/>${id === 'DefaultParagraphFont' ? '<w:uiPriority w:val="1"/><w:semiHidden/><w:unhideWhenUsed/>' : `<w:basedOn w:val="${based}"/>`}${rPr(r)}</w:style>`

/** word/styles.xml for the paper: every style Pandoc's Word writer uses, in the paper's look. */
export function stylesXml(d: PaperDesign): string {
  const S = SIZES[d.size]
  const fs = S.normalsize
  const ex = 0.43 * fs
  const line = (size: number, stretch = d.stretch): number => size * 1.2 * stretch
  const body = line(fs)
  const ieee = d.kind === 'ieee'
  const revtex = d.kind === 'revtex'
  const ams = d.kind === 'ams'
  const two = d.cols === 2
  const captionSize = ieee ? S.footnotesize : revtex || ams ? S.small : fs
  const bibSize = ieee ? S.footnotesize : revtex || ams ? S.small : fs
  const heading = (n: number): [Para, Run] => {
    const keep = { keepNext: true, keepLines: true, outline: n - 1, jc: 'left' as const, firstLine: 0, line: undefined as number | undefined }
    if (ieee) {
      if (n === 1) return [{ ...keep, jc: 'center', before: 1.5 * ex + 4, after: 0.7 * ex + 2 }, { size: fs, smallCaps: true, b: false }]
      if (n === 2) return [{ ...keep, before: 1.5 * ex, after: 0.7 * ex }, { size: fs, i: true, b: false }]
      return [{ ...keep, before: ex, after: 0, firstLine: fs }, { size: fs, i: true, b: false }]
    }
    if (revtex) {
      if (n === 1) return [{ ...keep, jc: 'center', before: 12, after: 6 }, { size: S.small, b: true, caps: true }]
      if (n === 2) return [{ ...keep, jc: 'center', before: 10, after: 6 }, { size: S.small, b: true }]
      return [{ ...keep, jc: 'center', before: 8, after: 4 }, { size: S.small, i: true, b: false }]
    }
    if (ams) {
      if (n === 1) return [{ ...keep, jc: 'center', before: 2 * body, after: 0.5 * body }, { size: fs, smallCaps: true, b: false }]
      if (n === 2) return [{ ...keep, before: body, after: 0 }, { size: fs, b: true }]
      return [{ ...keep, before: body, after: 0 }, { size: fs, i: true, b: false }]
    }
    // article, report, book and the many classes that look like them.
    const k = d.hasChapters ? n - 1 : n // 0 chapter, 1 section…
    if (k === 0) return [{ ...keep, before: 50, after: 40, line: line(S.Huge, 1) }, { size: S.Huge, b: true }]
    if (k === 1) return [{ ...keep, before: 3.5 * ex, after: 2.3 * ex, line: line(S.Large, 1) }, { size: S.Large, b: true }]
    if (k === 2) return [{ ...keep, before: 3.25 * ex, after: 1.5 * ex, line: line(S.large, 1) }, { size: S.large, b: true }]
    if (k === 3) return [{ ...keep, before: 3.25 * ex, after: 1.5 * ex }, { size: fs, b: true }]
    if (k === 4) return [{ ...keep, before: 3.25 * ex, after: 0 }, { size: fs, b: true }]
    return [{ ...keep, before: 3.25 * ex, after: 0, left: d.parindent }, { size: fs, b: true }]
  }
  const headings = Array.from({ length: 9 }, (_, i) => {
    const [p, r] = heading(i + 1)
    return paraStyle(`Heading${i + 1}`, `heading ${i + 1}`, 'Normal', p, r, { next: 'BodyText' })
  })

  // Title block and abstract, as \maketitle and the abstract environment set them.
  let title: [Para, Run] = [{ jc: 'center', before: 2 * fs, after: 1.5 * fs, line: line(S.LARGE, 1), keepNext: true }, { size: S.LARGE }]
  let author: [Para, Run] = [{ jc: 'center', before: 0, after: 0.5 * fs, line: line(S.large, 1), keepNext: true }, { size: S.large }]
  let date: [Para, Run] = [{ jc: 'center', before: 0.5 * fs, after: 1.5 * fs, keepNext: true }, { size: S.large }]
  let absTitle: [Para, Run] = [{ jc: 'center', before: 0.5 * fs, after: 0.2 * fs, keepNext: true, firstLine: 0 }, { size: S.small, b: true }]
  let abs: [Para, Run] = [{ jc: 'both', left: 2.5 * fs, right: 2.5 * fs, firstLine: 1.5 * S.small, after: 0, line: line(S.small) }, { size: S.small }]
  if (two && d.kind === 'article') {
    absTitle = heading(1)
    abs = [{ jc: 'both', firstLine: 0, after: 0 }, {}]
  }
  if (ieee) {
    title = [{ jc: 'center', before: 0, after: 12, line: line(24, 1), keepNext: true }, { size: 24 }]
    author = [{ jc: 'center', before: 0, after: 6, keepNext: true }, { size: 11 }]
    date = [{ jc: 'center' }, { vanish: true }]
    absTitle = [{}, { vanish: true }]
    abs = [{ jc: 'both', firstLine: fs, after: 0, line: line(S.small, 1) }, { size: S.small, b: true }]
  }
  if (revtex) {
    title = [{ jc: 'center', before: 0, after: 12, keepNext: true }, { size: S.large, b: true }]
    author = [{ jc: 'center', before: 0, after: 4, keepNext: true }, { size: S.small }]
    date = [{ jc: 'center', before: 4, after: 8 }, { size: S.small }]
    absTitle = [{}, { vanish: true }]
    abs = [{ jc: 'both', left: 0.5 * 72.27, right: 0.5 * 72.27, firstLine: fs, after: 12 }, { size: S.small }]
  }
  if (ams) {
    title = [{ jc: 'center', before: 0, after: 12, keepNext: true }, { size: S.large, b: true, caps: true }]
    author = [{ jc: 'center', before: 0, after: 12, keepNext: true }, { size: fs, smallCaps: true }]
    absTitle = [{ jc: 'center', before: 0, after: 0, keepNext: true }, { size: S.small, smallCaps: true }]
    abs = [{ jc: 'both', left: 36, right: 36, firstLine: 0, after: 12 }, { size: S.small }]
  }

  const quote: Para = { jc: 'both', left: 2.5 * fs, right: 2.5 * fs, firstLine: 0, before: 0.8 * fs, after: 0.8 * fs }
  const notes = S.footnotesize
  const caption: Run = { size: captionSize, i: false, b: false }
  const link: Run = { color: d.linkColor ?? 'auto', noUnderline: true }
  const hang = d.bibHang || 2.5 * bibSize

  const styles = [
    `<w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="${escXml(d.font)}" w:hAnsi="${escXml(d.font)}" w:eastAsia="${escXml(d.font)}" w:cs="${escXml(d.font)}"/><w:sz w:val="${hp(fs)}"/><w:szCs w:val="${hp(fs)}"/><w:lang w:val="en-US" w:eastAsia="en-US" w:bidi="ar-SA"/></w:rPr></w:rPrDefault>` +
      `<w:pPrDefault><w:pPr><w:spacing w:before="0" w:after="0" w:line="${tw(body)}" w:lineRule="atLeast"/></w:pPr></w:pPrDefault></w:docDefaults>`,
    paraStyle('Normal', 'Normal', null, {}, {}),
    paraStyle('BodyText', 'Body Text', 'Normal', { jc: 'both', firstLine: d.parindent, before: 0, after: d.parskip }, {}),
    paraStyle('FirstParagraph', 'First Paragraph', 'BodyText', { firstLine: 0 }, {}, { next: 'BodyText' }),
    paraStyle('Compact', 'Compact', 'BodyText', { jc: 'left', firstLine: 0, before: 0, after: 0 }, {}),
    paraStyle('DisplayMath', 'Display Math', 'Normal', { jc: 'center', firstLine: 0, before: fs, after: fs, keepLines: true }, {}),
    paraStyle('Title', 'Title', 'Normal', title[0], title[1], { next: 'BodyText' }),
    paraStyle('Subtitle', 'Subtitle', 'Title', { before: 0, after: fs }, { size: S.large }, { next: 'BodyText' }),
    paraStyle('Author', 'Author', 'Normal', author[0], author[1], { next: 'BodyText' }),
    paraStyle('Date', 'Date', 'Normal', date[0], date[1], { next: 'BodyText' }),
    paraStyle('AbstractTitle', 'Abstract Title', 'Normal', absTitle[0], absTitle[1], { next: 'Abstract' }),
    paraStyle('Abstract', 'Abstract', 'Normal', abs[0], abs[1], { next: 'BodyText' }),
    paraStyle('Bibliography', 'Bibliography', 'Normal', { jc: 'both', left: hang, hanging: hang, tab: hang, after: ieee ? 0 : 0.3 * fs, line: line(bibSize) }, { size: bibSize }),
    ...headings,
    paraStyle('BlockText', 'Block Text', 'BodyText', quote, {}, { next: 'BodyText' }),
    paraStyle('FootnoteText', 'Footnote Text', 'Normal', { jc: 'both', firstLine: fs, before: 0, after: 0, line: line(notes, 1) }, { size: notes }),
    paraStyle('FootnoteBlockText', 'Footnote Block Text', 'FootnoteText', { left: 2.5 * fs, right: 2.5 * fs, firstLine: 0 }, {}),
    paraStyle('DefinitionTerm', 'Definition Term', 'Normal', { keepNext: true, before: 0.5 * fs, after: 0 }, { b: true }, { next: 'Definition' }),
    paraStyle('Definition', 'Definition', 'Normal', { jc: 'both', left: 2.5 * fs, after: 0.3 * fs }, {}),
    paraStyle('Caption', 'Caption', 'Normal', { jc: 'both', before: 0, after: fs, line: line(captionSize, 1) }, caption),
    paraStyle('TableCaption', 'Table Caption', 'Caption', ieee ? { jc: 'center', before: fs, after: 0.5 * fs, keepNext: true } : { before: fs, after: 0.6 * fs, keepNext: true }, ieee ? { smallCaps: true } : {}),
    paraStyle('ImageCaption', 'Image Caption', 'Caption', { before: 0, after: 1.2 * fs }, {}),
    paraStyle('Figure', 'Figure', 'Normal', { jc: 'center', before: 1.2 * fs, after: fs, firstLine: 0 }, {}),
    paraStyle('CaptionedFigure', 'Captioned Figure', 'Figure', { keepNext: true }, {}),
    paraStyle('TOCHeading', 'TOC Heading', 'Heading1', { outline: 9 }, {}, { next: 'BodyText' }),
    charStyle('DefaultParagraphFont', 'Default Paragraph Font', {}),
    charStyle('BodyTextChar', 'Body Text Char', {}),
    charStyle('VerbatimChar', 'Verbatim Char', { font: 'Courier New' }, 'BodyTextChar'),
    charStyle('SectionNumber', 'Section Number', {}),
    charStyle('FootnoteReference', 'Footnote Reference', { superscript: true }),
    charStyle('Hyperlink', 'Hyperlink', link, 'BodyTextChar'),
    // Tables: the booktabs look of most papers (a heavier rule above and below, a light one under the header).
    '<w:style w:type="table" w:default="1" w:styleId="Table"><w:name w:val="Table"/><w:qFormat/>' +
      '<w:tblPr><w:jc w:val="center"/><w:tblBorders><w:top w:val="single" w:sz="8" w:space="0" w:color="000000"/><w:bottom w:val="single" w:sz="8" w:space="0" w:color="000000"/></w:tblBorders>' +
      `<w:tblCellMar><w:top w:w="${tw(1.5)}" w:type="dxa"/><w:left w:w="${tw(6)}" w:type="dxa"/><w:bottom w:w="${tw(1.5)}" w:type="dxa"/><w:right w:w="${tw(6)}" w:type="dxa"/></w:tblCellMar></w:tblPr>` +
      '<w:tblStylePr w:type="firstRow"><w:tcPr><w:tcBorders><w:bottom w:val="single" w:sz="4" w:space="0" w:color="000000"/></w:tcBorders><w:vAlign w:val="bottom"/></w:tcPr></w:tblStylePr></w:style>'
  ]
  return (
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n' +
    '<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">' +
    styles.join('') +
    '</w:styles>'
  )
}

/** The page: size, margins, columns and (unless the paper has none) a footer with the page number. */
export function sectPr(d: PaperDesign, opts: { cols?: 1 | 2; continuous?: boolean } = {}): string {
  const cols = opts.cols ?? d.cols
  const footer = Math.max(14, d.margins.bottom - 30 - 3)
  return (
    '<w:sectPr>' +
    (d.pageNumbers ? '<w:footerReference w:type="default" r:id="rIdOtFooter"/>' : '') +
    (opts.continuous ? '<w:type w:val="continuous"/>' : '') +
    `<w:pgSz w:w="${tw(d.paper.w)}" w:h="${tw(d.paper.h)}"${d.paper.w > d.paper.h ? ' w:orient="landscape"' : ''}/>` +
    `<w:pgMar w:top="${tw(d.margins.top)}" w:right="${tw(d.margins.right)}" w:bottom="${tw(d.margins.bottom)}" w:left="${tw(d.margins.left)}" w:header="720" w:footer="${tw(footer)}" w:gutter="0"/>` +
    (cols === 2 ? `<w:cols w:num="2" w:space="${tw(d.colSep)}"/>` : '<w:cols w:space="720"/>') +
    '</w:sectPr>'
  )
}

const FOOTER =
  '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<w:ftr xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">' +
  '<w:p><w:pPr><w:pStyle w:val="Normal"/><w:jc w:val="center"/></w:pPr><w:fldSimple w:instr=" PAGE "><w:r><w:t>1</w:t></w:r></w:fldSimple></w:p></w:ftr>'

/** Pandoc's default reference.docx (its bytes), restyled for this paper. */
export function referenceDocx(files: Docx, d: PaperDesign): Docx {
  const out: Docx = { ...files }
  setText(out, 'word/styles.xml', stylesXml(d))
  const doc = text(out, 'word/document.xml')
  if (doc !== null) {
    const sect = sectPr(d, { continuous: d.cols === 2 })
    setText(out, 'word/document.xml', /<w:sectPr\b[\s\S]*?<\/w:sectPr>/.test(doc) ? doc.replace(/<w:sectPr\b[\s\S]*?<\/w:sectPr>/, sect) : doc.replace('</w:body>', `${sect}</w:body>`))
  }
  if (d.pageNumbers) {
    setText(out, 'word/footer1.xml', FOOTER)
    const rels = text(out, 'word/_rels/document.xml.rels')
    if (rels !== null && !rels.includes('rIdOtFooter'))
      setText(out, 'word/_rels/document.xml.rels', rels.replace('</Relationships>', '<Relationship Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/footer" Id="rIdOtFooter" Target="footer1.xml"/></Relationships>'))
    const types = text(out, '[Content_Types].xml')
    if (types !== null && !types.includes('/word/footer1.xml'))
      setText(out, '[Content_Types].xml', types.replace('</Types>', '<Override PartName="/word/footer1.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.footer+xml"/></Types>'))
  }
  // The theme's fonts too, so anything Word adds later is in the paper's font.
  const theme = text(out, 'word/theme/theme1.xml')
  if (theme !== null) setText(out, 'word/theme/theme1.xml', theme.replace(/(<a:(?:major|minor)Font>\s*<a:latin typeface=")[^"]*"/g, `$1${escXml(d.font)}"`))
  // LaTeX hyphenates; justified text without it has wide gaps, worst in two columns.
  const settings = text(out, 'word/settings.xml')
  if (settings !== null && !/<w:autoHyphenation/.test(settings)) {
    const at = settings.search(/<w:defaultTabStop\b[^>]*\/>/)
    if (at >= 0) {
      const end = settings.indexOf('/>', at) + 2
      setText(out, 'word/settings.xml', settings.slice(0, end) + '<w:autoHyphenation/>' + settings.slice(end))
    }
  }
  return out
}

// ---------- 3. What LaTeX wrote: the .aux and .bbl ----------

export interface TocEntry {
  depth: number // chapter 0, section 1…
  num: string | null // null: not numbered (beyond secnumdepth, or \addcontentsline)
  title: string // normalised for matching: lowercase letters and digits only
}
export interface AuxData {
  toc: TocEntry[]
  labels: Record<string, { num: string; kind: string }> // kind from hyperref's anchor: section, equation, figure…
  bibcite: Record<string, { num: string; year: string; short: string; long: string }>
  biblatex: boolean
}

const DEPTH: Record<string, number> = { part: -1, chapter: 0, section: 1, subsection: 2, subsubsection: 3, paragraph: 4, subparagraph: 5 }

/** The balanced {…} group starting at s[i] (which must be '{'): its content and the index after it. */
export function group(s: string, i: number): { body: string; end: number } | null {
  while (i < s.length && /\s/.test(s[i])) i++
  if (s[i] !== '{') return null
  let depth = 0
  for (let j = i; j < s.length; j++) {
    if (s[j] === '\\') {
      j++
      continue
    }
    if (s[j] === '{') depth++
    else if (s[j] === '}' && --depth === 0) return { body: s.slice(i + 1, j), end: j + 1 }
  }
  return null
}

/** A heading's title reduced to what both LaTeX's table of contents and Pandoc's text agree on. */
export function normTitle(t: string): string {
  return t
    .replace(/\\LaTeXe\b/g, 'LaTeX2e')
    .replace(/\\(La)?TeX\b/g, (m) => m.slice(1))
    .replace(/\\[A-Za-z@]+\*?/g, '')
    .replace(/\\./g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]/g, '')
}

/** Read the .aux files of a compile (the main one with the \@input'ed ones already spliced in). */
export function readAux(aux: string): AuxData {
  const out: AuxData = { toc: [], labels: {}, bibcite: {}, biblatex: /\\abx@aux|\\babel@aux|biblatex/.test(aux) && !/\\bibcite\b/.test(aux) }
  const re = /\\@writefile\s*\{toc\}|\\newlabel\s*\{([^}]*)\}|\\bibcite\s*\{([^}]*)\}/g
  for (let m = re.exec(aux); m; m = re.exec(aux)) {
    const at = m.index + m[0].length
    if (m[0].startsWith('\\@writefile')) {
      const g = group(aux, at)
      if (!g) continue
      re.lastIndex = g.end
      const cl = /^\s*\\contentsline\s*/.exec(g.body)
      if (!cl) continue
      const type = group(g.body, cl[0].length)
      const title = type && group(g.body, type.end)
      if (!type || !title || !(type.body.trim() in DEPTH)) continue
      let t = title.body.trim()
      let num: string | null = null
      const nl = /^\\numberline\s*/.exec(t)
      const ams = /^\\toc(?:part|chapter|section|subsection|subsubsection|paragraph|subparagraph)\s*/.exec(t)
      if (nl) {
        const n = group(t, nl[0].length)
        if (n) {
          num = n.body.trim() || null
          t = t.slice(n.end)
        }
      } else if (ams) {
        const a = group(t, ams[0].length)
        const b = a && group(t, a.end)
        const c = b && group(t, b.end)
        if (b && c) {
          num = b.body.trim() || null
          t = c.body
        }
      }
      if (DEPTH[type.body.trim()] >= 0) out.toc.push({ depth: DEPTH[type.body.trim()], num, title: normTitle(t) })
    } else if (m[1] !== undefined) {
      const g = group(aux, at)
      if (!g) continue
      re.lastIndex = g.end
      const num = group(g.body, 0)
      const page = num && group(g.body, num.end)
      const name = page && group(g.body, page.end)
      const anchor = name && group(g.body, name.end)
      if (num) out.labels[m[1]] = { num: cleanNum(num.body), kind: anchor ? anchor.body.replace(/[.*].*$/, '') : '' }
    } else if (m[2] !== undefined) {
      const g = group(aux, at)
      if (!g) continue
      re.lastIndex = g.end
      const parts: string[] = []
      if (/^\s*\{/.test(g.body)) {
        let i = 0
        for (let k = 0; k < 4; k++) {
          const p = group(g.body, i)
          if (!p) break
          parts.push(p.body)
          i = p.end
        }
      } else parts.push(g.body)
      const natexlab = (x: string): string => x.replace(/\\natexlab\s*\{([^{}]*)\}/g, '$1')
      out.bibcite[m[2].trim()] = { num: cleanNum(parts[0] ?? ''), year: natexlab(parts[1] ?? '').replace(/[{}]/g, ''), short: natexlab(unbrace(parts[2] ?? '')), long: natexlab(unbrace(parts[3] ?? '')) }
    }
  }
  return out
}

/** A number as LaTeX wrote it in the .aux: "\relax 1.2", "{\upshape II}" → "1.2", "II". */
const cleanNum = (s: string): string =>
  s
    .replace(/\\(relax|upshape|textup|normalfont|ignorespaces|protect)\b\s*/g, '')
    .replace(/[{}]/g, '')
    .replace(/~/g, ' ')
    .trim()

export interface BibItem {
  key: string
  label: string | null // the [optional] label of \bibitem
  body: string // the entry, as LaTeX
}

/** The entries of a thebibliography environment (a .bbl file, or one written in the paper). */
export function readBbl(bbl: string): { widest: string; items: BibItem[] } | null {
  const begin = /\\begin\s*\{thebibliography\}\s*/.exec(bbl)
  if (!begin) return null
  const w = group(bbl, begin.index + begin[0].length)
  const endAt = bbl.search(/\\end\s*\{thebibliography\}/)
  const inner = bbl.slice(w ? w.end : begin.index + begin[0].length, endAt < 0 ? bbl.length : endAt)
  const items: BibItem[] = []
  const re = /\\bibitem\b\s*/g
  const starts: { at: number; label: string | null; key: string; bodyAt: number }[] = []
  for (let m = re.exec(inner); m; m = re.exec(inner)) {
    let i = m.index + m[0].length
    let label: string | null = null
    if (inner[i] === '[') {
      let depth = 0
      let j = i
      for (; j < inner.length; j++) {
        if (inner[j] === '{') depth++
        else if (inner[j] === '}') depth--
        else if (inner[j] === ']' && depth === 0) break
      }
      label = unbrace(inner.slice(i + 1, j))
      i = j + 1
    }
    const k = group(inner, i)
    if (!k) continue
    starts.push({ at: m.index, label, key: k.body.trim(), bodyAt: k.end })
    re.lastIndex = k.end
  }
  starts.forEach((s, n) => items.push({ key: s.key, label: s.label, body: inner.slice(s.bodyAt, n + 1 < starts.length ? starts[n + 1].at : inner.length).trim() }))
  return { widest: w?.body ?? '', items }
}

/** An entry's LaTeX cleaned of what only BibTeX styles use (\newblock, \bibinfo, revtex's \bibfield…). */
export function cleanEntry(body: string): string {
  let s = body
    .replace(/\\newblock\b/g, ' ')
    .replace(/\\BIBentry(?:ALT|STD)interwordspacing\b|\\BIBentryALTinterwordstretchfactor\b|\\BIBdecl\b|\\BibitemOpen\b|\\bibAnnoteFile\s*\{[^{}]*\}|\\href@noop\s*\{\}/g, '')
    .replace(/\\BibitemShut\s*\{(\w*)\}/g, (_, k) => (k === 'Stop' ? '.' : ''))
    .replace(/\\(?:bibinfo|bibfield)\s*\{[^{}]*\}/g, '')
    .replace(/\\selectlanguage\s*\{[^{}]*\}|\\foreignlanguage\s*\{[^{}]*\}/g, '')
    .replace(/\\enquote\s*\{([^{}]*)\}/g, "``$1''")
    .replace(/\\(?:bibnamefont|bibfnamefont|citenamefont|natexlab|bibinfo@X@Doi)\b/g, '')
    .replace(/\\doi\s*\{([^{}]*)\}/g, 'doi:~\\url{$1}')
    .replace(/\\(?:Eprint|eprint)\s*(?:\{[^{}]*\})?\s*\{([^{}]*)\}/g, '$1')
    .replace(/\n\s*\n/g, '\n')
  // Spaces left at the start of lines by the removals don't matter to TeX or Pandoc.
  s = s.replace(/[ \t]+\n/g, '\n')
  return s.trim()
}

/** How wide the reference list's labels are (the hanging indent), in points. */
export function labelWidth(label: string, d: PaperDesign): number {
  const S = SIZES[d.size]
  const size = d.kind === 'ieee' ? S.footnotesize : d.kind === 'revtex' || d.kind === 'ams' ? S.small : S.normalsize
  return Math.max(1.5 * size, (label.length * 0.55 + 0.6) * size)
}

// ---------- 4. Citations and the reference list as text ----------

export interface CiteContext {
  style: CiteStyle
  /** key → label (number) and natbib's author/year. */
  bib: Record<string, { num: string; year: string; short: string; long: string }>
}

const link = (key: string, s: string): string => `\\hyperlink{ref-${key}}{${s}}`

/** Runs of 3 or more consecutive numbers become ranges ("1–3"), as cite and natbib's compress do. */
function compressed(items: { key: string; num: string }[], wrap: (s: string) => string, sep: string, dash: string): string {
  const out: string[] = []
  for (let i = 0; i < items.length; ) {
    let j = i
    while (j + 1 < items.length && /^\d+$/.test(items[j].num) && Number(items[j + 1].num) === Number(items[j].num) + 1) j++
    if (j - i >= 2) {
      out.push(wrap(link(items[i].key, items[i].num)) + dash + wrap(link(items[j].key, items[j].num)))
      i = j + 1
    } else {
      out.push(wrap(link(items[i].key, items[i].num)))
      i++
    }
  }
  return out.join(sep)
}

/**
 * The text of one citation command as the PDF shows it, written as LaTeX for Pandoc. `cmd` is the
 * command name without the backslash (cite, citep, citet, citeauthor…), `opt1`/`opt2` its optional
 * arguments. Returns null when a key isn't known.
 */
export function citeText(cmd: string, star: boolean, opt1: string | null, opt2: string | null, keyList: string, ctx: CiteContext): string | null {
  const { style, bib } = ctx
  const keys = [...new Set(keyList.split(',').map((k) => k.trim()).filter(Boolean))]
  if (cmd === 'nocite') return ''
  if (!keys.length) return ''
  if (keys.some((k) => !bib[k])) return null
  // natbib: \citep[post]{…} or \citep[pre][post]{…}; LaTeX's \cite[post]{…}.
  const pre = opt2 !== null ? opt1 ?? '' : ''
  const post = opt2 !== null ? opt2 : (opt1 ?? '')
  const c = cmd.toLowerCase()
  const items = keys.map((key) => ({ key, ...bib[key] }))
  const name = (it: (typeof items)[number]): string => (star && it.long ? it.long : it.short) || it.num
  const open = style.round ? '(' : '['
  const close = style.round ? ')' : ']'

  if (c === 'citeauthor') return items.map((it) => link(it.key, name(it))).join(', ')
  if (c === 'citeyear') return items.map((it) => link(it.key, it.year || it.num)).join(', ')
  if (c === 'citeyearpar') return `(${items.map((it) => link(it.key, it.year || it.num)).join(', ')})`

  if (style.mode === 'authoryear' && items.every((it) => it.short && it.year)) {
    const withNote = (s: string): string => (pre ? `${pre} ` : '') + s + (post ? `, ${post}` : '')
    if (c === 'citet' || c === 'cite')
      return items.map((it, i) => `${link(it.key, name(it))} (${i === 0 && pre ? `${pre} ` : ''}${link(it.key, it.year)}${i === items.length - 1 && post ? `, ${post}` : ''})`).join('; ')
    if (c === 'citealt') return withNote(items.map((it) => `${link(it.key, name(it))} ${link(it.key, it.year)}`).join('; '))
    if (c === 'citealp') return withNote(items.map((it) => `${link(it.key, name(it))}, ${link(it.key, it.year)}`).join('; '))
    // \citep and anything else natbib has
    return `${open}${withNote(items.map((it) => `${link(it.key, name(it))}, ${link(it.key, it.year)}`).join('; '))}${close}`
  }

  // Numbers.
  let list = items
  if (style.sort && items.every((it) => /^\d+$/.test(it.num))) list = [...items].sort((a, b) => Number(a.num) - Number(b.num))
  const sup = style.mode === 'super'
  const nums = (wrap: (s: string) => string, sep: string, dash: string): string =>
    style.compress ? compressed(list, wrap, sep, dash) : list.map((it) => wrap(link(it.key, it.num))).join(sep)
  if (c === 'citenum' || c === 'citealp' || c === 'citealt') return (pre ? `${pre} ` : '') + nums((s) => s, ', ', '--') + (post ? `, ${post}` : '')
  if (c === 'citet') {
    // natbib in numbers mode: "Knuth [1]" (or "Knuth¹").
    return list.map((it) => `${name(it) === it.num ? '(author?)' : name(it)}${sup ? `\\textsuperscript{${link(it.key, it.num)}}` : `~${open}${link(it.key, it.num)}${close}`}`).join(', ')
  }
  if (sup && !pre && !post) return `\\textsuperscript{${nums((s) => s, ',', '--')}}`
  if (style.separate) {
    // IEEEtran: [1], [3], [5]–[7], and a note goes in the last bracket.
    const s = nums((x) => `[${x}]`, ', ', '--')
    return post ? s.replace(/\]$/, `, ${post}]`) : s
  }
  return `${open}${pre ? `${pre} ` : ''}${nums((s) => s, ', ', '--')}${post ? `, ${post}` : ''}${close}`
}

/** Citation commands this replaces (natbib's and LaTeX's; biblatex's go through citeproc). */
export const CITE_RE = /\\(cite|citep|citet|citealp|citealt|citeauthor|citeyear|citeyearpar|citenum|Cite|Citep|Citet|Citealp|Citealt|Citeauthor|nocite)(\*?)\s*(?:\[([^\]]*)\])?\s*(?:\[([^\]]*)\])?\s*\{([^}]*)\}/g

/** Every citation in a file's text replaced by citeText's version; zones (comments, verbatim) are left alone. */
export function replaceCitations(src: string, zones: [number, number][], ctx: CiteContext): string {
  let out = ''
  let from = 0
  for (const m of src.matchAll(CITE_RE)) {
    const at = m.index!
    if (zones.some(([a, b]) => at >= a && at < b)) continue
    const [all, cmd, star, o1, o2, keys] = m
    const t = citeText(cmd, star === '*', o1 ?? null, o2 ?? null, keys, ctx)
    if (t === null) continue
    out += src.slice(from, at)
    from = at + all.length
    if (!t.startsWith('\\textsuperscript')) {
      out += `{${t}}`
      continue
    }
    // A superscript number sits right against the word before it (natbib and cite.sty both \unskip),
    // and cite.sty moves the punctuation after it to its front: "shown.¹" from "shown~\cite{x}.".
    const gap = /[ \t~]*(?:\n[ \t]*)?$/.exec(out)!
    const line = out.slice(out.lastIndexOf('\n', gap.index - 1) + 1, gap.index)
    // Not across a blank line (a new paragraph), nor onto a line with a comment, which would swallow it.
    if (gap.index > 0 && out[gap.index - 1] !== '\n' && !(gap[0].includes('\n') && line.includes('%'))) out = out.slice(0, gap.index)
    const punct = ctx.style.movePunct ? /^[.,:;]+/.exec(src.slice(from))?.[0] ?? '' : ''
    from += punct.length
    out += `${punct}{${t}}`
  }
  return out + src.slice(from)
}

/** Every key the paper cites (for checking that LaTeX's output covers them); zones(text) are the
 *  spans to skip (comments, verbatim: `\verb|\cite{|` isn't a citation). */
export function citedKeys(texts: string[], zones: (text: string) => [number, number][]): Set<string> {
  const out = new Set<string>()
  for (const t of texts) {
    const skip = zones(t)
    for (const m of t.matchAll(CITE_RE)) {
      if (m[1] === 'nocite' || skip.some(([a, b]) => m.index! >= a && m.index! < b)) continue
      for (const k of m[5].split(',')) if (k.trim()) out.add(k.trim())
    }
  }
  return out
}

/** The label of an entry in the reference list, as the PDF shows it. */
export function listLabel(num: string, style: CiteStyle): string {
  if (style.mode === 'authoryear') return ''
  if (style.mode === 'super' && style.pkg === 'natbib') return `${num}.`
  return `[${num}]`
}

/**
 * The reference list as LaTeX for Pandoc: an environment Pandoc keeps as a Div, one paragraph per
 * entry, each starting with XQOTXB<n>QX so the Lua filter can give it its label and link target.
 */
export function bibliographyTex(items: BibItem[]): string {
  const defs = '\\providecommand{\\natexlab}[1]{#1}\\providecommand{\\bibinfo}[2]{#2}\\providecommand{\\bibfield}[2]{#2}\n'
  return `${defs}\\begin{otbibliography}\n${items.map((it, i) => `XQOTXB${i + 1}QX ${cleanEntry(it.body)}`).join('\n\n')}\n\\end{otbibliography}\n`
}

// ---------- The citeproc fallback ----------

/** A small CSL style for numeric papers, used only when LaTeX's own output can't be (never compiled,
 *  or citations added since): Pandoc's default is author–date, which looks nothing like them. */
export function numericCsl(style: CiteStyle): string {
  const sup = style.mode === 'super'
  const citeLayout = sup
    ? '<layout vertical-align="sup" delimiter=","><text variable="citation-number"/></layout>'
    : `<layout prefix="${style.round ? '(' : '['}" suffix="${style.round ? ')' : ']'}" delimiter=", "><group delimiter=", "><text variable="citation-number"/><group delimiter=" "><label variable="locator" form="short"/><text variable="locator"/></group></group></layout>`
  const sort = style.sortedList ? '<sort><key macro="author"/><key variable="issued"/></sort>' : ''
  return `<?xml version="1.0" encoding="utf-8"?>
<style xmlns="http://purl.org/net/xbiblio/csl" class="in-text" version="1.0" demote-non-dropping-particle="sort-only">
  <info><title>OpenTex numeric</title><id>opentex-numeric</id><updated>2026-12-11T00:00:00+00:00</updated></info>
  <macro name="author"><names variable="author"><name initialize-with=". " delimiter=", " and="text" delimiter-precedes-last="never"/><substitute><names variable="editor"/></substitute></names></macro>
  <macro name="year"><date variable="issued"><date-part name="year"/></date></macro>
  <citation collapse="${style.compress ? 'citation-number' : ''}">${style.sort ? '<sort><key variable="citation-number"/></sort>' : ''}${citeLayout}</citation>
  <bibliography entry-spacing="0">${sort}
    <layout suffix=".">
      <text variable="citation-number" prefix="${sup ? '' : '['}" suffix="${sup ? '. ' : '] '}"/>
      <group delimiter=", ">
        <text macro="author"/>
        <text variable="title" quotes="true"/>
        <text variable="container-title" font-style="italic"/>
        <group delimiter=" "><text variable="volume" font-weight="bold"/><text variable="issue" prefix="(" suffix=")"/></group>
        <text variable="page"/>
        <text variable="publisher"/>
        <text macro="year"/>
      </group>
    </layout>
  </bibliography>
</style>
`.replace(' collapse=""', '')
}

// ---------- Dates ----------

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December']
/** \today as LaTeX writes it in English: "December 11, 2026". */
export const longDate = (d: Date): string => `${MONTHS[d.getMonth()]} ${d.getDate()}, ${d.getFullYear()}`

// ---------- 5. The finished file ----------

const roman = (n: number): string => {
  const r: [number, string][] = [[1000, 'M'], [900, 'CM'], [500, 'D'], [400, 'CD'], [100, 'C'], [90, 'XC'], [50, 'L'], [40, 'XL'], [10, 'X'], [9, 'IX'], [5, 'V'], [4, 'IV'], [1, 'I']]
  let s = ''
  for (const [v, c] of r) while (n >= v) (s += c), (n -= v)
  return s
}

/** Add a pPr child (jc, sectPr…) in schema order: before rPr/sectPr/pPrChange if those are there. */
function addToPPr(p: string, el: string, before: RegExp = /<w:(?:rPr|sectPr|pPrChange)\b/): string {
  const open = /<w:pPr>|<w:pPr\s*\/>/.exec(p)
  if (!open) return p.replace(/^<w:p\b[^>]*>/, (m) => `${m}<w:pPr>${el}</w:pPr>`)
  if (open[0].endsWith('/>')) return p.replace(open[0], `<w:pPr>${el}</w:pPr>`)
  const end = p.indexOf('</w:pPr>')
  const inner = p.slice(open.index + open[0].length, end)
  const b = before.exec(inner)
  const at = open.index + open[0].length + (b ? b.index : inner.length)
  return p.slice(0, at) + el + p.slice(at)
}

/** What can only be done in Pandoc's finished document.xml. */
export function finishDocx(files: Docx, d: PaperDesign): void {
  let doc = text(files, 'word/document.xml')
  if (doc === null) return
  // A literal tab (the reference list's label) as Word's tab.
  doc = doc.replace(/<w:t( xml:space="preserve")?>([^<]*\t[^<]*)<\/w:t>/g, (_, sp: string | undefined, t: string) =>
    t
      .split('\t')
      .map((part) => (part ? `<w:t xml:space="preserve">${part}</w:t>` : ''))
      .join('<w:tab/>')
  )
  const styleOf = (p: string): string => /<w:pStyle w:val="([^"]+)"/.exec(p)?.[1] ?? ''
  // Captions LaTeX would centre: those that fit on one line.
  const S = SIZES[d.size]
  const capSize = d.kind === 'ieee' ? S.footnotesize : d.kind === 'revtex' || d.kind === 'ams' ? S.small : S.normalsize
  const width = (d.paper.w - d.margins.left - d.margins.right - (d.cols === 2 ? d.colSep : 0)) / d.cols
  const perLine = width / (capSize * 0.48)
  doc = doc.replace(/<w:p>(?:(?!<\/w:p>)[\s\S])*?<w:pStyle w:val="(?:ImageCaption|TableCaption)"[\s\S]*?<\/w:p>/g, (p) => {
    let out = p
    const plain = p.replace(/<w:instrText>[^<]*<\/w:instrText>/g, '').replace(/<[^>]+>/g, '')
    // IEEE and APS caption labels: "Fig. 1." and "TABLE I".
    if (d.kind === 'ieee' || d.kind === 'revtex') {
      out = out.replace(/(<w:t(?: xml:space="preserve")?>)Figure[ \u00a0](<\/w:t>[\s\S]*?<\/w:fldSimple>(?:<w:bookmarkEnd[^>]*\/>)?<w:r>(?:<w:rPr>[\s\S]*?<\/w:rPr>)?<w:t(?: xml:space="preserve")?>): /, `$1${d.kind === 'ieee' ? 'Fig.' : 'FIG.'} $2. `)
      out = out.replace(
        /(<w:t(?: xml:space="preserve")?>)Table[ \u00a0](<\/w:t><\/w:r><w:fldSimple w:instr="SEQ Table \\\* )ARABIC( ">\s*<w:r>(?:<w:rPr>[\s\S]*?<\/w:rPr>)?<w:t>)(\d+)(<\/w:t>[\s\S]*?<\/w:fldSimple>(?:<w:bookmarkEnd[^>]*\/>)?<w:r>(?:<w:rPr>[\s\S]*?<\/w:rPr>)?<w:t(?: xml:space="preserve")?>): /,
        (_, a: string, b: string, c: string, n: string, e: string) => `${a}TABLE ${b}ROMAN${c}${roman(Number(n))}${e}${d.kind === 'ieee' ? '</w:t></w:r><w:r><w:br/></w:r><w:r><w:t xml:space="preserve">' : '. '}`
      )
    }
    if (plain.length < perLine && d.kind !== 'ieee') out = addToPPr(out, '<w:jc w:val="center"/>')
    return out
  })
  // Pandoc sizes pictures against the whole text width; in two columns, \linewidth is one column.
  if (d.cols === 2) {
    const max = Math.floor(width * (72 / 72.27) * 12700) // EMU
    doc = doc.replace(/<wp:inline\b[\s\S]*?<\/wp:inline>/g, (pic) => {
      const ext = /<wp:extent cx="(\d+)" cy="(\d+)"/.exec(pic)
      if (!ext || Number(ext[1]) <= max) return pic
      const [cx, cy] = [Number(ext[1]), Number(ext[2])]
      const ny = Math.round((cy * max) / cx)
      return pic.replace(new RegExp(`(<(?:wp:extent|a:ext) )cx="${cx}" cy="${cy}"`, 'g'), `$1cx="${max}" cy="${ny}"`)
    })
  }
  // Two columns: the title block spans the page, as \maketitle does; the rest is in two columns.
  if (d.cols === 2) {
    const paras = [...doc.matchAll(/<w:p>[\s\S]*?<\/w:p>|<w:p [^>]*>[\s\S]*?<\/w:p>/g)]
    const top = d.kind === 'revtex' ? /^(Title|Subtitle|Author|Date|AbstractTitle|Abstract)$/ : /^(Title|Subtitle|Author|Date)$/
    let last: RegExpMatchArray | null = null
    for (const m of paras) {
      if (!top.test(styleOf(m[0]))) break
      last = m
    }
    if (last && last.index !== undefined) {
      const p = addToPPr(last[0], sectPr(d, { cols: 1 }), /<w:pPrChange\b/)
      doc = doc.slice(0, last.index) + p + doc.slice(last.index + last[0].length)
    }
  }
  setText(files, 'word/document.xml', doc)
}
