import { describe, expect, it, vi } from 'vitest'
import { mkdtempSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'

// Electron isn't here: OpenTex's own folder in a temporary one, and the IPC handlers kept to call.
const userData = mkdtempSync(join(tmpdir(), 'othist-user-'))
const handlers = new Map<string, (...args: unknown[]) => unknown>()
vi.mock('electron', () => ({
  app: { getPath: () => userData, on: () => {} },
  ipcMain: { handle: (name: string, fn: (...args: unknown[]) => unknown) => handlers.set(name, fn) }
}))

const { registerHistoryIpc } = await import('./history')

describe('Changes Since…', () => {
  it('compares a new project with the text OpenTex first saw', async () => {
    const root = mkdtempSync(join(tmpdir(), 'othist-proj-'))
    writeFileSync(join(root, 'main.tex'), '\\section{Intro}\n')
    const project = { root, abs: (rel: string) => join(root, ...rel.split('/')), tree: async () => [{ name: 'main.tex', path: 'main.tex', dir: false }] }
    registerHistoryIpc(() => project as never)
    const call = (op: string, ...args: unknown[]): Promise<unknown> => Promise.resolve(handlers.get(`history:${op}`)!({}, ...args))
    await call('opened') // the first time: its files are kept as they are ('open')
    const hourAgo = Date.now() - 3600 * 1000
    expect(await call('changesSince', hourAgo, {})).toEqual([])
    writeFileSync(join(root, 'main.tex'), '\\section{Intro}\nAbout two hundred words.\n')
    const out = (await call('changesSince', hourAgo, {})) as { path: string; status: string; added: number }[]
    expect(out).toMatchObject([{ path: 'main.tex', status: 'changed', added: 1 }])
  })
})
