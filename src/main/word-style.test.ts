import { describe, expect, it } from 'vitest'
import {
  citedKeys,
  citeStyle,
  dim,
  finishDocx,
  listLabel,
  readAux,
  readBbl,
  readDesign,
  replaceCitations,
  sectPr,
  stylesXml,
  type CiteContext
} from './word-style'
import { readDocx, text, writeDocx, type Docx } from './docx'

const PT = 72.27 // TeX points in an inch

describe('readDesign', () => {
  it('reads an article: size, margins, font and numbering depth', () => {
    const d = readDesign('\\documentclass[11pt]{article}\n\\usepackage[margin=1in]{geometry}')
    expect(d.kind).toBe('article')
    expect(d.size).toBe(11)
    expect(d.cols).toBe(1)
    expect(d.margins.left).toBeCloseTo(PT, 1)
    expect(d.margins.top).toBeCloseTo(PT, 1)
    expect(d.paper.w).toBeCloseTo(8.5 * PT, 0)
    expect(d.font).toBe('Times New Roman')
    expect(d.secnumdepth).toBe(3)
    expect(d.parindent).toBe(17)
    expect(d.pageNumbers).toBe(true)
  })

  it('works out the default article margins from the class', () => {
    // article 10pt on letter paper: a 345pt text block, centred.
    const d = readDesign('\\documentclass{article}')
    expect(d.margins.left + d.margins.right).toBeCloseTo(8.5 * PT - 345, 0)
  })

  it('reads A4, line spacing and natbib superscripts', () => {
    const d = readDesign(
      '\\documentclass[11pt]{article}\n\\usepackage[a4paper,margin=2.5cm]{geometry}\n\\usepackage{setspace}\n\\onehalfspacing\n\\usepackage[numbers,super,sort&compress]{natbib}'
    )
    expect(d.paper.w).toBeCloseTo((210 / 25.4) * PT, 0)
    expect(d.margins.left).toBeCloseTo((25 / 25.4) * PT, 1)
    expect(d.stretch).toBeCloseTo(1.213, 3)
    expect(d.cite).toMatchObject({ pkg: 'natbib', mode: 'super', sort: true, compress: true })
  })

  it('reads two columns and the column gap', () => {
    const d = readDesign('\\documentclass[10pt,twocolumn]{article}\n\\usepackage[letterpaper,margin=0.75in,columnsep=0.3in]{geometry}')
    expect(d.cols).toBe(2)
    expect(d.colSep).toBeCloseTo(0.3 * PT, 1)
    expect(d.size).toBe(10)
  })

  it('knows IEEEtran: two columns, Roman sections, separate brackets', () => {
    const d = readDesign('\\documentclass[conference]{IEEEtran}\n\\usepackage{cite}')
    expect(d.kind).toBe('ieee')
    expect(d.cols).toBe(2)
    expect(d.cite.separate).toBe(true)
    expect(d.titleDate).toBe(false)
  })

  it('reads renamed headings, equation numbering and link colours', () => {
    const d = readDesign(
      '\\documentclass{article}\n\\usepackage{amsmath}\n\\numberwithin{equation}{section}\n\\renewcommand{\\refname}{Bibliography}\n\\usepackage[colorlinks,linkcolor=red]{hyperref}'
    )
    expect(d.refname).toBe('Bibliography')
    expect(d.eqWithin).toBe('section')
    expect(d.linkColor).toMatch(/^[0-9A-F]{6}$/i)
  })

  it('knows chapters in a report', () => {
    const d = readDesign('\\documentclass{report}')
    expect(d.kind).toBe('report')
    expect(d.hasChapters).toBe(true)
    expect(d.refname).toBe('Bibliography')
  })
})

describe('dim', () => {
  it('converts TeX lengths to points', () => {
    expect(dim('1in')).toBeCloseTo(PT, 3)
    expect(dim('2.54cm')).toBeCloseTo(PT, 3)
    expect(dim('10pt')).toBe(10)
    expect(dim('2em', 10)).toBe(20)
    expect(dim('wide')).toBeNull()
  })
})

