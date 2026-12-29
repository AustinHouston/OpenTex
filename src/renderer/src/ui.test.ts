import { describe, expect, it } from 'vitest'
import { dialogButtons } from './ui'

const drawn = (buttons: string[], primary?: number): string => dialogButtons(buttons, primary).map((b) => `${b.label}${b.cls ? `.${b.cls}` : ''}${b.focus ? '*' : ''}`).join(' | ')

describe('dialogButtons', () => {
  it('puts the main action last and focuses it', () => {
    expect(drawn(['Install', 'Not now'])).toBe('Not now | Install.primary*')
    expect(drawn(['OK'])).toBe('OK.primary*')
  })

  it('never makes a destructive action the default', () => {
    expect(drawn(['Delete', 'Cancel'])).toBe('Cancel* | Delete.danger')
    expect(drawn(['Replace all', 'Cancel'])).toBe('Cancel* | Replace all.danger')
    expect(drawn(['Move to Trash', 'Cancel'])).toBe('Cancel* | Move to Trash.danger')
  })

  it('keeps a safe main action and marks the destructive one beside it', () => {
    expect(drawn(['Save', "Don't save", 'Cancel'])).toBe("Cancel | Don't save.danger | Save.primary*")
    expect(drawn(['Save all', 'Discard', 'Cancel'])).toBe('Cancel | Discard.danger | Save all.primary*')
  })

  it('honours a caller that names the backing-out button as the default', () => {
    expect(drawn(['Replace', 'Keep both', 'Cancel'], 1)).toBe('Cancel | Replace.danger | Keep both.primary*')
    expect(drawn(['Rename', 'Cancel'], 1)).toBe('Rename | Cancel.primary*')
  })
})
