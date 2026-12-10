import { mkdtempSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { locate } from '../shared/anchor'
import { CHANGES_FILE, emptyChanges, INBOX_DIR, parseInbox, serializeChanges } from '../shared/changes'
import { expandPaper, findProject, findProjectRoot, mainFile, outline } from './paper'
import { addComment, getDecisions, occurrences, ReviewSession, reviewerName, submitReview, suggestEdit, tighten } from './review'
import { overview, problemsText, readPaper } from './tools'

let root: string

const MAIN = `\\documentclass{article}
\\title{Timing in Cats}
\\begin{document}
\\maketitle
\\input{sections/intro}
\\section{Methods}
We measured the cat.
We measured the dog.
\\end{document}
`
const INTRO = `\\section{Introduction}
The cat sat on the mat~\\cite{smith2020}.
It was very happy.
`

function inbox(): { name: string; text: string }[] {
  const dir = join(root, INBOX_DIR)
  return readdirSync(dir)
    .sort()
    .map((name) => ({ name, text: readFileSync(join(dir, name), 'utf8') }))
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'opentex-mcp-'))
  mkdirSync(join(root, 'sections'))
  writeFileSync(join(root, 'main.tex'), MAIN)
  writeFileSync(join(root, 'sections', 'intro.tex'), INTRO)
})
afterEach(() => rmSync(root, { recursive: true, force: true }))

describe('reading the paper', () => {
  it('finds the folder and the main file', () => {
    expect(findProjectRoot(join(root, 'sections'))).toBe(root)
    expect(mainFile(root)).toBe('main.tex')
  })
  it('finds the paper one or two folders below the start folder, and refuses to guess between several', () => {
    const outer = mkdtempSync(join(tmpdir(), 'opentex-outer-'))
    try {
      mkdirSync(join(outer, 'Paper', 'sections'), { recursive: true })
      writeFileSync(join(outer, 'Paper', 'main.tex'), MAIN)
      writeFileSync(join(outer, 'Paper', 'sections', 'intro.tex'), INTRO)
      writeFileSync(join(outer, 'notes.tex'), 'Just notes, no document.')
      expect(findProject(outer)).toEqual({ root: join(outer, 'Paper') })
      // The review goes where OpenTex reads it.
      const s = new ReviewSession(findProjectRoot(outer), () => 'Claude')
      expect(suggestEdit(s, { file: 'sections/intro.tex', find: 'very happy', replace: 'happy', note: '' }).ok).toBe(true)
      expect(readdirSync(join(outer, 'Paper', '.opentex', 'inbox'))).toHaveLength(1)
      expect(readdirSync(outer)).not.toContain('.opentex')

      mkdirSync(join(outer, 'drafts', 'Old'), { recursive: true })
      writeFileSync(join(outer, 'drafts', 'Old', 'paper.tex'), MAIN)
      const two = findProject(outer)
      expect(two.root).toBe(outer)
      expect(two.error).toContain('drafts/Old, Paper')
      expect(two.error).toContain('--project')
      // Writing from a folder that isn't a paper's own is refused, and makes no .opentex there.
      const wrong = new ReviewSession(outer, () => 'Claude')
      const r = suggestEdit(wrong, { file: 'Paper/sections/intro.tex', find: 'very happy', replace: 'happy', note: '' })
      expect(!r.ok && r.error).toContain("isn't a paper's own folder")
      expect(submitReview(wrong, { title: 'x', summary: 'y' }).ok).toBe(false)
      expect(readdirSync(outer)).not.toContain('.opentex')
    } finally {
      rmSync(outer, { recursive: true, force: true })
    }
  })
  it('pastes \\input files in after the line that includes them', () => {
    const lines = expandPaper(root, 'main.tex')
    const at = lines.findIndex((l) => l.text.includes('\\input{sections/intro}'))
    expect(lines[at + 1]).toEqual({ file: 'sections/intro.tex', line: 1, text: '\\section{Introduction}' })
    expect(lines[at + 4]).toEqual({ file: 'main.tex', line: 6, text: '\\section{Methods}' })
    const text = readPaper(root)
    expect(text.ok && text.text).toContain('sections/intro.tex:2| The cat sat on the mat~\\cite{smith2020}.')
    const paged = readPaper(root, 3, 2)
    expect(paged.ok && paged.text).toContain('call read_paper with start=5')
  })
  it('outlines the sections with word counts', () => {
    const o = outline(expandPaper(root, 'main.tex'))
    expect(o.title).toBe('Timing in Cats')
    expect(o.headings.map((h) => [h.title, h.file, h.words])).toEqual([
      ['Introduction', 'sections/intro.tex', 10],
      ['Methods', 'main.tex', 8]
    ])
    const ov = overview(root)
    expect(ov.ok && ov.text).toContain("doesn't exist")
    writeFileSync(join(root, 'sections', 'x.tex'), '')
    mkdirSync(join(root, '.opentex'))
    writeFileSync(join(root, '.opentex', 'review-guide.md'), 'Use UK spelling.')
    const ov2 = overview(root)
    expect(ov2.ok && ov2.text).toContain('Use UK spelling.')
    expect(ov2.ok && ov2.text).toContain('not part of the paper: sections/x.tex')
  })
})

