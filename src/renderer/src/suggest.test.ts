import { describe, expect, it } from 'vitest'
import { EditorState, Transaction, TransactionSpec } from '@codemirror/state'
import { history, redo, undo } from '@codemirror/commands'
import { acceptSpec, currentMarkup, nextSuggestion, PlacedSuggestion, setSuggestions, setSuggestionsShown, statusSpec, suggestCore, suggestField, suggestionAt, suggestionsIn } from './suggest'

const DOC = 'The cat sat on the mat. It was very happy there.'

function sug(id: string, quote: string, insert: string, extra: Partial<PlacedSuggestion> = {}): PlacedSuggestion {
  const from = DOC.indexOf(quote)
  if (from < 0) throw new Error(`no ${quote}`)
  return { id, from, to: from + quote.length, insert, author: 'Jane', color: 1, agent: false, status: 'pending', date: '2026-12-03', ...extra }
}

/** A tiny editor without a window: a state plus dispatch, as undo/redo expect. */
function editor(list: PlacedSuggestion[]) {
  const ed = {
    state: EditorState.create({ doc: DOC, extensions: [history(), suggestCore] }),
    dispatch(tr: Transaction) {
      ed.state = tr.state
    },
    apply(spec: TransactionSpec | null) {
      if (!spec) throw new Error('no transaction')
      ed.state = ed.state.update(spec).state
    },
    get(id: string) {
      return suggestionsIn(ed.state).find((s) => s.id === id)!
    },
    text(id: string) {
      const s = ed.get(id)
      return ed.state.sliceDoc(s.from, s.to)
    }
  }
  ed.state = ed.state.update({ effects: setSuggestions.of(list), annotations: Transaction.addToHistory.of(false) }).state
  return ed
}

describe('mapping through edits', () => {
  it('follows text inserted before, inside and after a suggestion', () => {
    const ed = editor([sug('a', 'very happy', 'glad')])
    ed.apply({ changes: { from: 0, insert: 'Oh. ' } }) // before
    expect(ed.text('a')).toBe('very happy')
    const s = ed.get('a')
    ed.apply({ changes: { from: s.from + 4, insert: ',' } }) // inside
    expect(ed.text('a')).toBe('very, happy')
    ed.apply({ changes: { from: ed.get('a').to, insert: '!' } }) // right after: not part of it
    expect(ed.text('a')).toBe('very, happy')
    ed.apply({ changes: { from: ed.get('a').from, insert: 'so ' } }) // right before: not part of it either
    expect(ed.text('a')).toBe('very, happy')
    expect(ed.get('a').gone).toBe(false)
  })

  it('a deleted passage is gone, and Undo of the deletion brings it back exactly', () => {
    const ed = editor([sug('a', 'very happy', 'glad'), sug('b', 'the mat', 'a rug')])
    const s = ed.get('a')
    ed.apply({ changes: { from: s.from - 7, to: s.to + 1 } }) // "It was very happy " gone
    expect(ed.get('a').gone).toBe(true)
    expect(suggestionAt(ed.state, ed.get('a').from)?.id).not.toBe('a')
    expect(ed.text('b')).toBe('the mat')
    undo(ed)
    expect(ed.state.doc.toString()).toBe(DOC)
    expect(ed.get('a').gone).toBe(false)
    expect(ed.text('a')).toBe('very happy')
  })

  it('a pure insertion moves with the text and disappears when its spot is deleted', () => {
    const at = DOC.indexOf(' sat')
    const ed = editor([{ ...sug('i', 'cat', ''), from: at, to: at, insert: ' quickly' }])
    ed.apply({ changes: { from: 0, insert: 'X' } })
    expect(ed.get('i').from).toBe(at + 1)
    ed.apply({ changes: { from: at - 2, to: at + 3 } })
    expect(ed.get('i').gone).toBe(true)
  })
})

