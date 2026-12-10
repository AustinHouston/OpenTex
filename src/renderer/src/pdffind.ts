// Find in the PDF (Cmd/Ctrl+F while the PDF panel has the focus): a bar at the top of the panel
// that searches the text of every page, highlights each match and steps through them. The text is
// read from the PDF once per compile, page by page, so a long thesis shows results as they come.

import type { PDFDocumentProxy } from 'pdfjs-dist'
import type { PdfView } from './pdfview'

interface Run {
  str: string // the run's own text
  start: number // offset in the page's text
  end: number
  x: number // box in PDF points from the page's top-left
  y: number
  w: number
  h: number
}
interface PageText {
  text: string // lower case, the runs joined (a space at each line end)
  runs: Run[]
}
interface Box {
  x: number
  y: number
  w: number
  h: number
}
interface Match {
  page: number
  boxes: Box[]
}

/** Two PDF transform matrices multiplied (pdf.js's Util.transform). */
const times = (m: number[], n: number[]): number[] => [
  m[0] * n[0] + m[2] * n[1], m[1] * n[0] + m[3] * n[1], m[0] * n[2] + m[2] * n[3], m[1] * n[2] + m[3] * n[3],
  m[0] * n[4] + m[2] * n[5] + m[4], m[1] * n[4] + m[3] * n[5] + m[5]
]

/** The page's text and where each run of it sits (exported for the tests). */
export function pageText(items: { str: string; hasEOL?: boolean; transform: number[]; width: number }[], vpTransform: number[]): PageText {
  let text = ''
  const runs: Run[] = []
  for (const it of items) {
    if (it.str) {
      const t = times(vpTransform, it.transform)
      const h = Math.hypot(t[2], t[3]) || 10
      runs.push({ str: it.str, start: text.length, end: text.length + it.str.length, x: t[4], y: t[5] - h, w: it.width, h: h * 1.2 })
      text += it.str
    }
    if (it.hasEOL && !text.endsWith(' ')) text += ' '
  }
  return { text: text.toLowerCase(), runs }
}

/** How wide a piece of text is, in any unit (only proportions matter). */
type Measure = (s: string) => number

/** Every match of `q` (lower case) in a page, with a box for each run it covers. A match inside a run
 *  is placed by the width of the text before it, so `measure` with a real font places it best. */
export function matchesIn(p: PageText, q: string, page: number, measure: Measure = (s) => s.length): Match[] {
  const out: Match[] = []
  if (!q) return out
  for (let i = p.text.indexOf(q); i >= 0; i = p.text.indexOf(q, i + q.length)) {
    const end = i + q.length
    const boxes: Box[] = []
    for (const r of p.runs) {
      if (r.end <= i || r.start >= end) continue
      const a = Math.max(i, r.start) - r.start
      const b = Math.min(end, r.end) - r.start
      const all = measure(r.str) || 1
      const left = (r.w * measure(r.str.slice(0, a))) / all
      const right = (r.w * measure(r.str.slice(0, b))) / all
      boxes.push({ x: r.x + left, y: r.y, w: Math.max(2, right - left), h: r.h })
    }
    if (boxes.length) out.push({ page, boxes })
  }
  return out
}

// Text widths in a serif like the paper's, to place a match inside a line of text.
let ctx: CanvasRenderingContext2D | null | undefined
const measure: Measure = (s) => {
  if (ctx === undefined) {
    ctx = document.createElement('canvas').getContext('2d')
    if (ctx) ctx.font = '20px "Latin Modern Roman", "CMU Serif", "Times New Roman", serif'
  }
  return ctx ? ctx.measureText(s).width : s.length
}

export class PdfFind {
  private bar: HTMLElement
  private input: HTMLInputElement
  private count: HTMLElement
  private texts = new Map<number, PageText>()
  private textsOf: PDFDocumentProxy | null = null
  private matches: Match[] = []
  private cur = -1
  private run = 0 // the current search; an older one stops when a newer one starts
  private timer = 0

