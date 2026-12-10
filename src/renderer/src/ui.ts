// Small dialog helpers (Electron has no window.prompt).

const modal = (): HTMLDialogElement => document.getElementById('modal') as HTMLDialogElement

const esc = (s: string): string => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!)

/**
 * Run fn once when the dialog really closes. The close event comes a moment after close(): when
 * one dialog follows another in the shared #modal (a summary after a progress dialog), the first
 * one's event arrives after the second has opened, and must not count as closing it.
 */
export function whenClosed(d: HTMLDialogElement, fn: () => void): void {
  const onClose = (): void => {
    if (d.open) return
    d.removeEventListener('close', onClose)
    fn()
  }
  d.addEventListener('close', onClose)
}

/** Show a message with buttons; resolves to the chosen button's index, or -1 on Escape. */
export function ask(message: string, buttons: string[], primary = 0): Promise<number> {
  const d = modal()
  d.innerHTML = `<div class="modal-body"><p>${esc(message)}</p></div><div class="modal-actions">${buttons
    .map((b, i) => `<button data-i="${i}" class="${i === primary ? 'primary' : ''}">${esc(b)}</button>`)
    .join('')}</div>`
  return new Promise((resolve) => {
    let result = -1
    d.querySelectorAll('button').forEach((b) =>
      b.addEventListener('click', () => {
        result = Number(b.dataset.i)
        d.close()
      })
    )
    whenClosed(d, () => resolve(result))
    d.showModal()
    ;(d.querySelector('button.primary') as HTMLButtonElement)?.focus()
  })
}

export function promptText(message: string, initial = ''): Promise<string | null> {
  const d = modal()
  d.innerHTML = `<form method="dialog"><div class="modal-body"><p>${esc(message)}</p><input type="text" value="${esc(initial)}" /></div>
    <div class="modal-actions"><button value="cancel" type="button" data-cancel>Cancel</button><button class="primary" value="ok">OK</button></div></form>`
  const input = d.querySelector('input')!
  return new Promise((resolve) => {
    d.querySelector('[data-cancel]')!.addEventListener('click', () => d.close('cancel'))
    whenClosed(d, () => resolve(d.returnValue === 'ok' && input.value.trim() ? input.value.trim() : null))
    d.returnValue = ''
    d.showModal()
    input.focus()
    input.select()
  })
}

/** A menu row: label, action and an optional tooltip; null draws a separator. */
export type MenuItem = [string, () => void, string?] | null | MenuHeading | MenuCheck | MenuAction

/** A section's name above its rows (not a row itself: the arrow keys skip it). */
export interface MenuHeading {
  heading: string
}

/** A row that is on or off (a panel that shows), or one of a set (radio: the layout Reset returns to). */
export interface MenuCheck {
  label: string
  run: () => void
  checked: boolean
  radio?: boolean
  tip?: string
}

/** A plain row that can be greyed out (Cut and Copy with nothing selected). */
export interface MenuAction {
  label: string
  run: () => void
  disabled?: boolean
  tip?: string
}

const CHECK = '<svg class="ctx-check" viewBox="0 0 20 20" aria-hidden="true"><path d="M5 10.5l3.2 3.2L15 6.5"/></svg>'

/** Who opened a menu: it gets aria-expanded while the menu shows, and the keyboard focus back on Escape. */
export interface MenuOpener {
  opener?: HTMLElement
}

let closeMenu: (() => void) | null = null

/** Close the open menu, if any (a menu button clicked again closes its menu). */
export function closeContextMenu(): void {
  closeMenu?.()
}

export function contextMenu(x: number, y: number, items: MenuItem[], opts: MenuOpener = {}): void {
  const m = document.getElementById('ctx-menu')!
  // A menu opened from another menu's item replaces it: the first one's closing click must not close this one.
  closeMenu?.()
  const opener = opts.opener
  m.setAttribute('role', 'menu')
  // Menus with on/off rows keep one column for the checks, so every label lines up.
  m.classList.toggle('has-checks', items.some((x) => !!x && 'checked' in x))
  m.replaceChildren(
    ...items.map((item) => {
      // A separator line: null, or the label '-'.
      if (!item || (Array.isArray(item) && item[0] === '-')) return Object.assign(document.createElement('div'), { className: 'ctx-sep', role: 'separator' })
      if ('heading' in item) return Object.assign(document.createElement('div'), { className: 'ctx-head', role: 'presentation', textContent: item.heading })
      const [label, fn, tip] = Array.isArray(item) ? item : [item.label, item.run, item.tip]
      const b = document.createElement('button')
      if (!Array.isArray(item) && 'checked' in item) {
        b.innerHTML = CHECK
        b.append(Object.assign(document.createElement('span'), { textContent: label }))
        b.setAttribute('role', item.radio ? 'menuitemradio' : 'menuitemcheckbox')
        b.setAttribute('aria-checked', String(item.checked))
      } else {
        b.textContent = label
        b.setAttribute('role', 'menuitem')
      }
      b.tabIndex = -1
      if (tip) b.title = tip
      if (!Array.isArray(item) && 'disabled' in item && item.disabled) b.disabled = true
      b.onclick = () => {
        // Back to the opener first, so a dialog the item opens can still take the focus from there.
        const hadFocus = m.contains(document.activeElement)
        close()
        if (hadFocus) opener?.focus()
        fn()
      }
      return b
    })
  )
  m.style.left = `${x}px`
  m.style.top = `${y}px`
  m.classList.remove('hidden')
  // Keep it on screen.
  const r = m.getBoundingClientRect()
  if (r.right > window.innerWidth - 4) m.style.left = `${Math.max(4, window.innerWidth - r.width - 4)}px`
  if (r.bottom > window.innerHeight - 4) m.style.top = `${Math.max(4, window.innerHeight - r.height - 4)}px`
  const rows = (): HTMLButtonElement[] => [...m.querySelectorAll<HTMLButtonElement>('button:not(:disabled)')]
  // Arrow keys walk the rows, Escape closes and hands the focus back to the opener, Tab just closes.
  const onKey = (e: KeyboardEvent): void => {
    const list = rows()
    const i = list.indexOf(document.activeElement as HTMLButtonElement)
    const go = (n: number): void => {
      e.preventDefault()
      list[(n + list.length) % list.length]?.focus()
    }
    if (e.key === 'Escape') {
      e.preventDefault()
      e.stopPropagation()
      const back = m.contains(document.activeElement) || document.activeElement === opener
      close()
      if (back) opener?.focus()
    } else if (e.key === 'ArrowDown') go(i + 1)
    else if (e.key === 'ArrowUp') go(i < 0 ? -1 : i - 1)
    else if (e.key === 'Home') go(0)
    else if (e.key === 'End') go(-1)
    else if (e.key === 'Tab') close()
  }
  const close = (): void => {
    m.classList.add('hidden')
    document.removeEventListener('click', close)
    document.removeEventListener('keydown', onKey, true)
    opener?.setAttribute('aria-expanded', 'false')
    if (closeMenu === close) closeMenu = null
  }
  closeMenu = close
  opener?.setAttribute('aria-expanded', 'true')
  document.addEventListener('keydown', onKey, true)
  // Opened from the keyboard: the first row takes the focus, like a native menu.
  if (opener?.matches(':focus-visible')) rows()[0]?.focus()
  setTimeout(() => closeMenu === close && document.addEventListener('click', close, { once: true }))
}