describe('citeStyle', () => {
  it('reads cite.sty, and its superscript option moves punctuation', () => {
    expect(citeStyle('\\usepackage{cite}', '', 'article')).toMatchObject({ pkg: 'cite', mode: 'numeric', compress: true, movePunct: false })
    expect(citeStyle('\\usepackage[superscript]{cite}', '', 'article')).toMatchObject({ mode: 'super', movePunct: true })
    expect(citeStyle('\\usepackage[super,nomove]{cite}', '', 'article')).toMatchObject({ mode: 'super', movePunct: false })
  })

  it('reads natbib author-year', () => {
    expect(citeStyle('\\usepackage{natbib}', '\\bibliographystyle{plainnat}', 'article')).toMatchObject({ pkg: 'natbib', mode: 'authoryear', round: true })
  })
})

const AUX = String.raw`\relax
\providecommand\hyper@newdestlabel[2]{}
\citation{Houston1998}
\@writefile{toc}{\contentsline {section}{\numberline {1}Introduction}{1}{section.1}\protected@file@percent }
\newlabel{sec:intro}{{1}{1}{Introduction}{section.1}{}}
\@writefile{toc}{\contentsline {subsection}{\numberline {1.1}The \LaTeX {} way}{1}{subsection.1.1}\protected@file@percent }
\newlabel{eq:model}{{2.1}{2}{Methods}{equation.2.1}{}}
\newlabel{fig:example}{{1}{3}{Measured signal}{figure.1}{}}
\bibcite{Houston1998}{{1}{1998}{{Houston}}{{}}}
\bibcite{Knuth1984}{{2}{1984}{{Knuth}}{{}}}
\bibcite{Lamport1994}{3}
\@writefile{toc}{\contentsline {section}{Acknowledgments}{4}{section*.3}\protected@file@percent }
\@writefile{toc}{\contentsline {section}{\numberline {A}Derivation}{4}{appendix.A}\protected@file@percent }
\gdef \@abspage@last{4}`

describe('readAux', () => {
  it('reads the contents, labels and citation numbers', () => {
    const a = readAux(AUX)
    expect(a.toc).toEqual([
      { depth: 1, num: '1', title: 'introduction' },
      { depth: 2, num: '1.1', title: 'thelatexway' },
      { depth: 1, num: null, title: 'acknowledgments' },
      { depth: 1, num: 'A', title: 'derivation' }
    ])
    expect(a.labels['eq:model']).toEqual({ num: '2.1', kind: 'equation' })
    expect(a.labels['fig:example']).toEqual({ num: '1', kind: 'figure' })
    expect(a.bibcite.Houston1998).toMatchObject({ num: '1', year: '1998', short: 'Houston' })
    expect(a.bibcite.Lamport1994.num).toBe('3')
    expect(a.biblatex).toBe(false)
  })
})

const BBL = String.raw`\begin{thebibliography}{1}

\bibitem{Houston1998}
Austin Houston.
\newblock An example reference for learning {\LaTeX}.
\newblock {\em Journal of Examples}, 1:1--10, 1998.

\bibitem[Knuth(1984)]{Knuth1984}
Donald~E. Knuth.
\newblock {\em The {\TeX}book}.
\newblock Addison-Wesley, 1984.

\end{thebibliography}`

describe('readBbl', () => {
  it('reads each entry with its key and optional label', () => {
    const b = readBbl(BBL)!
    expect(b.widest).toBe('1')
    expect(b.items.map((i) => i.key)).toEqual(['Houston1998', 'Knuth1984'])
    expect(b.items[0].label).toBeNull()
    expect(b.items[1].label).toBe('Knuth(1984)')
    expect(b.items[1].body).toContain('Addison-Wesley')
  })
})

const plainLinks = (s: string): string => s.replace(/\\hyperlink\{[^}]*\}\{([^}]*)\}/g, '$1')

