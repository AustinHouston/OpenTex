import { describe, expect, it, vi } from 'vitest'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { strToU8, unzipSync, zipSync } from 'fflate'

// Electron isn't here: just enough of it for send-word.ts (whose name helpers this uses) to load.
vi.mock('electron', () => ({
  app: { getPath: () => tmpdir(), isPackaged: false, getAppPath: () => process.cwd() },
  nativeImage: { createThumbnailFromPath: async () => Promise.reject(new Error('no thumbnails in tests')) },
  BrowserWindow: { fromWebContents: () => null },
  ShareMenu: class {},
  dialog: {},
  ipcMain: { handle: () => {} },
  shell: { showItemInFolder: () => {} },
  net: {}
}))

const { makeReview, unpackReview, makeReply, readReply, readPackageInfo, parsePackageInfo, safeEntry, overlaps, mapPos, phraseHunks, REVIEW_FILES } = await import('./package-core')
const { hunks } = await import('../shared/hunks')
const { parseReviewCopy, REVIEW_COPY_FILE, parseInbox } = await import('../shared/changes')
const { locate } = await import('../shared/anchor')

const MAIN = String.raw`\documentclass{article}
\title{Timing in \LaTeX{}}
\begin{document}
\maketitle
\input{sections/intro}
\end{document}
`

const INTRO = String.raw`\section{Introduction}
The cat sat on the mat.
It was very happy.

This whole paragraph is going away.
It has two lines.

\begin{equation}
  y = mx + b
\end{equation}

\begin{tabular}{cc}
  1 & 2 \\
\end{tabular}
Last line.
`

const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0, 1, 2, 3, 4, 5])

function owner(): string {
  const root = mkdtempSync(join(tmpdir(), 'otpkg-owner-'))
  mkdirSync(join(root, 'sections'))
  mkdirSync(join(root, 'figures'))
  mkdirSync(join(root, '.git'))
  mkdirSync(join(root, '.opentex'))
  writeFileSync(join(root, 'main.tex'), MAIN)
  writeFileSync(join(root, 'sections', 'intro.tex'), INTRO)
  writeFileSync(join(root, 'refs.bib'), '@book{knuth, title={TeX}}\n')
  writeFileSync(join(root, 'figures', 'plot.png'), PNG)
  writeFileSync(join(root, 'main.pdf'), 'pdf')
  writeFileSync(join(root, 'main.aux'), 'aux')
  writeFileSync(join(root, '.git', 'config'), 'git')
  writeFileSync(join(root, '.opentex', 'project.json'), '{"mainFile":"main.tex"}')
  writeFileSync(join(root, 'changes.opentex.json'), '{"version":1}')
  const anchorOf = (quote: string): { quote: string; prefix: string; suffix: string; pos: number } => {
    const pos = INTRO.indexOf(quote)
    return { quote, prefix: INTRO.slice(Math.max(0, pos - 40), pos), suffix: INTRO.slice(pos + quote.length, pos + quote.length + 40), pos }
  }
  const threads = [{ id: 'c1', file: 'sections/intro.tex', ...anchorOf('The cat sat'), author: 'Austin', date: '2026-12-01', text: 'Is this the right animal?', replies: [], resolved: false }]
  writeFileSync(join(root, 'comments.opentex.json'), JSON.stringify({ version: 1, threads }))
  return root
}

const read = (p: string): string => readFileSync(p, 'utf8')

/** Your text with every pending suggestion applied (from the last to the first), as Accept All would. */
function applyAll(text: string, list: { quote: string; prefix: string; suffix: string; pos: number; insert: string }[]): string {
  const placed = list.map((s) => ({ s, r: locate(text, s) })).sort((a, b) => (b.r?.from ?? 0) - (a.r?.from ?? 0))
  let out = text
  for (const { s, r } of placed) {
    expect(r, `placed: ${JSON.stringify(s.quote)}`).not.toBeNull()
    out = out.slice(0, r!.from) + s.insert + out.slice(r!.to)
  }
  return out
}

