import { describe, expect, it } from 'vitest'
import { inputInsertion, inputName, texRootLine } from './fileops'

const apply = (text: string, r: { at: number; insert: string } | null): string => (r ? text.slice(0, r.at) + r.insert + text.slice(r.at) : text)

const MAIN = `\\documentclass{article}
\\input{macros}
\\begin{document}
\\maketitle
\\input{sections/abstract}
  \\input{sections/methods}
% \\input{sections/old}
Some text.
\\end{document}
`

describe('a new .tex file', () => {
  it('names the main file relative to its own folder', () => {
    expect(texRootLine('sections/scratch.tex', 'main.tex')).toBe('% !TEX root = ../main.tex\n\n')
    expect(texRootLine('notes.tex', 'main.tex')).toBe('% !TEX root = main.tex\n\n')
    expect(texRootLine('a/b/c.tex', 'paper/main.tex')).toBe('% !TEX root = ../../paper/main.tex\n\n')
  })
  it('is named in \\input relative to the main file, without .tex', () => {
    expect(inputName('sections/scratch.tex', 'main.tex')).toBe('sections/scratch')
    expect(inputName('sections/scratch.tex', 'paper/main.tex')).toBe('../sections/scratch')
  })
})

describe('adding \\input to the main file', () => {
  it('goes after the last \\input in the document body, with its indent', () => {
    expect(apply(MAIN, inputInsertion(MAIN, 'sections/scratch'))).toContain('  \\input{sections/methods}\n  \\input{sections/scratch}\n% \\input{sections/old}')
  })
  it('goes before \\end{document} when the body has no \\input (the preamble’s don’t count)', () => {
    const text = '\\documentclass{article}\n\\input{macros}\n\\begin{document}\nHello.\n\\end{document}\n'
    expect(apply(text, inputInsertion(text, 'intro'))).toBe('\\documentclass{article}\n\\input{macros}\n\\begin{document}\nHello.\n\\input{intro}\n\n\\end{document}\n')
  })
  it('goes at the end without \\end{document}, and not twice', () => {
    expect(apply('Hello.', inputInsertion('Hello.', 'intro'))).toBe('Hello.\n\\input{intro}\n')
    expect(inputInsertion(MAIN, 'sections/methods')).toBeNull()
    expect(inputInsertion(MAIN, 'sections/old')).not.toBeNull() // only commented out
  })
})