describe('replaceCitations', () => {
  const bib = {
    a: { num: '1', year: '1998', short: 'Houston', long: '' },
    b: { num: '2', year: '1984', short: 'Knuth', long: '' },
    c: { num: '3', year: '1994', short: 'Lamport', long: '' },
    d: { num: '4', year: '2001', short: 'Smith', long: '' }
  }
  const ctx = (pre: string, kind: 'article' | 'ieee' = 'article'): CiteContext => ({ style: citeStyle(pre, '', kind), bib })
  const run = (src: string, c: CiteContext): string => plainLinks(replaceCitations(src, [], c))

  it('numbers citations as LaTeX does, linked to the list', () => {
    expect(replaceCitations('see \\cite{a}', [], ctx(''))).toBe('see {[\\hyperlink{ref-a}{1}]}')
    expect(run('see \\cite{b,a}', ctx(''))).toBe('see {[2, 1]}')
    expect(run('see \\cite[p.~5]{a}', ctx(''))).toBe('see {[1, p.~5]}')
  })

  it('sorts and compresses with cite.sty', () => {
    expect(run('\\cite{c,a,b,d}', ctx('\\usepackage{cite}'))).toBe('{[1--4]}')
    expect(run('\\cite{c,a}', ctx('\\usepackage{cite}'))).toBe('{[1, 3]}')
  })

  it('gives IEEEtran its separate brackets', () => {
    expect(run('\\cite{a,c}', ctx('\\usepackage{cite}', 'ieee'))).toBe('{[1], [3]}')
    expect(run('\\cite{a,b,c}', ctx('\\usepackage{cite}', 'ieee'))).toBe('{[1]--[3]}')
  })

  it('writes natbib author-year citations', () => {
    const c = ctx('\\usepackage{natbib}')
    expect(run('\\citet{a}', c)).toBe('{Houston (1998)}')
    expect(run('\\citep[p.~5]{c}', c)).toBe('{(Lamport, 1994, p.~5)}')
    expect(run('\\citep{a,b}', c)).toBe('{(Houston, 1998; Knuth, 1984)}')
  })

  it('closes up superscript numbers, and cite.sty moves the punctuation in front', () => {
    expect(run('shown~\\cite{a,b}.', ctx('\\usepackage[super]{natbib}'))).toBe('shown{\\textsuperscript{1,2}}.')
    expect(run('shown \\cite{a}.', ctx('\\usepackage[superscript]{cite}'))).toBe('shown.{\\textsuperscript{1}}')
    expect(run('shown\n  \\cite{a}', ctx('\\usepackage[super]{natbib}'))).toBe('shown{\\textsuperscript{1}}')
    // Never onto a comment line, nor across a paragraph break.
    expect(run('shown % note\n\\cite{a}', ctx('\\usepackage[super]{natbib}'))).toBe('shown % note\n{\\textsuperscript{1}}')
    expect(run('shown\n\n\\cite{a}', ctx('\\usepackage[super]{natbib}'))).toBe('shown\n\n{\\textsuperscript{1}}')
  })

  it('leaves alone what it cannot number, and what is in a no-go zone', () => {
    expect(run('\\cite{zz}', ctx(''))).toBe('\\cite{zz}')
    expect(replaceCitations('a \\cite{a}', [[2, 10]], ctx(''))).toBe('a \\cite{a}')
  })
})

describe('citedKeys', () => {
  it('skips verbatim and comments', () => {
    const src = 'Cite \\cite{a, b}. Type \\verb|\\cite{| to start. % \\cite{x}\n'
    const zones = (t: string): [number, number][] => {
      const v = t.indexOf('\\verb')
      const c = t.indexOf('%')
      return [
        [v, t.indexOf('|', v + 6) + 1],
        [c, t.indexOf('\n', c)]
      ]
    }
    expect([...citedKeys([src], zones)]).toEqual(['a', 'b'])
  })
})

describe('listLabel', () => {
  it('matches the reference list of each style', () => {
    expect(listLabel('3', citeStyle('', '', 'article'))).toBe('[3]')
    expect(listLabel('3', citeStyle('\\usepackage[super]{natbib}', '', 'article'))).toBe('3.')
    expect(listLabel('3', citeStyle('\\usepackage{natbib}', '\\bibliographystyle{plainnat}', 'article'))).toBe('')
  })
})

