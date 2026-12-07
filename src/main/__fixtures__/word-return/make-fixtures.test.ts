// Writes fixture.json for word-return.test.ts: the paper in paper.ts sent with the real Send to
// Coworker code, then "edited in Word" (the Word XML changed the way Word writes tracked changes,
// untracked edits and comments), and both copies converted the way a returned file is read.
// Needs Pandoc, so it only runs when asked:
//   OPENTEX_MAKE_FIXTURES=1 npx vitest run src/main/__fixtures__/word-return/make-fixtures.test.ts
import { it, vi } from 'vitest'
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync } from 'fs'
import { homedir, tmpdir } from 'os'
import { join } from 'path'

vi.mock('electron', () => ({
  app: { getPath: () => join(homedir(), 'Library', 'Application Support', 'OpenTex'), isPackaged: false, getAppPath: () => process.cwd() },
  nativeImage: { createThumbnailFromPath: async () => Promise.reject(new Error('no thumbnails in tests')) },
  BrowserWindow: { fromWebContents: () => null },
  ShareMenu: class {},
  dialog: {},
  ipcMain: { handle: () => {} },
  shell: { showItemInFolder: () => {} },
  net: {}
}))

const J = 'w:author="Jane Doe" w:date="2026-12-04T10:00:00Z"'
let nextId = 900
const ins = (t: string, rpr = ''): string => `<w:ins w:id="${nextId++}" ${J}><w:r>${rpr}<w:t xml:space="preserve">${t}</w:t></w:r></w:ins>`
const del = (t: string, rpr = ''): string => `<w:del w:id="${nextId++}" ${J}><w:r>${rpr}<w:delText xml:space="preserve">${t}</w:delText></w:r></w:del>`
const run = (t: string): string => `<w:r><w:t xml:space="preserve">${t}</w:t></w:r>`
const ITALIC = '<w:rPr><w:i /><w:iCs /></w:rPr>'

/** What a coworker did in Word. */
const BODY_EDITS: [string, string][] = [
  // A word replaced, tracked.
  [run('The cat sat on the mat.'), run('The cat sat on the ') + del('mat') + ins('rug') + run('.')],
  // A word in italics replaced, tracked, with a comment and a reply on "very happy".
  [
    `<w:r>${ITALIC}<w:t xml:space="preserve">very</w:t></w:r>`,
    '<w:commentRangeStart w:id="50" /><w:commentRangeStart w:id="51" />' + del('very', ITALIC) + ins('extremely', ITALIC)
  ],
  [
    run('happy, see Fig. '),
    run('happy') + '<w:commentRangeEnd w:id="50" /><w:r><w:commentReference w:id="50" /></w:r><w:commentRangeEnd w:id="51" /><w:r><w:commentReference w:id="51" /></w:r>' + run(', see Fig. ')
  ],
  // A sentence deleted, tracked.
  [run('This sentence will be deleted.') + run(' '), del('This sentence will be deleted.') + del(' ')],
  // A new paragraph, tracked.
  [
    run('We use 50% of the data &amp; more.') + '</w:p>',
    run('We use 50% of the data &amp; more.') + `</w:p><w:p><w:pPr><w:pStyle w:val="BodyText" /><w:rPr><w:ins w:id="${nextId++}" ${J} /></w:rPr></w:pPr>` + ins('A brand new paragraph from Jane.') + '</w:p>'
  ],
  // The caption, tracked.
  [run('A caption about cats.'), run('A caption about ') + del('cats') + ins('dogs') + run('.')],
  // Untracked: a comma added (Track Changes was off for a moment).
  [run('After the equation we continue.'), run('After the equation, we continue.')],
  // Untracked: the equation changed.
  ['<m:r><m:t>c</m:t></m:r></m:e><m:sup><m:r><m:t>2</m:t></m:r>', '<m:r><m:t>c</m:t></m:r></m:e><m:sup><m:r><m:t>3</m:t></m:r>'],
  // In the \input file: a word inserted, tracked.
  [run('Results were noisy but useful.'), run('Results were ') + ins('very ') + run('noisy but useful.')]
]
const FOOTNOTE_EDITS: [string, string][] = [[run('A footnote about cats.'), run('A footnote about ') + del('cats') + ins('dogs') + run('.')]]
const NEW_COMMENTS =
  '<w:comment w:id="50" w:author="Jane Doe" w:date="2026-12-04T10:05:00Z" w:initials="JD"><w:p><w:r><w:t>Too informal?</w:t></w:r></w:p></w:comment>' +
  '<w:comment w:id="51" w:author="Bob Ray" w:date="2026-12-04T11:00:00Z" w:initials="BR"><w:p><w:r><w:t>Agreed, cut it.</w:t></w:r></w:p></w:comment>'

