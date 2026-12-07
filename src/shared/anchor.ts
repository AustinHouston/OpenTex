// Anchoring a passage of text so it can be found again after the text changes, used by comments
// (comments.opentex.json) and suggested changes (changes.opentex.json). An anchor is
//   - the passage itself (empty for a single point),
//   - ~40 characters before and after it, and
//   - its last known position.
// Shared by the page, the main process and the MCP server, so it imports nothing.

export const CONTEXT = 40
const WORD = /[\p{L}\p{N}_]/u

export interface Anchor {
  quote: string
  prefix: string
  suffix: string
  pos: number
}

/** Anchor data for the range from..to in text. */
export function anchorAt(text: string, from: number, to: number): Anchor {
  return { quote: text.slice(from, to), prefix: text.slice(Math.max(0, from - CONTEXT), from), suffix: text.slice(to, to + CONTEXT), pos: from }
}

/** How many characters agree, counting from the end (for text before) or the start (for text after). */
function agreeEnd(a: string, b: string): number {
  let n = 0
  while (n < a.length && n < b.length && a[a.length - 1 - n] === b[b.length - 1 - n]) n++
  return n
}
function agreeStart(a: string, b: string): number {
  let n = 0
  while (n < a.length && n < b.length && a[n] === b[n]) n++
  return n
}

export function contextScore(text: string, from: number, to: number, t: Anchor): number {
  return agreeEnd(t.prefix, text.slice(Math.max(0, from - CONTEXT), from)) + agreeStart(t.suffix, text.slice(to, to + CONTEXT))
}

/** Find where an anchored passage belongs in text, or null if it can't be found. */
export function locate(text: string, t: Anchor): { from: number; to: number } | null {
  if (t.quote) {
    // 1. Still exactly where it was.
    if (text.startsWith(t.quote, t.pos)) return { from: t.pos, to: t.pos + t.quote.length }
    // 2. The same text elsewhere: pick the copy whose surroundings match best (ties: closest to the old spot).
    // A copy that starts or ends inside another word ("mat" in "amsmath") doesn't count, unless the
    // anchored text itself began or ended mid-word.
    const q = t.quote
    const cutStart = WORD.test(q[0]) && WORD.test(t.prefix.slice(-1))
    const cutEnd = WORD.test(q[q.length - 1]) && WORD.test(t.suffix[0] ?? '')
    const splits = (i: number): boolean => (!cutStart && WORD.test(q[0]) && i > 0 && WORD.test(text[i - 1])) || (!cutEnd && WORD.test(q[q.length - 1]) && WORD.test(text[i + q.length] ?? ''))
    let best: { from: number; score: number } | null = null
    let count = 0
    for (let i = text.indexOf(q); i >= 0 && count < 500; i = text.indexOf(q, i + 1)) {
      if (splits(i)) continue
      count++
      const score = contextScore(text, i, i + q.length, t) * 1000 - Math.min(999, Math.abs(i - t.pos) / 100)
      if (!best || score > best.score) best = { from: i, score }
    }
    // Short or very common quotes need some matching context to be trusted: a lone copy of a short
    // quote (under 12 characters) somewhere else needs 6 characters of matching surroundings.
    if (best && (count === 1 ? q.trim().length >= 12 || best.score >= 6000 : best.score >= 6000)) return { from: best.from, to: best.from + q.length }
    // 3. Same words, different line breaks or spacing.
    const words = t.quote.split(/\s+/).filter(Boolean)
    if (words.length > 1) {
      const re = new RegExp(words.map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('\\s+'), 'g')
      let m: RegExpExecArray | null
      let bestRe: { from: number; to: number; score: number } | null = null
      while ((m = re.exec(text))) {
        const score = contextScore(text, m.index, m.index + m[0].length, t)
        if (!bestRe || score > bestRe.score) bestRe = { from: m.index, to: m.index + m[0].length, score }
      }
      if (bestRe) return { from: bestRe.from, to: bestRe.to }
    }
    return null
  }
  // A single point: find the place where its before/after text meet.
  const joined = t.prefix + t.suffix
  if (joined.length >= 12) {
    const i = text.indexOf(joined)
    if (i >= 0) return { from: i + t.prefix.length, to: i + t.prefix.length }
  }
  for (const [needle, after] of [
    [t.prefix.slice(-24), true],
    [t.suffix.slice(0, 24), false]
  ] as const) {
    if (needle.trim().length < 10) continue
    const i = text.indexOf(needle)
    if (i >= 0) {
      const at = after ? i + needle.length : i
      return { from: at, to: at }
    }
  }
  return null
}

/**
 * Where a passage that has since been rewritten probably is: between the end of its old prefix and
 * the start of its old suffix. Used for a suggestion whose own text was changed by someone else
 * too (a conflict). Null if the surroundings can't be found either, or are implausibly far apart.
 */
export function locateLoose(text: string, t: Anchor): { from: number; to: number } | null {
  const pre = t.prefix.slice(-24)
  const suf = t.suffix.slice(0, 24)
  if (pre.trim().length < 8 || suf.trim().length < 8) return null
  let best: { from: number; to: number; score: number } | null = null
  for (let i = text.indexOf(pre), n = 0; i >= 0 && n < 200; i = text.indexOf(pre, i + 1), n++) {
    const from = i + pre.length
    const j = text.indexOf(suf, from)
    if (j < 0) continue
    const span = j - from
    if (span > Math.max(400, t.quote.length * 4)) continue
    const score = -Math.abs(span - t.quote.length) - Math.abs(from - t.pos) / 1000
    if (!best || score > best.score) best = { from, to: j, score }
  }
  return best ? { from: best.from, to: best.to } : null
}
