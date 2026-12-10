import { describe, expect, it } from 'vitest'
import { alignAt, applyChanges, baseSize, formatAt, pointsOf, setAlign, setInline, setStyle, shiftHeading, styleAt, titleChanges, toggleQuote } from './format'
import { shortcut } from './keys'
import type { Edit } from './format'

/** Run an edit and show the selection as [ and ]. */
function run(text: string, e: Edit | null): string {
  if (!e) return 'null'
  const out = applyChanges(text, e.changes)
  if (e.anchor === undefined) return out
  const a = e.anchor
  const h = e.head ?? a
  return a === h ? out.slice(0, a) + '|' + out.slice(a) : out.slice(0, a) + '[' + out.slice(a, h) + ']' + out.slice(h)
}
/** Select what's between [ and ] (or put the cursor at |) and call f. */
function sel(marked: string, f: (text: string, from: number, to: number) => Edit | null): string {
  const cursor = marked.indexOf('|')
  if (cursor >= 0) {
    const t = marked.replace('|', '')
    return run(t, f(t, cursor, cursor))
  }
  const a = marked.indexOf('[')
  const t = marked.replace('[', '').replace(']', '')
  const b = marked.indexOf(']') - 1
  return run(t, f(t, a, b))
}

describe('sizes', () => {
  it('reads the class size and shows points like Word', () => {
    expect(baseSize('\\documentclass[11pt,a4paper]{article}')).toBe(11)
    expect(baseSize('\\documentclass{article}')).toBe(10)
    expect(pointsOf('large', 11)).toBe('12')
    expect(pointsOf('Large', 11)).toBe('14')
    expect(pointsOf('normalsize', 12)).toBe('12')
  })
  it('wraps a selection', () => expect(sel('a [b] c', (t, f, e) => setInline(t, f, e, 'size', 'large'))).toBe('a {\\large [b]} c'))
  it('changes a whole group', () => expect(sel('{\\large [abcd]}', (t, f, e) => setInline(t, f, e, 'size', 'Large'))).toBe('{\\Large [abcd]}'))
  it('takes a whole group off', () => expect(sel('{\\large [abcd]}', (t, f, e) => setInline(t, f, e, 'size', null))).toBe('[abcd]'))
  it('splits a group around part of it', () => {
    expect(sel('{\\large ab[c]d}', (t, f, e) => setInline(t, f, e, 'size', null))).toBe('{\\large ab}[c]{\\large d}')
    expect(sel('{\\large [ab]cd}', (t, f, e) => setInline(t, f, e, 'size', null))).toBe('[ab]{\\large cd}')
    expect(sel('{\\large ab[cd]}', (t, f, e) => setInline(t, f, e, 'size', 'Huge'))).toBe('{\\large ab}{\\Huge [cd]}')
  })
  it('replaces sizes inside the selection instead of nesting', () =>
    expect(sel('[x {\\large y} z]', (t, f, e) => setInline(t, f, e, 'size', 'Huge'))).toBe('{\\Huge [x y z]}'))
  it('puts the cursor in a new group, and steps out of one', () => {
    expect(sel('ab|c', (t, f, e) => setInline(t, f, e, 'size', 'large'))).toBe('ab{\\large |}c')
    expect(sel('{\\large ab|cd}', (t, f, e) => setInline(t, f, e, 'size', null))).toBe('{\\large ab}|{\\large cd}')
    expect(sel('{\\large abcd|}', (t, f, e) => setInline(t, f, e, 'size', null))).toBe('{\\large abcd}|')
    expect(sel('{\\large |}', (t, f, e) => setInline(t, f, e, 'size', null))).toBe('|')
  })
  it('refuses a selection that cuts a command in half', () => expect(sel('\\textbf{a[b} c]', (t, f, e) => setInline(t, f, e, 'size', 'large'))).toBe('null'))
})

describe('fonts and colors', () => {
  it('uses \\fontfamily for named fonts and \\textsf for built-in ones', () => {
    expect(sel('a [b]', (t, f, e) => setInline(t, f, e, 'font', 'phv'))).toBe('a {\\fontfamily{phv}\\selectfont [b]}')
    expect(sel('a [b]', (t, f, e) => setInline(t, f, e, 'font', 'sf'))).toBe('a \\textsf{[b]}')
    expect(sel('$[x]$', (t, f, e) => setInline(t, f, e, 'font', 'sf', true))).toBe('$\\mathsf{[x]}$')
  })
  it('splits a color group', () =>
    expect(sel('\\textcolor{red}{a[b]c}', (t, f, e) => setInline(t, f, e, 'color', 'blue'))).toBe('\\textcolor{red}{a}\\textcolor{blue}{[b]}\\textcolor{red}{c}'))
  it('writes hex colors in capitals', () =>
    expect(sel('[b]', (t, f, e) => setInline(t, f, e, 'color', '1f6fd0'))).toBe('\\textcolor[HTML]{1F6FD0}{[b]}'))
})

