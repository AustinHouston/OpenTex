// Tooltips for the keyboard. The browser shows an element's `title` only under the mouse, so someone
// tabbing through the toolbar never learns what an icon does or what its shortcut is. When the
// keyboard moves the focus to an element with a title, the same text shows beside it.

export function setupFocusTips(): void {
  const tip = document.createElement('div')
  tip.className = 'focus-tip'
  tip.setAttribute('role', 'tooltip')
  tip.setAttribute('popover', 'manual') // the top layer: above an open dialog too
  document.body.append(tip)
  let timer = 0
  const hide = (): void => {
    clearTimeout(timer)
    if (tip.matches(':popover-open')) tip.hidePopover()
  }
  document.addEventListener('focusin', (e) => {
    hide()
    const el = e.target as HTMLElement | null
    if (!el?.matches?.(':focus-visible') || !el.title || el.closest('.cm-editor')) return
    const text = el.title
    if (text === el.textContent?.trim()) return // it would only repeat the label
    timer = window.setTimeout(() => {
      if (document.activeElement !== el || !el.isConnected) return
      tip.textContent = text
      tip.showPopover()
      const r = el.getBoundingClientRect()
      const t = tip.getBoundingClientRect()
      const below = r.bottom + 6
      tip.style.left = `${Math.max(4, Math.min(r.left + r.width / 2 - t.width / 2, window.innerWidth - t.width - 4))}px`
      tip.style.top = `${below + t.height > window.innerHeight - 4 ? r.top - t.height - 6 : below}px`
    }, 500)
  })
  for (const type of ['focusout', 'keydown', 'pointerdown', 'wheel'] as const) document.addEventListener(type, hide, true)
}
