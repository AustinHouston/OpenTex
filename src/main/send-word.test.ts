import { describe, expect, it, vi } from 'vitest'
import { existsSync, mkdtempSync, mkdirSync, readFileSync, writeFileSync } from 'fs'
import { homedir, tmpdir } from 'os'
import { join, posix } from 'path'

// Electron isn't here: just enough of it for the modules to load (findPandoc looks in userData).
vi.mock('electron', () => ({
  app: { getPath: () => process.env.OPENTEX_TEST_USERDATA ?? join(homedir(), 'Library', 'Application Support', 'OpenTex'), isPackaged: false, getAppPath: () => process.cwd() },
  nativeImage: { createThumbnailFromPath: async () => Promise.reject(new Error('no thumbnails in tests')) },
  BrowserWindow: { fromWebContents: () => null },
  ShareMenu: class {},
  dialog: {},
  ipcMain: { handle: () => {} },
  shell: { showItemInFolder: () => {} },
  net: {}
}))

const { lineSpots, insertMarkers, exportWord } = await import('./word-export')
const { sendToCoworker, paperTitle, friendlyName, safeName, allowedPath } = await import('./send-word')
const { Project } = await import('./project')
const { findPandoc } = await import('./pandoc')
const { readDocx, sentIdOf, text, tracksChanges, withLineMarkers } = await import('./docx')

const MAIN = String.raw`\documentclass{article}
\usepackage{amsmath}
\input{macros}
\title{A Study of \LaTeX{} Timing\\ in Practice}
\begin{document}
\maketitle
\input{sections/abstract}

\section{Introduction}
\label{sec:intro}
The cat sat on the mat.
It was \emph{very} happy, see \cite{knuth}.
% a comment line
$x$ is a variable here.
\begin{equation}
  y = mx + b
  \label{eq:line}
\end{equation}
where $m$ is the slope.
\begin{itemize}
  \item First point.
  \item[b)] Second point.
\end{itemize}

\section{Results}
\begin{table}[tb]
  \centering
  \caption{Samples used.}
  \begin{tabular}{lc}
    Sample & Value \\
    A & 1 \\
  \end{tabular}
\end{table}
A footnote here.\footnote{First line of the note
  and its second line.}
\textcolor{red}{Coloured text
  across lines.}
\noindent Unindented text.
\end{document}
Text after the end.
`
const ABSTRACT = String.raw`\begin{abstract}
This is the abstract.
It has two lines.
\end{abstract}
`
const MACROS = String.raw`\newcommand{\ours}{OURS}
Not prose in the preamble.
`

function fixture(): string {
  const root = mkdtempSync(join(tmpdir(), 'opentex-send-'))
  mkdirSync(join(root, 'sections'))
  writeFileSync(join(root, 'main.tex'), MAIN)
  writeFileSync(join(root, 'sections', 'abstract.tex'), ABSTRACT)
  writeFileSync(join(root, 'macros.tex'), MACROS)
  return root
}

const texts = (): Map<string, string> =>
  new Map([
    ['main.tex', MAIN],
    ['sections/abstract.tex', ABSTRACT],
    ['macros.tex', MACROS]
  ])
const resolveInclude = (name: string): string => (name.endsWith('.tex') ? name : `${posix.normalize(name)}.tex`)
const lineAt = (t: string, at: number): string => t.slice(t.lastIndexOf('\n', at - 1) + 1, t.indexOf('\n', at))

