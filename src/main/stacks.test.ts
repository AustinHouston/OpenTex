import { mkdtempSync, mkdirSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { describe, expect, it, vi } from 'vitest'
vi.mock('electron', () => ({ app: { getPath: () => '/nowhere' }, ipcMain: { handle: () => {} } }))
import { findLibraries, itemToBibtex, parseItem, readLibrary, unicodeToLatex } from './stacks'

const item = (key: string, extra: object = {}): string =>
  JSON.stringify({ key, type: 'article', title: 'Attention Is All You Need', authors: [{ family: 'Vaswani', given: 'Ashish' }, { family: 'Shazeer', given: 'Noam' }, { family: 'Parmar' }], year: 2017, journal: 'NeurIPS', doi: '10.5555/3295222', tags: [], collections: ['ml'], added: '2026-01-02T00:00:00Z', ...extra })

function library(root: string, kind: 'main' | 'project', items: Record<string, string>, extra: object = {}): void {
  mkdirSync(join(root, 'items'), { recursive: true })
  writeFileSync(join(root, 'stacks.json'), JSON.stringify({ stacks: 1, kind, ...(root.endsWith('/library') ? {} : { name: root.split('/').pop() }), ...extra }))
  writeFileSync(join(root, 'collections.json'), JSON.stringify([{ id: 'ml', name: 'Machine learning' }, { id: 'nlp', name: 'NLP', parent: 'ml' }]))
  for (const [k, text] of Object.entries(items)) {
    mkdirSync(join(root, 'items', k))
    writeFileSync(join(root, 'items', k, 'item.json'), text)
  }
}

describe('Stacks BibTeX', () => {
  it('writes accents, specials and Greek so pdfLaTeX compiles them', () => {
    expect(unicodeToLatex('Schrödinger & Ångström: 50% of α')).toBe('Schr{\\"o}dinger \\& {\\r{A}}ngstr{\\"o}m: 50\\% of $\\alpha$')
  })
  it('keeps the Stacks key and writes the venue field for the type', () => {
    const bib = itemToBibtex(parseItem('vaswani2017attention', item('vaswani2017attention'))!)
    expect(bib.split('\n')[0]).toBe('@article{vaswani2017attention,')
    expect(bib).toContain('author  = {Vaswani, Ashish and Shazeer, Noam and Parmar}')
    expect(bib).toContain('title   = {{Attention Is All You Need}}')
    expect(bib).toContain('journal = {NeurIPS}')
    expect(bib).toContain('doi     = {10.5555/3295222}')
  })
  it('writes a preprint as @misc with its arXiv ID', () => {
    const bib = itemToBibtex(parseItem('k', item('k', { type: 'preprint', journal: 'arXiv', arxiv: '1706.03762', doi: undefined }))!)
    expect(bib).toMatch(/^@misc\{k,/)
    expect(bib).toContain('eprint        = {1706.03762}')
    expect(bib).toContain('howpublished  = {arXiv:1706.03762}')
    expect(bib).not.toContain('journal')
  })
  it('reads a broken item.json as nothing rather than failing', () => {
    expect(parseItem('x', '{not json')).toBeNull()
    expect(parseItem('x', JSON.stringify({ title: 'T', authors: [null, { family: '' }, { family: 'Ok' }] }))!.authors).toEqual([{ family: 'Ok', given: undefined }])
  })
})

describe('Finding and reading Stacks libraries', () => {
  const home = mkdtempSync(join(tmpdir(), 'opentex-stacks-'))
  const main = join(home, 'Stacks')
  const proj = join(home, 'Paper', 'library')
  const other = join(home, 'Other')
  library(main, 'main', { vaswani2017attention: item('vaswani2017attention'), agent1: item('agent1', { proposedBy: 'claude' }), broken: '{' }, { projects: [other, join(home, 'gone')] })
  library(proj, 'project', {})
  library(other, 'project', {})
  const settings = join(home, 'stacks-settings.json')
  writeFileSync(settings, JSON.stringify({ main, last: main }))

  it('lists the paper’s own library first, then the main one and its projects, skipping missing ones', async () => {
    const libs = await findLibraries(join(home, 'Paper'), settings)
    expect(libs.map((l) => [l.name, l.kind, !!l.here])).toEqual([['Paper', 'project', true], ['Stacks', 'main', false], ['Other', 'project', false]])
    expect(libs[1].count).toBe(3)
  })
  it('finds nothing when Stacks has never run', async () => {
    expect(await findLibraries(undefined, join(home, 'none.json'))).toEqual([])
  })
  it('reads papers, leaving out unaccepted agent proposals and unreadable items', async () => {
    const { papers, collections } = await readLibrary(main)
    expect(papers.map((p) => p.key)).toEqual(['vaswani2017attention'])
    expect(papers[0]).toMatchObject({ authors: 'Vaswani et al.', year: '2017', firstAuthor: 'Vaswani', collections: ['ml'] })
    expect(collections).toEqual([{ id: 'ml', name: 'Machine learning', parent: undefined, row: undefined }, { id: 'nlp', name: 'NLP', parent: 'ml', row: undefined }])
  })
})
