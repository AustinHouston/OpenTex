// Word (.docx) -> LaTeX project, using Pandoc (https://pandoc.org), the standard open-source
// document converter. OpenTex uses an installed Pandoc if there is one; otherwise it can download
// the official Pandoc release into its own folder (no administrator rights needed).
import { app, net } from 'electron'
import { execFile } from 'child_process'
import { createWriteStream, existsSync, promises as fs } from 'fs'
import { homedir, tmpdir } from 'os'
import { basename, delimiter, dirname, join } from 'path'
import { Readable } from 'stream'
import { pipeline } from 'stream/promises'
import { restructure } from './word-layout'
import type { ReviewText } from './word-return'

const isWin = process.platform === 'win32'
const exe = isWin ? 'pandoc.exe' : 'pandoc'
type Log = (line: string) => void

const ownDir = (): string => join(app.getPath('userData'), 'pandoc')
const FALLBACK_VERSION = '3.13'

export function run(cmd: string, args: string[], cwd?: string): Promise<{ code: number; out: string }> {
  return new Promise((done) => {
    execFile(cmd, args, { cwd, windowsHide: true, timeout: 180_000, maxBuffer: 64 * 1024 * 1024 }, (err, stdout, stderr) =>
      done({ code: err ? ((err as { code?: number }).code ?? 1) : 0, out: `${stdout}${stderr}` })
    )
  })
}

async function findIn(dir: string, depth = 3): Promise<string | null> {
  if (depth < 0) return null
  const direct = join(dir, exe)
  if (existsSync(direct)) return direct
  for (const e of await fs.readdir(dir, { withFileTypes: true }).catch(() => [])) {
    if (e.isDirectory()) {
      const hit = await findIn(join(dir, e.name), depth - 1)
      if (hit) return hit
    }
  }
  return null
}

/** Path to a working pandoc, or null. */
export async function findPandoc(): Promise<string | null> {
  const local = process.env.LOCALAPPDATA ?? join(homedir(), 'AppData', 'Local')
  const candidates = [
    ...(process.env.PATH ?? '').split(delimiter).map((d) => join(d, exe)),
    '/opt/homebrew/bin/pandoc',
    '/usr/local/bin/pandoc',
    '/usr/bin/pandoc',
    join(local, 'Pandoc', exe), // the per-user Windows installer
    'C:\\Program Files\\Pandoc\\pandoc.exe'
  ]
  const own = existsSync(ownDir()) ? await findIn(ownDir()) : null
  for (const p of [own, ...candidates]) if (p && existsSync(p)) return p
  return null
}

export async function pandocVersion(path: string): Promise<string | null> {
  const r = await run(path, ['--version'])
  return r.code === 0 ? (r.out.match(/pandoc(?:\.exe)? ([\d.]+)/)?.[1] ?? null) : null
}

let downloading: AbortController | null = null

/** Stop the Pandoc download that is running, if any (it can't be stopped once unpacking starts). */
export function cancelPandoc(): boolean {
  if (!downloading) return false
  downloading.abort()
  return true
}

