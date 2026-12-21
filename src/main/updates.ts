// Updates. Once a day at most, OpenTex asks GitHub for the latest release and, if it is newer,
// says so in the status bar. Nothing is downloaded until the user clicks Install (that suits
// computers where only IT installs software). Install downloads the release file for this computer,
// checks it against GitHub's SHA-256, and stages it; the new version replaces this one when OpenTex
// quits (Restart Now quits straight away and opens the new one). Where OpenTex can't replace itself
// (the Windows portable zip, a Mac app still on the disk image, a development build), the notice
// offers Download instead, which opens the release page. The pure parts are in update-core.ts.
import { app, BrowserWindow, ipcMain, net, shell } from 'electron'
import { execFile, spawn } from 'child_process'
import { createHash } from 'crypto'
import { constants, createWriteStream, existsSync, mkdirSync, writeFileSync } from 'fs'
import { access, chmod, copyFile, mkdir, rm } from 'fs/promises'
import { once } from 'events'
import { dirname, join } from 'path'
import { promisify } from 'util'
import { loadSettings, saveSettings } from './settings'
import { digestMatches, linuxSwapScript, macBundleOf, macSwapBlocked, macSwapScript, pickAsset, type ReleaseAsset } from './update-core'

const run = promisify(execFile)
const REPO = 'https://github.com/AustinHouston/OpenTex'
const LATEST = 'https://api.github.com/repos/AustinHouston/OpenTex/releases/latest'
const DAY = 24 * 60 * 60 * 1000

export interface UpdateInfo {
  version: string // e.g. '0.4.0'
  url: string // the release page
  canInstall: boolean // OpenTex can download and install it itself; otherwise the user downloads it
  ready: boolean // downloaded and checked: it installs when OpenTex quits
}

export type UpdateCheck = { status: 'newer'; current: string; info: UpdateInfo } | { status: 'latest'; current: string } | { status: 'offline'; current: string }

/** The running version. OPENTEX_FAKE_VERSION is for testing the notice only. */
const currentVersion = (): string => process.env.OPENTEX_FAKE_VERSION || app.getVersion()

/** Compare two versions like 1.2.3 or v1.2.3-beta.1 (semver rules). Returns <0, 0 or >0. */
export function compareVersions(a: string, b: string): number {
  const parse = (v: string): { nums: number[]; pre: string[] } | null => {
    const m = v.trim().replace(/^v/i, '').match(/^(\d+)(?:\.(\d+))?(?:\.(\d+))?(?:-([0-9A-Za-z.-]+))?(?:\+.*)?$/)
    return m ? { nums: [Number(m[1]), Number(m[2] ?? 0), Number(m[3] ?? 0)], pre: m[4] ? m[4].split('.') : [] } : null
  }
  const x = parse(a)
  const y = parse(b)
  if (!x || !y) return 0
  for (let i = 0; i < 3; i++) if (x.nums[i] !== y.nums[i]) return x.nums[i] - y.nums[i]
  // A release is newer than its pre-releases (1.0.0 > 1.0.0-beta).
  if (!x.pre.length || !y.pre.length) return y.pre.length - x.pre.length
  for (let i = 0; i < Math.max(x.pre.length, y.pre.length); i++) {
    const p = x.pre[i]
    const q = y.pre[i]
    if (p === undefined) return -1
    if (q === undefined) return 1
    const pn = /^\d+$/.test(p)
    const qn = /^\d+$/.test(q)
    if (pn && qn && Number(p) !== Number(q)) return Number(p) - Number(q)
    if (pn !== qn) return pn ? -1 : 1
    if (p !== q) return p < q ? -1 : 1
  }
  return 0
}

interface Release {
  version: string
  url: string
  assets: ReleaseAsset[]
}

/** Ask GitHub for the latest release. Never throws; gives up after 5 seconds. */
async function fetchLatest(): Promise<Release | null> {
  const timeout = new Promise<null>((done) => setTimeout(() => done(null), 5000))
  try {
    const get = async (): Promise<unknown> => {
      const res = await net.fetch(LATEST, {
        headers: { 'User-Agent': 'OpenTex-update-check', Accept: 'application/vnd.github+json' },
        signal: AbortSignal.timeout(5000)
      })
      return res.ok ? res.json() : null
    }
    const j = (await Promise.race([get(), timeout])) as { tag_name?: unknown; html_url?: unknown; draft?: unknown; prerelease?: unknown; assets?: unknown }
    if (!j || typeof j.tag_name !== 'string' || j.draft || j.prerelease) return null
    const url = typeof j.html_url === 'string' && j.html_url.startsWith(`${REPO}/`) ? j.html_url : `${REPO}/releases/latest`
    const assets: ReleaseAsset[] = []
    for (const a of Array.isArray(j.assets) ? (j.assets as Record<string, unknown>[]) : []) {
      const dl = a.browser_download_url
      // Only files from this repository's releases.
      if (typeof a.name !== 'string' || typeof dl !== 'string' || !dl.startsWith(`${REPO}/releases/download/`)) continue
      assets.push({ name: a.name, url: dl, size: Number(a.size) || 0, digest: typeof a.digest === 'string' ? a.digest : '' })
    }
    return { version: j.tag_name.replace(/^v/i, ''), url, assets }
  } catch {
    return null
  }
}