describe('formatAt', () => {
  const t = 'Plain \\textbf{bold \\emph{both {\\Large big \\textcolor{red}{red {\\fontfamily{phv}\\selectfont hv x^{2}}}}}} end'
  it('sees every group around the cursor', () => {
    const s = formatAt(t, t.indexOf('hv x') + 1)
    expect(s).toMatchObject({ bold: true, italic: true, size: 'Large', color: 'red', font: 'phv', sup: false })
    expect(formatAt(t, t.indexOf('{2}') + 2).sup).toBe(true)
    expect(formatAt(t, t.indexOf('end') + 1)).toMatchObject({ bold: false, size: null, color: null, font: null })
  })
  it('stops at a blank line', () => expect(formatAt('\\textbf{a\n\nb', 12).bold).toBe(false))
  it('ignores braces in comments', () => expect(formatAt('a % \\textbf{\nb', 15).bold).toBe(false))
})

describe('alignment', () => {
  it('wraps a paragraph, renames, and takes it off', () => {
    const t = 'One.\n\nTwo lines\nhere.\n\nThree.'
    const c = applyChanges(t, setAlign(t, t.indexOf('lines'), t.indexOf('lines'), 'center').changes)
    expect(c).toBe('One.\n\n\\begin{center}\nTwo lines\nhere.\n\\end{center}\n\nThree.')
    expect(alignAt(c, c.indexOf('lines'))).toBe('center')
    const r = applyChanges(c, setAlign(c, c.indexOf('lines'), c.indexOf('lines'), 'right').changes)
    expect(r).toBe('One.\n\n\\begin{flushright}\nTwo lines\nhere.\n\\end{flushright}\n\nThree.')
    const j = applyChanges(r, setAlign(r, r.indexOf('lines'), r.indexOf('lines'), 'justify').changes)
    expect(j).toBe(t)
  })
  it('switches \\centering in a figure', () => {
    const t = '\\begin{figure}[htbp]\n  \\centering\n  \\includegraphics{a}\n\\end{figure}'
    expect(alignAt(t, t.indexOf('include'))).toBe('center')
    expect(applyChanges(t, setAlign(t, t.indexOf('include'), t.indexOf('include'), 'left').changes)).toContain('  \\raggedright\n')
    const n = '\\begin{figure}[h]\n  \\includegraphics{a}\n\\end{figure}'
    expect(applyChanges(n, setAlign(n, n.indexOf('include'), n.indexOf('include'), 'center').changes)).toBe('\\begin{figure}[h]\n  \\centering\n  \\includegraphics{a}\n\\end{figure}')
  })
})

describe('styles', () => {
  it('reads and swaps heading levels', () => {
    const t = 'x\n\\section*{Intro}\\label{sec:i}\ny'
    const at = t.indexOf('Intro')
    expect(styleAt(t, at)).toBe('section')
    expect(applyChanges(t, setStyle(t, at, 'subsection').changes)).toBe('x\n\\subsection*{Intro}\\label{sec:i}\ny')
    expect(applyChanges(t, setStyle(t, at, 'normal').changes)).toBe('x\nIntro\\label{sec:i}\ny')
  })
  it('makes a plain line a heading', () => {
    expect(applyChanges('  Results here  ', setStyle('  Results here  ', 4, 'section').changes)).toBe('  \\section{Results here}  ')
    expect(sel('a\n|\nb', (t, f) => setStyle(t, f, 'subsection'))).toBe('a\n\\subsection{|}\nb')
  })
  it('sets the title and adds \\maketitle', () => {
    const main = '\\documentclass{article}\n\\begin{document}\nText\n\\end{document}'
    expect(applyChanges(main, titleChanges(main, 'My Paper'))).toBe('\\documentclass{article}\n\\title{My Paper}\n\n\\begin{document}\n\\maketitle\n\nText\n\\end{document}')
    const m2 = '\\title{Old}\n\\begin{document}\n\\maketitle\n\\end{document}'
    expect(applyChanges(m2, titleChanges(m2, 'New'))).toBe('\\title{New}\n\\begin{document}\n\\maketitle\n\\end{document}')
  })
})

describe('quote, heading levels and shortcuts', () => {
  it('wraps the paragraph in a quote, and takes it off again', () => {
    const on = sel('Before.\n\nSome qu|oted words.\n\nAfter.', toggleQuote)
    expect(on).toBe('Before.\n\n\\begin{quote}\nSome quoted words.\n\\end{quote}\n\nAfter.')
    expect(formatAt(on, on.indexOf('quoted')).quote).toBe(true)
    expect(sel('A\n\n\\begin{quote}\nSome qu|oted words.\n\\end{quote}\n\nB', toggleQuote)).toBe('A\n\nSome quoted words.\n\nB')
  })
  it('promotes and demotes a heading one level', () => {
    expect(shiftHeading('subsection', false, -1)).toBe('section')
    expect(shiftHeading('section', false, -1)).toBeNull()
    expect(shiftHeading('section', true, -1)).toBe('chapter')
    expect(shiftHeading('subsubsection', false, 1)).toBe('paragraph')
    expect(shiftHeading('normal', false, 1)).toBeNull()
  })
  it('writes shortcuts the way each platform does', () => {
    expect(shortcut('Mod+Alt+1', true)).toBe('⌥⌘1')
    expect(shortcut('Mod+Shift+M', true)).toBe('⇧⌘M')
    expect(shortcut('Mod+Alt+Return', true)).toBe('⌥⌘↩')
    expect(shortcut('Mod+Alt+1', false)).toBe('Ctrl+Alt+1')
  })
})
