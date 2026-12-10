import { describe, expect, it } from 'vitest'
import { listEnterAction, openList } from './editor'

describe('Enter in a list', () => {
  it('finds the open list', () => {
    expect(openList('\\begin{itemize}\n  \\item a\n')).toBe('itemize')
    expect(openList('\\begin{itemize}\n\\begin{enumerate}\n\\end{enumerate}\n')).toBe('itemize')
    expect(openList('\\begin{itemize}\n\\end{itemize}\n')).toBeNull()
    expect(openList('Text\n')).toBeNull()
  })
  it('starts a new item at the end of an item with text', () => {
    expect(listEnterAction('  \\item First point', 19)).toEqual({ kind: 'item', indent: '  ' })
    expect(listEnterAction('\\item[Term] ', 12)).toEqual({ kind: 'item', indent: '' })
    expect(listEnterAction('\\item text  ', 10)).toEqual({ kind: 'item', indent: '' })
  })
  it('ends the list on an empty item', () => {
    expect(listEnterAction('    \\item ', 10)).toEqual({ kind: 'empty', indent: '    ' })
    expect(listEnterAction('\\item', 5)).toEqual({ kind: 'empty', indent: '' })
  })
  it('leaves other cases to the ordinary Enter', () => {
    expect(listEnterAction('\\item First point', 8)).toBeNull() // in the middle
    expect(listEnterAction('  \\item text', 1)).toBeNull() // before \item
    expect(listEnterAction('\\itemsep 0pt', 12)).toBeNull()
    expect(listEnterAction('Text', 4)).toBeNull()
  })
})
