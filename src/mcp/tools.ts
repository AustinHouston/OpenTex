// The read tools' answers, as text for the model. Pure functions over the paper's folder.

import { CHANGES_FILE, parseChanges } from '../shared/changes'
import { readFileSync } from 'fs'
import { join } from 'path'
import { cleanPath, countWords, expandPaper, GUIDE, isTextFile, listFiles, mainFile, outline, paperFiles, problems, readText, search } from './paper'
import { readInbox, Result } from './review'

const plural = (n: number, w: string): string => `${n.toLocaleString('en-US')} ${w}${n === 1 ? '' : 's'}`

function noMain(root: string): Result {
  return { ok: false, error: `There's no .tex file with \\documentclass in ${root}. Start the server in the paper's folder, or pass --project <folder>.` }
}

export function overview(root: string): Result {
  const files = listFiles(root)
  const main = mainFile(root, files)
  if (!main) return noMain(root)
  const lines = expandPaper(root, main)
  const { title, headings, words } = outline(lines)
  const inPaper = new Set(paperFiles(root, main))
  const tex = files.filter((f) => /\.tex$/i.test(f))
  const out: string[] = []
  out.push(`Paper: ${title ?? '(no \\title)'}`)
  out.push(`Folder: ${root}`)
  out.push(`Main file: ${main} (${plural(lines.length, 'line')} with its \\input files, about ${plural(words, 'word')} of text)`)
  out.push('')
  out.push('Files in the paper, in reading order:')
  for (const f of inPaper) {
    const t = readText(root, f) ?? ''
    out.push(`- ${f} (${plural(t.replace(/\n$/, '').split('\n').length, 'line')}, ${plural(countWords(t), 'word')})`)
  }
  const other = tex.filter((f) => !inPaper.has(f))
  if (other.length) out.push(`Other .tex files, not part of the paper: ${other.join(', ')}`)
  const bib = files.filter((f) => /\.bib$/i.test(f))
  if (bib.length) out.push(`Bibliography: ${bib.join(', ')}`)
  const built = main.replace(/\.tex$/i, '.pdf')
  const figs = files.filter((f) => /\.(png|jpe?g|eps|svg|tiff?|pdf)$/i.test(f) && f !== built)
  if (figs.length) out.push(`Pictures: ${plural(figs.length, 'file')}`)
  out.push('')
  if (headings.length) {
    out.push('Outline (file:line, words in that part):')
    const top = Math.min(...headings.map((h) => h.level))
    for (const h of headings) out.push(`${'  '.repeat(h.level - top)}- ${h.title || '(untitled)'} (${h.file}:${h.line}, ${plural(h.words, 'word')})`)
  } else out.push('No \\section headings found.')

  // What's already waiting for the author.
  let raw = ''
  try {
    raw = readFileSync(join(root, CHANGES_FILE), 'utf8')
  } catch {
    // none
  }
  const changes = parseChanges(raw)
  const pending = (changes?.suggestions.filter((s) => s.status === 'pending').length ?? 0) + readInbox(root).reduce((n, i) => n + (i.suggestions?.length ?? 0), 0)
  const earlier = changes?.reviews.filter((r) => r.kind === 'agent') ?? []
  out.push('')
  out.push(`Suggested changes waiting for the author: ${pending}.${earlier.length ? ` Earlier AI reviews: ${earlier.length} (get_decisions shows what the author did with them).` : ''}`)

  const guide = readText(root, GUIDE)
  out.push('')
  if (guide?.trim()) {
    out.push(`The author's standing instructions for reviewers (${GUIDE}). Follow them; they take priority over the prompt:`)
    out.push('"""')
    out.push(guide.trim().slice(0, 12000))
    out.push('"""')
  } else out.push(`The author has no standing instructions for reviewers (${GUIDE} doesn't exist).`)
  return { ok: true, text: out.join('\n') }
}