describe('line markers', () => {
  const spots = lineSpots(texts(), 'main.tex', resolveInclude)
  const lines = spots.map((s) => lineAt(texts().get(s.file)!, s.at).trim())
  const starts = spots.map((s) => texts().get(s.file)!.slice(s.at, s.at + 12))

  it('mark prose lines, in reading order across \\input files', () => {
    expect(spots[0]).toEqual({ file: 'sections/abstract.tex', at: ABSTRACT.indexOf('This is') })
    expect(lines).toContain('The cat sat on the mat.')
    expect(lines).toContain('where $m$ is the slope.')
    expect(lines).toContain('$x$ is a variable here.')
    expect(lines.indexOf('It has two lines.')).toBeLessThan(lines.indexOf('The cat sat on the mat.'))
  })
  it('go inside headings and captions, after \\item and \\noindent', () => {
    for (const want of ['Introduction', 'Results}', 'Samples used', 'First point.', 'Second point', 'Unindented t', 'and its seco' /* inside a footnote is fine */])
      expect(starts.some((s) => s.startsWith(want)), `${want} in ${JSON.stringify(starts)}`).toBe(true)
  })
  it('stay out of the preamble, math, tables, comments and non-text arguments', () => {
    for (const bad of ['Not prose', 'y = mx', '\\label', 'Sample &', 'A & 1', '% a comment', 'across lines', '\\centering', '\\begin', '\\end', 'Text after', '\\maketitle', '\\input'])
      expect(lines.some((l) => l.startsWith(bad))).toBe(false)
    expect(spots.every((s) => s.file !== 'macros.tex')).toBe(true)
  })
  it('come after comment ends and before comment starts at the same spot', () => {
    const t = 'Hello world.\nNext line.\n'
    const at = t.indexOf('Next')
    expect(insertMarkers(t, [{ n: 1, from: 0, to: at }, { n: 2, from: at, to: at + 4 }], [{ n: 7, at }])).toBe('XQOTXS1QXHello world.\nXQOTXE1QXXQOTXL7QXXQOTXS2QXNextXQOTXE2QX line.\n')
  })
})

describe('names', () => {
  it('make a friendly, safe file name from the title', () => {
    expect(paperTitle(MAIN)).toBe('A Study of LaTeX Timing in Practice')
    expect(friendlyName('A Study: part 1/2?', 'Jane O"Neil')).toBe('A Study part 1 2 – for Jane O Neil.docx')
    expect(safeName('x'.repeat(100), 10)).toBe('xxxxxxxxxx')
    expect(paperTitle('\\documentclass{article}\n% \\title{Old}\n')).toBeNull()
  })
})

const pandoc = await findPandoc()