describe('accept, reject and Undo', () => {
  it('accept replaces the text; Undo restores text, status and range; Redo accepts again', () => {
    const ed = editor([sug('a', 'very happy', 'glad'), sug('b', 'The cat', 'A cat')])
    const before = { ...ed.get('a') }
    ed.apply(acceptSpec(ed.state, 'a'))
    expect(ed.state.doc.toString()).toBe('The cat sat on the mat. It was glad there.')
    expect(ed.get('a').status).toBe('accepted')
    expect(ed.text('a')).toBe('glad')
    expect(suggestionAt(ed.state, ed.get('a').from)).toBeNull() // accepted: not drawn
    undo(ed)
    expect(ed.state.doc.toString()).toBe(DOC)
    expect(ed.get('a').status).toBe('pending')
    expect(ed.get('a').from).toBe(before.from)
    expect(ed.get('a').to).toBe(before.to)
    expect(ed.get('b').status).toBe('pending')
    redo(ed)
    expect(ed.state.doc.toString()).toBe('The cat sat on the mat. It was glad there.')
    expect(ed.get('a').status).toBe('accepted')
    expect(ed.text('a')).toBe('glad')
  })

  it('an accepted deletion collapses to a point and Undo widens it again', () => {
    const ed = editor([sug('d', ' very', '')])
    const before = { ...ed.get('d') }
    ed.apply(acceptSpec(ed.state, 'd'))
    expect(ed.state.doc.toString()).toBe('The cat sat on the mat. It was happy there.')
    expect(ed.get('d').from).toBe(ed.get('d').to)
    undo(ed)
    expect(ed.get('d')).toMatchObject({ from: before.from, to: before.to, status: 'pending' })
  })

  it('a suggestion overlapping an accepted one comes back with Undo', () => {
    const ed = editor([sug('a', 'very happy', 'glad'), sug('b', 'happy there', 'content here')])
    ed.apply(acceptSpec(ed.state, 'a'))
    expect(ed.state.doc.toString()).toBe('The cat sat on the mat. It was glad there.')
    undo(ed)
    expect(ed.text('b')).toBe('happy there')
    expect(ed.get('b').gone).toBe(false)
  })

  it('accept does not merge with typing right after it', () => {
    const ed = editor([sug('a', 'very happy', 'glad')])
    ed.apply(acceptSpec(ed.state, 'a'))
    ed.apply({ changes: { from: ed.get('a').to, insert: '!' }, userEvent: 'input.type' })
    undo(ed)
    expect(ed.state.doc.toString()).toBe('The cat sat on the mat. It was glad there.')
    expect(ed.get('a').status).toBe('accepted')
  })

  it('reject changes only the status, and Undo brings it back', () => {
    const ed = editor([sug('a', 'very happy', 'glad')])
    ed.apply(statusSpec(ed.state, 'a'))
    expect(ed.state.doc.toString()).toBe(DOC)
    expect(ed.get('a').status).toBe('rejected')
    expect(suggestionAt(ed.state, ed.get('a').from)).toBeNull()
    undo(ed)
    expect(ed.get('a').status).toBe('pending')
    expect(suggestionAt(ed.state, ed.get('a').from)?.id).toBe('a')
    redo(ed)
    expect(ed.get('a').status).toBe('rejected')
  })

  it('accepting their version of a conflict uses the given text', () => {
    const ed = editor([sug('c', 'The cat', 'A dog', { status: 'conflict' })])
    ed.apply(acceptSpec(ed.state, 'c', 'One cat'))
    expect(ed.state.doc.toString().startsWith('One cat sat')).toBe(true)
  })
})

describe('moving between suggestions', () => {
  it('goes forward and back in reading order, skipping decided ones, without wrapping', () => {
    const ed = editor([sug('c', 'very happy', 'glad'), sug('a', 'The cat', 'A cat'), sug('b', 'the mat', 'a rug'), sug('x', 'sat', 'lay', { status: 'rejected' })])
    expect(nextSuggestion(ed.state, -1, 1)?.id).toBe('a')
    expect(nextSuggestion(ed.state, 0, 1)?.id).toBe('b')
    expect(nextSuggestion(ed.state, ed.get('b').from, 1)?.id).toBe('c')
    expect(nextSuggestion(ed.state, ed.get('c').from, 1)).toBeNull()
    expect(nextSuggestion(ed.state, DOC.length, -1)?.id).toBe('c')
    expect(nextSuggestion(ed.state, ed.get('c').from, -1)?.id).toBe('b')
    expect(nextSuggestion(ed.state, 0, -1)).toBeNull()
  })

  it('finds the suggestion under a position', () => {
    const ed = editor([sug('a', 'very happy', 'glad'), sug('b', 'happy', 'joyful')])
    expect(suggestionAt(ed.state, DOC.indexOf('happy') + 1)?.id).toBe('b') // the smaller one
    expect(suggestionAt(ed.state, DOC.indexOf('very'))?.id).toBe('a')
    expect(suggestionAt(ed.state, 0)).toBeNull()
  })
})

describe('the Changes panel decides whether the marks show', () => {
  it('draws nothing while the panel is closed, and the chosen markup again once it opens', () => {
    try {
      setSuggestionsShown(false)
      const hidden = editor([sug('a', 'very happy', 'glad')]).state.field(suggestField)
      expect(hidden.mode).toBe('none')
      expect(hidden.deco.size).toBe(0)
      expect(hidden.bars.size).toBe(0)
      setSuggestionsShown(true)
      const shown = editor([sug('a', 'very happy', 'glad')]).state.field(suggestField)
      expect(shown.mode).toBe(currentMarkup())
      expect(shown.deco.size).toBeGreaterThan(0)
    } finally {
      setSuggestionsShown(true)
    }
  })
})
