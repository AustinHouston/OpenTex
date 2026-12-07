// A coworker's returned Word copy → suggested changes anchored in your LaTeX source.
//
// Both the copy you sent and the one that came back are converted the same way (pandoc.ts:
// convertForReview), so whatever the conversion adds or loses (citations written out as text,
// numbering, Word-only formatting) is the same in both and cancels out. What's left is what the
// coworker changed, tracked or not:
//   1. Compare the two texts paragraph by paragraph, then word by word (shared/hunks.ts).
//   2. Line up the words of the sent text with your source as it was when sent: the source is read
//      as plain words (LaTeX commands dropped, each word remembering where it is in its file), and
//      OpenTex's hidden line bookmarks pin the two together every line or so.
//   3. Each change whose words all line up becomes an edit of an exact source range. Markup between
//      the words (\emph{…}, ~, line breaks) is kept; only the words change.
//   4. Three-way: the edit is anchored in the source as sent and found again in your current text.
//      If you've changed that passage since, it's a conflict; if it can't be placed at all (inside an
//      equation, a citation, a table's code), it's an "unplaced" card with their text, so nothing is lost.
// Pure functions, no Electron: see word-return.test.ts.

import { type Anchor, anchorAt, contextScore, locate, locateLoose } from '../shared/anchor'
import type { IncomingComment, InboxItem, Review, SentRecord, Suggestion } from '../shared/changes'
import { createHash } from 'crypto'
import { diffSeq } from '../shared/history'
import { Hunk, hunks } from '../shared/hunks'

/** What pandoc.ts's review writer makes of a Word file. */
export interface ReviewText {
  lines: string[]
  changes: { kind: 'ins' | 'del'; author: string; date: string; text?: string }[]
  comments: { id: string; author: string; date: string; text: string }[]
}

export interface ReturnCounts {
  changes: number
  comments: number
  conflicts: number
  unplaced: number
  formatting: boolean
}

// ---------- 1. The converted text, with the markers taken out ----------

interface Stripped {
  text: string
  /** Line bookmarks: XQOTXL<n>QX was at this offset. */
  marks: { at: number; n: number }[]
  /** For each character: the tracked insertion it's in (index into changes), or -1. */
  ins: Int32Array
  /** Tracked deletions: where they were. */
  dels: { at: number; k: number }[]
  comments: { k: number; from: number; to: number }[]
}

const ANY_MARK = /XQOTX([LIJDKZ])(\d+)QX/g

export function strip(doc: ReviewText): Stripped {
  const raw = doc.lines.map((l) => `${l}\n`).join('') // every paragraph ends with a line break
  const parts: string[] = []
  const owner: number[] = []
  let len = 0
  const marks: Stripped['marks'] = []
  const dels: Stripped['dels'] = []
  const open = new Map<number, { k: number; from: number; to: number }>()
  const comments: Stripped['comments'] = []
  const stack: number[] = []
  let last = 0
  const add = (s: string): void => {
    if (!s) return
    parts.push(s)
    const who = stack.length ? stack[stack.length - 1] : -1
    for (let i = 0; i < s.length; i++) owner.push(who)
    len += s.length
  }
  for (const m of raw.matchAll(ANY_MARK)) {
    add(raw.slice(last, m.index))
    last = m.index! + m[0].length
    const n = Number(m[2])
    switch (m[1]) {
      case 'L':
        marks.push({ at: len, n })
        break
      case 'I':
        stack.push(n)
        break
      case 'J':
        stack.pop()
        break
      case 'D':
        dels.push({ at: len, k: n })
        break
      case 'K': {
        const c = { k: n, from: len, to: len }
        open.set(n, c)
        comments.push(c)
        break
      }
      case 'Z': {
        const c = open.get(n)
        if (c) c.to = len
        break
      }
    }
  }
  add(raw.slice(last))
  return { text: parts.join(''), marks, ins: Int32Array.from(owner), dels, comments }
}

// ---------- 2. Your source as plain words ----------

/** A word (or mark, or piece of math) of the source, and where it is. */
export interface SrcTok {
  id: string
  file: string
  from: number
  to: number
  mark?: number
  math?: boolean
}

