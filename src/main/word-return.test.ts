import { describe, expect, it } from 'vitest'
import { readFileSync } from 'fs'
import { join } from 'path'
import type { SentRecord, Suggestion } from '../shared/changes'
import { balanced, projectSource, readReturn, ReviewText, texEscape } from './word-return'

// fixture.json: the paper in __fixtures__/word-return/paper.ts sent with the real Send to Coworker
// code, "edited in Word", and both copies read with the real Pandoc conversion (make-fixtures.test.ts).
const F = JSON.parse(readFileSync(join(__dirname, '__fixtures__', 'word-return', 'fixture.json'), 'utf8')) as {
  record: SentRecord
  sent: ReviewText
  back: ReviewText
  google: ReviewText
}
const MAIN = F.record.files['main.tex']
const METHOD = F.record.files['sections/method.tex']

function read(opts: { back?: ReviewText; current?: Record<string, string | null> } = {}) {
  return readReturn({
    record: F.record,
    sent: F.sent,
    back: opts.back ?? F.back,
    current: { ...F.record.files, ...opts.current },
    reviewId: 'r1',
    date: '2026-12-05T09:00:00.000Z',
    file: 'Timing Paper – for Jane.docx'
  })
}

/** Accept every pending suggestion in one file. */
function acceptAll(text: string, list: Suggestion[], file: string): string {
  let out = text
  for (const s of list.filter((x) => x.file === file && x.status === 'pending').sort((a, b) => b.pos - a.pos || b.quote.length - a.quote.length)) {
    expect(out.slice(s.pos, s.pos + s.quote.length)).toBe(s.quote)
    out = out.slice(0, s.pos) + s.insert + out.slice(s.pos + s.quote.length)
  }
  return out
}

const brief = (s: Suggestion): [string, string, string, string] => [s.status, s.file, s.quote, s.insert]

describe('a returned Word copy', () => {
  const { item, counts } = read()
  const list = item.suggestions!

  it('becomes suggested changes on the exact LaTeX, keeping the markup', () => {
    expect(list.map(brief)).toEqual([
      ['pending', 'main.tex', 'mat', 'rug'],
      ['pending', 'main.tex', 'very', 'extremely'], // inside \emph{…}
      ['pending', 'main.tex', '', '\n\nA brand new paragraph from Jane.'], // a new paragraph after the one before it
      ['pending', 'main.tex', 'This sentence will be deleted.\n', ''], // a deleted sentence, with its line
      ['unplaced', 'main.tex', '', ''], // the equation
      ['pending', 'main.tex', '', ','], // an untracked edit
      ['pending', 'main.tex', 'cats', 'dogs'], // in the footnote
      ['pending', 'sections/method.tex', '', ' very'], // in an \input file
      ['pending', 'main.tex', 'cats', 'dogs'] // in the caption
    ])
    expect(counts).toEqual({ changes: 9, comments: 1, conflicts: 0, unplaced: 1, formatting: false })
  })

  it('gives their paper when every change is accepted', () => {
    expect(acceptAll(MAIN, list, 'main.tex')).toBe(
      MAIN.replace('the mat.', 'the rug.')
        .replace('\\emph{very}', '\\emph{extremely}')
        .replace('\\& more.\n\nThis sentence will be deleted.\n', '\\& more.\n\nA brand new paragraph from Jane.\n\n')
        .replace('After the equation we', 'After the equation, we')
        .replace('footnote about cats', 'footnote about dogs')
        .replace('caption about cats', 'caption about dogs')
    )
    expect(acceptAll(METHOD, list, 'sections/method.tex')).toBe(METHOD.replace('were noisy', 'were very noisy'))
  })

  it('keeps an equation edit as an unplaced card with their version', () => {
    const eq = list.find((s) => s.status === 'unplaced')!
    expect(eq.theirs).toBe('$E = mc^{3}$')
    expect(eq.was).toBe('$E = mc^{2}$')
    expect(eq.note).toMatch(/equation/)
    // "Go near it": the card points close to the equation.
    expect(Math.abs(eq.pos - MAIN.indexOf('\\begin{equation}'))).toBeLessThan(40)
  })

  it('credits tracked changes to their Word author, and untracked ones to the only author there is', () => {
    expect(new Set(list.map((s) => s.author))).toEqual(new Set(['Jane Doe']))
    expect(list[0].date).toBe('2026-12-04T10:00:00Z')
    const comma = list.find((s) => s.insert === ',')!
    expect(comma.date).toBe('2026-12-05T09:00:00.000Z')
    expect(item.review).toMatchObject({ id: 'r1', author: 'Jane Doe', kind: 'person', source: 'word', sent: F.record.id, file: 'Timing Paper – for Jane.docx' })
  })

  it('credits untracked changes to the person it was sent to when several people tracked changes', () => {
    const back: ReviewText = { ...F.back, changes: F.back.changes.map((c, k) => (k === 1 ? { ...c, author: 'Bob Ray' } : c)) }
    const r = read({ back }).item.suggestions!
    expect(r.find((s) => s.insert === 'rug')!.author).toBe('Bob Ray')
    expect(r.find((s) => s.insert === ',')!.author).toBe(F.record.to)
  })

  it('brings new comments and their replies, not your own', () => {
    expect(item.comments).toEqual([
      expect.objectContaining({
        file: 'main.tex',
        quote: '\\emph{very} happy',
        author: 'Jane Doe',
        date: '2026-12-04',
        text: 'Too informal?',
        replies: [{ author: 'Bob Ray', date: '2026-12-04', text: 'Agreed, cut it.' }]
      })
    ])
    const c = item.comments![0]
    expect(MAIN.slice(c.pos, c.pos + c.quote.length)).toBe(c.quote)
  })

  it('finds the same changes without the bookmarks (after Google Docs)', () => {
    const g = read({ back: F.google }).item
    expect(g.suggestions!.map(brief)).toEqual(list.map(brief))
    expect(g.comments!.map((c) => c.quote)).toEqual(item.comments!.map((c) => c.quote))
  })

  it('finds nothing in an unchanged copy', () => {
    const r = read({ back: F.sent })
    expect(r.item.suggestions).toEqual([])
    expect(r.item.comments).toEqual([])
  })
})

