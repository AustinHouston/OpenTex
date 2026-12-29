import { describe, expect, it } from 'vitest'
import type { Problem } from '../../../shared/types'
import { moveUpPlan, packageLine, RULES } from './rules'
import type { Ctx, ExplainHost } from './tools'

/** A context for one problem in a one-file paper (main.tex), as explain/index.ts builds it. */
function ctx(text: string, line: number, shown: string, loads: string[]): Ctx {
  const p: Problem = { severity: 'error', message: `Undefined control sequence.  (${shown})`, file: 'main.tex', line, context: `! Undefined control sequence.\nl.${line} ${shown}` }
  const host = {
    files: () => ['main.tex'],
    mainFile: () => 'main.tex',
    target: () => 'main.tex',
    commands: () => [],
    hasPackage: (pkg: string) => loads.includes(pkg),
    readText: async () => text,
    status: () => {}
  } as unknown as ExplainHost
  const lineText = text.split('\n')[line - 1]
  return { p, host, all: [p], index: 0, file: 'main.tex', line, lineText, shown, col: lineText.indexOf(shown) + shown.length, log: p.context ?? '', read: async () => text }
}

const undefinedRule = RULES.find((r) => r.name === 'Undefined control sequence.')!
const explainIt = (c: Ctx) => undefinedRule.explain('Undefined control sequence.'.match(undefinedRule.match)!, c)

describe('a command used above the line that loads its package', () => {
  const late = ['\\documentclass{article}', '\\usepackage{amsmath}', '\\begin{document}', 'Text.', '\\includegraphics{fig}', '\\usepackage{graphicx} % figures', '\\end{document}'].join('\n')

  it('says which line uses it and which line loads the package', async () => {
    const ex = await explainIt(ctx(late, 5, '\\includegraphics', ['graphicx', 'amsmath']))
    expect(ex?.text).toContain('Line 5 uses it before the package is loaded on line 6')
    expect(ex?.text).toContain('up into the preamble')
    expect(ex?.text).not.toContain('check the spelling')
    expect(ex?.short).toBe('\\includegraphics is used before graphicx is loaded')
    expect(ex?.at).toEqual({ file: 'main.tex', line: 5, col: 0, len: 16 })
    expect(ex?.fixes?.map((f) => f.label)).toEqual(['Move `\\usepackage{graphicx}` up'])
  })

  it('keeps the old advice when the package is loaded above the command', async () => {
    const fine = ['\\documentclass{article}', '\\usepackage{graphicx}', '\\begin{document}', '\\includegraphics{fig}', '\\end{document}'].join('\n')
    const ex = await explainIt(ctx(fine, 4, '\\includegraphics', ['graphicx']))
    expect(ex?.text).toContain('Your paper loads it, so check the spelling')
  })

  it('names the line to move above when both are in the preamble', async () => {
    const pre = ['\\documentclass{article}', '\\newsavebox\\logo', '\\sbox\\logo{\\includegraphics{logo}}', '\\usepackage[final]{graphicx}', '\\begin{document}', '\\end{document}'].join('\n')
    const ex = await explainIt(ctx(pre, 3, '\\sbox\\logo{\\includegraphics', ['graphicx']))
    expect(ex?.text).toContain('Move `\\usepackage[final]{graphicx}` above line 3.')
  })
})

describe('moveUpPlan', () => {
  it('puts the line after the last whole \\usepackage above the use', () => {
    const text = ['\\documentclass{article}', '\\usepackage{amsmath}', '\\begin{document}', '\\includegraphics{fig}', '\\usepackage{graphicx}'].join('\n')
    expect(moveUpPlan(text, 'graphicx', '\\includegraphics', 4)).toEqual({ from: 5, before: 3, text: '\\usepackage{graphicx}', use: 4 })
  })
  it('finds the use again when an earlier fix shifted it', () => {
    const text = ['\\documentclass{article}', '\\usepackage{siunitx}', '\\begin{document}', '', '\\includegraphics{fig}', '\\usepackage{graphicx}'].join('\n')
    expect(moveUpPlan(text, 'graphicx', '\\includegraphics', 4)?.use).toBe(5)
  })
  it('offers nothing when the line loads other packages too, or nothing whole is above the use', () => {
    const shared = ['\\documentclass{article}', '\\begin{document}', '\\includegraphics{fig}', '\\usepackage{graphicx,xcolor}'].join('\n')
    expect(moveUpPlan(shared, 'graphicx', '\\includegraphics', 3)).toBeNull()
    const open = ['\\documentclass[', '  12pt]{article}', '\\includegraphics{fig}', '\\usepackage{graphicx}'].join('\n')
    expect(moveUpPlan(open, 'graphicx', '\\includegraphics', 3)).toBeNull()
  })
  it('offers nothing once the package is above the use', () => {
    const text = ['\\documentclass{article}', '\\usepackage{graphicx}', '\\begin{document}', '\\includegraphics{fig}'].join('\n')
    expect(moveUpPlan(text, 'graphicx', '\\includegraphics', 4)).toBeNull()
  })
})

describe('packageLine', () => {
  it('skips comments and reads package lists', () => {
    expect(packageLine('% \\usepackage{graphicx}\n\\usepackage[draft]{xcolor, graphicx}', 'graphicx')).toBe(2)
    expect(packageLine('\\usepackage{mathtools}', 'amsmath')).toBe(1)
    expect(packageLine('\\usepackage{graphics}', 'graphicx')).toBeNull()
  })
})