// ---------- Can this copy update itself? ----------

/** The release file that updates this copy in place, or null if it has to be downloaded by hand. */
async function installableAsset(r: Release): Promise<ReleaseAsset | null> {
  if (!app.isPackaged) return null // npm run dev
  const asset = pickAsset(process.platform, process.arch, r.assets, {
    installedBySetup: process.platform === 'win32' && existsSync(join(dirname(process.execPath), 'Uninstall OpenTex.exe')),
    appImage: process.env.APPIMAGE
  })
  if (!asset) return null
  try {
    if (process.platform === 'darwin') {
      const bundle = macBundleOf(process.execPath)
      if (!bundle || macSwapBlocked(bundle)) return null
      await access(dirname(bundle), constants.W_OK)
      await access(bundle, constants.W_OK)
    }
    if (process.platform === 'linux') await access(dirname(process.env.APPIMAGE!), constants.W_OK)
  } catch {
    return null // e.g. installed by an administrator in a folder this user can't change
  }
  return asset
}

// ---------- State ----------

let found: Release | null = null // a newer release found this session
let foundAsset: ReleaseAsset | null = null // …and the file that installs it here, if any

interface Staged {
  version: string
  file: string // Mac: the new OpenTex.app; Windows: setup.exe; Linux: the new AppImage beside the old one
  dir: string // the staging folder
}
let staged: Staged | null = null
let relaunch = false // Restart Now was chosen: open the new version after installing it
let installing: Promise<{ ok: true } | { ok: false; error: string }> | null = null

const stagingRoot = (): string => join(app.getPath('temp'), 'opentex-update')

const infoOf = (r: Release): UpdateInfo => ({ version: r.version, url: r.url, canInstall: !!foundAsset, ready: staged?.version === r.version })

async function check(): Promise<UpdateCheck> {
  const current = currentVersion()
  const latest = await fetchLatest()
  if (!latest) return { status: 'offline', current }
  await saveSettings({ lastUpdateCheck: Date.now() }).catch(() => {})
  if (compareVersions(latest.version, current) > 0) {
    found = latest
    foundAsset = await installableAsset(latest)
    return { status: 'newer', current, info: infoOf(latest) }
  }
  found = null
  foundAsset = null
  return { status: 'latest', current }
}

/** The notice to show, unless the user skipped that version or turned checking off. */
async function pending(): Promise<UpdateInfo | null> {
  if (!found) return null
  if (staged?.version === found.version) return infoOf(found) // downloaded: always say so
  const s = await loadSettings()
  return s.checkForUpdates && s.skippedVersion !== found.version ? infoOf(found) : null
}

const broadcast = (channel: string, ...args: unknown[]): void => {
  for (const w of BrowserWindow.getAllWindows()) if (!w.isDestroyed()) w.webContents.send(channel, ...args)
}

// ---------- Download and stage ----------

/** Download a release file to `file`, reporting progress, and check it against GitHub's SHA-256. */
async function download(asset: ReleaseAsset, file: string, version: string): Promise<void> {
  const res = await net.fetch(asset.url, { headers: { 'User-Agent': 'OpenTex-updater' } })
  if (!res.ok || !res.body) throw new Error(`GitHub answered ${res.status}.`)
  const total = Number(res.headers.get('content-length')) || asset.size
  const hash = createHash('sha256')
  const out = createWriteStream(file)
  const reader = res.body.getReader()
  let got = 0
  let shown = -1
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      hash.update(value)
      got += value.length
      if (!out.write(value)) await once(out, 'drain')
      const pct = total ? Math.min(99, Math.floor((got / total) * 100)) : 0
      if (pct !== shown) broadcast('update:progress', { version, percent: (shown = pct) })
    }
  } finally {
    await new Promise<void>((done) => out.end(done))
  }
  if (!digestMatches(asset.digest, hash.digest('hex'))) {
    await rm(file, { force: true })
    throw new Error('The download didn’t match the checksum GitHub published, so it was thrown away.')
  }
}