/** Download the official Pandoc release for this computer into OpenTex's own folder. */
export async function installPandoc(log: Log): Promise<boolean> {
  const abort = new AbortController()
  downloading = abort
  let tmp = ''
  try {
    // The "latest" page redirects to the newest tag; this avoids GitHub's rate-limited API.
    // If that lookup fails, fall back to a release known to work.
    let version = FALLBACK_VERSION
    try {
      const latest = await net.fetch('https://github.com/jgm/pandoc/releases/latest')
      version = (latest.url || '').match(/\/tag\/v?([\d.]+)\/?$/)?.[1] ?? FALLBACK_VERSION
    } catch {
      log('Could not check for the newest Pandoc; using a known version.')
    }
    const asset =
      process.platform === 'darwin'
        ? `pandoc-${version}-${process.arch === 'arm64' ? 'arm64' : 'x86_64'}-macOS.zip`
        : isWin
          ? `pandoc-${version}-windows-x86_64.zip`
          : `pandoc-${version}-linux-${process.arch === 'arm64' ? 'arm64' : 'amd64'}.tar.gz`
    const url = `https://github.com/jgm/pandoc/releases/download/${version}/${asset}`
    log(`Downloading Pandoc ${version}…`)
    const res = await net.fetch(url, { signal: abort.signal })
    if (!res.ok || !res.body) throw new Error(`Download failed (HTTP ${res.status}) from ${url}`)
    const total = Number(res.headers.get('content-length')) || 0
    tmp = await fs.mkdtemp(join(tmpdir(), 'opentex-pandoc-'))
    const file = join(tmp, asset)
    let got = 0
    let lastPct = -20
    const body = Readable.fromWeb(res.body as never)
    body.on('data', (c: Buffer) => {
      got += c.length
      const pct = total ? Math.floor((got / total) * 100) : 0
      if (pct >= lastPct + 20) {
        lastPct = pct
        log(`  ${pct}%`)
      }
    })
    await pipeline(body, createWriteStream(file), { signal: abort.signal })
    downloading = null
    log('Unpacking…')
    await fs.rm(ownDir(), { recursive: true, force: true })
    await fs.mkdir(ownDir(), { recursive: true })
    // The system's own tar (bsdtar on macOS and Windows 10+, which reads zip files too), by its full
    // path: another tar first on the PATH (Git for Windows' GNU tar) reads "C:\..." as a network address.
    const sysTar = process.platform === 'win32' ? join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'tar.exe') : '/usr/bin/tar'
    const r = existsSync(sysTar)
      ? await run(sysTar, ['-xf', file, '-C', ownDir()])
      : process.platform === 'win32'
        ? await run('powershell.exe', ['-NoProfile', '-Command', `Expand-Archive -LiteralPath '${file.replace(/'/g, "''")}' -DestinationPath '${ownDir().replace(/'/g, "''")}' -Force`])
        : await run('tar', ['-xf', file, '-C', ownDir()])
    await fs.rm(tmp, { recursive: true, force: true })
    if (r.code !== 0) throw new Error(`Unpacking failed: ${r.out.slice(0, 300)}`)
    const p = await findPandoc()
    const v = p && (await pandocVersion(p))
    log(v ? `Pandoc ${v} is ready.` : 'Pandoc was unpacked but does not run on this computer.')
    return Boolean(v)
  } catch (e) {
    if (abort.signal.aborted) log('Download cancelled.')
    else log(`Could not get Pandoc: ${(e as Error).message}`)
    if (tmp) fs.rm(tmp, { recursive: true, force: true }).catch(() => {})
    return false
  } finally {
    if (downloading === abort) downloading = null
  }
}

// Pandoc Lua filter: accept tracked changes, and turn Word comments into OpenTex comment lines
// (%@comment[Author, date]{commented text}: comment), which LaTeX ignores.
const FILTER = String.raw`
local function clean(s, extra)
  s = (s or ''):gsub('[\r\n]+', ' '):gsub('%%', ''):gsub('^%s+', ''):gsub('%s+$', '')
  if extra then s = s:gsub(extra, '') end
  return s
end

function Span(el)
  if el.classes:includes('insertion') or el.classes:includes('paragraph-insertion') then return el.content end
  if el.classes:includes('deletion') or el.classes:includes('paragraph-deletion') then return {} end
end

local KEEP = PANDOC_STATE and true

function Inlines(inlines)
  if not KEEP_COMMENTS then
    local out = pandoc.Inlines{}
    for _, el in ipairs(inlines) do
      if not (el.t == 'Span' and (el.classes:includes('comment-start') or el.classes:includes('comment-end'))) then out:insert(el) end
    end
    return out
  end
  local out = pandoc.Inlines{}
  local open = {}
  for _, el in ipairs(inlines) do
    if el.t == 'Span' and el.classes:includes('comment-start') then
      open[el.identifier] = { pos = #out + 1, author = el.attributes.author, date = el.attributes.date, text = pandoc.utils.stringify(el.content) }
      out:insert(pandoc.RawInline('latex', ''))
    elseif el.t == 'Span' and el.classes:includes('comment-end') then
      local c = open[el.identifier]
      if c then
        local quoted = {}
        for i = c.pos + 1, #out do quoted[#quoted + 1] = out[i] end
        local q = clean(pandoc.utils.stringify(pandoc.Inlines(quoted)), '[{}]'):sub(1, 160)
        out[c.pos] = pandoc.RawInline('latex', '\n%@comment[' .. clean(c.author, '[%],]') .. ', ' .. (c.date or ''):sub(1, 10) .. ']' ..
          (q ~= '' and ('{' .. q .. '}') or '') .. ': ' .. clean(c.text) .. '\n')
        open[el.identifier] = nil
      end
    else
      out:insert(el)
    end
  end
  for _, c in pairs(open) do
    out[c.pos] = pandoc.RawInline('latex', '\n%@comment[' .. clean(c.author, '[%],]') .. ', ' .. (c.date or ''):sub(1, 10) .. ']: ' .. clean(c.text) .. '\n')
  end
  return out
end

return {
  { Span = Span },
  { Inlines = Inlines }
}
`

