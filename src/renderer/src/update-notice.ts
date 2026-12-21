// The update notice in the status bar, and Help → Check for Updates…. The main process does the
// checking, downloading and installing (src/main/updates.ts). Nothing downloads until the user
// clicks Install; the new version then replaces this one when OpenTex quits, or straight away with
// Restart Now. Where OpenTex can't replace itself, the notice offers Download (the release page).
import './update-notice.css'
import { esc } from './apphost'

interface UpdateInfo {
  version: string
  url: string
  canInstall: boolean
  ready: boolean
}
type UpdateCheck = { status: 'newer'; current: string; info: UpdateInfo } | { status: 'latest'; current: string } | { status: 'offline'; current: string }
type InstallResult = { ok: true } | { ok: false; error: string }

export interface UpdateApi {
  updatePending: () => Promise<UpdateInfo | null>
  checkUpdates: () => Promise<UpdateCheck>
  skipUpdate: (version: string) => Promise<void>
  downloadUpdate: () => Promise<void>
  installUpdate: () => Promise<InstallResult>
  restartToUpdate: () => Promise<boolean>
  onUpdateAvailable: (fn: (info: UpdateInfo | null) => void) => void
  onUpdateProgress: (fn: (p: { version: string; percent: number }) => void) => void
}

type Ask = (message: string, buttons: string[], primary?: number) => Promise<number>

type State =
  | { kind: 'hidden' }
  | { kind: 'available'; info: UpdateInfo }
  | { kind: 'downloading'; info: UpdateInfo; percent: number }
  | { kind: 'ready'; info: UpdateInfo }
  | { kind: 'failed'; info: UpdateInfo; error: string }

const KEPT = 'Your projects and settings are kept.'

