import { describe, expect, it } from 'vitest'
import { execFileSync } from 'child_process'
import { mkdtempSync, mkdirSync, existsSync, readFileSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { digestMatches, linuxSwapScript, macBundleOf, macSwapBlocked, macSwapScript, pickAsset, sha256File, shq, type ReleaseAsset } from './update-core'

const D = 'sha256:' + 'a'.repeat(64)
const asset = (name: string, digest = D): ReleaseAsset => ({ name, url: `https://github.com/AustinHouston/OpenTex/releases/download/v1.0.0/${name}`, size: 1, digest })
const ALL = [
  'OpenTex-mac-apple-silicon.zip',
  'OpenTex-mac-apple-silicon.dmg',
  'OpenTex-mac-intel.zip',
  'OpenTex-windows-setup.exe',
  'OpenTex-windows-portable.zip',
  'OpenTex-linux.AppImage'
].map((n) => asset(n))

describe('pickAsset', () => {
  it('picks the zip for each Mac chip', () => {
    expect(pickAsset('darwin', 'arm64', ALL, {})?.name).toBe('OpenTex-mac-apple-silicon.zip')
    expect(pickAsset('darwin', 'x64', ALL, {})?.name).toBe('OpenTex-mac-intel.zip')
  })
  it('updates Windows only when the setup program installed it', () => {
    expect(pickAsset('win32', 'x64', ALL, { installedBySetup: true })?.name).toBe('OpenTex-windows-setup.exe')
    expect(pickAsset('win32', 'x64', ALL, { installedBySetup: false })).toBeNull()
  })
  it('updates Linux only when running as an AppImage', () => {
    expect(pickAsset('linux', 'x64', ALL, { appImage: '/home/a/OpenTex.AppImage' })?.name).toBe('OpenTex-linux.AppImage')
    expect(pickAsset('linux', 'x64', ALL, {})).toBeNull()
  })
  it('refuses a file without a SHA-256 digest, or a missing file', () => {
    expect(pickAsset('darwin', 'arm64', [asset('OpenTex-mac-apple-silicon.zip', '')], {})).toBeNull()
    expect(pickAsset('darwin', 'arm64', [], {})).toBeNull()
    expect(pickAsset('freebsd', 'x64', ALL, {})).toBeNull()
  })
})

describe('Mac app location', () => {
  it('finds the bundle from the executable', () => {
    expect(macBundleOf('/Applications/OpenTex.app/Contents/MacOS/OpenTex')).toBe('/Applications/OpenTex.app')
    expect(macBundleOf('/usr/local/bin/electron')).toBeNull()
  })
  it('refuses the disk image and translocated copies', () => {
    expect(macSwapBlocked('/Applications/OpenTex.app')).toBeNull()
    expect(macSwapBlocked('/Users/a/Applications/OpenTex.app')).toBeNull()
    expect(macSwapBlocked('/Volumes/OpenTex/OpenTex.app')).toMatch(/disk image/)
    expect(macSwapBlocked('/private/var/folders/x/AppTranslocation/ABC/d/OpenTex.app')).toMatch(/temporary/)
  })
})

describe('checksum', () => {
  it('hashes a file and compares it to GitHub’s digest', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'otx-upd-'))
    const f = join(dir, 'x')
    writeFileSync(f, 'hello')
    const hex = await sha256File(f)
    expect(hex).toBe('2cf24dba5fb0a30e26e83b2ac5b9e29e1b161e5c1fa7425e73043362938b9824')
    expect(digestMatches(`sha256:${hex.toUpperCase()}`, hex)).toBe(true)
    expect(digestMatches(D, hex)).toBe(false)
  })
})

describe('swap scripts', () => {
  it('quotes paths for the shell', () => {
    expect(shq("it's here")).toBe(`'it'\\''s here'`)
  })
  it('swaps a Mac bundle, removes the staging folder, and only relaunches when asked', () => {
    const root = mkdtempSync(join(tmpdir(), "otx upd '"))
    const app = join(root, 'Apps', 'OpenTex.app')
    const dir = join(root, 'stage')
    const next = join(dir, 'unpacked', 'OpenTex.app')
    mkdirSync(app, { recursive: true })
    mkdirSync(next, { recursive: true })
    writeFileSync(join(app, 'v'), 'old')
    writeFileSync(join(next, 'v'), 'new')
    const script = macSwapScript({ pid: 999999, app, next, dir, relaunch: false })
    expect(script).not.toContain('open ')
    execFileSync('/bin/sh', ['-c', script])
    expect(readFileSync(join(app, 'v'), 'utf8')).toBe('new')
    expect(existsSync(dir)).toBe(false)
    expect(macSwapScript({ pid: 1, app, next, dir, relaunch: true })).toContain('open "$APP"')
  })
  it('puts the old Mac bundle back if the new one is missing', () => {
    const root = mkdtempSync(join(tmpdir(), 'otx-upd-'))
    const app = join(root, 'OpenTex.app')
    const dir = join(root, 'stage')
    mkdirSync(app)
    mkdirSync(dir)
    writeFileSync(join(app, 'v'), 'old')
    execFileSync('/bin/sh', ['-c', macSwapScript({ pid: 999999, app, next: join(dir, 'missing.app'), dir, relaunch: false })])
    expect(readFileSync(join(app, 'v'), 'utf8')).toBe('old')
  })
  it('moves the new AppImage over the old one', () => {
    const root = mkdtempSync(join(tmpdir(), 'otx-upd-'))
    const appImage = join(root, 'OpenTex.AppImage')
    writeFileSync(appImage, 'old')
    writeFileSync(`${appImage}.new`, 'new')
    execFileSync('/bin/sh', ['-c', linuxSwapScript({ pid: 999999, appImage, next: `${appImage}.new`, relaunch: false })])
    expect(readFileSync(appImage, 'utf8')).toBe('new')
    expect(existsSync(`${appImage}.new`)).toBe(false)
  })
})