describe('suggest_edit', () => {
  const session = (): ReviewSession => new ReviewSession(root, () => 'Claude')

  it('writes one inbox item that OpenTex can read and place', () => {
    const s = session()
    const r = suggestEdit(s, { file: 'sections/intro.tex', find: 'It was very happy.', replace: 'It was happy.', note: '"very" adds nothing.', category: 'Concision' })
    expect(r.ok).toBe(true)
    const files = inbox()
    expect(files).toHaveLength(1)
    expect(files[0].name).toMatch(/^\d+-\d{4}-[a-z0-9]+\.json$/)
    const item = parseInbox(files[0].text)!
    expect(item.review).toMatchObject({ author: 'Claude', kind: 'agent', source: 'mcp' })
    const sug = item.suggestions![0]
    // Tightened to the words that change, the way Word marks them.
    expect(sug).toMatchObject({ file: 'sections/intro.tex', quote: 'very ', insert: '', status: 'pending', note: '"very" adds nothing.', category: 'concision', author: 'Claude' })
    expect(locate(INTRO, sug)).toEqual({ from: INTRO.indexOf('very '), to: INTRO.indexOf('very ') + 5 })
  })

  it('explains when the text is missing or occurs more than once', () => {
    const s = session()
    const none = suggestEdit(s, { file: 'main.tex', find: 'We measured the horse.', replace: 'x', note: '' })
    expect(none.ok).toBe(false)
    expect(!none.ok && none.error).toContain("isn't in main.tex")
    expect(!none.ok && none.error).toContain('main.tex:7| We measured the cat.')
    const two = suggestEdit(s, { file: 'main.tex', find: 'We measured the', replace: 'We weighed the', note: '' })
    expect(!two.ok && two.error).toContain('occurs 2 times in main.tex (lines 7, 8)')
    const outside = suggestEdit(s, { file: '../etc/passwd', find: 'x', replace: 'y', note: '' })
    expect(outside.ok).toBe(false)
    expect(readdirSync(root)).not.toContain('.opentex')
  })

  it('accepts text that wraps differently, and refuses no-op changes', () => {
    const s = session()
    const r = suggestEdit(s, { file: 'sections/intro.tex', find: 'mat~\\cite{smith2020}. It was', replace: 'mat~\\cite{smith2020}. She was', note: 'gender' })
    expect(r.ok).toBe(true)
    expect(parseInbox(inbox()[0].text)!.suggestions![0]).toMatchObject({ quote: 'It', insert: 'She' }) // the line break stays
    const same = suggestEdit(s, { file: 'main.tex', find: 'We measured the cat.', replace: 'We measured the cat.', note: '' })
    expect(same.ok).toBe(false)
  })

  it('keeps one review per batch, ended by submit_review', () => {
    const s = session()
    suggestEdit(s, { file: 'main.tex', find: 'the cat.', replace: 'the cats.', note: '' })
    addComment(s, { file: 'main.tex', quote: 'We measured the dog.', text: 'How?' })
    addComment(s, { file: 'main.tex', line: 6, text: 'Say more here.' })
    submitReview(s, { title: 'Copy edit', summary: '# Report\nFine.' })
    suggestEdit(s, { file: 'main.tex', find: 'the dog.', replace: 'the dogs.', note: '' })
    const items = inbox().map((f) => parseInbox(f.text)!)
    expect(items).toHaveLength(5)
    const ids = items.map((i) => i.review.id)
    expect(new Set(ids.slice(0, 4)).size).toBe(1)
    expect(ids[4]).not.toBe(ids[0])
    expect(items[3].review).toMatchObject({ title: 'Copy edit', summary: '# Report\nFine.' })
    expect(items[1].comments![0]).toMatchObject({ quote: 'We measured the dog.', text: 'How?', author: 'Claude' })
    expect(items[2].comments![0]).toMatchObject({ quote: '', pos: MAIN.indexOf('\\section{Methods}') })
  })
})

