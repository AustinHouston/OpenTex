// Readable word-level differences between two texts ("hunks"), grouped the way a person marks up
// a page: a rewritten phrase is one struck-out phrase and one new phrase, not shreds around the
// little words they share. Used by the Review PDF's change marks (review-pdf-build.ts) and to
// turn a coworker's returned Word copy into suggested changes (main/word-return.ts).
// Shared by the main process and the page, so it imports only other shared modules.

import { diffLines, diffSeq } from './history'

/** Words, runs of spaces, and single other characters. */
export const TOKEN = /\s+|[\p{L}\p{N}_]+|[^\s\p{L}\p{N}_]/gu

export interface WordPart {
  kind: 'eq' | 'del' | 'ins' // 'ins' also for a replacement (old and now both set), as markChanges has always had it
  old: string
  now: string
}

/**
 * Word runs between two pieces of text, tidied: a short unchanged word or two between two
 * changes is folded into one change, and neighbouring changes are merged. Line breaks (between
 * paragraphs) are never folded or merged across.
 */
export function wordParts(oldText: string, newText: string, token: RegExp = TOKEN, maxD = 300): WordPart[] {
  const ta = oldText.match(token) ?? []
  const tb = newText.match(token) ?? []
  const ids = new Map<string, number>()
  const id = (s: string): number => {
    let v = ids.get(s)
    if (v === undefined) ids.set(s, (v = ids.size))
    return v
  }
  const parts: WordPart[] = diffSeq(Int32Array.from(ta, id), Int32Array.from(tb, id), maxD).map((r) => ({
    kind: r.kind,
    old: r.kind === 'ins' ? '' : ta.slice(r.a, r.a + r.n).join(''),
    now: r.kind === 'del' ? '' : tb.slice(r.b, r.b + r.n).join('')
  }))
  const small = (s: string): boolean => !s.includes('\n') && (s.trim().length <= 3 || (s.trim().split(/\s+/).length === 1 && s.trim().length <= 6))
  for (let i = 1; i < parts.length - 1; i++) if (parts[i].kind === 'eq' && parts[i - 1].kind !== 'eq' && parts[i + 1].kind !== 'eq' && small(parts[i].now)) parts[i] = { ...parts[i], kind: 'ins' }
  const merged: WordPart[] = []
  for (const p of parts) {
    const last = merged[merged.length - 1]
    // (A change that crosses a line break, such as a new paragraph, stays apart from its neighbours.)
    const apart = (x: WordPart): boolean => x.old.includes('\n') || x.now.includes('\n')
    if (last && last.kind !== 'eq' && p.kind !== 'eq' && !apart(last) && !apart(p)) merged[merged.length - 1] = { kind: 'ins', old: last.old + p.old, now: last.now + p.now }
    else merged.push(p)
  }
  return merged
}

/** One change: base[aFrom..aTo] became cur[bFrom..bTo]. */
export interface Hunk {
  aFrom: number
  aTo: number
  bFrom: number
  bTo: number
}

export interface HunkOptions {
  token?: RegExp
  /** Most differing words compared inside one changed block (beyond it, the block is one change). */
  maxD?: number
  /** Changed blocks longer than this (characters, either side) are one change. */
  maxBlock?: number
  /** Keep changes that only differ in spacing too (to map positions from one text to the other exactly). */
  keepSpacing?: boolean
}

function starts(lines: string[]): number[] {
  const out = new Array<number>(lines.length + 1)
  let p = 0
  for (let i = 0; i < lines.length; i++) {
    out[i] = p
    p += lines[i].length + 1
  }
  out[lines.length] = p
  return out
}

/**
 * The changes from base to cur, line by line and then word by word inside each changed block of
 * lines. Changes that only differ in spacing are left out (unless keepSpacing). Applying every hunk
 * to base (from the last to the first) gives cur, up to those spacing differences.
 */
