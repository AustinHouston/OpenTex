// The parts of the in-app updater that don't need Electron (src/main/updates.ts): which release
// file fits this computer, where a Mac app may be replaced, checking a download against GitHub's
// checksum, and the small shell scripts that swap the app in once OpenTex has quit.
import { createHash } from 'crypto'
import { createReadStream } from 'fs'

/** A file attached to a GitHub release. digest is GitHub's 'sha256:<hex>'. */
export interface ReleaseAsset {
  name: string
  url: string
  size: number
  digest: string
}

/** How this copy of OpenTex was installed, as far as updating it is concerned. */
export interface InstallKind {
  /** Windows: installed by OpenTex-windows-setup.exe (there's an uninstaller next to the app). */
  installedBySetup?: boolean
  /** Linux: the path of the running AppImage ($APPIMAGE), if it is one. */
  appImage?: string
}

/** The release file that updates this computer in place, or null (then the user downloads it by hand). */
export function pickAsset(platform: string, arch: string, assets: ReleaseAsset[], how: InstallKind): ReleaseAsset | null {
  let name: string | null = null
  if (platform === 'darwin') name = arch === 'arm64' ? 'OpenTex-mac-apple-silicon.zip' : arch === 'x64' ? 'OpenTex-mac-intel.zip' : null
  else if (platform === 'win32') name = how.installedBySetup ? 'OpenTex-windows-setup.exe' : null
  else if (platform === 'linux') name = how.appImage ? 'OpenTex-linux.AppImage' : null
  const a = name ? assets.find((x) => x.name === name) : undefined
  return a && /^sha256:[0-9a-f]{64}$/i.test(a.digest) ? a : null
}

/** The .app bundle that holds this executable (…/OpenTex.app/Contents/MacOS/OpenTex), or null. */
export function macBundleOf(execPath: string): string | null {
  const m = execPath.match(/^(.*?\.app)\/Contents\/MacOS\/[^/]+$/)
  return m ? m[1] : null
}

/** Why a Mac app can't be replaced where it is, or null if it can (permissions are checked separately). */
export function macSwapBlocked(bundle: string): string | null {
  // macOS runs apps opened straight from Downloads from a hidden read-only copy ("App Translocation").
  if (bundle.includes('/AppTranslocation/')) return 'OpenTex is running from a temporary location. Move it to your Applications folder first.'
  if (bundle.startsWith('/Volumes/')) return 'OpenTex is running from the disk image. Drag it to your Applications folder first.'
  return null
}

/** The SHA-256 of a file, as lowercase hex. */
export function sha256File(path: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const h = createHash('sha256')
    createReadStream(path)
      .on('data', (d) => h.update(d))
      .on('error', reject)
      .on('end', () => resolve(h.digest('hex')))
  })
}

/** Does a hex SHA-256 match GitHub's 'sha256:<hex>' digest? */
export const digestMatches = (digest: string, hex: string): boolean => digest.toLowerCase() === `sha256:${hex.toLowerCase()}`

/** Quote a string for /bin/sh. */
export const shq = (s: string): string => `'${s.replace(/'/g, `'\\''`)}'`

// Wait (up to a minute) for OpenTex to exit before touching its files.
const waitFor = (pid: number): string => `i=0
while kill -0 ${pid} 2>/dev/null; do
  sleep 0.2; i=$((i+1))
  if [ $i -gt 300 ]; then exit 1; fi
done`

/**
 * Mac: replace the app bundle with the new one, then (if asked) open it. If the new one can't be
 * moved in, the old one is put back. `dir` is the staging folder, removed at the end.
 */
export function macSwapScript(o: { pid: number; app: string; next: string; dir: string; relaunch: boolean }): string {
  const old = `${o.dir}/previous.app`
  return `#!/bin/sh
${waitFor(o.pid)}
APP=${shq(o.app)}
if mv "$APP" ${shq(old)}; then
  if mv ${shq(o.next)} "$APP"; then rm -rf ${shq(old)}; else mv ${shq(old)} "$APP"; fi
fi
${o.relaunch ? 'open "$APP"' : ':'}
rm -rf ${shq(o.dir)}
`
}

/** Linux: move the new AppImage (already beside the old one) over it, then (if asked) start it. */
export function linuxSwapScript(o: { pid: number; appImage: string; next: string; relaunch: boolean }): string {
  return `#!/bin/sh
${waitFor(o.pid)}
mv -f ${shq(o.next)} ${shq(o.appImage)} || exit 1
${o.relaunch ? `nohup ${shq(o.appImage)} >/dev/null 2>&1 &` : ':'}
`
}