describe('OpenTex review copies', () => {
  it('round trip: send, open, edit, send back, read the reply', async () => {
    const root = owner()
    const sent = await makeReview(root, { to: 'Jane Smith', mainFile: 'main.tex', comments: true, from: 'Austin', app: 'test' })

    // What went in, and what didn't.
    expect(sent.path).toMatch(/\.opentex[\\/]sent[\\/]w[a-z0-9]+[\\/]Timing in LaTeX – for Jane Smith\.opentex$/)
    const names = Object.keys(unzipSync(new Uint8Array(readFileSync(sent.path)))).sort()
    expect(names).toEqual(
      ['review.json', 'files/.opentex/project.json', 'files/comments.opentex.json', 'files/figures/plot.png', 'files/main.tex', 'files/refs.bib', 'files/sections/intro.tex'].sort()
    )
    const record = JSON.parse(read(join(root, '.opentex', 'sent', `${sent.record.id}.json`)))
    expect(record.via).toBe('opentex')
    expect(record.lines).toEqual({})
    expect(Object.keys(record.files).sort()).toEqual(['main.tex', 'refs.bib', 'sections/intro.tex'])
    const info = readPackageInfo(new Uint8Array(readFileSync(sent.path)))!
    expect(info.info).toMatchObject({ kind: 'review', id: sent.record.id, from: 'Austin', to: 'Jane Smith', title: 'Timing in LaTeX', mainFile: 'main.tex' })
    expect(info.files).toBe(6)

    // Jane opens it.
    const parent = mkdtempSync(join(tmpdir(), 'otpkg-jane-'))
    const data = new Uint8Array(readFileSync(sent.path))
    const opened = await unpackReview(data, parent)
    expect(opened.existing).toBe(false)
    expect(opened.root).toBe(join(parent, 'Timing in LaTeX – from Austin'))
    const copy = parseReviewCopy(read(join(opened.root, ...REVIEW_COPY_FILE.split('/'))))!
    expect(copy).toMatchObject({ id: sent.record.id, owner: 'Austin', reviewer: 'Jane Smith', mainFile: 'main.tex', baseComments: ['c1'] })
    expect(copy.base['sections/intro.tex']).toBe(INTRO)
    expect(existsSync(join(opened.root, ...REVIEW_FILES.split('/')))).toBe(true)
    expect(read(join(opened.root, 'main.tex'))).toBe(MAIN)
    // Opening the same copy again reuses its folder.
    expect(await unpackReview(data, parent)).toMatchObject({ root: opened.root, existing: true })

    // Jane's edits.
    const jane = INTRO.replace('on the mat.', 'on the rug.')
      .replace('It was very happy.', 'It was quite happy.')
      .replace('This whole paragraph is going away.\nIt has two lines.\n\n', '')
      .replace('y = mx + b', 'y = mx + c')
      .replace('1 & 2', '1 & 3')
    writeFileSync(join(opened.root, 'sections', 'intro.tex'), jane)
    writeFileSync(join(opened.root, 'sections', 'extra.tex'), 'A new section.\n')
    writeFileSync(join(opened.root, 'figures', 'new.png'), PNG.slice(2))
    const store = JSON.parse(read(join(opened.root, 'comments.opentex.json')))
    store.threads[0].replies.push({ author: 'Jane Smith', date: '2026-12-02', text: 'Yes, a cat.' })
    const pos = jane.indexOf('Last line')
    store.threads.push({ id: 'c9', file: 'sections/intro.tex', quote: 'Last line', prefix: jane.slice(pos - 40, pos), suffix: jane.slice(pos + 9, pos + 49), pos, author: 'Jane Smith', date: '2026-12-02', text: 'Say more here?', replies: [], resolved: false })
    writeFileSync(join(opened.root, 'comments.opentex.json'), JSON.stringify(store))

    const reply = await makeReply(opened.root, { from: 'Jane Smith', note: 'Mostly small things.', app: 'test' })
    expect(reply.path).toBe(join(opened.root, '.opentex', 'replies', 'Timing in LaTeX – from Jane Smith.opentex'))
    expect(reply.changed).toBe(2) // intro.tex, and the new extra.tex
    expect(parseReviewCopy(read(join(opened.root, ...REVIEW_COPY_FILE.split('/'))))!.sentBack).toBeTruthy()
    const replyNames = Object.keys(unzipSync(new Uint8Array(readFileSync(reply.path))))
    expect(replyNames).toContain('files/figures/new.png')
    expect(replyNames).not.toContain('files/figures/plot.png') // unchanged pictures don't go back
    expect(replyNames).toContain('files/comments.opentex.json')

    // Meanwhile Austin edits the same sentence, and adds a line above everything (positions shift).
    const mine = INTRO.replace('It was very happy.', 'It was extremely happy.').replace('\\section{Introduction}\n', '\\section{Introduction}\nA new first sentence.\n')
    writeFileSync(join(root, 'sections', 'intro.tex'), mine)

    const r = await readReply({ root, data: new Uint8Array(readFileSync(reply.path)), sent: sent.record.id, current: {}, fileName: 'reply.opentex' })
    expect(r.ok).toBe(true)
    if (!r.ok) return
    // It survives the store's own reading of an inbox item.
    expect(parseInbox(JSON.stringify(r.item))?.suggestions?.length).toBe(r.item.suggestions!.length)
    const sug = r.item.suggestions!
    const pending = sug.filter((s) => s.status === 'pending')
    const conflicts = sug.filter((s) => s.status === 'conflict')
    expect(conflicts).toHaveLength(1)
    expect(conflicts[0]).toMatchObject({ quote: 'extremely', insert: 'quite', theirs: 'quite', was: 'very' })
    expect(mine.slice(conflicts[0].pos, conflicts[0].pos + 'extremely'.length)).toBe('extremely')
    expect(pending.map((s) => [s.quote.trim(), s.insert])).toEqual(
      expect.arrayContaining([
        ['mat', 'rug'],
        ['b', 'c'],
        ['2', '3']
      ])
    )
    expect(pending.some((s) => s.quote.includes('This whole paragraph is going away.') && s.insert === '')).toBe(true)
    for (const s of sug) expect(s).toMatchObject({ author: 'Jane Smith', review: r.item.review.id, file: 'sections/intro.tex' })
    // Accepting every pending change gives Austin's text with Jane's edits in it.
    expect(applyAll(mine, pending)).toBe(mine.replace('on the mat.', 'on the rug.').replace('This whole paragraph is going away.\nIt has two lines.\n\n', '').replace('y = mx + b', 'y = mx + c').replace('1 & 2', '1 & 3'))
    expect(r.counts).toEqual({ changes: sug.length, comments: 2, conflicts: 1, unplaced: 0, formatting: false })

    // Comments: Jane's new one, and her reply to Austin's.
    const reply1 = r.item.comments!.find((c) => c.thread === 'c1')!
    expect(reply1).toMatchObject({ text: 'Yes, a cat.', author: 'Jane Smith', replies: [{ text: 'Yes, a cat.' }] })
    const fresh = r.item.comments!.find((c) => !c.thread)!
    expect(fresh).toMatchObject({ text: 'Say more here?', quote: 'Last line' })
    expect(mine.slice(fresh.pos, fresh.pos + fresh.quote.length)).toBe('Last line')

    // The file and picture she added are kept aside, and the review says so.
    const received = join(root, '.opentex', 'received', sent.record.id)
    expect(read(join(received, 'sections', 'extra.tex'))).toBe('A new section.\n')
    expect(existsSync(join(received, 'figures', 'new.png'))).toBe(true)
    expect(existsSync(join(root, 'sections', 'extra.tex'))).toBe(false)
    expect(r.item.review).toMatchObject({ author: 'Jane Smith', kind: 'person', source: 'copy', sent: sent.record.id, file: 'reply.opentex' })
    expect(r.item.review.summary).toContain('Mostly small things.')
    expect(r.item.review.summary).toContain('`sections/extra.tex`')

    // Reading the same reply again gives the same suggestion ids (the store skips the ones it has).
    const again = await readReply({ root, data: new Uint8Array(readFileSync(reply.path)), sent: sent.record.id, current: {}, fileName: 'reply.opentex' })
    expect(again.ok && again.item.suggestions!.map((s) => s.id).sort()).toEqual(sug.map((s) => s.id).sort())

    // Unsaved text in the editor counts as yours: the conflict goes away when the editor has the sent text.
    const live = await readReply({ root, data: new Uint8Array(readFileSync(reply.path)), sent: sent.record.id, current: { 'sections/intro.tex': INTRO }, fileName: 'reply.opentex' })
    expect(live.ok && live.counts.conflicts).toBe(0)

    // A reply to another copy, or a review copy given as a reply, is refused.
    expect((await readReply({ root, data: new Uint8Array(readFileSync(reply.path)), sent: 'wother', current: {}, fileName: 'x' })).ok).toBe(false)
    expect((await readReply({ root, data, sent: sent.record.id, current: {}, fileName: 'x' })).ok).toBe(false)
  })

  it('keeps their text when you both add to the same place', async () => {
    const root = owner()
    const empty = '\\section{Conclusions}\n'
    writeFileSync(join(root, 'sections', 'intro.tex'), empty)
    const sent = await makeReview(root, { to: 'Sam', mainFile: 'main.tex', comments: false, from: 'Austin', app: 'test' })
    const opened = await unpackReview(new Uint8Array(readFileSync(sent.path)), mkdtempSync(join(tmpdir(), 'otpkg-sam-')))
    writeFileSync(join(opened.root, 'sections', 'intro.tex'), empty + 'Films below 50 nm drift twice as fast.\n')
    const reply = await makeReply(opened.root, { from: 'Sam', app: 'test' })
    // After sending, you wrote your own sentence at the end of the same empty section.
    const mine = empty + 'Thinner films drift more.\n'
    writeFileSync(join(root, 'sections', 'intro.tex'), mine)
    const r = await readReply({ root, data: new Uint8Array(readFileSync(reply.path)), sent: sent.record.id, current: {}, fileName: 'reply.opentex' })
    expect(r.ok).toBe(true)
    if (!r.ok) return
    const sug = r.item.suggestions!
    expect(sug).toHaveLength(1)
    expect(sug[0]).toMatchObject({ status: 'pending', insert: 'Films below 50 nm drift twice as fast.\n' })
    // It goes after your sentence: accepting it keeps both.
    expect(applyAll(mine, sug)).toBe(mine + 'Films below 50 nm drift twice as fast.\n')
    // The same sentence from both of you is no change at all.
    const same = await readReply({ root, data: new Uint8Array(readFileSync(reply.path)), sent: sent.record.id, current: { 'sections/intro.tex': empty + 'Films below 50 nm drift twice as fast.\n' }, fileName: 'reply.opentex' })
    expect(same.ok && same.item.suggestions).toEqual([])
  })

  it('brings back comments they resolved', async () => {
    const root = owner()
    const sent = await makeReview(root, { to: 'Sam', mainFile: 'main.tex', comments: true, from: 'Austin', app: 'test' })
    const opened = await unpackReview(new Uint8Array(readFileSync(sent.path)), mkdtempSync(join(tmpdir(), 'otpkg-res-')))
    const store = JSON.parse(read(join(opened.root, 'comments.opentex.json')))
    // Sam resolves your comment, and makes and resolves one of his own.
    store.threads[0].resolved = true
    const pos = INTRO.indexOf('The cat sat')
    store.threads.push({ id: 'c7', file: 'sections/intro.tex', quote: 'The cat sat', prefix: INTRO.slice(Math.max(0, pos - 40), pos), suffix: INTRO.slice(pos + 11, pos + 51), pos, author: 'Sam', date: '2026-12-02', text: 'Typo here?', replies: [{ author: 'Sam', date: '2026-12-02', text: 'No, fine.' }], resolved: true })
    writeFileSync(join(opened.root, 'comments.opentex.json'), JSON.stringify(store))
    const reply = await makeReply(opened.root, { from: 'Sam', app: 'test' })
    const r = await readReply({ root, data: new Uint8Array(readFileSync(reply.path)), sent: sent.record.id, current: {}, fileName: 'reply.opentex' })
    expect(r.ok).toBe(true)
    if (!r.ok) return
    const comments = parseInbox(JSON.stringify(r.item))!.comments!
    expect(comments.find((c) => c.thread === 'c1')).toMatchObject({ resolved: true, text: '' })
    expect(comments.find((c) => !c.thread)).toMatchObject({ text: 'Typo here?', resolved: true, replies: [{ text: 'No, fine.' }] })
  })

  it('marks a rewritten phrase or number as one change', () => {
    const changes = (a: string, b: string): [string, string][] => phraseHunks(hunks(a, b), a, b).map((h) => [a.slice(h.aFrom, h.aTo), b.slice(h.bFrom, h.bTo)])
    expect(changes('We see that thinner films drift more.\n', 'We see that the thinner film drifts more.\n')).toEqual([['thinner films drift', 'the thinner film drifts']])
    expect(changes('The drift was 13.9 nm per kelvin.\n', 'The drift was 13.6 nm per kelvin.\n')).toEqual([['13.9', '13.6']])
    expect(changes('A rate of 1.5 and 2,000 runs.\n', 'A rate of 2.5 and 2,500 runs.\n')).toEqual([['1.5 and 2,000', '2.5 and 2,500']])
    // Changes in different sentences, or on different lines, stay apart.
    expect(changes('One cat. A dog sat.\n', 'One bat. A dog sits.\n')).toEqual([
      ['cat', 'bat'],
      ['sat', 'sits']
    ])
    expect(changes('red one\nblue two\n', 'green one\nblue three\n')).toHaveLength(2)
  })

  it('refuses names that would land outside the folder', async () => {
    const info = { format: 'opentex-review', version: 1, kind: 'review', id: 'wbad', from: 'Mallory', to: 'You', date: '2026-12-01', title: 'Evil', mainFile: 'main.tex', app: 'x' }
    for (const name of ['files/../evil.tex', 'files/a/../../evil.tex', 'files//etc/passwd', 'files/C:/x.tex', 'files/a\\..\\b.tex']) {
      const bad = zipSync({ 'review.json': strToU8(JSON.stringify(info)), 'files/main.tex': strToU8('ok'), [name]: strToU8('pwned') })
      const parent = mkdtempSync(join(tmpdir(), 'otpkg-slip-'))
      await expect(unpackReview(bad, join(parent, 'inside'))).rejects.toThrow(/outside its folder/)
      expect(existsSync(join(parent, 'evil.tex'))).toBe(false)
      expect(existsSync(join(parent, 'inside'))).toBe(false)
    }
    expect(safeEntry('sections/intro.tex')).toBe(true)
    expect(safeEntry('../x')).toBe(false)
  })

  it('reads only its own files', () => {
    expect(readPackageInfo(new Uint8Array([1, 2, 3]))).toBeNull()
    expect(readPackageInfo(zipSync({ 'review.json': strToU8('{"format":"something else"}') }))).toBeNull()
    expect(parsePackageInfo('{"format":"opentex-review","version":2,"kind":"review","id":"w1"}')).toBeNull()
    expect(parsePackageInfo('{"format":"opentex-review","version":1,"kind":"review","id":"../x"}')).toBeNull()
    expect(parsePackageInfo('{"format":"opentex-review","version":1,"kind":"reply","id":"w1","from":"J"}')).toMatchObject({ kind: 'reply', from: 'J' })
  })

  it('maps positions around your own edits', () => {
    // base "aaa bbb ccc": you replaced bbb (4..7) with "BBBBB"
    const h = [{ aFrom: 4, aTo: 7, bFrom: 4, bTo: 9 }]
    expect(mapPos(2, h)).toBe(2)
    expect(mapPos(8, h)).toBe(10)
    expect(mapPos(7, h)).toBe(9) // a range starting right after your edit
    expect(mapPos(4, h, true)).toBe(4) // a range ending right before it
    // text you inserted at 4 stays before a change of theirs that starts there, and after one that ends there
    const ins = [{ aFrom: 4, aTo: 4, bFrom: 4, bTo: 6 }]
    expect(mapPos(4, ins)).toBe(6)
    expect(mapPos(4, ins, true)).toBe(4)
    expect(overlaps([4, 7], [6, 9])).toBe(true)
    expect(overlaps([4, 7], [7, 9])).toBe(false)
    expect(overlaps([5, 5], [4, 7])).toBe(true)
    expect(overlaps([4, 4], [4, 7])).toBe(false)
    expect(overlaps([4, 4], [4, 4])).toBe(true)
  })
})