describe('helpers', () => {
  it('tightens replacements to whole changed words', () => {
    const t = (a: string, b: string): [string, string] => {
      const r = tighten(a, 0, a.length, b)
      return [a.slice(r.from, r.to), r.insert]
    }
    expect(t('the cat sat', 'the dog sat')).toEqual(['cat', 'dog'])
    expect(t('the sat', 'the cat sat')).toEqual(['', 'cat '])
    expect(t('cat sat', 'cats sat')).toEqual(['cat', 'cats'])
    expect(t('the big cat', 'the cat')).toEqual(['big ', ''])
  })
  it('finds exact text before whitespace-tolerant text', () => {
    expect(occurrences('a b\nc', 'b c')).toEqual([{ from: 2, to: 5 }])
    expect(occurrences('ab ab', 'ab')).toHaveLength(2)
  })
  it('names the reviewer after the client', () => {
    expect(reviewerName('claude-code')).toBe('Claude')
    expect(reviewerName('Claude Desktop')).toBe('Claude')
    expect(reviewerName('some-tool')).toBe('Some')
    expect(reviewerName(undefined)).toBe('AI reviewer')
  })
})

describe('get_decisions', () => {
  it('reports what the author accepted and rejected, with reasons and replies', () => {
    const c = emptyChanges()
    c.reviews.push({ id: 'r1', author: 'Claude', kind: 'agent', source: 'mcp', date: '2026-12-01T10:00:00Z', title: 'Copy edit' })
    c.reviews.push({ id: 'r2', author: 'Claude', kind: 'agent', source: 'mcp', date: '2026-12-02T10:00:00Z' })
    const base = { review: 'r1', file: 'main.tex', prefix: '', suffix: '', pos: 0, author: 'Claude', date: '2026-12-01' }
    c.suggestions.push({ ...base, id: 's1', quote: 'cat', insert: 'cats', status: 'accepted', note: 'plural' })
    c.suggestions.push({ ...base, id: 's2', quote: 'very ', insert: '', status: 'rejected', decided: { by: 'Ann', date: '2026-12-03', reason: 'I like "very".' }, replies: [{ author: 'Ann', date: '2026-12-03', text: 'Keep it.' }] })
    c.suggestions.push({ ...base, review: 'r2', id: 's3', quote: 'dog', insert: 'dogs', status: 'pending' })
    writeFileSync(join(root, CHANGES_FILE), serializeChanges(c))
    const r = getDecisions(root, 'Claude')
    expect(r.ok).toBe(true)
    const text = r.ok ? r.text : ''
    expect(text).toContain('Copy edit (r1')
    expect(text).toContain('1 accepted, 1 rejected')
    expect(text).toContain('ACCEPTED: main.tex: "cat" → "cats" (your reason: plural)')
    expect(text).toContain('REJECTED: main.tex: delete "very"')
    expect(text).toContain('author\'s reason: I like "very".')
    expect(text).toContain('reply from Ann: Keep it.')
    expect(text).not.toContain('"dog"') // the latest decided review only
    const all = getDecisions(root, 'Claude', 'all')
    expect(all.ok && all.text).toContain('"dog" → "dogs"')
    expect(getDecisions(root, 'Claude', 'nope').ok).toBe(false)
    expect(getDecisions(root, 'Gemini').ok && getDecisions(root, 'Gemini')).toMatchObject({ ok: true })
  })

  it('counts reviews still waiting in the inbox, and says so truthfully', () => {
    const s = new ReviewSession(root, () => 'Claude')
    suggestEdit(s, { file: 'main.tex', find: 'the cat.', replace: 'the cats.', note: '' })
    addComment(s, { file: 'main.tex', quote: 'We measured the dog.', text: 'How?' })
    submitReview(s, { title: 'Copy edit', summary: 'Fine.' })
    const latest = getDecisions(root, 'Claude')
    expect(latest.ok && latest.text).toContain('1 suggestion is waiting for OpenTex to pick it up (it does when the paper is open in OpenTex)')
    expect(latest.ok && latest.text).not.toContain('hasn’t been opened')
    const all = getDecisions(root, 'Claude', 'all')
    expect(all.ok && all.text).toContain('## Copy edit (')
    expect(all.ok && all.text).toContain('1 suggestion and 1 comment, all waiting for OpenTex to pick them up')
  })
})

describe('problems', () => {
  it('doesn’t claim a log with box notices is clean', async () => {
    writeFileSync(join(root, 'main.log'), 'This is pdfTeX, Version 3.141592653\n(./main.tex\nUnderfull \\hbox (badness 10000) in paragraph at lines 7--8\n[]\\OT1/cmr/m/n/10 We\n\n[1] )\nOutput written on main.pdf (1 page, 1234 bytes).\n')
    const r = await problemsText(root)
    expect(r.ok && r.text).toContain('No errors or warnings that need fixing in main.log')
    expect(r.ok && r.text).toContain('1 overfull or underfull box notice')
  })
})