export function readPaper(root: string, start = 1, limit = 600): Result {
  const main = mainFile(root)
  if (!main) return noMain(root)
  const lines = expandPaper(root, main)
  const from = Math.max(1, Math.floor(start) || 1)
  const n = Math.min(2000, Math.max(1, Math.floor(limit) || 600))
  if (from > lines.length) return { ok: false, error: `The paper has ${lines.length} lines; start must be at most ${lines.length}.` }
  const part = lines.slice(from - 1, from - 1 + n)
  const end = from - 1 + part.length
  const head = `The paper (${main} with its \\input and \\include files pasted in), lines ${from}–${end} of ${lines.length}. Each line starts with file:line, the place to quote in suggest_edit and add_comment.`
  const more = end < lines.length ? `\n\n[${lines.length - end} more lines: call read_paper with start=${end + 1}.]` : '\n\n[End of the paper.]'
  return { ok: true, text: `${head}\n\n${part.map((l) => `${l.file}:${l.line}| ${l.text}`).join('\n')}${more}` }
}

export function readFile(root: string, file: string, start = 1, end?: number): Result {
  const p = cleanPath(root, file)
  if ('error' in p) return { ok: false, error: p.error }
  if (!isTextFile(p.rel)) return { ok: false, error: `${p.rel} isn't a text file OpenTex reads (.tex, .bib, .sty, .cls, .md, .txt and similar).` }
  const text = readText(root, p.rel)
  if (text === null) return { ok: false, error: `There's no file ${p.rel} in the paper's folder.` }
  const lines = text.split(/\r?\n/)
  if (lines.length > 1 && lines[lines.length - 1] === '') lines.pop() // the file's final newline
  const from = Math.max(1, Math.floor(start) || 1)
  const to = Math.min(lines.length, end ? Math.floor(end) : from + 1999, from + 1999)
  if (from > lines.length) return { ok: false, error: `${p.rel} has ${lines.length} lines.` }
  const body = lines.slice(from - 1, to).map((l, i) => `${from + i}| ${l}`).join('\n')
  const more = to < lines.length ? `\n\n[${lines.length - to} more lines: call read_file with start=${to + 1}.]` : ''
  return { ok: true, text: `${p.rel}, lines ${from}–${to} of ${lines.length}:\n\n${body}${more}` }
}

export function searchPaper(root: string, query: string, regex = false, caseSensitive = false): Result {
  if (!query) return { ok: false, error: 'Give the text (or regular expression, with regex: true) to look for.' }
  const r = search(root, query, { regex, caseSensitive })
  if ('error' in r) return { ok: false, error: r.error }
  if (!r.hits.length) return { ok: true, text: `No matches for ${regex ? `/${query}/` : `"${query}"`} in the paper's .tex and .bib files.` }
  const head = r.truncated ? 'The first 200 matches' : r.hits.length === 1 ? '1 match' : `${r.hits.length} matches`
  return { ok: true, text: `${head}:\n${r.hits.map((h) => `${h.file}:${h.line}: ${h.text}`).join('\n')}` }
}

export async function problemsText(root: string): Promise<Result> {
  const main = mainFile(root)
  if (!main) return noMain(root)
  const r = await problems(root, main)
  if (!r.log) return { ok: true, text: `The paper hasn't been compiled here yet (no ${main.replace(/\.tex$/i, '.log')}), so there are no compile problems to report.` }
  const when = r.when ? ` (compiled ${r.when.toISOString().slice(0, 16).replace('T', ' ')} UTC)` : ''
  const boxes = r.boxes ? ` ${plural(r.boxes, 'overfull or underfull box notice')} (lines that are a little too long or too loose) ${r.boxes === 1 ? 'is' : 'are'} not listed.` : ''
  if (!r.problems.length) return { ok: true, text: `No errors or warnings that need fixing in ${r.log}${when}.${boxes}` }
  const lines = r.problems.slice(0, 150).map((p) => `${p.severity === 'error' ? 'Error' : 'Warning'}${p.file ? ` ${p.file}${p.line ? `:${p.line}` : ''}` : p.line ? ` line ${p.line}` : ''}: ${p.message}`)
  return { ok: true, text: `From ${r.log}${when}:\n${lines.join('\n')}${r.problems.length > 150 ? `\n…and ${r.problems.length - 150} more.` : ''}${boxes ? `\n${boxes.trim()}` : ''}` }
}
