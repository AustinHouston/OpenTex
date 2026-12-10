import { describe, expect, it, vi } from 'vitest'
vi.mock('electron', () => ({ ipcMain: { handle: () => {} }, net: { fetch: () => Promise.reject(new Error('offline')) } }))
import { arxivPublished, withArxivDate } from './doi'

const ATOM = `<?xml version="1.0" encoding="UTF-8"?>
<feed xmlns="http://www.w3.org/2005/Atom">
  <updated>2026-12-10T00:00:00-05:00</updated>
  <entry>
    <id>http://arxiv.org/abs/1706.03762v7</id>
    <updated>2023-08-02T00:41:18Z</updated>
    <published>2017-06-12T17:57:34Z</published>
    <title>Attention Is All You Need</title>
  </entry>
</feed>`

describe('arXiv first-version date', () => {
  it('reads <published>, not <updated>', () => {
    expect(arxivPublished(ATOM)).toEqual({ year: '2017', month: 'jun' })
    expect(arxivPublished('<feed><updated>2023-01-01</updated></feed>')).toBeNull()
  })
  it('puts it in the BibTeX', () => {
    const bib = '@misc{vaswani2023attention,\n      title={Attention Is All You Need},\n      year={2023},\n      eprint={1706.03762}\n}'
    expect(withArxivDate(bib, { year: '2017', month: 'jun' })).toContain('year={2017}')
    expect(withArxivDate('@misc{a, year = 2023, month = aug}', { year: '2017', month: 'jun' })).toBe('@misc{a, year = 2017, month = jun}')
    expect(withArxivDate('@misc{a, year = {2023}, month = {August}}', { year: '2017', month: 'jun' })).toBe('@misc{a, year = {2017}, month = {Jun}}')
  })
})