/** Download, check and stage the update found this session. Never throws. */
async function install(): Promise<{ ok: true } | { ok: false; error: string }> {
  const r = found
  const asset = foundAsset
  if (!r || !asset) return { ok: false, error: 'There is no update to install.' }
  if (staged?.version === r.version) return { ok: true }
  const dir = join(stagingRoot(), r.version)
  try {
    await rm(dir, { recursive: true, force: true })
    await mkdir(dir, { recursive: true })
    const file = join(dir, asset.name)
    await download(asset, file, r.version)
    if (process.platform === 'darwin') {
      const unpacked = join(dir, 'unpacked')
      await run('ditto', ['-x', '-k', file, unpacked])
      await rm(file, { force: true })
      const next = join(unpacked, 'OpenTex.app')
      if (!existsSync(next)) throw new Error('The download didn’t contain OpenTex.app.')
      await run('codesign', ['--verify', '--deep', '--strict', next])
      const { stdout } = await run('plutil', ['-extract', 'CFBundleShortVersionString', 'raw', '-o', '-', join(next, 'Contents', 'Info.plist')])
      if (stdout.trim() !== r.version) throw new Error(`The download is version ${stdout.trim()}, not ${r.version}.`)
      staged = { version: r.version, file: next, dir }
    } else if (process.platform === 'linux') {
      // Put it beside the running AppImage now, so a permissions problem shows up before quitting.
      const next = `${process.env.APPIMAGE}.new`
      await copyFile(file, next)
      await chmod(next, 0o755)
      await rm(dir, { recursive: true, force: true })
      staged = { version: r.version, file: next, dir }
    } else {
      staged = { version: r.version, file, dir }
    }
    broadcast('update:progress', { version: r.version, percent: 100 })
    broadcast('update:available', infoOf(r))
    return { ok: true }
  } catch (e) {
    await rm(dir, { recursive: true, force: true }).catch(() => {})
    const msg = e instanceof Error ? e.message : String(e)
    console.error('[opentex] update failed:', msg)
    return { ok: false, error: msg }
  }
}

// ---------- Apply when OpenTex quits ----------

/** Start the helper that swaps the new version in once this process has exited. */
function applyStaged(): void {
  const s = staged
  if (!s) return
  staged = null
  try {
    if (process.platform === 'win32') {
      // electron-builder's one-click installer: /S is silent, --updated keeps it quiet about the
      // running app, --force-run opens OpenTex when it's done.
      const args = ['/S', '--updated', ...(relaunch ? ['--force-run'] : [])]
      spawn(s.file, args, { detached: true, stdio: 'ignore' }).unref()
      return
    }
    const script =
      process.platform === 'darwin'
        ? macSwapScript({ pid: process.pid, app: macBundleOf(process.execPath)!, next: s.file, dir: s.dir, relaunch })
        : linuxSwapScript({ pid: process.pid, appImage: process.env.APPIMAGE!, next: s.file, relaunch })
    // The helper lives in the staging folder, which the next start clears.
    const sh = join(stagingRoot(), `apply-${process.pid}.sh`)
    mkdirSync(stagingRoot(), { recursive: true })
    writeFileSync(sh, script, { mode: 0o755 })
    spawn('/bin/sh', [sh], { detached: true, stdio: 'ignore' }).unref()
  } catch (e) {
    console.error('[opentex] could not start the update:', e)
  }
}

/** On startup: clear what an earlier update left behind. */
async function cleanUp(): Promise<void> {
  await rm(stagingRoot(), { recursive: true, force: true }).catch(() => {})
  if (process.env.APPIMAGE) await rm(`${process.env.APPIMAGE}.new`, { force: true }).catch(() => {})
}

/** On startup: check in the background, at most once a day. Failures are ignored. */
export async function checkForUpdatesInBackground(): Promise<void> {
  try {
    await cleanUp()
    const s = await loadSettings()
    if (!s.checkForUpdates || Date.now() - (s.lastUpdateCheck || 0) < DAY) return
    const r = await check()
    const show = r.status === 'newer' ? await pending() : null
    if (show) broadcast('update:available', show)
  } catch {
    /* never bother the user about a failed check */
  }
}

export function registerUpdateIpc(): void {
  // A window that opens later asks whether there's a notice to show.
  ipcMain.handle('update:pending', () => pending())
  // Help → Check for Updates…: always check now, and report the result.
  ipcMain.handle('update:check', async () => {
    const r = await check()
    if (r.status === 'latest') broadcast('update:available', null)
    return r
  })
  ipcMain.handle('update:skip', async (_e, version: string) => {
    await saveSettings({ skippedVersion: String(version) })
    broadcast('update:available', null)
  })
  // The browser route: open the release page.
  ipcMain.handle('update:download', async () => {
    await shell.openExternal(found?.url ?? `${REPO}/releases/latest`)
  })
  // Install: download, check and stage it. Two windows asking at once share one download.
  ipcMain.handle('update:install', () => (installing ??= install().finally(() => (installing = null))))
  // Restart Now: quit as usual (windows ask about unsaved work first), then open the new version.
  ipcMain.handle('update:restart', () => {
    if (!staged) return false
    relaunch = true
    setImmediate(() => app.quit())
    return true
  })
  // Cancel on an unsaved-work question stops the quit; the update stays for the next one.
  ipcMain.on('app:close-cancel', () => (relaunch = false))
  app.on('will-quit', applyStaged)
}
