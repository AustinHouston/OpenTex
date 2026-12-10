// Reading a LaTeX paper from its folder, for the MCP server (server.ts). Plain Node: no Electron,
// no MCP SDK, so the tools can be tested on a temporary folder.

import { existsSync, readdirSync, readFileSync, statSync } from 'fs'
import { basename, dirname, extname, join, relative, resolve, sep } from 'path'
import { parseLog } from '../main/tex'
import { addLogExtras } from '../main/log-extras'
import type { Problem } from '../shared/types'

const IGNORED_DIRS = new Set(['.git', 'node_modules', '.opentex', '.svn', '__pycache__', '.claude'])
const TEXT_EXT = /\.(tex|bib|sty|cls|bst|md|txt|tikz|bbx|cbx|ltx|dtx|ins|csv|dat)$/i
const SOURCE_EXT = /\.(tex|bib)$/i
const MAX_TEXT = 4 * 1024 * 1024
export const GUIDE = '.opentex/review-guide.md'

// ---------- The project folder ----------

const hasDir = (p: string): boolean => {
  try {
    return statSync(p).isDirectory()
  } catch {
    return false
  }
}

function texIn(dir: string): string[] {
  try {
    return readdirSync(dir).filter((n) => /\.tex$/i.test(n))
  } catch {
    return []
  }
}

/** True when dir holds a paper itself: OpenTex has opened it (.opentex/), or a .tex file in it starts a document. */
export function isPaperRoot(dir: string): boolean {
  if (hasDir(join(dir, '.opentex'))) return true
  return texIn(dir).some((n) => /\\documentclass/.test(readSafe(join(dir, n)).slice(0, 20000)))
}

/** Folders below dir (at most `depth` levels down) that hold a paper themselves; a paper's own subfolders aren't searched. */
function papersBelow(dir: string, depth: number): string[] {
  if (depth <= 0) return []
  let entries
  try {
    entries = readdirSync(dir, { withFileTypes: true })
  } catch {
    return []
  }
  const out: string[] = []
  for (const e of entries.sort((a, b) => a.name.localeCompare(b.name))) {
    if (!e.isDirectory() || e.name.startsWith('.') || IGNORED_DIRS.has(e.name)) continue
    const sub = join(dir, e.name)
    if (isPaperRoot(sub)) out.push(sub)
    else out.push(...papersBelow(sub, depth - 1))
    if (out.length > 20) break
  }
  return out
}

/**
 * The paper's folder: walking up from start, the first folder OpenTex has opened (it has
 * .opentex/), else the first with a .tex file that starts a document. When there is neither
 * (started one folder above the paper, say), the one folder within two levels below start that
 * holds a paper; with several, `error` lists them and root is start. Else the first folder above
 * with any .tex file, else start itself.
 */
export function findProject(start: string): { root: string; error?: string } {
  const from = resolve(start)
  let dir = from
  let withMain: string | null = null
  let withTex: string | null = null
  for (let i = 0; i < 8; i++) {
    if (hasDir(join(dir, '.opentex'))) return { root: dir }
    const tex = texIn(dir)
    if (tex.length) {
      withTex ??= dir
      if (!withMain && tex.some((n) => /\\documentclass/.test(readSafe(join(dir, n)).slice(0, 20000)))) withMain = dir
    }
    const up = dirname(dir)
    if (up === dir) break
    dir = up
  }
  if (withMain) return { root: withMain }
  const below = papersBelow(from, 2)
  if (below.length === 1) return { root: below[0] }
  if (below.length > 1) {
    const names = below.slice(0, 10).map((p) => relative(from, p).split(sep).join('/'))
    return {
      root: from,
      error: `${from} isn't a paper's folder, and ${below.length > 10 ? 'more than 10' : below.length} folders in it hold one: ${names.join(', ')}. Start the AI app in the paper's own folder (the one with its main .tex file), or pass --project <folder> to the OpenTex MCP server.`
    }
  }
  return { root: withTex ?? from }
}

/** The paper's folder (see findProject). */
export function findProjectRoot(start: string): string {
  return findProject(start).root
}

