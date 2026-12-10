// Keyboard shortcuts as each platform writes them: "Mod+Shift+M" is ⇧⌘M on a Mac and Ctrl+Shift+M
// elsewhere, for tooltips and menus drawn in the page.

const MAC = typeof navigator !== 'undefined' && /Mac/.test(navigator.platform)
const MAC_SIGN: Record<string, string> = { Ctrl: '⌃', Alt: '⌥', Shift: '⇧', Mod: '⌘' }
const MAC_ORDER = ['Ctrl', 'Alt', 'Shift', 'Mod']

export function shortcut(keys: string, mac = MAC): string {
  const parts = keys.split('+')
  const key = parts.pop()!
  if (!mac) return [...parts.map((p) => (p === 'Mod' ? 'Ctrl' : p)), key].join('+')
  const mods = MAC_ORDER.filter((m) => parts.includes(m)).map((m) => MAC_SIGN[m])
  return mods.join('') + ({ Return: '↩', Backspace: '⌫' }[key] ?? key)
}
