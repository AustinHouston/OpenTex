import { describe, expect, it } from 'vitest'
import { changeHtml, renderMarkdown, shortDate, undecided, wordDiff } from './changes-panel'

describe('renderMarkdown', () => {
  it('escapes everything first', () => {
    const html = renderMarkdown('<img src=x onerror=alert(1)> **bold** & `<b>`')
    expect(html).not.toContain('<img')
    expect(html).toContain('&lt;img')
    expect(html).toContain('<b>bold</b>')
    expect(html).toContain('<code>&lt;b&gt;</code>')
  })
  it('does headings, paragraphs and nested lists', () => {
    const html = renderMarkdown('# Report\n\nThe paper is *clear*.\nMostly.\n\n- one\n- two\n  - two a\n- three\n\n1. first\n2. second\n\nDone.')
    expect(html).toBe(
      '<h4>Report</h4><p>The paper is <i>clear</i>. Mostly.</p>' +
        '<ul><li>one</li><li>two<ul><li>two a</li></ul></li><li>three</li></ul>' +
        '<ol><li>first</li><li>second</li></ol><p>Done.</p>'
    )
  })
  it('shows link text only, and keeps code blocks as they are', () => {
    expect(renderMarkdown('See [the guide](https://example.com).')).toBe('<p>See the guide.</p>')
    expect(renderMarkdown('```\n**not bold** <x>\n```')).toBe('<pre>**not bold** &lt;x&gt;</pre>')
  })
  it('leaves LaTeX-ish underscores alone', () => {
    expect(renderMarkdown('Use \\ref{fig_a_b} here')).toBe('<p>Use \\ref{fig_a_b} here</p>')
  })
})

describe('wordDiff', () => {
  it('groups a changed phrase into one struck and one new phrase', () => {
    expect(wordDiff('the quick brown fox jumps', 'the slow red fox jumps')).toEqual([
      { k: 'eq', t: 'the ' },
      { k: 'del', t: 'quick brown' },
      { k: 'ins', t: 'slow red' },
      { k: 'eq', t: ' fox jumps' }
    ])
  })
  it('handles pure insertions and deletions', () => {
    expect(wordDiff('a b', 'a new b').filter((s) => s.k !== 'eq')).toEqual([{ k: 'ins', t: 'new ' }])
    expect(wordDiff('', 'x')).toEqual([{ k: 'ins', t: 'x' }])
  })
})

describe('changeHtml', () => {
  const at = { prefix: 'This is a sentence with ', suffix: ' in the middle of it.' }
  it('marks replacements, insertions and deletions', () => {
    expect(changeHtml({ ...at, quote: 'teh', insert: 'the' })).toContain('<del>teh</del><ins>the</ins>')
    expect(changeHtml({ ...at, quote: '', insert: 'new words' })).toContain('<ins>new words</ins>')
    expect(changeHtml({ ...at, quote: 'old', insert: '' })).toContain('<del>old</del>')
  })
  it('escapes LaTeX and HTML', () => {
    const html = changeHtml({ ...at, quote: 'a < b', insert: 'a \\leq b' })
    expect(html).toContain('&lt;')
    expect(html).not.toContain('< b')
  })
  it('draws a change that is only spacing', () => {
    expect(changeHtml({ ...at, quote: '', insert: '\n' })).toContain('chp-ws')
  })
})

describe('small helpers', () => {
  it('formats dates without shifting a day', () => {
    expect(shortDate('2026-12-03', new Date(2026, 5, 1))).toMatch(/3/)
    expect(shortDate('2025-12-03', new Date(2026, 5, 1))).toMatch(/2025/)
    expect(shortDate('not a date')).toBe('not a date')
  })
  it('counts conflicts and unplaced changes as undecided', () => {
    expect(['pending', 'conflict', 'unplaced', 'outdated', 'accepted', 'rejected'].map((status) => undecided({ status: status as never }))).toEqual([true, true, true, true, false, false])
  })
})