function apply(xml: string, edits: [string, string][]): string {
  let out = xml
  for (const [a, b] of edits) {
    const n = out.split(a).length - 1
    if (n !== 1) throw new Error(`expected one ${a.slice(0, 80)}, found ${n}`)
    out = out.replace(a, b)
  }
  return out
}

it.skipIf(!process.env.OPENTEX_MAKE_FIXTURES)(
  'writes fixture.json',
  async () => {
    const { MAIN, METHOD, OUR_COMMENT } = await import('./paper')
    const { sendToCoworker } = await import('../../send-word')
    const { Project } = await import('../../project')
    const { readDocx, setText, text, withLineMarkers, writeDocx } = await import('../../docx')
    const { convertForReview, findPandoc } = await import('../../pandoc')
    const pandoc = await findPandoc()
    if (!pandoc) throw new Error('Pandoc is needed to make the fixtures')
    const root = mkdtempSync(join(tmpdir(), 'opentex-return-fixture-'))
    mkdirSync(join(root, 'sections'))
    writeFileSync(join(root, 'main.tex'), MAIN)
    writeFileSync(join(root, 'sections', 'method.tex'), METHOD)
    const r = await sendToCoworker(new Project(root), { to: 'Jane', mainFile: 'main.tex', comments: [{ file: 'main.tex', ...OUR_COMMENT, author: 'Me', date: '2026-12-01', replies: [] }] }, () => {})
    if (!r.ok) throw new Error(`${r.error}\n${r.log ?? ''}`)
    const record = JSON.parse(readFileSync(join(root, '.opentex', 'sent', `${r.sent.id}.json`), 'utf8'))
    const sent = readDocx(new Uint8Array(readFileSync(join(root, '.opentex', 'sent', `${r.sent.id}.docx`))))

    const back = { ...sent }
    setText(back, 'word/document.xml', apply(text(sent, 'word/document.xml')!, BODY_EDITS))
    setText(back, 'word/footnotes.xml', apply(text(sent, 'word/footnotes.xml')!, FOOTNOTE_EDITS))
    setText(back, 'word/comments.xml', text(sent, 'word/comments.xml')!.replace('</w:comments>', `${NEW_COMMENTS}</w:comments>`))
    // The same reply after a trip through Google Docs: no bookmarks, no id.
    const google = { ...back }
    for (const name of ['word/document.xml', 'word/footnotes.xml']) setText(google, name, text(back, name)!.replace(/<w:bookmark(?:Start|End) [^>]*\/>/g, ''))
    setText(google, 'word/settings.xml', text(back, 'word/settings.xml')!.replace(/<w:docVars>.*?<\/w:docVars>/, ''))

    const dir = mkdtempSync(join(tmpdir(), 'opentex-return-convert-'))
    const convert = async (name: string, files: Record<string, Uint8Array>) => {
      writeFileSync(join(dir, name), writeDocx(withLineMarkers(files).files))
      const c = await convertForReview(pandoc, join(dir, name), dir)
      if (!c.ok) throw new Error(c.log)
      return c.doc
    }
    const fixture = {
      note: 'Made by make-fixtures.test.ts from paper.ts. Do not edit by hand.',
      record,
      sent: await convert('sent.docx', sent),
      back: await convert('back.docx', back),
      google: await convert('google.docx', google)
    }
    writeFileSync(join(__dirname, 'fixture.json'), JSON.stringify(fixture, null, 1) + '\n')
  },
  120_000
)
