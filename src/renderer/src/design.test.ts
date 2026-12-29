import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { applyDesign, currentDesign, designThumb, PRESETS } from './design'

const template = (name: string): string => readFileSync(join(__dirname, '../../../templates', name, 'main.tex'), 'utf8')

describe('currentDesign', () => {
  it('shows Article for the untouched templates, whose preamble is Article’s written by hand', () => {
    expect(currentDesign(template('example-paper'))).toBe('article')
    expect(currentDesign(template('blank'))).toBe('article')
  })
  it('ignores comments and spacing after a design line, but not a different setting', () => {
    const doc = (pre: string): string => `${pre}\n\\begin{document}\nText\n\\end{document}\n`
    expect(currentDesign(doc('\\documentclass[11pt]{article} % the class\n\\usepackage[margin=1in]{geometry}   % margins'))).toBe('article')
    expect(currentDesign(doc('\\documentclass[11pt]{article}\n\\usepackage[margin=2in]{geometry}'))).toBe('custom')
    expect(currentDesign(doc('\\documentclass[12pt]{article}\n\\usepackage[margin=1in]{geometry}'))).toBe('custom')
    expect(currentDesign(doc('\\documentclass[11pt]{article}\n\\usepackage[margin=1in]{geometry}\n\\usepackage{setspace}\n\\doublespacing'))).toBe('custom')
    expect(currentDesign(doc('\\documentclass[11pt]{article}'))).toBe('custom')
  })
  it('is Custom when the reference style is another preset’s', () => {
    expect(currentDesign(template('example-paper').replace('\\bibliographystyle{plain}', '\\bibliographystyle{unsrtnat}'))).toBe('custom')
  })
  it('counts design lines in a preamble file the main file pulls in', () => {
    const main = '\\documentclass[11pt]{article}\n\\input{preamble}\n\\begin{document}\n\\end{document}\n'
    const pre = (text: string) => [{ path: 'preamble.tex', ref: 'preamble', text }]
    expect(currentDesign(main, pre('\\usepackage[margin=1in]{geometry}\n'))).toBe('article')
    expect(currentDesign(main, pre('\\usepackage[margin=1in]{geometry}\n\\usepackage{lineno}\n'))).toBe('custom')
  })
  it('names every preset once it is applied', () => {
    for (const p of PRESETS) expect(currentDesign(applyDesign(template('example-paper'), p.id, undefined).text)).toBe(p.id)
  })
})

describe('applyDesign', () => {
  it('saves a hand-written setup as Custom even when it is a preset’s, and Custom puts it back exactly', () => {
    const text = template('example-paper')
    const nature = applyDesign(text, 'nature', undefined)
    expect(nature.custom?.active).toEqual(['\\usepackage[margin=1in]{geometry} % page margins'])
    expect(currentDesign(nature.text)).toBe('nature')
    const back = applyDesign(nature.text, 'custom', nature.custom)
    expect(back.text).toBe(text)
  })
  it('keeps the saved Custom when moving from one preset to another', () => {
    const nature = applyDesign(template('example-paper'), 'nature', undefined)
    expect(applyDesign(nature.text, 'science', nature.custom).custom).toBe(nature.custom)
  })
})

describe('designThumb', () => {
  it('draws a different page for each kind of layout', () => {
    const drawn = new Set(PRESETS.map((p) => designThumb(p.look)))
    expect(drawn.size).toBe(PRESETS.length)
    expect(drawn.has(designThumb(null))).toBe(false)
  })
})
