import { spawn, ChildProcess } from 'child_process'
import { existsSync, readdirSync, realpathSync, promises as fs } from 'fs'
import { homedir, setPriority } from 'os'
import { basename, delimiter, dirname, isAbsolute, join, relative, resolve, sep } from 'path'
import { CompileResult, Engine, Problem, TexInfo } from '../shared/types'
import { addLogExtras } from './log-extras'

const isWin = process.platform === 'win32'
const exe = (name: string): string => (isWin ? `${name}.exe` : name)
const ENGINES: Engine[] = ['pdflatex', 'xelatex', 'lualatex']

/** Folders where TeX distributions usually put their binaries (GUI apps don't get the shell PATH on macOS). */
function candidateDirs(): string[] {
  const home = homedir()
  const dirs: string[] = []
  const withYears = (base: string, sub: string): void => {
    if (!existsSync(base)) return
    for (const y of readdirSync(base).filter((d) => /^\d{4}$/.test(d)).sort().reverse()) dirs.push(join(base, y, sub))
  }
  if (process.platform === 'darwin') {
    dirs.push('/Library/TeX/texbin')
    for (const a of ['universal-darwin', 'x86_64-darwin', 'aarch64-darwin']) dirs.push(join(home, 'Library/TinyTeX/bin', a))
    withYears('/usr/local/texlive', 'bin/universal-darwin')
    dirs.push('/opt/homebrew/bin', '/usr/local/bin')
  } else if (isWin) {
    const appData = process.env.APPDATA ?? join(home, 'AppData/Roaming')
    const local = process.env.LOCALAPPDATA ?? join(home, 'AppData/Local')
    dirs.push(join(appData, 'TinyTeX/bin/windows'), join(appData, 'TinyTeX/bin/win32'))
    const progData = process.env.ProgramData ?? 'C:\\ProgramData'
    dirs.push(join(progData, 'TinyTeX/bin/windows'))
    dirs.push(join(local, 'Programs/MiKTeX/miktex/bin/x64'), 'C:\\Program Files\\MiKTeX\\miktex\\bin\\x64')
    withYears('C:\\texlive', 'bin\\windows')
    withYears('C:\\texlive', 'bin\\win32')
  } else {
    const plat = process.arch === 'arm64' ? 'aarch64-linux' : 'x86_64-linux'
    dirs.push(join(home, '.TinyTeX/bin', plat), join(home, 'bin'))
    withYears('/usr/local/texlive', `bin/${plat}`)
    dirs.push('/usr/bin', '/usr/local/bin')
  }
  return [...dirs, ...(process.env.PATH ?? '').split(delimiter).filter(Boolean)]
}

export function detectTex(override: string): TexInfo {
  const dirs = override ? [override] : candidateDirs()
  for (const d of dirs) {
    const engines = ENGINES.filter((e) => existsSync(join(d, exe(e))))
    if (engines.length) return { found: true, binDir: d, latexmk: existsSync(join(d, exe('latexmk'))), engines }
  }
  return { found: false, binDir: null, latexmk: false, engines: [] }
}

interface RunOut {
  code: number | null
  output: string
}

// One compile per project folder; several windows can compile at once.
const running = new Map<string, ChildProcess>()
const cancelled = new Set<string>()

/** Extra settings for a compile: lowPriority runs TeX "nicely", for work in the background. */
export interface CompileOptions {
  lowPriority?: boolean
}

