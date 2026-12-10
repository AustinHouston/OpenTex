import { describe, expect, it } from 'vitest'
import { contentsSpot, tieBefore } from './insert'
import { labelsIn, nextLabels } from './tables'

describe('tieBefore (~\\ref and ~\\cite)', () => {
  it('replaces a typed space with the tie', () => {
    expect(tieBefore('Equation ')).toEqual({ drop: 1, tie: '~' })
    expect(tieBefore('Equation  \t')).toEqual({ drop: 3, tie: '~' })
  })
  it('adds no second tie', () => {
    expect(tieBefore('work~')).toEqual({ drop: 0, tie: '' })
    expect(tieBefore('work~ ')).toEqual({ drop: 1, tie: '' })
  })
  it('ties straight after a word', () => expect(tieBefore('work')).toEqual({ drop: 0, tie: '~' }))
  it('adds no tie at the start of a line or after a bracket', () => {
    expect(tieBefore('')).toEqual({ drop: 0, tie: '' })
    expect(tieBefore('  ')).toEqual({ drop: 0, tie: '' })
    expect(tieBefore('see (')).toEqual({ drop: 0, tie: '' })
  })
})

describe('numbered labels', () => {
  it('takes the first number not used', () => {
    const text = '\\label{eq:1}\n\\label{ eq:3 }\n\\label{tab:table1}'
    expect(labelsIn(text)).toEqual(['eq:1', 'eq:3', 'tab:table1'])
    expect(nextLabels('eq', labelsIn(text))).toEqual(['eq:2'])
    expect(nextLabels('eq', labelsIn(text), 2)).toEqual(['eq:2', 'eq:4'])
    expect(nextLabels('tab', labelsIn(text))).toEqual(['tab:1'])
  })
})

describe('contentsSpot', () => {
  const main = '\\documentclass{article}\n\\title{T}\n\\begin{document}\n\\maketitle\n\nText.\n\\end{document}\n'
  it('puts the table of contents after \\maketitle', () => {
    const s = contentsSpot(main, 'toc')!
    expect(s.after).toBe('\\maketitle')
    expect(main.slice(0, s.at)).toBe('\\documentclass{article}\n\\title{T}\n\\begin{document}\n\\maketitle')
  })
  it('falls back to \\begin{document}, and ignores comments', () => {
    const m = '\\begin{document}\n% \\maketitle\nText.\n\\end{document}'
    expect(contentsSpot(m, 'toc')).toEqual({ at: '\\begin{document}'.length, after: '\\begin{document}' })
  })
  it('puts lists after the table of contents', () => {
    const m = main.replace('\\maketitle', '\\maketitle\n\\tableofcontents')
    const s = contentsSpot(m, 'lof')!
    expect(s.after).toBe('\\tableofcontents')
    expect(m.slice(s.at - '\\tableofcontents'.length, s.at)).toBe('\\tableofcontents')
  })
  it('needs a document body', () => expect(contentsSpot('\\section{A}', 'toc')).toBeNull())
})