  constructor(private pdf: PdfView, pane: HTMLElement, before: HTMLElement) {
    this.bar = document.createElement('div')
    this.bar.className = 'pdf-find hidden'
    this.bar.setAttribute('role', 'search')
    this.bar.innerHTML = `
      <input type="search" placeholder="Find in PDF" aria-label="Find in PDF" spellcheck="false" />
      <span class="pdf-find-count" aria-live="polite"></span>
      <button class="icon small" data-dir="-1" title="Previous match (Shift+Enter)" aria-label="Previous match"><svg viewBox="0 0 20 20"><path d="M5 12.5l5-5 5 5"/></svg></button>
      <button class="icon small" data-dir="1" title="Next match (Enter)" aria-label="Next match"><svg viewBox="0 0 20 20"><path d="M5 7.5l5 5 5-5"/></svg></button>
      <button class="icon small" data-close title="Close (Escape)" aria-label="Close"><svg viewBox="0 0 20 20"><path d="M6 6l8 8M14 6l-8 8"/></svg></button>`
    pane.insertBefore(this.bar, before)
    this.input = this.bar.querySelector('input')!
    this.count = this.bar.querySelector('.pdf-find-count')!
    this.input.addEventListener('input', () => {
      clearTimeout(this.timer)
      this.timer = window.setTimeout(() => void this.search(), 180)
    })
    this.input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault()
        this.step(e.shiftKey ? -1 : 1)
      } else if (e.key === 'Escape') {
        e.preventDefault()
        this.close()
      }
    })
    this.bar.querySelectorAll<HTMLButtonElement>('[data-dir]').forEach((b) => (b.onclick = () => this.step(Number(b.dataset.dir))))
    this.bar.querySelector<HTMLButtonElement>('[data-close]')!.onclick = () => this.close()
    pdf.onPageDrawn = (page, slot) => this.paint(page, slot)
    // A new compile: read the text again, and search again if the bar is open.
    pdf.onDocument = () => {
      this.texts.clear()
      this.textsOf = null
      if (this.isOpen()) void this.search(true)
      else this.matches = []
    }
  }

  isOpen(): boolean {
    return !this.bar.classList.contains('hidden')
  }

  /** Show the bar with its text selected (the selected PDF text, if any, becomes the search). */
  open(selected = ''): void {
    this.bar.classList.remove('hidden')
    if (selected && selected.length < 100) this.input.value = selected
    this.input.focus()
    this.input.select()
    if (this.input.value) void this.search()
  }

  close(): void {
    this.bar.classList.add('hidden')
    this.run++
    this.matches = []
    this.cur = -1
    document.querySelectorAll('.pdf-hit').forEach((e) => e.remove())
  }

  /** Search every page. `keep`: a new version of the PDF; stay near the match that was current. */
  private async search(keep = false): Promise<void> {
    const run = ++this.run
    const q = this.input.value.replace(/\s+/g, ' ').trim().toLowerCase()
    const was = keep && this.cur >= 0 ? this.matches[this.cur]?.page : undefined
    this.matches = []
    this.cur = -1
    this.repaint()
    const doc = this.pdf.document
    if (!q || !doc) return void (this.count.textContent = q && !doc ? 'No PDF yet' : '')
    if (this.textsOf !== doc) {
      this.texts.clear()
      this.textsOf = doc
    }
    for (let n = 1; n <= doc.numPages; n++) {
      let t = this.texts.get(n)
      if (!t) {
        try {
          const page = await doc.getPage(n)
          const content = await page.getTextContent()
          t = pageText(content.items as { str: string; hasEOL?: boolean; transform: number[]; width: number }[], page.getViewport({ scale: 1 }).transform)
        } catch {
          return // the document was replaced while reading it
        }
        if (run !== this.run || this.textsOf !== doc) return
        this.texts.set(n, t)
      }
      const found = matchesIn(t, q, n, measure)
      if (found.length) {
        this.matches.push(...found)
        for (const m of found) this.paintMatch(m, this.matches.indexOf(m))
        // Show the first match as soon as it's found (or, after a recompile, the first one on or after the old page).
        if (this.cur < 0 && (was === undefined || n >= was)) this.go(this.matches.indexOf(found[0]), !keep)
      }
      if (n % 10 === 0 || n === doc.numPages) this.showCount(n < doc.numPages ? `${n} of ${doc.numPages} pages` : '')
    }
    if (this.cur < 0 && this.matches.length) this.go(0, !keep)
    this.showCount('')
  }

  private showCount(reading: string): void {
    const n = this.matches.length
    const where = n ? `${this.cur + 1} of ${n}` : reading ? '' : 'No matches'
    this.count.textContent = reading ? `${where}${where ? ' · ' : ''}reading ${reading}` : where
  }

  private step(dir: number): void {
    if (!this.matches.length) return void (this.input.value && this.cur < 0 && this.search())
    this.go((this.cur + dir + this.matches.length) % this.matches.length, true)
  }

  private go(i: number, scroll: boolean): void {
    this.cur = i
    document.querySelectorAll('.pdf-hit.cur').forEach((e) => e.classList.remove('cur'))
    document.querySelectorAll(`.pdf-hit[data-m="${i}"]`).forEach((e) => e.classList.add('cur'))
    const m = this.matches[i]
    if (scroll && m) this.pdf.scrollToPoint(m.page, m.boxes[0].y)
    this.showCount('')
  }

  /** Highlights on a page that was just drawn (pages far from view are let go and drawn again). */
  private paint(page: number, slot: HTMLElement): void {
    this.matches.forEach((m, i) => m.page === page && this.paintMatch(m, i, slot))
  }

  private paintMatch(m: Match, i: number, slot = this.pdf.pageSlot(m.page)): void {
    if (!slot || !slot.querySelector('canvas')) return // drawn later, through paint()
    const s = this.pdf.pixelScale
    for (const b of m.boxes) {
      const el = document.createElement('div')
      el.className = `pdf-hit${i === this.cur ? ' cur' : ''}`
      el.dataset.m = String(i)
      Object.assign(el.style, { left: `${b.x * s - 1}px`, top: `${b.y * s}px`, width: `${b.w * s + 2}px`, height: `${b.h * s}px` })
      slot.appendChild(el)
    }
  }

  private repaint(): void {
    document.querySelectorAll('.pdf-hit').forEach((e) => e.remove())
    this.matches.forEach((m, i) => this.paintMatch(m, i))
  }
}