describe('three-way: your edits since you sent it', () => {
  it('places changes in text you have edited elsewhere', () => {
    const cur = MAIN.replace('\\section{Introduction}\n', '\\section{Introduction}\nA sentence you added since.\n')
    const r = read({ current: { 'main.tex': cur } }).item.suggestions!
    expect(r.filter((s) => s.file === 'main.tex' && s.status === 'pending')).toHaveLength(7)
    const rug = r.find((s) => s.insert === 'rug')!
    expect(cur.slice(rug.pos, rug.pos + 3)).toBe('mat')
  })

  it('marks a conflict where you changed the same words', () => {
    const cur = MAIN.replace('the mat.', 'the carpet.')
    const rug = read({ current: { 'main.tex': cur } }).item.suggestions!.find((s) => s.insert === 'rug')!
    expect(rug).toMatchObject({ status: 'conflict', quote: 'carpet', theirs: 'rug', was: 'mat' })
    expect(cur.slice(rug.pos, rug.pos + rug.quote.length)).toBe('carpet')
  })

  it('keeps a change it can no longer place as an unplaced card', () => {
    const cur = MAIN.replace('\\section{Introduction}\nThe cat sat on the mat.\nIt was', '\\section{Introduction}\nIt was')
    const s = read({ current: { 'main.tex': cur } }).item.suggestions!.find((x) => x.theirs === 'rug')!
    expect(s).toMatchObject({ status: 'unplaced', was: 'mat', insert: '' })
  })

  it('keeps changes to a file that has gone as unplaced cards', () => {
    const r = read({ current: { 'sections/method.tex': null } }).item.suggestions!
    expect(r.find((s) => s.file === 'sections/method.tex')).toMatchObject({ status: 'unplaced', theirs: ' very' })
  })
})

describe('the source as plain words', () => {
  it('keeps text, drops commands and their non-text arguments, and remembers where each word is', () => {
    const text = "It was \\emph{very} happy~\\cite{k}, 50\\% done--``ok''.\n% hidden\n$x$ \\label{a}end"
    const toks = projectSource({ 'a.tex': text }, 'a.tex', { 1: { file: 'a.tex', at: 0 } })
    expect(toks.map((t) => t.id)).toEqual(['XQOTXL1QX', 'It', 'was', 'very', 'happy', ',', '50', '%', 'done', '–', '"', 'ok', '"', '.', '⟪⟫', 'end'])
    const very = toks.find((t) => t.id === 'very')!
    expect(text.slice(very.from, very.to)).toBe('very')
    const math = toks.find((t) => t.math)!
    expect(text.slice(math.from, math.to)).toBe('$x$')
  })
  it('follows \\input in reading order', () => {
    const toks = projectSource({ 'm.tex': 'Before \\input{b} after', 'b.tex': 'inside' }, 'm.tex', {})
    expect(toks.map((t) => `${t.file}:${t.id}`)).toEqual(['m.tex:Before', 'b.tex:inside', 'm.tex:after'])
  })
  it('stops at \\end{document}', () => {
    expect(projectSource({ 'm.tex': 'a\\end{document}\nb' }, 'm.tex', {}).map((t) => t.id)).toEqual(['a'])
  })
})

describe('helpers', () => {
  it('escape their words as LaTeX', () => {
    expect(texEscape('50% & #1_a $5 {x} “quoted” – fine…\nNext')).toBe("50\\% \\& \\#1\\_a \\$5 \\{x\\} ``quoted'' -- fine…\n\nNext")
  })
  it('widen a range so its braces pair up', () => {
    const t = 'It was \\emph{very} happy.'
    const [f, to] = balanced(t, t.indexOf('very'), t.indexOf('happy') + 5)
    expect(t.slice(f, to)).toBe('\\emph{very} happy')
  })
})
