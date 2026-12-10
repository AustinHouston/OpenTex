import { describe, expect, it } from 'vitest'
import { applyEdits, bibChoices, enableBibliography, hasBibliography, inputsOf } from './refs-import'

const OLD_TEMPLATE = `\\documentclass{article}
\\begin{document}
\\maketitle
\\input{sections/introduction}

% Once you cite something with \\cite{...}, remove the % signs below
% to print the reference list from refs.bib.
% \\bibliographystyle{plain}
% \\bibliography{refs}

\\end{document}
`

const on = (tex: string, bib = 'refs'): string => {
  const r = enableBibliography(tex, bib)
  return r ? applyEdits(tex, r.edits) : tex
}

describe('bibChoices', () => {
  it('offers a new refs.bib only when there is none', () => {
    expect(bibChoices([])).toEqual([{ value: '__new', label: 'New file: refs.bib' }])
    expect(bibChoices(['refs.bib'])).toEqual([{ value: 'refs.bib', label: 'refs.bib' }])
    expect(bibChoices(['library.bib']).map((c) => c.label)).toEqual(['library.bib', 'New file: refs.bib'])
  })
})

describe('hasBibliography', () => {
  it('ignores commented-out lines', () => {
    expect(hasBibliography(OLD_TEMPLATE)).toBe(false)
    expect(hasBibliography('\\bibliographystyle{plain}\n')).toBe(false)
    expect(hasBibliography('\\bibliography{refs}\n')).toBe(true)
    expect(hasBibliography('\\printbibliography\n')).toBe(true)
    expect(hasBibliography('\\begin{thebibliography}{9}\n')).toBe(true)
  })
  it('lists \\input files', () => {
    expect(inputsOf('\\input{a}\n% \\input{b}\n\\include{c.tex}')).toEqual(['a', 'c.tex'])
  })
})

describe('enableBibliography', () => {
  it('uncomments the template lines and rewrites the old note', () => {
    const r = enableBibliography(OLD_TEMPLATE, 'refs')
    expect(r?.how).toBe('uncommented')
    const out = on(OLD_TEMPLATE)
    expect(out).toContain('% The reference list, printed from refs.bib once you cite something.\n\\bibliographystyle{plain}\n\\bibliography{refs}\n')
    expect(out).not.toContain('remove the % signs')
    expect(hasBibliography(out)).toBe(true)
    expect(enableBibliography(out, 'refs')).toBeNull()
  })
  it('keeps the new template note', () => {
    const tex = '\\begin{document}\n% The reference list, printed from refs.bib once you cite something.\n% \\bibliographystyle{plain}\n% \\bibliography{refs}\n\\end{document}\n'
    expect(on(tex)).toBe('\\begin{document}\n% The reference list, printed from refs.bib once you cite something.\n\\bibliographystyle{plain}\n\\bibliography{refs}\n\\end{document}\n')
  })
  it('adds the lines before \\end{document} when there are none', () => {
    const tex = '\\begin{document}\nText.\n\\end{document}\n'
    expect(enableBibliography(tex, 'refs')?.how).toBe('added')
    expect(on(tex, 'bib/library')).toBe('\\begin{document}\nText.\n\\bibliographystyle{plain}\n\\bibliography{bib/library}\n\n\\end{document}\n')
  })
  it('adds a style to a lone commented \\bibliography, and the .bib if it is missing', () => {
    const tex = '\\begin{document}\n%\\bibliography{old}\n\\end{document}'
    expect(on(tex, 'refs')).toBe('\\begin{document}\n\\bibliographystyle{plain}\n\\bibliography{old,refs}\n\\end{document}')
  })
  it('handles biblatex', () => {
    const tex = '\\usepackage{biblatex}\n% \\addbibresource{refs.bib}\n\\begin{document}\n% \\printbibliography\n\\end{document}'
    expect(on(tex)).toBe('\\usepackage{biblatex}\n\\addbibresource{refs.bib}\n\\begin{document}\n\\printbibliography\n\\end{document}')
    expect(on('\\usepackage{biblatex}\n\\begin{document}\n\\end{document}')).toBe('\\usepackage{biblatex}\n\\addbibresource{refs.bib}\n\\begin{document}\n\\printbibliography\n\n\\end{document}')
  })
  it('does nothing without \\end{document} or when the list is on', () => {
    expect(enableBibliography('% \\bibliography{refs}\n', 'refs')).toBeNull()
    expect(enableBibliography('\\begin{document}\n\\bibliography{refs}\n\\end{document}', 'refs')).toBeNull()
  })
})
