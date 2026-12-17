import { describe, expect, it } from 'vitest'
import { fitPapers } from './stacks'
import { parseBibtex } from './refs-import'

const paper = (key: string, title: string, extra: object = {}) => ({ key, type: 'article', title, authors: 'Smith', firstAuthor: 'Smith', year: '2020', venue: '', doi: '', collections: [], starred: false, added: '', bibtex: `@article{${key},\n  title = {{${title}}}\n}`, ...extra })

const bib = parseBibtex(`@article{smith2020graphene,
  title = {{Graphene on copper}}, year = {2020}, doi = {10.1/abc}
}
@article{jones2019,
  title = {{Something else entirely}}, year = {2019}
}`)

describe('fitPapers', () => {
  const fits = fitPapers(
    [
      paper('new2021', 'A brand new paper'),
      paper('smith2020graphene', 'Graphene on copper'), // same key and title: already there
      paper('other', 'Different title', { doi: '10.1/ABC' }), // same DOI: already there, under its key
      paper('jones2019', 'Not the same paper at all') // key taken by another paper: renamed
    ],
    [{ path: 'refs.bib', refs: bib }]
  )
  it('keeps the Stacks key for a paper the .bib lacks', () => expect(fits.get('new2021')).toEqual({ state: 'new', key: 'new2021' }))
  it('cites a paper already present under the key the .bib uses', () => {
    expect(fits.get('smith2020graphene')).toEqual({ state: 'present', key: 'smith2020graphene', path: 'refs.bib' })
    expect(fits.get('other')).toEqual({ state: 'present', key: 'smith2020graphene', path: 'refs.bib' })
  })
  it('gives a new key when the Stacks key names a different paper', () => {
    const f = fits.get('jones2019')!
    expect(f.state).toBe('renamed')
    expect(f.key).not.toBe('jones2019')
  })
})
