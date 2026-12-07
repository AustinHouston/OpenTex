import { describe, expect, it } from 'vitest'
import { applyHunks, hunks, wordParts } from './hunks'

const changes = (a: string, b: string): [string, string][] => hunks(a, b).map((h) => [a.slice(h.aFrom, h.aTo), b.slice(h.bFrom, h.bTo)])

describe('wordParts', () => {
  it('marks a rewritten phrase as one change, folding the little words between', () => {
    const parts = wordParts('It is a very good idea.', 'It was an extremely bad idea.').filter((p) => p.kind !== 'eq')
    expect(parts).toEqual([{ kind: 'ins', old: 'is a very good', now: 'was an extremely bad' }])
  })
  it('keeps unchanged words between separate changes', () => {
    const parts = wordParts('The cat sat on the mat today.', 'The dog sat on the mat yesterday.').filter((p) => p.kind !== 'eq')
    expect(parts.map((p) => [p.old, p.now])).toEqual([
      ['cat', 'dog'],
      ['today', 'yesterday']
    ])
  })
  it('never merges across a line break', () => {
    const parts = wordParts('One. Two.', 'Uno.\nTwo.').filter((p) => p.kind !== 'eq')
    expect(parts.some((p) => p.now.includes('\n') && p.now.trim() !== '')).toBe(false)
  })
})

describe('hunks', () => {
  it('finds word changes inside changed lines', () => {
    expect(changes('Line one.\nThe cat sat on the mat.\nLine three.\n', 'Line one.\nThe cat sat on the rug.\nLine three.\n')).toEqual([['mat', 'rug']])
  })
  it('leaves out changes in spacing only', () => {
    expect(changes('A  b c.\n', 'A b c.\n')).toEqual([])
    expect(hunks('A  b c.\n', 'A b c.\n', { keepSpacing: true })).toHaveLength(1)
  })
  it('treats whole new and removed lines as whole changes', () => {
    expect(changes('a\nb\nc\n', 'a\nNEW\nb\nc\n')).toEqual([['', 'NEW\n']])
    expect(changes('a\nb\nc\n', 'a\nc\n')).toEqual([['b\n', '']])
    expect(changes('a\nb', 'a')).toEqual([['\nb', '']])
    expect(changes('a', 'a\nb')).toEqual([['', '\nb']])
  })
  it('pairs a reworded line with the one it resembles, apart from a new paragraph next to it', () => {
    const a = 'Intro words here.\nThis sentence will be deleted. The final sentence stays.\nEnd.\n'
    const b = 'Intro words here.\nA brand new paragraph from Jane.\nThe final sentence stays.\nEnd.\n'
    expect(changes(a, b)).toEqual([
      ['', 'A brand new paragraph from Jane.\n'],
      ['This sentence will be deleted. ', '']
    ])
  })
  it('turns base into cur when applied', () => {
    const pairs: [string, string][] = [
      ['The cat sat on the mat.\nIt was very happy.\n', 'The dog sat on a mat.\nIt was extremely happy, really.\nAnd more.\n'],
      ['one\ntwo\nthree\nfour\n', 'zero\none\n2\nthree\n'],
      ['', 'all new\n'],
      ['all gone\n', ''],
      ['Same start. Different end here.\nx\n', 'Same start. Another ending there!\ny\nz\n']
    ]
    for (const [a, b] of pairs) expect(applyHunks(a, b, hunks(a, b, { keepSpacing: true }))).toBe(b)
  })
})
