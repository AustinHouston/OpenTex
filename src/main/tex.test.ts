import { existsSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, utimesSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { dirname, join } from 'path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { Engine } from '../shared/types'
import { addLogExtras } from './log-extras'
import { compile, detectTex, latexmkUnusable, outputPdf, parseDirReport } from './tex'

describe('parseDirReport', () => {
  it('reads latexmk 4.8x output', () => {
    const out = `Latexmk: Normalized aux dir, out dir, out2 dir:\n  'build', 'build', 'build'\nLatexmk: Combining forms of aux dir, out dir, out2 dir:\n  'build/', 'build/', 'build/'\nLatexmk: Base name of generated files:\n  'manuscript'\n`
    expect(parseDirReport(out)).toEqual({ auxDir: 'build', outDir: 'build', base: 'manuscript' })
  })
  it('reads the older two-folder form and Windows line ends', () => {
    expect(parseDirReport(`Latexmk: Normalized aux dir and out dir:\r\n  'aux', 'out'\r\nLatexmk: Base name of generated files:\r\n  'paper'\r\n`)).toEqual({ auxDir: 'aux', outDir: 'out', base: 'paper' })
  })
  it('treats empty folders as the .tex folder', () => {
    expect(parseDirReport(`Normalized aux dir, out dir, out2 dir:\n  '', '', ''\nBase name of generated files:\n  'a'\n`)).toEqual({ auxDir: '.', outDir: '.', base: 'a' })
  })
  it('gives null for anything else', () => {
    expect(parseDirReport('Latexmk: -dir-report-only bad option\n')).toBeNull()
    expect(parseDirReport('')).toBeNull()
  })
})

describe('latexmkUnusable', () => {
  it('only gives up on latexmk when it could not run', () => {
    expect(latexmkUnusable(0, 'anything')).toBe(false)
    expect(latexmkUnusable(12, "Latexmk: applying rule 'pdflatex'...\nRunning 'pdflatex superlattice.tex'\n! Undefined control sequence.")).toBe(false)
    expect(latexmkUnusable(12, 'Package hyperref Info: Hyper figures OFF; hyperlinks to perl.org')).toBe(false)
    expect(latexmkUnusable(1, 'MiKTeX could not find the script engine \'perl\' which is required to execute \'latexmk\'.')).toBe(true)
    expect(latexmkUnusable(127, 'env: perl: No such file or directory')).toBe(true)
    expect(latexmkUnusable(1, "'perl' is not recognized as an internal or external command")).toBe(true)
    expect(latexmkUnusable(-1, 'spawn ENOENT')).toBe(true)
  })
})

describe('biber that cannot start', () => {
  it('is an error, not silence', async () => {
    const problems: Parameters<typeof addLogExtras>[0] = []
    const runLog = "Running 'biber  \"main.bcf\"'\nbiber: extracting arm64 binary with lipo failed (wstatus=256)\nLatexmk: Error return from 'biber main'\nLatexmk: Could not open biber log file 'main.blg'\n"
    await addLogExtras(problems, '', runLog, tmpdir(), tmpdir(), 'no-such-file')
    expect(problems.map((p) => p.message)).toEqual(['Biber failed to run: extracting arm64 binary with lipo failed (wstatus=256). Citations stay undefined until it runs; try biber from a terminal to see why.'])
    expect(problems[0].severity).toBe('error')
  })
})

// ---------- Real compiles, with the TeX installation on this machine ----------

const tex = detectTex('')
const haveTex = tex.found && !process.env.OPENTEX_SKIP_TEX
const hasEngine = (e: Engine): boolean => tex.engines.includes(e)
const has = (bin: string): boolean => !!tex.binDir && existsSync(join(tex.binDir, process.platform === 'win32' ? `${bin}.exe` : bin))

const ARTICLE = '\\documentclass{article}\n\\begin{document}\nHello, world.\n\\end{document}\n'
const CITE = '\\documentclass{article}\n\\begin{document}\nAs shown~\\cite{knuth}.\n\\bibliographystyle{plain}\n\\bibliography{refs}\n\\end{document}\n'
const BIB = '@book{knuth, author={Donald Knuth}, title={The TeXbook}, publisher={Addison-Wesley}, year={1984}}\n'

let base: string
let n = 0
/** A fresh project folder holding `files` (path → text). */
function project(files: Record<string, string>): string {
  const root = join(base, `p${++n}`)
  for (const [rel, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, rel)), { recursive: true })
    writeFileSync(join(root, rel), text)
  }
  mkdirSync(root, { recursive: true })
  return root
}
const errorsOf = (r: Awaited<ReturnType<typeof compile>>): string[] => r.problems.filter((p) => p.severity === 'error').map((p) => p.message)
const undefinedCites = (r: Awaited<ReturnType<typeof compile>>): boolean => r.problems.some((p) => /Citation .* undefined/.test(p.message))

