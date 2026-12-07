import { describe, expect, it } from 'vitest'
import { EditorState, Transaction, TransactionSpec } from '@codemirror/state'
import { history, undo } from '@codemirror/commands'
import { refreshTracked, revertAllSpec, revertSpec, setTrackBase, trackedChanges, trackedCore, trackedCount, trackedField } from './tracked'
import { allChangeBars, PlacedSuggestion, setSuggestions, suggestCore } from './suggest'

const BASE = 'The cat sat on the mat.\nIt was very happy there.\nThe end.\n'

function editor(doc = BASE) {
  const ed = {
    state: EditorState.create({ doc, extensions: [history(), suggestCore, trackedCore] }),
    dispatch(tr: Transaction) {
      ed.state = tr.state
    },
    apply(spec: TransactionSpec | null) {
      if (!spec) throw new Error('no transaction')
      ed.state = ed.state.update(spec).state
    },
    /** Type over the first copy of `what`. */
    replace(what: string, insert: string) {
      const from = ed.state.doc.toString().indexOf(what)
      if (from < 0) throw new Error(`no ${what}`)
      ed.apply({ changes: { from, to: from + what.length, insert } })
    },
    text: () => ed.state.doc.toString()
  }
  ed.apply({ effects: setTrackBase.of({ base: BASE, author: 'Jane', color: 2 }), annotations: Transaction.addToHistory.of(false) })
  return ed
}

describe('tracking against the baseline', () => {
  it('finds nothing in an unchanged file, then each edit', () => {
    const ed = editor()
    expect(trackedChanges(ed.state)).toEqual([])
    ed.replace('very happy', 'glad')
    ed.replace('The end.\n', '')
    ed.replace('The cat', 'The black cat')
    const list = trackedChanges(ed.state)
    expect(list.map((c) => [c.old, ed.state.sliceDoc(c.from, c.to)])).toEqual([
      ['', 'black '],
      ['very happy', 'glad'],
      ['The end.\n', '']
    ])
    expect(trackedCount(ed.state)).toBe(3)
  })

  it('maps the marks through edits before the diff is redone, and underlines new typing at once', () => {
    const ed = editor()
    ed.replace('very happy', 'glad')
    ed.apply({ effects: refreshTracked.of(null) })
    const before = ed.state.field(trackedField)
    expect(before.stale).toBe(false)
    const glad = before.list[0]
    ed.apply({ changes: { from: 0, insert: 'Oh. ' } })
    const after = ed.state.field(trackedField)
    expect(after.stale).toBe(true)
    expect(after.list[0]).toEqual({ ...glad, from: glad.from + 4, to: glad.to + 4 })
    // The typed "Oh. " is underlined already, and its line has a bar.
    const marks: [number, number][] = []
    after.deco.between(0, ed.state.doc.length, (f, t, d) => void (d.spec.trIns && marks.push([f, t])))
    expect(marks).toContainEqual([0, 4])
    expect(after.bars.size).toBe(2)
    // trackedChanges is exact even before the diff is redone.
    expect(trackedChanges(ed.state).map((c) => c.old)).toEqual(['', 'very happy'])
  })

  it('stops tracking with null', () => {
    const ed = editor()
    ed.replace('cat', 'dog')
    expect(trackedCount(ed.state)).toBe(1)
    ed.apply({ effects: setTrackBase.of(null) })
    expect(trackedChanges(ed.state)).toEqual([])
    expect(ed.state.field(trackedField).deco.size).toBe(0)
    expect(revertAllSpec(ed.state)).toBeNull()
  })
})

describe('undoing changes', () => {
  it('puts back one change and leaves the others, as an undoable edit', () => {
    const ed = editor()
    ed.replace('very happy', 'glad')
    ed.replace('cat', 'dog')
    const glad = trackedChanges(ed.state).find((c) => c.old === 'very happy')!
    ed.apply(revertSpec(ed.state, glad.from + 1))
    expect(ed.text()).toBe(BASE.replace('cat', 'dog'))
    expect(trackedChanges(ed.state).map((c) => c.old)).toEqual(['cat'])
    expect(ed.state.field(trackedField).stale).toBe(false)
    undo(ed)
    expect(ed.text()).toBe(BASE.replace('cat', 'dog').replace('very happy', 'glad'))
  })

  it('puts back a deleted line', () => {
    const ed = editor()
    ed.replace('The end.\n', '')
    const del = trackedChanges(ed.state)[0]
    expect(del.from).toBe(del.to)
    ed.apply(revertSpec(ed.state, del.from))
    expect(ed.text()).toBe(BASE)
    expect(revertSpec(ed.state, 3)).toBeNull()
  })

  it('reverts everything to the exact baseline, spacing included', () => {
    const ed = editor()
    ed.replace('very happy', 'glad')
    ed.replace('mat.', 'mat. ')
    ed.replace('The end.\n', 'Finally.\n\n')
    ed.apply(revertAllSpec(ed.state))
    expect(ed.text()).toBe(BASE)
    expect(trackedCount(ed.state)).toBe(0)
    undo(ed)
    expect(ed.text()).not.toBe(BASE)
  })
})

describe('one change-bar column', () => {
  it('draws one bar per line when a suggestion and a tracked change share it', () => {
    const ed = editor()
    ed.replace('very happy', 'glad')
    const at = ed.text().indexOf('there')
    const s: PlacedSuggestion = { id: 'a', from: at, to: at + 5, insert: 'here', author: 'Sam', color: 1, agent: false, status: 'pending', date: '2026-12-03' }
    ed.apply({ effects: [setSuggestions.of([s]), refreshTracked.of(null)] })
    const lines: number[] = []
    for (const it = allChangeBars(ed.state).iter(); it.value; it.next()) lines.push(ed.state.doc.lineAt(it.from).number)
    expect(lines).toEqual([2])
    ed.replace('cat', 'dog')
    ed.apply({ effects: refreshTracked.of(null) })
    const after: number[] = []
    for (const it = allChangeBars(ed.state).iter(); it.value; it.next()) after.push(ed.state.doc.lineAt(it.from).number)
    expect(after).toEqual([1, 2])
  })
})