describe('stylesXml and sectPr', () => {
  it('sets the paper font, size and indented paragraphs', () => {
    const d = readDesign('\\documentclass[12pt]{article}\n\\usepackage{mathpazo}')
    const xml = stylesXml(d)
    expect(xml).toContain('w:ascii="Palatino Linotype"')
    expect(xml).toContain('<w:sz w:val="24"/>')
    // 18 TeX points (12pt article) is 359 twips: Word's points are PostScript points.
    expect(xml).toMatch(/w:styleId="BodyText"[\s\S]*?<w:ind w:firstLine="359"\/>/)
    expect(xml).toContain('w:styleId="Heading1"')
    expect(xml).toContain('w:styleId="DisplayMath"')
  })

  it('writes the page size, margins and columns', () => {
    const d = readDesign('\\documentclass[twocolumn]{article}\n\\usepackage[margin=1in]{geometry}')
    const s = sectPr(d)
    expect(s).toContain('<w:pgSz w:w="12240" w:h="15840"/>')
    expect(s).toMatch(/<w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440"/)
    expect(s).toMatch(/<w:cols w:num="2"/)
    expect(s).toContain('rIdOtFooter')
  })
})

describe('finishDocx', () => {
  const doc = (body: string): Docx =>
    readDocx(
      writeDocx({
        'word/document.xml': new TextEncoder().encode(`<?xml version="1.0"?><w:document xmlns:w="w"><w:body>${body}<w:sectPr/></w:body></w:document>`)
      })
    )
  const caption = (style: string, label: string, seq: string): string =>
    `<w:p><w:pPr><w:pStyle w:val="${style}" /></w:pPr><w:r><w:t xml:space="preserve">${label}\u00a0</w:t></w:r><w:fldSimple w:instr="SEQ ${seq} \\* ARABIC "><w:r><w:t>2</w:t></w:r></w:fldSimple><w:r><w:t xml:space="preserve">: A short caption.</w:t></w:r></w:p>`

  it('turns tabs into Word tabs and centres short captions', () => {
    const f = doc(`<w:p><w:r><w:t xml:space="preserve">[1]\tA. Author</w:t></w:r></w:p>${caption('ImageCaption', 'Figure', 'Figure')}`)
    finishDocx(f, readDesign('\\documentclass{article}'))
    const x = text(f, 'word/document.xml')!
    expect(x).toContain('[1]</w:t><w:tab/><w:t xml:space="preserve">A. Author')
    expect(x).toMatch(/ImageCaption" \/><w:jc w:val="center"\/>/)
  })

  it('fits pictures into a column in two-column papers', () => {
    const pic = (cx: number, cy: number): string =>
      `<w:p><w:r><w:drawing><wp:inline><wp:extent cx="${cx}" cy="${cy}" /><a:graphic><a:ext cx="${cx}" cy="${cy}" /></a:graphic></wp:inline></w:drawing></w:r></w:p>`
    const f = doc(pic(6000000, 3000000) + pic(1000000, 500000))
    // Letter paper, 0.75in margins, 0.3in gap: a 3.35in column.
    finishDocx(f, readDesign('\\documentclass[twocolumn]{article}\n\\usepackage[margin=0.75in,columnsep=0.3in]{geometry}'))
    const x = text(f, 'word/document.xml')!
    const col = Math.floor(3.35 * 914400)
    expect(Math.abs(Number(/<wp:extent cx="(\d+)"/.exec(x)![1]) - col)).toBeLessThan(400)
    expect(x.match(/cx="(\d+)" cy="(\d+)"/g)!.slice(0, 2).every((m) => m === x.match(/cx="(\d+)" cy="(\d+)"/)![0])).toBe(true)
    expect(x).toContain('<wp:extent cx="1000000" cy="500000" />')
  })

  it('gives IEEE papers "Fig. 2." and "TABLE II"', () => {
    const f = doc(caption('ImageCaption', 'Figure', 'Figure') + caption('TableCaption', 'Table', 'Table'))
    finishDocx(f, readDesign('\\documentclass[conference]{IEEEtran}'))
    const x = text(f, 'word/document.xml')!.replace(/<[^>]+>/g, '')
    expect(x).toMatch(/Fig\.\s2\. A short caption\./)
    expect(x).toContain('TABLE II')
  })
})