const MATH_ENVS = /^(equation|align|gather|multline|eqnarray|displaymath|math|flalign|alignat|dmath|dgroup|split|subequations)\*?$/
const SKIP_ENVS = /^(tikzpicture|pgfpicture|picture|circuitikz|forest|axis|comment|filecontents|tikzcd)\*?$/
const VERB_ENVS = /^(verbatim|Verbatim|BVerbatim|LVerbatim|lstlisting|minted|alltt)\*?$/
/** Environments with arguments that aren't text (a column spec, a width). */
const ENV_ARGS: Record<string, number> = { thebibliography: 1, tabular: 1, 'tabular*': 2, tabularx: 2, tabulary: 2, array: 1, longtable: 1, tabu: 1, minipage: 1, wrapfigure: 2, wraptable: 2, multicols: 1, 'multicols*': 1, subfigure: 1, subtable: 1, minted: 1 }
/** Commands whose arguments aren't text. */
const DROP_ALL = new Set(
  ('label ref eqref pageref autoref cref Cref nameref vref cite citep citet citealp citealt citeauthor citeyear citenum nocite parencite textcite autocite footcite ' +
    'fullcite supercite smartcite Autocite Textcite Parencite includegraphics usepackage RequirePackage documentclass bibliography bibliographystyle addbibresource ' +
    'newcommand renewcommand providecommand newenvironment renewenvironment DeclareMathOperator DeclareRobustCommand setlength addtolength setcounter addtocounter ' +
    'newcounter stepcounter refstepcounter vspace hspace color pagestyle thispagestyle graphicspath hypersetup newtheorem theoremstyle numberwithin captionsetup ' +
    'sisetup geometry definecolor setmainfont setsansfont setmonofont newfontfamily usetikzlibrary tikzset pgfplotsset lstset bibitem input include subfile ' +
    'includeonly fontsize linespread setstretch selectfont hyphenation pdfbookmark phantomsection addcontentsline settowidth settoheight newlength lettrine ' +
    'renewenvironment usefont fontencoding fontfamily fontseries fontshape setcitestyle bibpunct crefname Crefname newacronym newglossaryentry glsadd').split(' ')
)
/** Commands whose first N arguments aren't text (the rest are). */
const DROP_FIRST: Record<string, number> = { textcolor: 1, colorbox: 1, fcolorbox: 2, href: 1, multicolumn: 2, multirow: 2, foreignlanguage: 1, rotatebox: 1, scalebox: 1, resizebox: 2, raisebox: 1, parbox: 1, makecell: 0, cellcolor: 1, rowcolor: 1, highlight: 0, hl: 0, SI: 0 }
const SYMBOLS: Record<string, string> = {
  LaTeX: 'LaTeX', TeX: 'TeX', LaTeXe: 'LaTeX2e', BibTeX: 'BibTeX', ldots: '…', dots: '…', textellipsis: '…', textendash: '–', textemdash: '—',
  S: '§', P: '¶', ss: 'ß', textbackslash: '\\', textasciitilde: '~', textasciicircum: '^', textunderscore: '_', textbar: '|', copyright: '©',
  textregistered: '®', texttrademark: '™', textdegree: '°', pounds: '£', euro: '€', slash: '/', textquoteright: '’', textquoteleft: '‘',
  textquotedblleft: '“', textquotedblright: '”', o: 'ø', O: 'Ø', ae: 'æ', AE: 'Æ', oe: 'œ', OE: 'Œ', aa: 'å', AA: 'Å', l: 'ł', L: 'Ł', i: 'i', j: 'j',
  quad: ' ', qquad: ' ', enspace: ' ', thinspace: ' ', space: ' ', newline: ' ', linebreak: ' ', par: '\n', and: ' ', textperiodcentered: '·', textbullet: '•'
}
const ACCENTS = new Set(["'", '`', '^', '"', '~', '=', '.'])