/** Runs a TeX program. With a key, it is the project's compile (Stop cancels it). */
function run(cmd: string, args: string[], cwd: string, binDir: string, key: string | null, opts: CompileOptions = {}): Promise<RunOut> {
  return new Promise((done) => {
    const env = { ...process.env, PATH: binDir + delimiter + (process.env.PATH ?? '') }
    let output = ''
    const p = spawn(join(binDir, exe(cmd)), args, { cwd, env, windowsHide: true })
    if (opts.lowPriority && p.pid) {
      try {
        setPriority(p.pid, 10) // programs it starts (latexmk → pdflatex, bibtex) inherit this
      } catch {
        /* not allowed here: run at normal priority */
      }
    }
    if (key) running.set(key, p)
    const timer = setTimeout(() => p.kill(), 5 * 60_000)
    p.stdout.on('data', (d) => (output += d))
    p.stderr.on('data', (d) => (output += d))
    p.on('error', (e) => {
      clearTimeout(timer)
      if (key && running.get(key) === p) running.delete(key)
      done({ code: -1, output: output + `\n${e.message}` })
    })
    p.on('close', (code) => {
      clearTimeout(timer)
      if (key && running.get(key) === p) running.delete(key)
      done({ code, output })
    })
  })
}

export function cancelCompile(root: string): void {
  const p = running.get(root)
  if (p) {
    cancelled.add(root)
    p.kill()
  }
}

const LATEXMK_FLAG: Record<Engine, string> = { pdflatex: '-pdf', xelatex: '-pdfxe', lualatex: '-pdflua' }

/**
 * Where latexmk writes a document's files, relative to the .tex file's folder (or absolute). A
 * .latexmkrc (the project's, or your own in your home folder) can send them elsewhere, for example
 * `$out_dir = 'build'`; -jobname can rename them.
 */
export interface OutputDirs {
  outDir: string // the PDF and .synctex.gz
  auxDir: string // the .log, .aux, .bbl, .blg…
  base: string // file name without extension, usually the .tex file's
}

/** Reads latexmk's -dir-report-only answer. Null when it isn't one (an old latexmk, say). */
export function parseDirReport(out: string): OutputDirs | null {
  const dirs = out.match(/Normalized aux dir[^\n]*:[ \t]*\r?\n[ \t]*'([^'\n]*)',[ \t]*'([^'\n]*)'/)
  const base = out.match(/Base name of generated files:[ \t]*\r?\n[ \t]*'([^'\n]*)'/)
  if (!dirs || !base || !base[1]) return null
  return { auxDir: dirs[1] || '.', outDir: dirs[2] || '.', base: base[1] }
}

/** Asks latexmk where it puts its files (it reads the rc files and stops: about 0.1 s). */
export async function latexmkDirs(cwd: string, name: string, binDir: string, engine: Engine): Promise<OutputDirs | null> {
  const r = await run('latexmk', [LATEXMK_FLAG[engine], '-dir-report-only', name], cwd, binDir, null)
  return r.code === 0 ? parseDirReport(r.output) : null
}

/**
 * latexmk couldn't run at all: no Perl (MiKTeX on Windows often lacks it), or it couldn't start.
 * Only these messages count: a file or folder that happens to contain "perl" (superlattice.tex)
 * must not send the compile down the other road.
 */