export function hunks(base: string, cur: string, opts: HunkOptions = {}): Hunk[] {
  const token = opts.token ?? TOKEN
  const maxD = opts.maxD ?? 300
  const maxBlock = opts.maxBlock ?? 20000
  const keep = (old: string, now: string): boolean => (opts.keepSpacing ? old !== now : old.trim() !== now.trim())
  const { a: A, b: B, runs } = diffLines(base, cur)
  const sa = starts(A)
  const sb = starts(B)
  const endA = (k: number): number => sa[k] + A[k].length
  const endB = (k: number): number => sb[k] + B[k].length
  const out: Hunk[] = []
  /** Lines i0..i1 of base, with their line breaks (at the very end: the break before them). */
  const linesA = (i0: number, i1: number): { aFrom: number; aTo: number } =>
    i1 >= A.length && i0 > 0 && !base.endsWith('\n') ? { aFrom: endA(i0 - 1), aTo: base.length } : { aFrom: sa[i0], aTo: Math.min(sa[i1], base.length) }
  const linesB = (j0: number, j1: number): { bFrom: number; bTo: number } =>
    j1 >= B.length && j0 > 0 && !cur.endsWith('\n') ? { bFrom: endB(j0 - 1), bTo: cur.length } : { bFrom: sb[j0], bTo: Math.min(sb[j1], cur.length) }
  const atA = (i: number): { aFrom: number; aTo: number } => {
    const p = i < A.length ? sa[i] : base.length
    return { aFrom: p, aTo: p }
  }
  const atB = (j: number): { bFrom: number; bTo: number } => {
    const p = j < B.length ? sb[j] : cur.length
    return { bFrom: p, bTo: p }
  }
  /** Lines a0..a1 of base became lines b0..b1 of cur: word by word. */
  const block = (a0: number, a1: number, b0: number, b1: number): void => {
    const aStart = sa[a0]
    const bStart = sb[b0]
    const oldT = base.slice(aStart, endA(a1 - 1))
    const newT = cur.slice(bStart, endB(b1 - 1))
    if (oldT.length > maxBlock || newT.length > maxBlock) {
      out.push({ aFrom: aStart, aTo: aStart + oldT.length, bFrom: bStart, bTo: bStart + newT.length })
      return
    }
    let pa = aStart
    let pb = bStart
    for (const p of wordParts(oldT, newT, token, maxD)) {
      if (p.kind !== 'eq' && keep(p.old, p.now)) out.push({ aFrom: pa, aTo: pa + p.old.length, bFrom: pb, bTo: pb + p.now.length })
      pa += p.old.length
      pb += p.now.length
    }
  }
  for (let ri = 0; ri < runs.length; ) {
    if (runs[ri].kind === 'eq') {
      ri++
      continue
    }
    let a0 = Infinity
    let a1 = -1
    let b0 = Infinity
    let b1 = -1
    const firstA = runs[ri].a
    const firstB = runs[ri].b
    for (; ri < runs.length && runs[ri].kind !== 'eq'; ri++) {
      const r = runs[ri]
      if (r.kind === 'del') {
        a0 = Math.min(a0, r.a)
        a1 = Math.max(a1, r.a + r.n)
      } else {
        b0 = Math.min(b0, r.b)
        b1 = Math.max(b1, r.b + r.n)
      }
    }
    const hasA = a1 > a0
    const hasB = b1 > b0
    if (hasA && hasB) {
      // Pair each changed line with the one it most resembles (a reworded paragraph); the rest were
      // removed or added whole (a deleted paragraph, a new one), so a new paragraph next to a deleted
      // sentence isn't read as one rewritten passage.
      const pairs = a1 - a0 === 1 && b1 - b0 === 1 ? [[a0, b0] as [number, number]] : pairLines(A, a0, a1, B, b0, b1)
      if (!pairs) {
        block(a0, a1, b0, b1)
        continue
      }
      let i = a0
      let j = b0
      for (const [pi, pj] of [...pairs, [a1, b1] as [number, number]]) {
        if (pi > i) out.push({ ...linesA(i, pi), ...atB(j) })
        if (pj > j) out.push({ ...atA(pi), ...linesB(j, pj) })
        if (pi < a1) block(pi, pi + 1, pj, pj + 1)
        i = pi + 1
        j = pj + 1
      }
    } else if (hasA) out.push({ ...linesA(a0, a1), ...atB(firstB) }) // whole lines removed, with their line breaks
    else if (hasB) out.push({ ...atA(firstA), ...linesB(b0, b1) })
  }
  return out
}

/** Words of a line, counted, for telling which lines resemble each other. */
function bag(s: string): Map<string, number> {
  const m = new Map<string, number>()
  for (const w of s.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []) m.set(w, (m.get(w) ?? 0) + 1)
  return m
}

function resemblance(x: Map<string, number>, y: Map<string, number>): number {
  let both = 0
  let total = 0
  for (const [w, k] of x) {
    both += Math.min(k, y.get(w) ?? 0)
    total += k
  }
  for (const k of y.values()) total += k
  return total ? (2 * both) / total : 0
}

/** The best pairing, in order, of lines a0..a1 of A with lines b0..b1 of B that share at least a third of their words. Null when the block is too big to pair. */
function pairLines(A: string[], a0: number, a1: number, B: string[], b0: number, b1: number): [number, number][] | null {
  const n = a1 - a0
  const m = b1 - b0
  if (n * m > 40000) return null
  const ba = A.slice(a0, a1).map(bag)
  const bb = B.slice(b0, b1).map(bag)
  const W = m + 1
  const best = new Float64Array((n + 1) * W)
  const sim = new Float64Array(n * m)
  for (let i = 1; i <= n; i++)
    for (let j = 1; j <= m; j++) {
      const s = resemblance(ba[i - 1], bb[j - 1])
      sim[(i - 1) * m + (j - 1)] = s
      let v = Math.max(best[(i - 1) * W + j], best[i * W + j - 1])
      if (s >= 0.34) v = Math.max(v, best[(i - 1) * W + j - 1] + s)
      best[i * W + j] = v
    }
  const out: [number, number][] = []
  for (let i = n, j = m; i > 0 && j > 0; ) {
    const s = sim[(i - 1) * m + (j - 1)]
    if (s >= 0.34 && best[i * W + j] === best[(i - 1) * W + j - 1] + s) {
      out.push([a0 + i - 1, b0 + j - 1])
      i--
      j--
    } else if (best[i * W + j] === best[(i - 1) * W + j]) i--
    else j--
  }
  return out.reverse()
}

/** base with the hunks applied (to check them, and to preview). */
export function applyHunks(base: string, cur: string, list: Hunk[]): string {
  let out = base
  for (const h of [...list].sort((x, y) => y.aFrom - x.aFrom || y.aTo - x.aTo)) out = out.slice(0, h.aFrom) + cur.slice(h.bFrom, h.bTo) + out.slice(h.aTo)
  return out
}