export interface WordImportResult {
  ok: boolean
  folder: string
  mainFile: string
  log: string
  citations: number
  comments: number
  images: number
  unsupportedImages: string[] // EMF/WMF pictures LaTeX can't include
}

/** Create `<parent>/<name>` (adding -2, -3… if taken) and convert the Word file into it. */
export async function importWord(pandoc: string, docx: string, parent: string, keepComments: boolean): Promise<WordImportResult> {
  const name = basename(docx).replace(/\.docx$/i, '').replace(/[\\/:*?"<>|]+/g, '-').trim() || 'paper'
  let folder = join(parent, name)
  for (let i = 2; existsSync(folder); i++) folder = join(parent, `${name}-${i}`)
  await fs.mkdir(folder, { recursive: true })
  const filter = join(folder, '.opentex-import.lua')
  await fs.writeFile(filter, FILTER.replace('local KEEP = PANDOC_STATE and true', `KEEP_COMMENTS = ${keepComments ? 'true' : 'false'}`))
  let log = ''
  // 1. References embedded by Zotero / Mendeley / EndNote citation fields, if Pandoc can read them.
  let citations = 0
  let fmt = 'docx+citations'
  const bib = await run(pandoc, [docx, '-f', fmt, '-t', 'bibtex', '-o', 'refs.bib'], folder)
  if (bib.code !== 0) {
    fmt = 'docx' // older Pandoc without the citations extension
    log += bib.out
  } else {
    const text = await fs.readFile(join(folder, 'refs.bib'), 'utf8').catch(() => '')
    citations = (text.match(/^@/gm) ?? []).length
    if (!citations) await fs.rm(join(folder, 'refs.bib'), { force: true })
  }
  // 2. The document itself.
  const args = [docx, '-f', fmt, '-t', 'latex', '--standalone', '--wrap=none', '--track-changes=all', '--extract-media=.', '--lua-filter', filter, '-o', 'main.tex']
  if (citations) args.push('--natbib', '--bibliography=refs.bib')
  const r = await run(pandoc, args, folder)
  log += r.out
  await fs.rm(filter, { force: true })
  const tex = await fs.readFile(join(folder, 'main.tex'), 'utf8').catch(() => '')
  if (r.code !== 0 || !tex) return { ok: false, folder, mainFile: 'main.tex', log, citations, comments: 0, images: 0, unsupportedImages: [] }

  // 3. Lay it out like the example paper: main.tex, sections/, figures/, original/.
  const lay = restructure(tex, { source: basename(docx), citations: citations > 0 })
  await fs.mkdir(join(folder, 'figures'), { recursive: true })
  for (const [from, to] of lay.media) await fs.rename(join(folder, from), join(folder, to)).catch(() => {})
  // Pictures the text doesn't use (rare) go to figures/ under their own names.
  for (const f of await fs.readdir(join(folder, 'media')).catch(() => [] as string[])) await fs.rename(join(folder, 'media', f), join(folder, 'figures', f)).catch(() => {})
  await fs.rm(join(folder, 'media'), { recursive: true, force: true })
  for (const f of lay.files) {
    await fs.mkdir(dirname(join(folder, f.path)), { recursive: true })
    await fs.writeFile(join(folder, f.path), f.text)
  }
  await fs.mkdir(join(folder, 'original'), { recursive: true })
  await fs.copyFile(docx, join(folder, 'original', basename(docx))).catch(() => {})
  const figures = await fs.readdir(join(folder, 'figures')).catch(() => [] as string[])
  if (!figures.length) await fs.rmdir(join(folder, 'figures')).catch(() => {})
  return {
    ok: true,
    folder,
    mainFile: 'main.tex',
    log,
    citations,
    comments: lay.files.reduce((n, f) => n + (f.text.match(/^\s*%@comment\[/gm) ?? []).length, 0),
    images: figures.length,
    unsupportedImages: figures.filter((f) => /\.(emf|wmf)$/i.test(f)).map((f) => `figures/${f}`)
  }
}

// ---------- Reading a returned copy (Send to Coworker) ----------
// A Pandoc custom writer that turns a Word file into plain text for comparing a coworker's copy
// with the one sent: one line per paragraph (and table cell). Tracked insertions are kept between
// I/J markers and tracked deletions leave a D marker (each numbered into `changes`); comments leave
// K (start) and Z (end) markers numbered into `comments`; math is ⟪its TeX⟫ and a picture ⟪img⟫.
// OpenTex's line bookmarks reach it as XQOTXL<n>QX text (docx.ts: withLineMarkers).
const REVIEW_WRITER = String.raw`
local lines, cur, changes, comments, byId = {}, {}, {}, {}, {}
local joinNext = false

local function emit(s) cur[#cur + 1] = s end
local function flush()
  if joinNext then
    joinNext = false
    emit(' ')
    return
  end
  local line = table.concat(cur):gsub('[\r\n]+', ' ')
  cur = {}
  if line:find('%S') then lines[#lines + 1] = line end
end

local function has(el, c) return el.classes ~= nil and el.classes:includes(c) end
local function attr(el, k) return (el.attributes and el.attributes[k]) or '' end
local inlines, blocks

local function inline(el)
  local t = el.t
  if t == 'Str' then emit(el.text)
  elseif t == 'Space' or t == 'SoftBreak' or t == 'LineBreak' then emit(' ')
  elseif t == 'Code' then emit(el.text)
  elseif t == 'Math' then emit('⟪' .. el.text:gsub('[\r\n]+', ' '):gsub('⟫', '') .. '⟫')
  elseif t == 'RawInline' then -- nothing
  elseif t == 'Image' then emit('⟪img⟫')
  elseif t == 'Note' then emit(' ') blocks(el.content, true) emit(' ')
  elseif t == 'Quoted' then
    local q = el.quotetype == 'SingleQuote' and { '‘', '’' } or { '“', '”' }
    emit(q[1]) inlines(el.content) emit(q[2])
  elseif t == 'Span' then
    if has(el, 'insertion') then
      changes[#changes + 1] = { kind = 'ins', author = attr(el, 'author'), date = attr(el, 'date') }
      local k = #changes - 1
      emit('XQOTXI' .. k .. 'QX') inlines(el.content) emit('XQOTXJ' .. k .. 'QX')
    elseif has(el, 'deletion') then
      changes[#changes + 1] = { kind = 'del', author = attr(el, 'author'), date = attr(el, 'date'), text = pandoc.utils.stringify(el.content) }
      emit('XQOTXD' .. (#changes - 1) .. 'QX')
    elseif has(el, 'paragraph-insertion') then -- the paragraph is already split
    elseif has(el, 'paragraph-deletion') then joinNext = true
    elseif has(el, 'comment-start') then
      local id = attr(el, 'comment-id')
      if id == '' then id = el.identifier end
      comments[#comments + 1] = { id = id, author = attr(el, 'author'), date = attr(el, 'date'), text = pandoc.utils.stringify(el.content) }
      byId[id] = #comments - 1
      emit('XQOTXK' .. (#comments - 1) .. 'QX')
    elseif has(el, 'comment-end') then
      local id = attr(el, 'comment-id')
      if id == '' then id = el.identifier end
      if byId[id] then emit('XQOTXZ' .. byId[id] .. 'QX') end
      inlines(el.content) -- a reply's end can sit inside its parent's
    else inlines(el.content) end
  elseif el.content then inlines(el.content)
  end
end

inlines = function(list) for _, el in ipairs(list) do inline(el) end end

local function rows(list)
  for _, row in ipairs(list or {}) do
    for _, cell in ipairs(row.cells) do blocks(cell.contents) end
  end
end

local function block(b, inNote)
  local t = b.t
  local function stop() if not inNote then flush() end end
  if t == 'Para' or t == 'Plain' or t == 'Header' then inlines(b.content) stop()
  elseif t == 'LineBlock' then for _, l in ipairs(b.content) do inlines(l) emit(' ') end stop()
  elseif t == 'CodeBlock' then emit(b.text) stop()
  elseif t == 'BlockQuote' or t == 'Div' then blocks(b.content, inNote)
  elseif t == 'BulletList' or t == 'OrderedList' then for _, item in ipairs(b.content) do blocks(item, inNote) end
  elseif t == 'DefinitionList' then
    for _, item in ipairs(b.content) do
      inlines(item[1]) stop()
      for _, def in ipairs(item[2]) do blocks(def, inNote) end
    end
  elseif t == 'Figure' then blocks(b.content, inNote) blocks(b.caption.long or {}, inNote)
  elseif t == 'Table' then
    blocks(b.caption.long or {}, inNote)
    rows(b.head and b.head.rows)
    for _, body in ipairs(b.bodies or {}) do rows(body.head) rows(body.body) end
    rows(b.foot and b.foot.rows)
  end
  if inNote then emit(' ') end
end

blocks = function(list, inNote) for _, b in ipairs(list) do block(b, inNote) end end

-- The title, authors, date and abstract, which Pandoc's Word reader keeps as metadata.
local function meta(v)
  local ty = pandoc.utils.type(v)
  if ty == 'Inlines' then inlines(v) flush()
  elseif ty == 'Blocks' then blocks(v)
  elseif ty == 'List' then for _, x in ipairs(v) do meta(x) end
  elseif ty == 'string' then emit(v) flush()
  end
end

local function json(v)
  local t = type(v)
  if t == 'string' then
    return '"' .. v:gsub('[%c"\\]', function(c)
      if c == '"' then return '\\"' elseif c == '\\' then return '\\\\' elseif c == '\n' then return '\\n' elseif c == '\t' then return '\\t' end
      return string.format('\\u%04x', c:byte())
    end) .. '"'
  elseif t == 'number' then return tostring(v)
  elseif t == 'boolean' then return v and 'true' or 'false'
  elseif t == 'table' then
    if #v > 0 or next(v) == nil then
      local parts = {}
      for i = 1, #v do parts[i] = json(v[i]) end
      return '[' .. table.concat(parts, ',') .. ']'
    end
    local parts = {}
    for k, x in pairs(v) do parts[#parts + 1] = json(tostring(k)) .. ':' .. json(x) end
    return '{' .. table.concat(parts, ',') .. '}'
  end
  return 'null'
end

function Writer(doc, opts)
  for _, key in ipairs({ 'title', 'subtitle', 'author', 'date', 'abstract' }) do
    if doc.meta[key] then meta(doc.meta[key]) end
  end
  blocks(doc.blocks)
  joinNext = false
  flush()
  return json({ lines = lines, changes = changes, comments = comments })
end
`

/** A Word file as review text (see REVIEW_WRITER). The file should already have its line bookmarks turned into markers. */
export async function convertForReview(pandoc: string, docx: string, workDir: string): Promise<{ ok: true; doc: ReviewText } | { ok: false; log: string }> {
  const writer = join(workDir, 'opentex-review.lua')
  if (!existsSync(writer)) await fs.writeFile(writer, REVIEW_WRITER)
  const out = join(workDir, `${basename(docx)}.json`)
  const r = await run(pandoc, [docx, '-f', 'docx', '--track-changes=all', '-t', writer, '-o', out], workDir)
  const text = r.code === 0 ? await fs.readFile(out, 'utf8').catch(() => '') : ''
  try {
    const d = JSON.parse(text) as Partial<ReviewText>
    const list = <T>(v: unknown): T[] => (Array.isArray(v) ? (v as T[]) : [])
    return { ok: true, doc: { lines: list<string>(d.lines).map(String), changes: list(d.changes), comments: list(d.comments) } }
  } catch {
    return { ok: false, log: r.out || 'Pandoc produced nothing.' }
  }
}