describe.skipIf(!haveTex)('compile (real TeX)', () => {
  beforeAll(() => {
    // Not realpath'd on purpose: on macOS the temp folder is behind a symlink (/var → /private/var).
    base = mkdtempSync(join(tmpdir(), 'opentex-compile-'))
  })
  afterAll(() => rmSync(base, { recursive: true, force: true }))

  const T = 120_000
  const latexmk = it.skipIf(!tex.latexmk)

  latexmk('plain article with latexmk: PDF next to the .tex file', async () => {
    const root = project({ 'main.tex': ARTICLE })
    const r = await compile(root, 'main.tex', 'pdflatex', tex, true)
    expect(errorsOf(r)).toEqual([])
    expect(r.ok).toBe(true)
    expect(r.pdf).toBe('main.pdf')
    expect(r.auxDir).toBe('')
    expect(r.log).toContain('===== main.log =====')
  }, T)

  it('plain article without latexmk', async () => {
    const root = project({ 'main.tex': ARTICLE })
    const r = await compile(root, 'main.tex', 'pdflatex', tex, false)
    expect(r.ok).toBe(true)
    expect(r.pdf).toBe('main.pdf')
  }, T)

  latexmk('.latexmkrc with $out_dir: finds the PDF and log in the build folder (manuscript v9)', async () => {
    const root = project({ 'manuscript.tex': CITE, 'refs.bib': BIB, '.latexmkrc': "$out_dir = 'build';\n$aux_dir = 'build';\n" })
    const r = await compile(root, 'manuscript.tex', 'pdflatex', tex, true)
    expect(errorsOf(r)).toEqual([])
    expect(r.ok).toBe(true)
    expect(r.pdf).toBe('build/manuscript.pdf')
    expect(r.auxDir).toBe('build')
    expect(r.log).toContain('===== manuscript.log =====')
    expect(undefinedCites(r)).toBe(false)
    expect(existsSync(join(root, 'build/manuscript.synctex.gz'))).toBe(true)
    expect(await outputPdf(root, 'manuscript.tex', 'pdflatex', tex, true)).toBe('build/manuscript.pdf')
  }, T)

  latexmk('second compile with nothing changed still finds the PDF', async () => {
    const root = project({ 'main.tex': ARTICLE, '.latexmkrc': "$out_dir = 'build';\n" })
    await compile(root, 'main.tex', 'pdflatex', tex, true)
    const r = await compile(root, 'main.tex', 'pdflatex', tex, true)
    expect(r.ok).toBe(true)
    expect(r.pdf).toBe('build/main.pdf')
  }, T)

  latexmk('separate aux and out folders: PDF from out, log and .aux from aux', async () => {
    const root = project({ 'main.tex': CITE, 'refs.bib': BIB, '.latexmkrc': "$out_dir = 'out';\n$aux_dir = 'aux';\n" })
    const r = await compile(root, 'main.tex', 'pdflatex', tex, true)
    expect(errorsOf(r)).toEqual([])
    expect(r.pdf).toBe('out/main.pdf')
    expect(r.auxDir).toBe('aux')
    expect(r.log).toContain('===== main.log =====')
    expect(undefinedCites(r)).toBe(false)
  }, T)

  latexmk('a stale PDF next to the .tex file does not hide the new one in build/', async () => {
    const root = project({ 'main.tex': ARTICLE, 'main.pdf': '%PDF-1.4 stale', '.latexmkrc': "$out_dir = 'build';\n" })
    const old = new Date(Date.now() + 3600_000) // even when the stale one looks newer
    utimesSync(join(root, 'main.pdf'), old, old)
    const r = await compile(root, 'main.tex', 'pdflatex', tex, true)
    expect(r.pdf).toBe('build/main.pdf')
  }, T)

  latexmk('$jobname in .latexmkrc renames the PDF', async () => {
    const root = project({ 'main.tex': ARTICLE, '.latexmkrc': "$jobname = 'paper';\n$out_dir = 'build';\n" })
    const r = await compile(root, 'main.tex', 'pdflatex', tex, true)
    expect(errorsOf(r)).toEqual([])
    expect(r.pdf).toBe('build/paper.pdf')
  }, T)

  latexmk('$out_dir outside the project: a clear error, not a silent nothing', async () => {
    const outside = join(base, `outside-${n}`)
    const root = project({ 'main.tex': ARTICLE, '.latexmkrc': `$out_dir = '${outside.replace(/\\/g, '/')}';\n` })
    const r = await compile(root, 'main.tex', 'pdflatex', tex, true)
    expect(r.pdf).toBeNull()
    expect(r.ok).toBe(false)
    expect(errorsOf(r).join(' ')).toMatch(/outside the project folder/)
  }, T)

  latexmk('$out_dir = ../ beside the project: same clear error', async () => {
    const root = project({ 'main.tex': ARTICLE, '.latexmkrc': "$out_dir = '../beside';\n" })
    const r = await compile(root, 'main.tex', 'pdflatex', tex, true)
    expect(r.pdf).toBeNull()
    expect(errorsOf(r).join(' ')).toMatch(/outside the project folder/)
  }, T)

  latexmk('main file in a subfolder with its own .latexmkrc', async () => {
    const root = project({ 'paper/main.tex': CITE, 'paper/refs.bib': BIB, 'paper/.latexmkrc': "$out_dir = 'build';\n" })
    const r = await compile(root, 'paper/main.tex', 'pdflatex', tex, true)
    expect(errorsOf(r)).toEqual([])
    expect(r.pdf).toBe('paper/build/main.pdf')
    expect(r.auxDir).toBe('paper/build')
    expect(await outputPdf(root, 'paper/main.tex', 'pdflatex', tex, true)).toBe('paper/build/main.pdf')
  }, T)

  latexmk('spaces and non-ASCII letters in folder and file names', async () => {
    const root = project({ 'My Paper (v9)/Größe draft.tex': ARTICLE, 'My Paper (v9)/.latexmkrc': "$out_dir = 'build out';\n" })
    const r = await compile(root, 'My Paper (v9)/Größe draft.tex', 'pdflatex', tex, true)
    expect(errorsOf(r)).toEqual([])
    expect(r.pdf).toBe('My Paper (v9)/build out/Größe draft.pdf')
  }, T)

  latexmk('a file name containing "perl" still compiles with latexmk', async () => {
    const root = project({ 'superlattice.tex': CITE, 'refs.bib': BIB, '.latexmkrc': "$out_dir = 'build';\n" })
    const r = await compile(root, 'superlattice.tex', 'pdflatex', tex, true)
    expect(errorsOf(r)).toEqual([])
    expect(r.pdf).toBe('build/superlattice.pdf')
    expect(existsSync(join(root, 'superlattice.pdf'))).toBe(false) // no second build next to it
  }, T)

  latexmk('a TeX error is reported, and the PDF made anyway is still shown', async () => {
    const root = project({ 'main.tex': '\\documentclass{article}\n\\begin{document}\nOops \\undefinedmacro\n\\end{document}\n', '.latexmkrc': "$out_dir = 'build';\n" })
    const r = await compile(root, 'main.tex', 'pdflatex', tex, true)
    expect(r.ok).toBe(false)
    expect(r.pdf).toBe('build/main.pdf')
    const err = r.problems.find((p) => p.severity === 'error' && /Undefined control sequence/.test(p.message))
    expect(err?.file).toBe('main.tex')
    expect(err?.line).toBe(3)
  }, T)

  const both = [true, false]
  for (const viaLatexmk of both) {
    const t = viaLatexmk ? latexmk : it
    t(`no pages of output is an error, not "Compiled" (${viaLatexmk ? 'latexmk' : 'engine'})`, async () => {
      const root = project({ 'main.tex': '\\documentclass{article}\n\\begin{document}\n\\end{document}\n', ...(viaLatexmk ? { '.latexmkrc': "$out_dir = 'build';\n" } : {}) })
      const r = await compile(root, 'main.tex', 'pdflatex', tex, viaLatexmk)
      expect(r.pdf).toBeNull()
      expect(r.ok).toBe(false)
      expect(errorsOf(r).join(' ')).toMatch(/No PDF was made/)
    }, T)
  }

  it('BibTeX without latexmk: citations resolved', async () => {
    const root = project({ 'main.tex': CITE, 'refs.bib': BIB })
    const r = await compile(root, 'main.tex', 'pdflatex', tex, false)
    expect(errorsOf(r)).toEqual([])
    expect(r.pdf).toBe('main.pdf')
    expect(undefinedCites(r)).toBe(false)
  }, T)

  it('without latexmk a .latexmkrc is ignored and the PDF sits next to the .tex', async () => {
    const root = project({ 'main.tex': ARTICLE, '.latexmkrc': "$out_dir = 'build';\n" })
    const r = await compile(root, 'main.tex', 'pdflatex', tex, false)
    expect(r.pdf).toBe('main.pdf')
    expect(await outputPdf(root, 'main.tex', 'pdflatex', tex, false)).toBe('main.pdf')
  }, T)

  const biber = it.skipIf(!tex.latexmk || !has('biber'))
  biber('biblatex + biber in a build folder', async () => {
    const root = project({
      'main.tex': '\\documentclass{article}\n\\usepackage[backend=biber]{biblatex}\n\\addbibresource{refs.bib}\n\\begin{document}\nSee \\cite{knuth}.\n\\printbibliography\n\\end{document}\n',
      'refs.bib': BIB,
      '.latexmkrc': "$out_dir = 'build';\n"
    })
    const r = await compile(root, 'main.tex', 'pdflatex', tex, true)
    expect(r.pdf).toBe('build/main.pdf')
    // Either biber works here, or (a broken biber install) OpenTex must say so instead of nothing.
    if (errorsOf(r).some((m) => /Biber failed to run/.test(m))) expect(r.ok).toBe(false)
    else {
      expect(errorsOf(r)).toEqual([])
      expect(undefinedCites(r)).toBe(false)
    }
  }, T)

  for (const engine of ['xelatex', 'lualatex'] as Engine[]) {
    const e = it.skipIf(!tex.latexmk || !hasEngine(engine))
    e(`${engine} with $out_dir`, async () => {
      const root = project({ 'main.tex': ARTICLE, '.latexmkrc': "$out_dir = 'build';\n" })
      const r = await compile(root, 'main.tex', engine, tex, true)
      expect(errorsOf(r)).toEqual([])
      expect(r.pdf).toBe('build/main.pdf')
    }, T)
  }

  latexmk('.latexmkrc asking for another engine ($pdf_mode = 5) does not lose the PDF', async () => {
    const root = project({ 'main.tex': ARTICLE, '.latexmkrc': "$pdf_mode = 5;\n$out_dir = 'build';\n" })
    const r = await compile(root, 'main.tex', 'pdflatex', tex, true)
    expect(r.pdf).toBe('build/main.pdf')
  }, T)

  latexmk('your own ~/.latexmkrc sending every paper to a build folder', async () => {
    const home = join(base, `home-${n}`)
    mkdirSync(home, { recursive: true })
    writeFileSync(join(home, '.latexmkrc'), "$out_dir = 'build';\n")
    const root = project({ 'main.tex': ARTICLE })
    const saved = { HOME: process.env.HOME, XDG: process.env.XDG_CONFIG_HOME }
    process.env.HOME = home
    process.env.XDG_CONFIG_HOME = join(home, '.config')
    try {
      const r = await compile(root, 'main.tex', 'pdflatex', tex, true)
      expect(r.pdf).toBe('build/main.pdf')
    } finally {
      process.env.HOME = saved.HOME
      if (saved.XDG === undefined) delete process.env.XDG_CONFIG_HOME
      else process.env.XDG_CONFIG_HOME = saved.XDG
    }
  }, T)

  latexmk('project opened through a symlink', async () => {
    const real = project({ 'main.tex': ARTICLE, '.latexmkrc': "$out_dir = 'build';\n" })
    const link = join(base, `link-${n}`)
    symlinkSync(real, link)
    const r = await compile(link, 'main.tex', 'pdflatex', tex, true)
    expect(r.pdf).toBe('build/main.pdf')
  }, T)

  latexmk('two projects compiling at once each get their own PDF', async () => {
    const a = project({ 'main.tex': ARTICLE, '.latexmkrc': "$out_dir = 'build';\n" })
    const b = project({ 'paper.tex': CITE, 'refs.bib': BIB })
    const [ra, rb] = await Promise.all([compile(a, 'main.tex', 'pdflatex', tex, true), compile(b, 'paper.tex', 'pdflatex', tex, true)])
    expect(ra.pdf).toBe('build/main.pdf')
    expect(rb.pdf).toBe('paper.pdf')
    expect(rb.ok).toBe(true)
  }, T)

  latexmk('a second document (si.tex) beside the paper shares the build folder', async () => {
    const root = project({ 'main.tex': ARTICLE, 'si.tex': ARTICLE.replace('Hello', 'Supplement'), '.latexmkrc': "$out_dir = 'build';\n" })
    const r1 = await compile(root, 'main.tex', 'pdflatex', tex, true)
    const r2 = await compile(root, 'si.tex', 'pdflatex', tex, true)
    expect(r1.pdf).toBe('build/main.pdf')
    expect(r2.pdf).toBe('build/si.pdf')
  }, T)

  it('outputPdf before any compile is null', async () => {
    const root = project({ 'main.tex': ARTICLE, '.latexmkrc': "$out_dir = 'build';\n" })
    expect(await outputPdf(root, 'main.tex', 'pdflatex', tex, tex.latexmk)).toBeNull()
  }, T)
})