/** Add the (hidden) notice to the status bar and start listening. Returns the Help-menu check. */
export function setupUpdateNotice(api: UpdateApi, ask: Ask): { checkNow: () => Promise<void> } {
  const el = document.createElement('span')
  el.id = 'st-update'
  el.className = 'hidden'
  const bar = document.querySelector('.statusbar')
  const spacer = bar?.querySelector('.spacer')
  if (spacer) spacer.after(el)
  else bar?.append(el)

  let state: State = { kind: 'hidden' }
  const btn = (what: string, label: string, title = ''): string => `<button class="link${what === 'close' ? ' upd-x' : ''}" data-upd="${what}" title="${esc(title)}">${label}</button>`
  const close = btn('close', '×', 'Hide until next time')

  const render = (): void => {
    el.classList.toggle('hidden', state.kind === 'hidden')
    if (state.kind === 'hidden') return
    const v = esc(state.info.version)
    const text = (t: string): string => `<span class="upd-text">${t}</span>`
    if (state.kind === 'available') {
      const get = state.info.canInstall
        ? btn('install', 'Install', `Download OpenTex ${v} and install it when you restart. ${KEPT}`)
        : btn('download', 'Download', `Opens the release page in your browser. Install it the same way you installed OpenTex. ${KEPT}`)
      el.innerHTML = `${text(`OpenTex ${v} is available`)} — ${get}${btn('skip', 'Skip this version')}${close}`
      el.title = ''
    } else if (state.kind === 'downloading') {
      el.innerHTML = `${text(`Downloading OpenTex ${v}…`)}<span class="upd-pct">${state.percent}%</span>`
      el.title = 'You can keep working while it downloads.'
    } else if (state.kind === 'ready') {
      el.innerHTML = `${text(`OpenTex ${v} is ready`)} — ${btn('restart', 'Restart now', `Quit and open OpenTex ${v}. You’ll be asked about unsaved changes first.`)}${close}`
      el.title = `OpenTex ${v} installs the next time you quit OpenTex. ${KEPT}`
    } else {
      el.innerHTML = `${text('The update didn’t install')} — ${btn('download', 'Download instead', state.error)}${close}`
      el.title = state.error
    }
  }
  const set = (s: State): void => {
    state = s
    render()
  }
  const fromInfo = (info: UpdateInfo | null): State => (!info ? { kind: 'hidden' } : info.ready ? { kind: 'ready', info } : { kind: 'available', info })

  /** Download and stage the update, showing progress here. Returns whether it's ready. */
  const install = async (info: UpdateInfo): Promise<boolean> => {
    set({ kind: 'downloading', info, percent: 0 })
    const r = await api.installUpdate()
    if (r.ok) {
      set({ kind: 'ready', info: { ...info, ready: true } })
      return true
    }
    set({ kind: 'failed', info, error: r.error })
    return false
  }

  el.addEventListener('click', async (e) => {
    const what = (e.target as HTMLElement).closest<HTMLButtonElement>('[data-upd]')?.dataset.upd
    if (!what || state.kind === 'hidden') return
    const info = state.info
    if (what === 'install') await install(info)
    else if (what === 'restart') await api.restartToUpdate()
    else if (what === 'download') {
      await api.downloadUpdate()
      set({ kind: 'hidden' })
    } else if (what === 'skip') {
      await api.skipUpdate(info.version)
      set({ kind: 'hidden' })
    } else if (what === 'close') set({ kind: 'hidden' })
  })

  api.onUpdateAvailable((info) => {
    // Another window may have started the download; keep showing progress until it's ready.
    if (state.kind === 'downloading' && info && !info.ready) return
    set(fromInfo(info))
  })
  api.onUpdateProgress(({ version, percent }) => {
    if (state.kind === 'hidden' || state.kind === 'ready' || percent >= 100) return
    if (state.info.version === version) set({ kind: 'downloading', info: state.info, percent })
  })
  api.updatePending().then((info) => state.kind === 'hidden' && set(fromInfo(info)), () => {})

  const checkNow = async (): Promise<void> => {
    if (state.kind === 'downloading') {
      await ask(`OpenTex ${state.info.version} is downloading (${state.percent}%). You can keep working; the status bar says when it’s ready.`, ['OK'])
      return
    }
    const r = await api.checkUpdates()
    if (r.status === 'offline') {
      await ask('Couldn’t reach GitHub to check for updates. Check your internet connection and try again later.', ['OK'])
      return
    }
    if (r.status === 'latest') {
      set({ kind: 'hidden' })
      await ask(`You have the latest version of OpenTex (${r.current}).`, ['OK'])
      return
    }
    const { info, current } = r
    if (info.ready) {
      set({ kind: 'ready', info })
      if ((await ask(`OpenTex ${info.version} is downloaded and installs when you quit OpenTex. ${KEPT}`, ['Restart Now', 'Later'])) === 0) await api.restartToUpdate()
      return
    }
    if (info.canInstall) {
      const c = await ask(`OpenTex ${info.version} is available (you have ${current}). OpenTex downloads it and restarts; you’ll be asked about unsaved changes first. ${KEPT}`, [
        'Install and Restart',
        'Skip This Version',
        'Later'
      ])
      if (c === 0) {
        if (await install(info)) await api.restartToUpdate()
        else if (state.kind === 'failed') {
          const d = await ask(`The update didn’t install: ${state.error}`, ['Download Instead', 'OK'])
          if (d === 0) await api.downloadUpdate()
        }
        return
      }
      if (c === 1) await api.skipUpdate(info.version)
      set(c === 1 ? { kind: 'hidden' } : { kind: 'available', info })
      return
    }
    const c = await ask(
      `OpenTex ${info.version} is available (you have ${current}). Download opens the release page in your browser. Install it the same way you installed OpenTex. ${KEPT}`,
      ['Download', 'Skip This Version', 'Later']
    )
    if (c === 0) await api.downloadUpdate()
    if (c === 1) await api.skipUpdate(info.version)
    set(c === 2 || c === -1 ? { kind: 'available', info } : { kind: 'hidden' })
  }
  return { checkNow }
}