function readSafe(abs: string): string {
  try {
    return readFileSync(abs, 'utf8')
  } catch {
    return ''
  }
}

/** A project-relative path from a tool argument, or an error message. */
export function cleanPath(root: string, file: string): { rel: string; abs: string } | { error: string } {
  const rel = String(file ?? '')
    .trim()
    .replace(/\\/g, '/')
    .replace(/^\.\//, '')
  if (!rel) return { error: 'Give a file path relative to the paper’s folder, e.g. "sections/intro.tex".' }
  const abs = resolve(root, rel)
  if (abs !== root && !abs.startsWith(root + sep)) return { error: `"${file}" is outside the paper’s folder. Use a path relative to it, as paper_overview lists them.` }
  return { rel: relative(root, abs).split(sep).join('/'), abs }
}

/** Every file of the project (relative paths, '/'-separated), skipping .git, .opentex and the like. */
export function listFiles(root: string): string[] {
  const out: string[] = []
  const walk = (dir: string, depth: number): void => {
    if (depth > 8 || out.length > 5000) return
    let entries
    try {
      entries = readdirSync(dir, { withFileTypes: true })
    } catch {
      return
    }
    for (const e of entries.sort((a, b) => a.name.localeCompare(b.name))) {
      if (e.isDirectory()) {
        if (!IGNORED_DIRS.has(e.name)) walk(join(dir, e.name), depth + 1)
      } else if (e.isFile()) out.push(relative(root, join(dir, e.name)).split(sep).join('/'))
    }
  }
  walk(root, 0)
  return out
}

export const sourceFiles = (root: string): string[] => listFiles(root).filter((f) => SOURCE_EXT.test(f))

/** The main .tex file: the one chosen in OpenTex (.opentex/project.json), else one that starts a document. */
export function mainFile(root: string, files = listFiles(root)): string | null {
  try {
    const cfg = JSON.parse(readFileSync(join(root, '.opentex', 'project.json'), 'utf8')) as { mainFile?: unknown }
    if (typeof cfg.mainFile === 'string' && existsSync(join(root, cfg.mainFile))) return cfg.mainFile
  } catch {
    // not set
  }
  const tex = files.filter((f) => /\.tex$/i.test(f))
  const starts = tex.filter((f) => /^[^%]*\\documentclass/m.test(readSafe(join(root, f)).slice(0, 50000)))
  const pick = (list: string[]): string | null =>
    list.find((f) => /^main\.tex$/i.test(f)) ?? list.find((f) => basename(f, '.tex') === basename(root)) ?? list.sort((a, b) => a.split('/').length - b.split('/').length)[0] ?? null
  return pick(starts) ?? pick(tex)
}

export function readText(root: string, rel: string): string | null {
  const p = cleanPath(root, rel)
  if ('error' in p) return null
  try {
    if (statSync(p.abs).size > MAX_TEXT) return null
    return readFileSync(p.abs, 'utf8').replace(/^﻿/, '')
  } catch {
    return null
  }
}

export const isTextFile = (rel: string): boolean => TEXT_EXT.test(rel)

// ---------- Expanding \input ----------

export interface PaperLine {
  file: string
  line: number // 1-based
  text: string
}

/** Text of a line before its comment (an unescaped %). */
export function uncommented(line: string): string {
  for (let i = 0; i < line.length; i++) {
    if (line[i] === '\\') i++
    else if (line[i] === '%') return line.slice(0, i)
  }
  return line
}

const INCLUDE_RE = /\\(input|include|subfile|import|subimport|includefrom|subincludefrom)\*?\s*\{([^}]*)\}(?:\s*\{([^}]*)\})?/g

