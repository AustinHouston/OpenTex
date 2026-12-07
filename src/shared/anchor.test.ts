import { describe, expect, it } from 'vitest'
import { anchorAt, locate } from './anchor'

describe('locate', () => {
  const text = 'The cat sat on the mat.\nIt was very happy there.'
  it('finds text where it was, and after edits before it', () => {
    const a = anchorAt(text, 19, 22) // "mat"
    expect(locate(text, a)).toEqual({ from: 19, to: 22 })
    const moved = 'Today, ' + text
    expect(locate(moved, a)).toEqual({ from: 26, to: 29 })
  })
  it('never matches inside another word', () => {
    const a = anchorAt(text, 19, 22) // "mat"
    const rewritten = '\\usepackage{amsmath}\nThe dog lay on the rug.'
    expect(locate(rewritten, a)).toBeNull()
  })
  it('keeps a mid-word anchor working when the anchor itself was mid-word', () => {
    const t = 'unhappy endings'
    const a = anchorAt(t, 2, 7) // "happy" inside "unhappy"
    expect(locate('Some ' + t, a)).toEqual({ from: 7, to: 12 })
  })
  it('needs matching surroundings to trust a short quote that moved', () => {
    const a = anchorAt(text, 4, 7) // "cat"
    expect(locate('A completely different sentence about a cat appears here.', a)).toBeNull()
    expect(locate('Intro.\nThe cat sat on the mat.', a)).toEqual({ from: 11, to: 14 })
  })
})