export function latexmkUnusable(code: number | null, output: string): boolean {
  if (code === 0) return false
  if (code === -1 || code === 127) return true
  return /script engine|\bperl(?:\.exe)?['"]?:? (?:is )?not (?:found|recognized)|\bperl(?:\.exe)?['"]?: No such file|Can't locate \S+\.pm in @INC|cannot find (?:the )?perl/i.test(output.slice(0, 4000))
}

/** `abs` as a project path, or null when it is outside the project (symlinks such as /tmp allowed for). */
function projectRel(root: string, abs: string): string | null {
  const inside = (r: string): boolean => r !== '' && !r.startsWith('..') && !isAbsolute(r)
  let rel = relative(root, abs)
  if (!inside(rel)) {
    try {
      rel = relative(realpathSync(root), realpathSync(abs))
    } catch {
      return null
    }
  }
  return inside(rel) ? rel.split(sep).join('/') : null
}

/** Where a compile of `mainFile` puts its PDF and log, without compiling. */
async function outputPaths(cwd: string, name: string, stem: string, binDir: string, engine: Engine, viaLatexmk: boolean): Promise<{ pdf: string; log: string; auxDir: string; base: string; dirs: OutputDirs | null }> {
  const dirs = viaLatexmk ? await latexmkDirs(cwd, name, binDir, engine) : null
  if (!dirs) return { pdf: join(cwd, `${stem}.pdf`), log: join(cwd, `${stem}.log`), auxDir: cwd, base: stem, dirs }
  const auxDir = resolve(cwd, dirs.auxDir)
  return { pdf: resolve(cwd, dirs.outDir, `${dirs.base}.pdf`), log: join(auxDir, `${dirs.base}.log`), auxDir, base: dirs.base, dirs }
}

/** The PDF Compile shows for `mainFile` (project path), if one has been made; for opening a project. */
export async function outputPdf(root: string, mainFile: string, engine: Engine, tex: TexInfo, useLatexmk: boolean): Promise<string | null> {
  if (!tex.found || !tex.binDir) return null
  const mainAbs = resolve(root, mainFile)
  const stem = basename(mainAbs).replace(/\.tex$/i, '')
  if (!tex.engines.includes(engine)) engine = tex.engines[0]
  const out = await outputPaths(dirname(mainAbs), basename(mainAbs), stem, tex.binDir, engine, useLatexmk && tex.latexmk)
  for (const p of [out.pdf, join(dirname(mainAbs), `${stem}.pdf`)]) if (existsSync(p)) return projectRel(root, p)
  return null
}

export async function compile(root: string, mainFile: string, engine: Engine, tex: TexInfo, useLatexmk: boolean, opts: CompileOptions = {}): Promise<CompileResult> {
  const start = Date.now()
  cancelled.delete(root)
  const isCancelled = (): boolean => cancelled.has(root)
  const mainAbs = resolve(root, mainFile)
  const cwd = dirname(mainAbs)
  const name = basename(mainAbs)
  const stem = name.replace(/\.tex$/i, '')
  const binDir = tex.binDir!
  if (!tex.engines.includes(engine)) engine = tex.engines[0]
  const common = ['-synctex=1', '-interaction=nonstopmode', '-file-line-error']
  let log = ''

  let usedLatexmk = false
  if (useLatexmk && tex.latexmk) {
    const flag = LATEXMK_FLAG[engine]
    let r = await run('latexmk', [flag, '-f', ...common, name], cwd, binDir, root, opts)
    // After a failed run, latexmk won't try again until a file it knows about changes, so a package
    // installed since then (or a fix outside the folder) changes nothing: it just reports the old
    // failure. Go ahead anyway with -g.
    if (r.code !== 0 && /Nothing to do for|All targets .* are up-to-date/.test(r.output) && !isCancelled()) {
      r = await run('latexmk', [flag, '-f', '-g', ...common, name], cwd, binDir, root, opts)
    }
    log += r.output
    usedLatexmk = !latexmkUnusable(r.code, r.output)
  }
  if (!usedLatexmk && !isCancelled()) {
    log = ''
    let r = await run(engine, [...common, name], cwd, binDir, root, opts)
    log += r.output
    const aux = await fs.readFile(join(cwd, `${stem}.aux`), 'utf8').catch(() => '')
    let rerun = /Rerun to get|Label\(s\) may have changed/.test(r.output)
    if (existsSync(join(cwd, `${stem}.bcf`)) && existsSync(join(binDir, exe('biber')))) {
      log += (await run('biber', [stem], cwd, binDir, root, opts)).output
      rerun = true
    } else if (/\\bibdata/.test(aux)) {
      log += (await run('bibtex', [stem], cwd, binDir, root, opts)).output
      rerun = true
    }
    for (let i = 0; rerun && i < 2 && !isCancelled(); i++) {
      r = await run(engine, [...common, name], cwd, binDir, root, opts)
      log += r.output
      rerun = /Rerun to get|Label\(s\) may have changed/.test(r.output)
    }
  }

  // latexmk may have put everything in a build folder (.latexmkrc): ask it where, rather than guess.
  const out = await outputPaths(cwd, name, stem, binDir, engine, usedLatexmk)
  // The .log file has the cleanest record of the final pass.
  const texLog = await fs.readFile(out.log, 'latin1').catch(() => '')
  const { problems, missingFiles } = parseLog(texLog || log, root, cwd)
  // BibTeX says it its own way, in the compile output rather than the .log: offer to install that too.
  for (const m of log.matchAll(/I couldn't open style file (\S+\.bst)/g)) if (!missingFiles.includes(m[1])) missingFiles.push(m[1])
  await addLogExtras(problems, texLog || log, log, root, cwd, out.base, out.auxDir)
  const hasPdf = existsSync(out.pdf)
  const pdf = hasPdf ? projectRel(root, out.pdf) : null
  if (hasPdf && !pdf) {
    problems.push({ severity: 'error', file: null, line: null, message: `The PDF was written to ${out.pdf}, outside the project folder, so OpenTex can't show it. Point $out_dir in .latexmkrc at a folder inside the project.` })
  } else if (!hasPdf && !isCancelled() && !problems.some((p) => p.severity === 'error')) {
    // Never report a clean compile when there is nothing to show.
    const where = projectRel(root, out.pdf) ?? out.pdf
    problems.push({ severity: 'error', file: null, line: null, message: `No PDF was made (expected ${where}). See the full log for what TeX said.` })
  }
  return {
    ok: !!pdf && !problems.some((p) => p.severity === 'error'),
    pdf,
    log: log + (texLog ? `\n\n===== ${basename(out.log)} =====\n` + texLog : ''),
    problems,
    missingFiles,
    durationMs: Date.now() - start,
    cancelled: isCancelled(),
    auxDir: resolve(out.auxDir) === resolve(root) ? '' : projectRel(root, out.auxDir)
  }
}

export function parseLog(log: string, root: string, cwd: string): { problems: Problem[]; missingFiles: string[] } {
  const problems: Problem[] = []
  const missingFiles = new Set<string>()
  const toRel = (f: string): string => relative(root, resolve(cwd, f)).split(sep).join('/')
  const seen = new Set<string>()
  const add = (p: Problem): void => {
    const key = `${p.severity}|${p.file}|${p.line}|${p.message}`
    if (!seen.has(key)) {
      seen.add(key)
      problems.push(p)
    }
  }
  const lines = log.split(/\r?\n/)
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i]
    // -file-line-error format: ./chapter.tex:12: Undefined control sequence.
    const m = l.match(/^(.*?\.(?:tex|sty|cls|bib|ltx|dtx)):(\d+): (.*)$/)
    if (m) {
      let msg = m[3]
      // TeX puts the offending text on the following "l.N ..." line.
      const ctx = lines.slice(i + 1, i + 4).find((x) => /^l\.\d+/.test(x))
      if (ctx) msg += `  (${ctx.replace(/^l\.\d+\s*/, '').trim()})`
      add({ severity: 'error', file: toRel(m[1]), line: Number(m[2]), message: msg })
    } else if (/^! /.test(l)) {
      const lm = lines.slice(i + 1, i + 6).join('\n').match(/^l\.(\d+)/m)
      add({ severity: 'error', file: null, line: lm ? Number(lm[1]) : null, message: l.slice(2) })
    }
    // Only TeX's own files (packages, classes, styles) can be installed; a missing picture or
    // \\input file belongs to the paper and stays an ordinary error.
    const missing = l.match(/File `([^']+\.(?:sty|cls|bst|def|fd|cfg|clo))' not found/)
    if (missing) missingFiles.add(missing[1])
    const w = l.match(/^(?:LaTeX|Package (\S+)) Warning: (.*)$/)
    if (w) {
      let msg = w[2]
      let j = i + 1
      while (j < lines.length && lines[j].trim() && !/Warning:/.test(lines[j]) && j - i < 4) msg += ' ' + lines[j++].trim()
      const ln = msg.match(/on input line (\d+)/)
      add({ severity: 'warning', file: null, line: ln ? Number(ln[1]) : null, message: (w[1] ? `${w[1]}: ` : '') + msg })
    }
  }
  return { problems, missingFiles: [...missingFiles] }
}