/** Which project file a \input{name} on a line of `from` means, if it exists. */
function resolveInput(root: string, main: string, from: string, cmd: string, a: string, b?: string): string | null {
  const name = (cmd === 'import' || cmd === 'subimport' || cmd === 'includefrom' || cmd === 'subincludefrom') && b !== undefined ? `${a.replace(/\/?$/, '/')}${b}` : a
  const n = name.trim()
  if (!n) return null
  const bases = cmd === 'subimport' || cmd === 'subincludefrom' || cmd === 'subfile' ? [dirname(from), dirname(main)] : [dirname(main), dirname(from), '.']
  for (const base of bases) {
    for (const cand of extname(n) ? [n, `${n}.tex`] : [`${n}.tex`, n]) {
      const p = cleanPath(root, base === '.' ? cand : `${base}/${cand}`)
      if ('error' in p) continue
      try {
        if (statSync(p.abs).isFile()) return p.rel
      } catch {
        // try the next
      }
    }
  }
  return null
}

/** The main file with every \input / \include pasted in after the line that includes it. */
export function expandPaper(root: string, main: string): PaperLine[] {
  const out: PaperLine[] = []
  const active = new Set<string>()
  const walk = (file: string, depth: number): void => {
    const text = readText(root, file)
    if (text === null || active.has(file) || depth > 12 || out.length > 200_000) return
    active.add(file)
    const lines = text.split(/\r?\n/)
    if (lines.length > 1 && lines[lines.length - 1] === '') lines.pop() // the file's final newline
    lines.forEach((t, i) => {
      out.push({ file, line: i + 1, text: t })
      const code = uncommented(t)
      if (!code.includes('\\')) return
      for (const m of code.matchAll(INCLUDE_RE)) {
        const child = resolveInput(root, main, file, m[1], m[2], m[3])
        if (child && /\.(tex|tikz)$/i.test(child)) walk(child, depth + 1)
      }
    })
    active.delete(file)
  }
  walk(main, 0)
  return out
}

/** The files the paper pulls in (main first), in reading order. */
export function paperFiles(root: string, main: string): string[] {
  return [...new Set(expandPaper(root, main).map((l) => l.file))]
}

// ---------- Outline and word counts ----------

/** The text inside the balanced braces that start at text[i] === '{'. */
function braced(text: string, i: number): { body: string; end: number } | null {
  if (text[i] !== '{') return null
  let depth = 0
  for (let j = i; j < text.length; j++) {
    const c = text[j]
    if (c === '\\') j++
    else if (c === '{') depth++
    else if (c === '}' && --depth === 0) return { body: text.slice(i + 1, j), end: j + 1 }
  }
  return null
}