describe.skipIf(!pandoc)('the Word file (runs Pandoc)', () => {
  it('has Track Changes on, the id, hidden line bookmarks and no visible markers', async () => {
    const root = fixture()
    const project = new Project(root)
    const log: string[] = []
    const r = await sendToCoworker(project, { to: 'Jane', mainFile: 'main.tex', comments: [{ file: 'main.tex', from: MAIN.indexOf('cat'), to: MAIN.indexOf('cat') + 3, author: 'Me', date: '2026-12-01', text: 'Which cat?', replies: [] }] }, (l) => log.push(l))
    if (!r.ok) throw new Error(`${r.error}\n${r.log ?? ''}`)
    expect(r.sent.to).toBe('Jane')
    expect(r.sent.file).toBe('A Study of LaTeX Timing in Practice – for Jane.docx')
    expect(r.path).toBe(join(project.abs('.opentex/sent'), r.sent.id, r.sent.file))
    expect(r.details.comments).toBe(1)
    const shared = readFileSync(r.path)
    expect(shared.equals(readFileSync(join(root, '.opentex', 'sent', `${r.sent.id}.docx`)))).toBe(true)

    const files = readDocx(shared)
    expect(sentIdOf(files)).toBe(r.sent.id)
    expect(tracksChanges(files)).toBe(true)
    expect(text(files, 'docProps/custom.xml') ?? '').toContain(r.sent.id)
    const settings = text(files, 'word/settings.xml')!
    expect(settings.indexOf('<w:trackRevisions/>')).toBeLessThan(settings.indexOf('<w:doNotTrackMoves'))
    expect(settings.indexOf('<w:docVars>')).toBeLessThan(settings.indexOf('<w:rsids>'))

    const doc = text(files, 'word/document.xml')!
    expect(doc).not.toMatch(/XQOTX/i) // not as text, and not in heading bookmark names
    expect(doc).toMatch(/<w:bookmarkStart w:id="\d+" w:name="_+ot1"/)

    // Every marked line came through, in order, before its own text.
    const record = JSON.parse(readFileSync(join(root, '.opentex', 'sent', `${r.sent.id}.json`), 'utf8'))
    expect(record.files['main.tex']).toBe(MAIN)
    expect(record.mainFile).toBe('main.tex')
    expect(record.comments).toBe(true)
    const n = Object.keys(record.lines).length
    expect(r.details.lines).toBe(n)
    const marked = withLineMarkers(files)
    expect(marked.count).toBe(r.details.bookmarks)
    const body = text(marked.files, 'word/document.xml')! + text(marked.files, 'word/footnotes.xml')!
    const plain = body.replace(/<[^>]+>/g, '')
    const seen = [...plain.matchAll(/XQOTXL(\d+)QX/g)].map((m) => Number(m[1]))
    expect(seen.length).toBeGreaterThanOrEqual(n - 1)
    for (const [k, spot] of Object.entries(record.lines) as [string, { file: string; at: number }][]) {
      const src = record.files[spot.file] as string
      const firstWord = src.slice(spot.at).replace(/\\[A-Za-z@]+/g, ' ').match(/[A-Za-z]{2,}/)![0]
      const i = plain.indexOf(`XQOTXL${k}QX`)
      if (i < 0) continue
      expect(plain.slice(i, i + 80)).toContain(firstWord)
    }
    expect(log.some((l) => /Marked \d+ of \d+ lines/.test(l))).toBe(true)
    // Only the sent folder's Word files may be shared.
    expect(allowedPath(project, r.path)).toBe(r.path)
    expect(allowedPath(project, join(root, 'main.tex'))).toBeNull()
    expect(allowedPath(project, join(root, 'main.tex'), true)).toBe(join(root, 'main.tex'))
    expect(allowedPath(project, '/etc/hosts', true)).toBeNull()
  }, 60_000)

  it('leaves plain Export to Word as it was: no bookmarks, no Track Changes, clean heading ids', async () => {
    const root = fixture()
    const out = join(root, 'plain.docx')
    const at = MAIN.indexOf('Introduction')
    const r = await exportWord(new Project(root), 'main.tex', out, [{ file: 'main.tex', from: at, to: at + 5, author: 'Me', date: '2026-12-01', text: 'Heading?', replies: [] }], () => {})
    expect(r.ok).toBe(true)
    expect(r.sent).toBeUndefined()
    expect(r.comments).toBe(1)
    const files = readDocx(readFileSync(out))
    const doc = text(files, 'word/document.xml')!
    expect(doc).not.toMatch(/_ot\d|XQOTX/i)
    expect(sentIdOf(files)).toBeNull()
    expect(tracksChanges(files)).toBe(false)
    expect(doc).toContain('<w:commentRangeStart')
  }, 60_000)

  it("numbers a supplement's references from its .aux (xr's \\externaldocument)", async () => {
    const root = mkdtempSync(join(tmpdir(), 'opentex-xr-'))
    writeFileSync(join(root, 'main.tex'), String.raw`\documentclass{article}
\usepackage{xr-hyper}
\usepackage[hidelinks]{hyperref}
\externaldocument[S-]{si}
\begin{document}
\section{Intro}\label{sec:intro}
See Supporting Information Section~\ref{S-sec:speed} and Section~\ref{sec:intro}.
\end{document}
`)
    writeFileSync(join(root, 'main.aux'), String.raw`\relax
\@writefile{toc}{\contentsline {section}{\numberline {1}Intro}{1}{section.1}\protected@file@percent }
\newlabel{sec:intro}{{1}{1}{Intro}{section.1}{}}
\gdef \@abspage@last{1}
`)
    writeFileSync(join(root, 'si.aux'), String.raw`\relax
\@writefile{toc}{\contentsline {section}{\numberline {S19}Methods built for speed}{23}{section.19}\protected@file@percent }
\newlabel{sec:speed}{{S19}{23}{Methods built for speed}{section.19}{}}
`)
    const out = join(root, 'xr.docx')
    const r = await exportWord(new Project(root), 'main.tex', out, [], () => {})
    if (!r.ok) throw new Error(`${r.error}\n${r.log ?? ''}`)
    const doc = text(readDocx(readFileSync(out)), 'word/document.xml')!
    expect(doc).toContain('S19')
    expect(doc).not.toContain('S-sec:speed')
  }, 60_000)

  it('works on the example paper', async () => {
    const root = join(process.cwd(), 'templates', 'example-paper')
    if (!existsSync(root)) return
    const copy = mkdtempSync(join(tmpdir(), 'opentex-example-'))
    const { cpSync } = await import('fs')
    cpSync(root, copy, { recursive: true })
    const r = await sendToCoworker(new Project(copy), { to: 'Sam', mainFile: 'main.tex', comments: [] }, () => {})
    if (!r.ok) throw new Error(`${r.error}\n${r.log ?? ''}`)
    expect(r.details.lines).toBeGreaterThan(20)
    expect(r.details.bookmarks).toBeGreaterThanOrEqual(r.details.lines - 2)
    const doc = text(readDocx(readFileSync(r.path)), 'word/document.xml')!
    expect(doc).not.toMatch(/XQOTX/i)
  }, 60_000)
})
