import { describe, expect, it } from 'vitest'
import { matchesIn, pageText } from './pdffind'

// A US-letter page at scale 1: pdf.js's viewport flips y (792 points tall).
const VP = [1, 0, 0, -1, 0, 792]
const item = (str: string, x: number, y: number, width: number, hasEOL = false) => ({ str, hasEOL, transform: [10, 0, 0, 10, x, y], width })

describe('find in the PDF', () => {
  const page = pageText([item('Thermal drift in ', 72, 700, 80), item('Gold', 152, 700, 20, true), item('films.', 72, 686, 30)], VP)
  it('joins the runs, with a space at each line end, in lower case', () => expect(page.text).toBe('thermal drift in gold films.'))
  it('finds every match, with a box per run it covers', () => {
    const m = matchesIn(page, 'gold films', 1)
    expect(m).toHaveLength(1)
    expect(m[0].boxes).toHaveLength(2)
    expect(m[0].boxes[0]).toMatchObject({ x: 152, y: 82 })
    expect(matchesIn(page, 'in', 3).map((x) => x.page)).toEqual([3])
  })
  it('places a match inside a run by its share of the characters', () => {
    const [m] = matchesIn(page, 'drift', 1)
    expect(m.boxes[0].x).toBeCloseTo(72 + (80 * 8) / 17)
    expect(m.boxes[0].w).toBeCloseTo((80 * 5) / 17)
  })
  it('finds nothing for an empty search', () => expect(matchesIn(page, '', 1)).toEqual([]))
})