/** Words of prose in some LaTeX (roughly what a reader sees: no commands, keys or maths). */
export function countWords(latex: string): number {
  const prose = latex
    .split(/\r?\n/)
    .map(uncommented)
    .join('\n')
    .replace(/\\begin\{(equation|align|gather|multline|eqnarray|displaymath|math|tikzpicture|tabular)\*?\}[\s\S]*?\\end\{\1\*?\}/g, ' ')
    .replace(/\$\$[\s\S]*?\$\$|\$[^$]*\$|\\\[[\s\S]*?\\\]|\\\([\s\S]*?\\\)/g, ' ')
    .replace(/\\(label|ref|eqref|cref|Cref|autoref|pageref|cite\w*|citep|citet|includegraphics|begin|end|usepackage|documentclass|input|include|bibliography\w*|url|href)\*?(\[[^\]]*\])*\{[^}]*\}/g, ' ')
    .replace(/\\[a-zA-Z@]+\*?/g, ' ')
  return (prose.match(/[\p{L}\p{N}]+(?:['’-][\p{L}\p{N}]+)*/gu) ?? []).length
}

export interface Heading {
  level: number // 0 part, 1 chapter, 2 section, 3 subsection, 4 subsubsection, 5 paragraph
  title: string
  file: string
  line: number
  words: number // prose until the next heading
}

const LEVELS: Record<string, number> = { part: 0, chapter: 1, section: 2, subsection: 3, subsubsection: 4, paragraph: 5 }

/** The headings of the paper (and its abstract), with the words in each part. */
export function outline(lines: PaperLine[]): { title: string | null; headings: Heading[]; words: number } {
  const headings: Heading[] = []
  let title: string | null = null
  // A file without \begin{document} (a section on its own) counts from its first line.
  let started = !lines.some((x) => /\\begin\{document\}/.test(uncommented(x.text)))
  let buffer: string[] = []
  let total = 0
  const flush = (): void => {
    const n = countWords(buffer.join('\n'))
    if (headings.length) headings[headings.length - 1].words += n
    total += n
    buffer = []
  }
  for (const l of lines) {
    const code = uncommented(l.text)
    if (!title) {
      const t = /\\title\s*(?:\[[^\]]*\])?\s*\{/.exec(code)
      if (t) title = braced(code, t.index + t[0].length - 1)?.body.replace(/\\\\|\\thanks\{[^}]*\}/g, ' ').replace(/\s+/g, ' ').trim() ?? null
    }
    if (!started) {
      if (/\\begin\{document\}/.test(code)) started = true
      continue
    }
    if (/\\end\{document\}/.test(code)) break
    const h = /\\(part|chapter|section|subsection|subsubsection|paragraph)\*?\s*(?:\[[^\]]*\])?\s*\{/.exec(code)
    if (h || /\\begin\{abstract\}/.test(code)) {
      flush()
      const name = h ? braced(code, h.index + h[0].length - 1)?.body ?? '' : 'Abstract'
      headings.push({ level: h ? LEVELS[h[1]] : 2, title: name.replace(/\\[a-zA-Z@]+\*?\s*/g, '').replace(/[{}]/g, '').replace(/\s+/g, ' ').trim(), file: l.file, line: l.line, words: 0 })
      continue
    }
    buffer.push(l.text)
  }
  flush()
  return { title, headings, words: total }
}

// ---------- Search ----------

export interface Hit {
  file: string
  line: number
  text: string
}

export function search(root: string, query: string, opts: { regex?: boolean; caseSensitive?: boolean; files?: string[] } = {}): { hits: Hit[]; truncated: boolean } | { error: string } {
  let re: RegExp
  try {
    re = new RegExp(opts.regex ? query : query.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), opts.caseSensitive ? 'g' : 'gi')
  } catch (e) {
    return { error: `That isn't a valid regular expression: ${(e as Error).message}` }
  }
  const hits: Hit[] = []
  for (const f of opts.files ?? sourceFiles(root)) {
    const text = readText(root, f)
    if (text === null) continue
    const lines = text.split(/\r?\n/)
    for (let i = 0; i < lines.length; i++) {
      re.lastIndex = 0
      const m = re.exec(lines[i])
      if (!m) continue
      let t = lines[i]
      if (t.length > 300) {
        const s = Math.max(0, m.index - 120)
        t = (s > 0 ? '…' : '') + t.slice(s, s + 300) + (s + 300 < lines[i].length ? '…' : '')
      }
      hits.push({ file: f, line: i + 1, text: t })
      if (hits.length >= 200) return { hits, truncated: true }
    }
  }
  return { hits, truncated: false }
}

// ---------- Problems from the last compile ----------

/** Errors and warnings in the main file's .log (from the last compile in OpenTex or anywhere else). */
export async function problems(root: string, main: string): Promise<{ problems: Problem[]; log: string | null; when: Date | null; boxes: number }> {
  const cwd = join(root, dirname(main))
  const stem = basename(main).replace(/\.tex$/i, '')
  const logPath = join(cwd, `${stem}.log`)
  let texLog: string
  let when: Date | null = null
  try {
    texLog = readFileSync(logPath, 'latin1')
    when = statSync(logPath).mtime
  } catch {
    return { problems: [], log: null, when: null, boxes: 0 }
  }
  const { problems: list } = parseLog(texLog, root, cwd)
  await addLogExtras(list, texLog, '', root, cwd, stem).catch(() => {})
  // Overfull and underfull boxes (line-breaking notices) aren't in the list: count them, so "no problems" doesn't overclaim.
  const boxes = (texLog.match(/^(?:Over|Under)full \\[hv]box/gm) ?? []).length
  return { problems: list, log: relative(root, logPath).split(sep).join('/'), when, boxes }
}