/** Where an \input{name} points, among the files sent. */
function resolveInclude(files: Record<string, string>, name: string, from: string): string | null {
  const clean = name.trim().replace(/^\.\//, '')
  const dir = from.includes('/') ? from.slice(0, from.lastIndexOf('/') + 1) : ''
  for (const c of [clean, `${clean}.tex`, dir + clean, `${dir}${clean}.tex`]) if (c in files) return c
  return null
}

/** The index just after the group that opens at j ({…} or […]), or -1 if it isn't closed. */
function groupEnd(text: string, j: number): number {
  const open = text[j]
  const close = open === '{' ? '}' : ']'
  let depth = 0
  for (let i = j; i < text.length; i++) {
    const c = text[i]
    if (c === '\\') {
      i++
      continue
    }
    if (c === '%') {
      const nl = text.indexOf('\n', i)
      if (nl < 0) return -1
      i = nl
      continue
    }
    if (c === open) depth++
    else if (c === close && --depth === 0) return i + 1
  }
  return -1
}

/** Spaces (and at most one line break) before an argument. */
function skipSpace(text: string, j: number): number {
  let k = j
  let nl = 0
  while (k < text.length && /\s/.test(text[k])) {
    if (text[k] === '\n' && ++nl > 1) return j
    k++
  }
  return k
}

/** Skip [..] groups, then up to n {..} groups. Returns the index after them. */
function skipArgs(text: string, j: number, n: number, opts = true): number {
  let k = j
  for (;;) {
    const s = skipSpace(text, k)
    if (opts && text[s] === '[') {
      const e = groupEnd(text, s)
      if (e < 0) return k
      k = e
      continue
    }
    if (n > 0 && text[s] === '{') {
      const e = groupEnd(text, s)
      if (e < 0) return k
      k = e
      n--
      continue
    }
    return k
  }
}

/**
 * The paper's source as plain words in reading order (following \input and \include), each with
 * its file and range, with the line bookmarks (from the sent record) in their places.
 */
export function projectSource(files: Record<string, string>, mainFile: string, lines: SentRecord['lines']): SrcTok[] {
  const byFile = new Map<string, { at: number; n: number }[]>()
  for (const [n, l] of Object.entries(lines)) {
    if (!l || typeof l.at !== 'number' || !(l.file in files)) continue
    const list = byFile.get(l.file) ?? []
    list.push({ at: l.at, n: Number(n) })
    byFile.set(l.file, list)
  }
  for (const list of byFile.values()) list.sort((a, b) => a.at - b.at)

  const chars: string[] = []
  const fileOf: string[] = []
  const fromOf: number[] = []
  const toOf: number[] = []
  const push = (s: string, file: string, from: number, to: number): void => {
    for (let k = 0; k < s.length; k++) {
      chars.push(s[k])
      fileOf.push(file)
      fromOf.push(from)
      toOf.push(to)
    }
  }
  const seen = new Set<string>()

  const scan = (file: string, depth: number): void => {
    if (seen.has(file) || depth > 20) return
    seen.add(file)
    const text = files[file]
    const marks = byFile.get(file) ?? []
    let mi = 0
    let i = 0
    const n = text.length
    while (i < n) {
      while (mi < marks.length && marks[mi].at <= i) {
        push(` XQOTXL${marks[mi].n}QX `, file, marks[mi].at, marks[mi].at)
        mi++
      }
      const c = text[i]
      if (c === '%') {
        const nl = text.indexOf('\n', i)
        i = nl < 0 ? n : nl
        continue
      }
      if (c === '$') {
        const dbl = text[i + 1] === '$'
        let j = i + (dbl ? 2 : 1)
        for (; j < n; j++) {
          if (text[j] === '\\') {
            j++
            continue
          }
          if (text[j] === '$') break
        }
        const end = Math.min(n, j + (dbl ? 2 : 1))
        push(' ⟪⟫ ', file, i, end)
        i = end
        continue
      }
      if (c === '\\') {
        const name = /^[A-Za-z@]+\*?/.exec(text.slice(i + 1, i + 40))?.[0]
        if (!name) {
          const c2 = text[i + 1] ?? ''
          if (c2 === '\\') {
            push(' ', file, i, i + 2)
            i = skipArgs(text, i + 2 + (text[i + 2] === '*' ? 1 : 0), 0)
          } else if (c2 === '(' || c2 === '[') {
            const close = c2 === '(' ? '\\)' : '\\]'
            const e = text.indexOf(close, i + 2)
            const end = e < 0 ? n : e + 2
            push(' ⟪⟫ ', file, i, end)
            i = end
          } else if ('%&#_${}'.includes(c2) && c2) {
            push(c2, file, i, i + 2)
            i += 2
          } else if (c2 === ' ' || c2 === ',' || c2 === ';' || c2 === ':' || c2 === '>' || c2 === '\n') {
            push(' ', file, i, i + 2)
            i += 2
          } else if (ACCENTS.has(c2)) i += 2 // the letter itself follows
          else i += 2 // \- \/ \@ …
          continue
        }
        const cmd = name.replace(/\*$/, '')
        let j = i + 1 + name.length
        if (cmd === 'begin' || cmd === 'end') {
          const s = skipSpace(text, j)
          const e = text[s] === '{' ? groupEnd(text, s) : -1
          if (e < 0) {
            i = j
            continue
          }
          const env = text.slice(s + 1, e - 1).trim()
          j = e
          if (cmd === 'end') {
            if (env === 'document') return // nothing after \end{document} reaches Word
            push(' ', file, i, j)
            i = j
            continue
          }
          if (MATH_ENVS.test(env) || SKIP_ENVS.test(env)) {
            const endTag = new RegExp(`\\\\end\\s*\\{${env.replace(/[*]/g, '\\*')}\\}`, 'g')
            endTag.lastIndex = j
            const m = endTag.exec(text)
            const end = m ? m.index + m[0].length : n
            if (MATH_ENVS.test(env)) push(' ⟪⟫ ', file, i, end)
            i = end
            continue
          }
          if (VERB_ENVS.test(env)) {
            j = skipArgs(text, j, ENV_ARGS[env] ?? 0)
            const endTag = `\\end{${env}}`
            const k = text.indexOf(endTag, j)
            const end = k < 0 ? n : k
            for (let p = j; p < end; p++) push(text[p], file, p, p + 1)
            i = end < n ? end + endTag.length : n
            continue
          }
          push(' ', file, i, j)
          i = skipArgs(text, j, ENV_ARGS[env] ?? 0)
          continue
        }
        if (cmd === 'input' || cmd === 'include' || cmd === 'subfile') {
          const s = skipSpace(text, j)
          const e = text[s] === '{' ? groupEnd(text, s) : -1
          const child = e > 0 ? resolveInclude(files, text.slice(s + 1, e - 1), file) : null
          push(' ', file, i, i)
          if (child) scan(child, depth + 1)
          push(' ', file, e > 0 ? e : j, e > 0 ? e : j)
          i = e > 0 ? e : j
          continue
        }
        if (cmd === 'verb') {
          const delim = text[j]
          const e = delim ? text.indexOf(delim, j + 1) : -1
          if (e > 0) {
            for (let p = j + 1; p < e; p++) push(text[p], file, p, p + 1)
            i = e + 1
          } else i = j
          continue
        }
        if (cmd === 'url' || cmd === 'path') {
          const s = skipSpace(text, j)
          const e = text[s] === '{' ? groupEnd(text, s) : -1
          if (e > 0) {
            for (let p = s + 1; p < e - 1; p++) push(text[p], file, p, p + 1)
            i = e
          } else i = j
          continue
        }
        if (cmd === 'ensuremath') {
          const e = skipArgs(text, j, 1, false)
          push(' ⟪⟫ ', file, i, e)
          i = e
          continue
        }
        if (cmd === 'def' || cmd === 'gdef' || cmd === 'edef' || cmd === 'xdef') {
          const s = text.indexOf('{', j)
          const e = s < 0 ? -1 : groupEnd(text, s)
          i = e < 0 ? j : e
          continue
        }
        if (DROP_ALL.has(cmd)) {
          i = skipArgs(text, j, 99)
          continue
        }
        if (cmd in DROP_FIRST) {
          i = skipArgs(text, j, DROP_FIRST[cmd])
          continue
        }
        if (cmd in SYMBOLS) {
          push(SYMBOLS[cmd], file, i, j)
          i = text.startsWith('{}', j) ? j + 2 : j
          continue
        }
        // Any other command: its name goes, its [options] go, and the text of its {arguments} stays.
        push(' ', file, i, i)
        i = skipArgs(text, j, 0)
        continue
      }
      if (c === '{' || c === '}') {
        i++
        continue
      }
      if (c === '~' || c === '&') {
        push(' ', file, i, i + 1)
        i++
        continue
      }
      if (c === '-' && text.startsWith('---', i)) {
        push('—', file, i, i + 3)
        i += 3
        continue
      }
      if (c === '-' && text[i + 1] === '-') {
        push('–', file, i, i + 2)
        i += 2
        continue
      }
      if ((c === '`' || c === "'") && text[i + 1] === c) {
        push(c === '`' ? '“' : '”', file, i, i + 2)
        i += 2
        continue
      }
      push(c, file, i, i + 1)
      i++
    }
    while (mi < marks.length) {
      push(` XQOTXL${marks[mi].n}QX `, file, marks[mi].at, marks[mi].at)
      mi++
    }
  }
  if (mainFile in files) scan(mainFile, 0)
  for (const f of Object.keys(files)) if (byFile.has(f) && !seen.has(f)) scan(f, 0) // bookmarked files not reached through \input

  const plain = chars.join('')
  const out: SrcTok[] = []
  for (const m of plain.matchAll(SRC_TOKEN)) {
    const t = m[0]
    if (/^\s/.test(t)) continue
    const s = m.index!
    const e = s + t.length - 1
    const mark = /^XQOTXL(\d+)QX$/.exec(t)
    if (mark) out.push({ id: t, file: fileOf[s], from: fromOf[s], to: fromOf[s], mark: Number(mark[1]) })
    else if (t === '⟪⟫') out.push({ id: t, file: fileOf[s], from: fromOf[s], to: toOf[e], math: true })
    else out.push({ id: norm(t), file: fileOf[s], from: fromOf[s], to: fileOf[e] === fileOf[s] ? toOf[e] : toOf[s] })
  }
  return out
}

const SRC_TOKEN = /XQOTXL\d+QX|⟪⟫|\s+|[\p{L}\p{N}_]+|[^\s\p{L}\p{N}_]/gu
/** Tokens of the converted Word text: math is one token. */
export const REVIEW_TOKEN = /⟪[^⟫\n]*⟫|\s+|[\p{L}\p{N}_]+|[^\s\p{L}\p{N}_]/gu

/** A word as compared: accents, curly quotes and compatibility forms (ligatures) don't matter. */
function norm(t: string): string {
  if (t.startsWith('⟪')) return '⟪⟫'
  return t
    .normalize('NFKD')
    .replace(/\p{M}+/gu, '')
    .replace(/[’‘‚′`]/g, "'")
    .replace(/[“”„″]/g, '"')
}

// ---------- 3. Lining up the sent text with the source ----------

interface STok {
  from: number
  to: number
  id: string
  mark?: number
  math?: boolean
}

function textTokens(text: string, marks: Stripped['marks']): STok[] {
  const out: STok[] = []
  let mi = 0
  for (const m of text.matchAll(REVIEW_TOKEN)) {
    const t = m[0]
    if (/^\s/.test(t)) continue
    const at = m.index!
    while (mi < marks.length && marks[mi].at <= at) {
      out.push({ from: marks[mi].at, to: marks[mi].at, id: `XQOTXL${marks[mi].n}QX`, mark: marks[mi].n })
      mi++
    }
    out.push({ from: at, to: at + t.length, id: norm(t), ...(t.startsWith('⟪') ? { math: true } : {}) })
  }
  for (; mi < marks.length; mi++) out.push({ from: marks[mi].at, to: marks[mi].at, id: `XQOTXL${marks[mi].n}QX`, mark: marks[mi].n })
  return out
}

/** For each token of the sent text, the source token it matches (or -1). */
function align(sent: STok[], src: SrcTok[]): Int32Array {
  const out = new Int32Array(sent.length).fill(-1)
  const srcMark = new Map<number, number>()
  src.forEach((t, i) => t.mark !== undefined && srcMark.set(t.mark, i))
  // Anchors: bookmarks found on both sides, in the same order.
  const anchors: [number, number][] = []
  let lastSrc = -1
  sent.forEach((t, i) => {
    if (t.mark === undefined) return
    const j = srcMark.get(t.mark)
    if (j === undefined || j <= lastSrc) return
    anchors.push([i, j])
    lastSrc = j
  })
  const ids = new Map<string, number>()
  const id = (s: string): number => {
    let v = ids.get(s)
    if (v === undefined) ids.set(s, (v = ids.size))
    return v
  }
  const chunk = (a0: number, a1: number, b0: number, b1: number): void => {
    if (a1 <= a0 || b1 <= b0) return
    const ta = Int32Array.from({ length: a1 - a0 }, (_, k) => id(sent[a0 + k].id))
    const tb = Int32Array.from({ length: b1 - b0 }, (_, k) => id(src[b0 + k].id))
    for (const r of diffSeq(ta, tb, 3000)) if (r.kind === 'eq') for (let k = 0; k < r.n; k++) out[a0 + r.a + k] = b0 + r.b + k
  }
  let pa = 0
  let pb = 0
  for (const [i, j] of anchors) {
    chunk(pa, i, pb, j)
    out[i] = j
    pa = i + 1
    pb = j + 1
  }
  chunk(pa, sent.length, pb, src.length)
  return out
}

// ---------- 4. Turning their new words into LaTeX ----------

/** Their plain text as LaTeX: special characters escaped, Word's quotes and dashes as LaTeX writes them, paragraphs as blank lines. */
export function texEscape(s: string): string {
  const MAP: Record<string, string> = {
    '\\': '\\textbackslash{}', '{': '\\{', '}': '\\}', '%': '\\%', '&': '\\&', '#': '\\#', _: '\\_', $: '\\$',
    '~': '\\textasciitilde{}', '^': '\\textasciicircum{}', ' ': '~', '“': '``', '”': "''", '‘': '`', '’': "'", '–': '--', '—': '---'
  }
  return s.replace(/[\\{}%&#_$~^ “”‘’–—]/g, (c) => MAP[c]).replace(/[ \t]*\n[ \t\n]*/g, '\n\n')
}

/** Net brace depth and the lowest depth reached (unescaped braces only). */
function braces(s: string): [number, number] {
  let d = 0
  let low = 0
  for (let i = 0; i < s.length; i++) {
    if (s[i] === '\\') {
      i++
      continue
    }
    if (s[i] === '{') d++
    else if (s[i] === '}') low = Math.min(low, --d)
  }
  return [d, low]
}

/** from..to widened so its braces pair up: "very} happy" becomes "\emph{very} happy" (for a comment's highlighted text). */
export function balanced(text: string, from: number, to: number): [number, number] {
  let depth = 0
  let low = 0
  for (let i = from; i < to; i++) {
    if (text[i] === '\\') {
      i++
      continue
    }
    if (text[i] === '{') depth++
    else if (text[i] === '}') low = Math.min(low, --depth)
  }
  let f = from
  let t = to
  let need = -low
  for (let i = from - 1; i >= 0 && need > 0; i--) {
    if (text[i - 1] === '\\') continue
    if (text[i] === '}') need++
    else if (text[i] === '{' && --need === 0) {
      const cmd = /\\[A-Za-z@]+\*?\s*(?:\[[^\]\n]*\])?\s*$/.exec(text.slice(Math.max(0, i - 60), i))
      f = i - (cmd ? cmd[0].length : 0)
    }
  }
  if (need > 0) return [from, to]
  let open = depth - low
  for (let i = to; i < text.length && open > 0; i++) {
    if (text[i] === '\\') {
      i++
      continue
    }
    if (text[i] === '{') open++
    else if (text[i] === '}' && --open === 0) t = i + 1
  }
  return open > 0 ? [from, to] : [f, t]
}

const EMPTY_TEXT_CMD = /\\(?:emph|textbf|textit|textsl|textsc|textsf|texttt|textrm|textup|textmd|underline|uline)\{\}/g

// ---------- 5. Putting it together ----------

export interface ReturnInput {
  record: SentRecord
  sent: ReviewText
  back: ReviewText
  /** Your files now (the editor's text for open files); null for a file that has gone. */
  current: Record<string, string | null>
  reviewId: string
  /** ISO date of the review (when the copy was read), used for untracked changes. */
  date: string
  /** The returned file's name. */
  file: string
  /** The returned file has formatting changes (w:rPrChange), which aren't brought over. */
  formatting?: boolean
}

interface Placed {
  file: string
  from: number // in the source as sent
  to: number
  insert: string
}

type Placement = { ok: true; p: Placed } | { ok: false; why: string; file: string; near: number }

const stableId = (...parts: (string | number)[]): string => 's' + createHash('sha1').update(parts.join('\u0000')).digest('hex').slice(0, 16)

export function readReturn(input: ReturnInput): { item: InboxItem; counts: ReturnCounts } {
  const { record, current } = input
  const S = strip(input.sent)
  const R = strip(input.back)
  const src = projectSource(record.files, record.mainFile, record.lines)
  const stoks = textTokens(S.text, S.marks)
  const al = align(stoks, src)
  const all = hunks(S.text, R.text, { token: REVIEW_TOKEN, maxD: 1000, keepSpacing: true })
  const changed = all.filter((h) => S.text.slice(h.aFrom, h.aTo).trim() !== R.text.slice(h.bFrom, h.bTo).trim())

  // Who made each change: Word's tracked author, or for untracked edits the person it was sent to
  // (or the one tracked author, when there's exactly one: it's their copy).
  const trackedOf = (h: Hunk): { author: string; date: string } | null => {
    const count = new Map<number, number>()
    for (let i = h.bFrom; i < h.bTo; i++) if (R.ins[i] >= 0) count.set(R.ins[i], (count.get(R.ins[i]) ?? 0) + 1)
    for (const d of R.dels) if (d.at >= h.bFrom && d.at <= h.bTo) count.set(d.k, (count.get(d.k) ?? 0) + 1)
    let best = -1
    let most = 0
    for (const [k, n] of count) if (n > most) [best, most] = [k, n]
    const c = input.back.changes[best]
    return c ? { author: c.author || record.to, date: c.date || input.date } : null
  }
  const tracked = changed.map(trackedOf)
  const authors = new Set(tracked.filter(Boolean).map((t) => t!.author))
  const untrackedAuthor = authors.size === 1 ? [...authors][0] : record.to

  // Index of the first sent-text token at or after an offset.
  const tokAt = (p: number): number => {
    let lo = 0
    let hi = stoks.length
    while (lo < hi) {
      const mid = (lo + hi) >> 1
      if (stoks[mid].from < p) lo = mid + 1
      else hi = mid
    }
    return lo
  }
  const srcText = (t: SrcTok): string => record.files[t.file] ?? ''
  /** A source position near a sent-text offset, for cards that can't be placed exactly. */
  /** A place in your source close to sent-text offset p: the start of the word there, else the end of the last one before it. */
  const nearby = (p: number): { file: string; at: number } => {
    const k0 = tokAt(p)
    if (k0 < stoks.length && al[k0] >= 0) return { file: src[al[k0]].file, at: src[al[k0]].from }
    for (let k = Math.min(k0, stoks.length) - 1; k >= 0; k--) {
      if (al[k] >= 0) return { file: src[al[k]].file, at: src[al[k]].to }
    }
    return { file: record.mainFile, at: 0 }
  }

  const place = (h: Hunk): Placement => {
    const old = S.text.slice(h.aFrom, h.aTo)
    const now = R.text.slice(h.bFrom, h.bTo)
    const near = nearby(h.aFrom)
    const fail = (why: string): Placement => ({ ok: false, why, file: near.file, near: near.at })
    const k1 = tokAt(h.aFrom)
    const core: number[] = []
    for (let k = k1; k < stoks.length && stoks[k].to <= h.aTo; k++) if (stoks[k].mark === undefined) core.push(k)
    if (core.some((k) => stoks[k].math) || now.includes('⟪')) return fail('math')
    if (!core.length) {
      // Their new words, between two words of the sent text.
      const body = now.trim()
      if (!body) return fail('space')
      let prev = k1 - 1
      while (prev >= 0 && stoks[prev].to > h.aFrom) prev--
      let next = k1
      while (next < stoks.length && stoks[next].from < h.aTo) next++
      const gapBefore = S.text.slice(prev >= 0 ? stoks[prev].to : 0, h.aFrom) + now.slice(0, now.length - now.trimStart().length)
      const trailWs = now.slice(now.trimEnd().length) + S.text.slice(h.aTo, next < stoks.length ? stoks[next].from : S.text.length)
      const lead = gapBefore.length > 0
      const trail = trailWs.length > 0
      const para = /\n/.test(gapBefore + body + trailWs)
      const pa = prev >= 0 && al[prev] >= 0 ? src[al[prev]] : null
      const na = next < stoks.length && al[next] >= 0 ? src[al[next]] : null
      if (para) {
        const afterPrev = (): Placement => {
          const t = srcText(pa!)
          const nl = t.indexOf('\n', pa!.to)
          const at = nl < 0 ? t.length : nl
          return { ok: true, p: { file: pa!.file, from: at, to: at, insert: `\n\n${texEscape(body)}` } }
        }
        const beforeNext = (): Placement => {
          const t = srcText(na!)
          const at = na!.mark !== undefined ? na!.from : t.lastIndexOf('\n', na!.from - 1) + 1
          return { ok: true, p: { file: na!.file, from: at, to: at, insert: `${texEscape(body)}\n\n` } }
        }
        // A new paragraph goes after the one before it, or (when the break comes after their text) before the next one.
        const endsWithBreak = /\n/.test(trailWs) && !/\n/.test(gapBefore)
        if (endsWithBreak && na) return beforeNext()
        if (pa && pa.mark === undefined) return afterPrev()
        if (na) return beforeNext()
        return fail('place')
      }
      if (pa && pa.mark === undefined) {
        const t = srcText(pa)
        const after = t[pa.to] ?? ''
        return { ok: true, p: { file: pa.file, from: pa.to, to: pa.to, insert: (lead ? ' ' : '') + texEscape(body) + (trail && !/\s/.test(after) ? ' ' : '') } }
      }
      if (na) {
        const t = srcText(na)
        const before = t[na.from - 1] ?? '\n'
        return { ok: true, p: { file: na.file, from: na.from, to: na.from, insert: (lead && !/\s/.test(before) ? ' ' : '') + texEscape(body) + (trail ? ' ' : '') } }
      }
      return fail('place')
    }
    // Their version of words that are in the source: every one must line up, with nothing else between.
    const si = core.map((k) => al[k])
    if (si.some((j) => j < 0)) return fail('noise')
    const file = src[si[0]].file
    for (let x = 1; x < si.length; x++) if (si[x] <= si[x - 1]) return fail('order')
    const inside = new Set(si)
    for (let j = si[0]; j <= si[si.length - 1]; j++) if (src[j].file !== file || (src[j].mark === undefined && !inside.has(j))) return fail('noise')
    const text = record.files[file]
    const toks = si.map((j) => src[j])
    const from = toks[0].from
    const to = toks[toks.length - 1].to
    // Their words, compared with the old ones, so the source's own markup between words stays.
    const nt: { from: number; to: number; id: string }[] = []
    for (const m of now.matchAll(REVIEW_TOKEN)) if (/\S/.test(m[0])) nt.push({ from: m.index!, to: m.index! + m[0].length, id: norm(m[0]) })
    const ids = new Map<string, number>()
    const id = (s: string): number => {
      let v = ids.get(s)
      if (v === undefined) ids.set(s, (v = ids.size))
      return v
    }
    const runs = diffSeq(Int32Array.from(core, (k) => id(stoks[k].id)), Int32Array.from(nt, (t) => id(t.id)), 400)
    const word: (string | null)[] = toks.map((t) => text.slice(t.from, t.to))
    const before = toks.map(() => '')
    const after = toks.map(() => '')
    const dropGap = toks.map(() => false)
    const gone = toks.map(() => false)
    const nowSlice = (b0: number, b1: number): string => now.slice(nt[b0].from, nt[b1 - 1].to)
    const gapPlain = (x: number): boolean => /^\s*$/.test(text.slice(toks[x - 1].to, toks[x].from))
    for (let r = 0; r < runs.length; ) {
      if (runs[r].kind === 'eq') {
        r++
        continue
      }
      let a0 = Infinity
      let a1 = -1
      let b0 = Infinity
      let b1 = -1
      const atA = runs[r].a
      for (; r < runs.length && runs[r].kind !== 'eq'; r++) {
        const q = runs[r]
        if (q.kind === 'del') [a0, a1] = [Math.min(a0, q.a), Math.max(a1, q.a + q.n)]
        else [b0, b1] = [Math.min(b0, q.b), Math.max(b1, q.b + q.n)]
      }
      const nd = a1 > a0 ? a1 - a0 : 0
      const ni = b1 > b0 ? b1 - b0 : 0
      if (nd && ni) {
        let plain = true
        for (let x = a0 + 1; x < a1; x++) if (!gapPlain(x)) plain = false
        if (nd === ni) for (let x = 0; x < nd; x++) word[a0 + x] = texEscape(nowSlice(b0 + x, b0 + x + 1))
        else if (plain) {
          word[a0] = texEscape(nowSlice(b0, b1))
          for (let x = a0 + 1; x < a1; x++) {
            word[x] = ''
            dropGap[x] = true
          }
        } else
          for (let x = 0; x < nd; x++) {
            const last = x === nd - 1
            word[a0 + x] = x < ni ? texEscape(last ? nowSlice(b0 + x, b1) : nowSlice(b0 + x, b0 + x + 1)) : ''
            if (x >= ni) gone[a0 + x] = true
          }
      } else if (nd) {
        for (let x = a0; x < a1; x++) {
          word[x] = ''
          gone[x] = true
        }
      } else if (ni) {
        const lead = /\s/.test(now[nt[b0].from - 1] ?? '')
        const trail = /\s/.test(now[nt[b1 - 1].to] ?? '')
        const body = texEscape(nowSlice(b0, b1))
        if (atA > 0) {
          const gapAfter = atA < toks.length ? text.slice(toks[atA - 1].to, toks[atA].from) : ''
          after[atA - 1] += (lead ? ' ' : '') + body + (trail && !/^\s/.test(gapAfter) ? ' ' : '')
        } else before[0] = body + (trail ? ' ' : '') + before[0]
      }
    }
    let out = ''
    let trimNext = false
    for (let x = 0; x < toks.length; x++) {
      if (x > 0) {
        let gap = dropGap[x] ? '' : text.slice(toks[x - 1].to, toks[x].from)
        if (trimNext) gap = gap.replace(/^[ \t]+/, '')
        trimNext = false
        out += gap
      }
      out += before[x]
      if (gone[x] && !before[x] && !after[x]) {
        if (/[ \t]$/.test(out)) out = out.replace(/[ \t]+$/, '')
        else trimNext = true
      } else out += word[x] ?? ''
      out += after[x]
    }
    out = out.replace(EMPTY_TEXT_CMD, '')
    const quote = text.slice(from, to)
    const [qd, ql] = braces(quote)
    const [od, ol] = braces(out)
    if (qd !== od || ol < ql) return fail('markup')
    if (!out.trim()) {
      // Everything here was deleted: take the space with it (and the whole line when it's alone on it).
      const ls = text.lastIndexOf('\n', from - 1) + 1
      const nl = text.indexOf('\n', to)
      const le = nl < 0 ? text.length : nl
      if (!text.slice(ls, from).trim() && !text.slice(to, le).trim()) return { ok: true, p: { file, from: ls, to: nl < 0 ? le : le + 1, insert: '' } }
      const back = /[ \t]+$/.exec(text.slice(ls, from))
      if (back) return { ok: true, p: { file, from: from - back[0].length, to, insert: '' } }
      const fwd = /^[ \t]+/.exec(text.slice(to, le))
      return { ok: true, p: { file, from, to: to + (fwd ? fwd[0].length : 0), insert: '' } }
    }
    if (out === quote) return fail('same')
    return { ok: true, p: { file, from, to, insert: out } }
  }

  const NOISE_NUMBERS = /^[\s\d.,:;()[\]–-]*$/
  const NOISE_LABEL = /^\s*(Figure|Fig\.|Table|Equation|Eq\.|Section|Algorithm|Listing)\s*\d*[.:]?\s*$/
  // Math back as $…$, without the equation number OpenTex's Word export writes into it.
  const plainOf = (s: string): string => s.replace(/⟪[^⟫]*⟫/g, (m) => `$${m.slice(1, -1).replace(/(?:\s*\\q?quad)+\s*\(\d+\)\s*$/, '')}$`).trim()

  const suggestions: Suggestion[] = []
  changed.forEach((h, idx) => {
    const t = tracked[idx]
    const old = S.text.slice(h.aFrom, h.aTo)
    const now = R.text.slice(h.bFrom, h.bTo)
    // Numbers that Word renumbered on its own (fields, captions) aren't anyone's edit.
    if (!t && /\d/.test(old + now) && NOISE_NUMBERS.test(old) && NOISE_NUMBERS.test(now)) return
    if (!t && !old.trim() && NOISE_LABEL.test(now)) return
    const author = t?.author ?? untrackedAuthor
    const date = t?.date ?? input.date
    // The same change gets the same id every time this file is read, so opening it twice doesn't list it twice.
    const base = { id: stableId(record.id, h.aFrom, h.aTo, now, author), review: input.reviewId, author, date }
    const pl = place(h)
    if (!pl.ok) {
      if (pl.why === 'space' || pl.why === 'same') return
      const cur = current[pl.file] ?? null
      const a = cur === null ? anchorAt('', 0, 0) : anchorNear(record.files[pl.file] ?? '', cur, pl.near)
      suggestions.push({
        ...base,
        file: pl.file,
        ...a,
        insert: '',
        status: 'unplaced',
        theirs: plainOf(now),
        was: plainOf(old),
        note: pl.why === 'math' ? 'A change inside an equation: make it by hand.' : 'OpenTex couldn’t tell where this goes in your LaTeX.'
      })
      return
    }
    suggestions.push(settle(record, current, pl.p, base, plainOf(old)))
  })

  // ---------- Comments: only the ones that are new in their copy ----------
  const key = (c: { author: string; text: string }): string => `${c.author.trim()}\u0000${c.text.replace(/\s+/g, ' ').trim()}`
  const ours = new Set(S.comments.map((c) => input.sent.comments[c.k]).filter(Boolean).map(key))
  // An offset in their text → the same place in the sent text.
  const toSent = (p: number, end: boolean): number => {
    let delta = 0
    for (const h of all) {
      if (p < h.bFrom) break
      if (p > h.bTo) {
        delta = h.aTo - h.bTo
        continue
      }
      if (p === h.bFrom && (h.bFrom < h.bTo || !end)) return h.aFrom
      if (p === h.bTo) return h.aTo
      return end ? h.aTo : h.aFrom
    }
    return Math.max(0, Math.min(S.text.length, p + delta))
  }
  const comments: IncomingComment[] = []
  const seenRange = new Map<string, IncomingComment | null>()
  for (const c of R.comments) {
    const info = input.back.comments[c.k]
    if (!info || !info.text.trim()) continue
    const where = `${c.from}:${c.to}`
    const parent = seenRange.get(where)
    if (ours.has(key(info))) {
      if (!seenRange.has(where)) seenRange.set(where, null)
      continue
    }
    const day = (info.date || input.date).slice(0, 10)
    if (parent) {
      // A reply: Word keeps it as another comment on the same text.
      ;(parent.replies ??= []).push({ author: info.author || record.to, date: day, text: info.text.trim() })
      continue
    }
    const s1 = toSent(c.from, false)
    const s2 = Math.max(s1, toSent(c.to, true))
    const ks: number[] = []
    for (let k = tokAt(s1); k < stoks.length && stoks[k].to <= s2; k++) if (stoks[k].mark === undefined && al[k] >= 0) ks.push(al[k])
    let file: string
    let from: number
    let to: number
    if (ks.length && ks.every((j) => src[j].file === src[ks[0]].file)) {
      file = src[ks[0]].file
      ;[from, to] = balanced(record.files[file] ?? '', src[ks[0]].from, src[ks[ks.length - 1]].to)
    } else {
      const n = nearby(s1)
      file = n.file
      from = to = n.at
    }
    const sentText = record.files[file] ?? ''
    const cur = current[file]
    let a = anchorAt(sentText, from, to)
    if (cur !== null && cur !== undefined && cur !== sentText) {
      const loc = locateWord(cur, a) ?? locateLoose(cur, a)
      a = loc ? anchorAt(cur, loc.from, loc.to) : anchorNear(sentText, cur, from)
    }
    const ic: IncomingComment = { file, ...a, author: info.author || record.to, date: day, text: info.text.trim() }
    comments.push(ic)
    if (parent === undefined) seenRange.set(where, ic)
  }

  const counts: ReturnCounts = {
    changes: suggestions.length,
    comments: comments.length,
    conflicts: suggestions.filter((s) => s.status === 'conflict').length,
    unplaced: suggestions.filter((s) => s.status === 'unplaced').length,
    formatting: !!input.formatting
  }
  const named = new Map<string, number>()
  for (const s of suggestions) named.set(s.author, (named.get(s.author) ?? 0) + 1)
  const reviewAuthor = [...named.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? record.to
  const review: Review = {
    id: input.reviewId,
    author: reviewAuthor,
    kind: 'person',
    source: 'word',
    date: input.date,
    title: input.file.replace(/\.docx$/i, ''),
    file: input.file,
    sent: record.id
  }
  return { item: { version: 1, review, suggestions, comments }, counts }
}

/** An anchor at a point in your current text near where `at` was in the sent text. */
function anchorNear(sentText: string, cur: string, at: number) {
  const point = anchorAt(sentText, at, at)
  const loc = locate(cur, point)
  const p = loc ? loc.from : Math.min(at, cur.length)
  return anchorAt(cur, p, p)
}

/** Three-way: the change as made against the sent text, found again in your current text. */
const WORD_CHAR = /[\p{L}\p{N}_]/u

/**
 * locate(), stricter about short passages: a match that starts or ends inside another word ("mat" in
 * "amsmath") doesn't count, nor does a short one away from its old place whose surroundings don't
 * match. A change to a word you've since rewritten then becomes a conflict or an unplaced card, not
 * a change to some other word.
 */
function locateWord(cur: string, a: Anchor): { from: number; to: number } | null {
  const loc = locate(cur, a)
  const q = a.quote
  if (!loc || !q) return loc
  if (WORD_CHAR.test(q[0]) && loc.from > 0 && WORD_CHAR.test(cur[loc.from - 1])) return null
  if (WORD_CHAR.test(q[q.length - 1]) && WORD_CHAR.test(cur[loc.to] ?? '')) return null
  if (loc.from !== a.pos && q.trim().length < 12 && contextScore(cur, loc.from, loc.to, a) < 6) return null
  return loc
}

function settle(record: SentRecord, current: Record<string, string | null>, p: Placed, base: Pick<Suggestion, 'id' | 'review' | 'author' | 'date'>, was: string): Suggestion {
  const sentText = record.files[p.file] ?? ''
  const cur = current[p.file]
  const a = anchorAt(sentText, p.from, p.to)
  if (cur === null || cur === undefined) return { ...base, file: p.file, ...a, insert: '', status: 'unplaced', theirs: p.insert, was, note: 'This file isn’t in the paper any more.' }
  if (cur === sentText) return { ...base, file: p.file, ...a, insert: p.insert, status: 'pending' }
  const loc = locateWord(cur, a)
  if (loc && cur.slice(loc.from, loc.to).replace(/\s+/g, ' ') === a.quote.replace(/\s+/g, ' ')) return { ...base, file: p.file, ...anchorAt(cur, loc.from, loc.to), insert: p.insert, status: 'pending' }
  const loose = locateLoose(cur, a)
  if (loose) return { ...base, file: p.file, ...anchorAt(cur, loose.from, loose.to), insert: p.insert, status: 'conflict', theirs: p.insert, was: a.quote }
  return { ...base, file: p.file, ...anchorNear(sentText, cur, p.from), insert: '', status: 'unplaced', theirs: p.insert, was: a.quote || was, note: 'You’ve changed this part since you sent it, and OpenTex couldn’t find it.' }
}
