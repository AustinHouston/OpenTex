// Draws the OpenTex app icon: a pixel-art manuscript page with OpenTex's { • } on teal damask
// wallpaper, inside a macOS-style rounded square with a soft shadow. It shares its pixel grid, outlines
// and renderer with the icon of Stacks, OpenTex's companion citation manager, so the two read as a set.
// Writes build/icon.png (1024 px; electron-builder makes the macOS and Windows icons from it),
// src/renderer/public/icon.png (256 px, the welcome screen) and docs/icon.png + docs/img/icon-512.png (the site).
//   node scripts/make-icon.mjs
import { execFileSync } from 'node:child_process'
import { writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { deflateSync } from 'node:zlib'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')

// ---------- the art: a 34 × 34 grid of colours ----------
const N = 34
const art = Array.from({ length: N }, () => Array(N).fill(null))
const px = (x, y, c) => {
  if (x >= 0 && y >= 0 && x < N && y < N && c) art[y][x] = c
}
const rect = (x0, y0, x1, y1, c) => {
  for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) px(x, y, c)
}

// Wall: teal damask, a touch lighter in the middle, a small diamond every 6 px on alternate offsets.
const WALL = { base: '#1d4650', glow: '#225360', dia: '#245360', diaGlow: '#2a606e' }
const wall = (x, y) => {
  const glow = Math.hypot((x - 16.5) / 17, (y - 10) / 26) < 0.75
  const ox = (Math.floor(y / 6) % 2) * 3
  const diamond = Math.abs(((x + ox) % 6) - 3) + Math.abs((y % 6) - 3) === 2
  return diamond ? (glow ? WALL.diaGlow : WALL.dia) : glow ? WALL.glow : WALL.base
}
for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) px(x, y, wall(x, y))

// The page: dark outline, cream paper shaded along the bottom and right, a dog-eared top-right corner.
const INK = '#2b2f3d', PAPER = '#f6f0e0', SHADE = '#e2d7bc', FOLD = '#cfd6e2', FOLD_DARK = '#aab3c4'
const P = { x0: 7, y0: 5, x1: 26, y1: 28, ear: 5 }
rect(P.x0, P.y0, P.x1, P.y1, INK)
rect(P.x0 + 1, P.y0 + 1, P.x1 - 1, P.y1 - 1, PAPER)
rect(P.x0 + 1, P.y1 - 1, P.x1 - 1, P.y1 - 1, SHADE)
rect(P.x1 - 1, P.y0 + P.ear + 1, P.x1 - 1, P.y1 - 1, SHADE)
for (let y = P.y0; y <= P.y0 + P.ear; y++)
  for (let x = P.x1 - P.ear; x <= P.x1; x++) {
    const dx = x - (P.x1 - P.ear), dy = y - P.y0
    if (dx > dy) art[y][x] = wall(x, y) // cut away above the fold
    else if (dx === dy || dx === 0 || dy === P.ear) art[y][x] = INK
    else art[y][x] = dy === P.ear - 1 ? FOLD_DARK : FOLD
  }

// The mark: { in navy, } in teal-green, 2 px strokes, 11 px tall, with an orange dot between them.
const BRACE = ['...###', '..##..', '..##..', '..##..', '.##...', '##....', '.##...', '..##..', '..##..', '..##..', '...###']
const bx = 9, by = 9
BRACE.forEach((row, j) =>
  [...row].forEach((ch, i) => {
    if (ch !== '#') return
    px(bx + i, by + j, '#2c4f9e')
    px(bx + 15 - i, by + j, '#2a7a70')
  })
)
rect(bx + 7, by + 4, bx + 8, by + 5, '#e27b3c')
px(bx + 8, by + 5, '#b5592a')
// A title bar and one line of text.
rect(10, 23, 23, 23, '#3d4a63')
rect(10, 25, 19, 25, '#9aa3b5')

// ---------- render: 1024 × 1024 RGBA (the same maths as Stacks' icon) ----------
const S = 1024
const hex = (h) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16) / 255)
const BOX = 824 // macOS icon grid: the rounded square is 824 px inside a 1024 canvas
const RAD = 185
const SCALE = 24 // 34 art px × 24 = 816, centred in the square
const AOFF = (S - BOX) / 2 + (BOX - N * SCALE) / 2
function sd(x, y) {
  const c = S / 2, h = BOX / 2
  const qx = Math.abs(x - c) - (h - RAD), qy = Math.abs(y - c) - (h - RAD)
  return Math.hypot(Math.max(qx, 0), Math.max(qy, 0)) + Math.min(Math.max(qx, qy), 0) - RAD
}
const clamp = (v) => Math.max(0, Math.min(1, v))
const smooth = (a, b, v) => {
  const t = clamp((v - a) / (b - a))
  return t * t * (3 - 2 * t)
}
const bytes = Buffer.alloc(S * S * 4)
for (let y = 0; y < S; y++)
  for (let x = 0; x < S; x++) {
    let r = 0, g = 0, b = 0
    let a = (1 - smooth(-20, 28, sd(x + 0.5, y + 0.5 - 12))) * 0.32 // soft drop shadow
    const cov = clamp(0.5 - sd(x + 0.5, y + 0.5)) // the square, antialiased at its edge
    if (cov > 0) {
      const ax = Math.max(0, Math.min(N - 1, Math.floor((x - AOFF) / SCALE)))
      const ay = Math.max(0, Math.min(N - 1, Math.floor((y - AOFF) / SCALE)))
      let [cr, cg, cb] = hex(art[ay][ax])
      const rim = 1 - smooth(0, 6, -sd(x + 0.5, y + 0.5)) // a faint inner rim for dark Docks
      cr += (1 - cr) * rim * 0.12
      cg += (1 - cg) * rim * 0.12
      cb += (1 - cb) * rim * 0.12
      const na = cov + a * (1 - cov)
      r = (cr * cov) / na
      g = (cg * cov) / na
      b = (cb * cov) / na
      a = na
    }
    const i = (y * S + x) * 4
    bytes[i] = Math.round(clamp(r) * 255)
    bytes[i + 1] = Math.round(clamp(g) * 255)
    bytes[i + 2] = Math.round(clamp(b) * 255)
    bytes[i + 3] = Math.round(clamp(a) * 255)
  }

// ---------- PNG encoding ----------
const CRC = new Int32Array(256).map((_, n) => {
  let c = n
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
  return c
})
const crc = (b) => {
  let c = -1
  for (const v of b) c = CRC[(c ^ v) & 255] ^ (c >>> 8)
  return (c ^ -1) >>> 0
}
function png(w, h, rgba) {
  const raw = Buffer.alloc((w * 4 + 1) * h)
  for (let y = 0; y < h; y++) rgba.copy(raw, y * (w * 4 + 1) + 1, y * w * 4, (y + 1) * w * 4)
  const chunk = (type, data) => {
    const len = Buffer.alloc(4)
    len.writeUInt32BE(data.length)
    const td = Buffer.concat([Buffer.from(type), data])
    const c = Buffer.alloc(4)
    c.writeUInt32BE(crc(td))
    return Buffer.concat([len, td, c])
  }
  const ihdr = Buffer.alloc(13)
  ihdr.writeUInt32BE(w, 0)
  ihdr.writeUInt32BE(h, 4)
  ihdr.set([8, 6, 0, 0, 0], 8)
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw, { level: 9 })), chunk('IEND', Buffer.alloc(0))])
}

const big = join(root, 'build', 'icon.png')
writeFileSync(big, png(S, S, bytes))
// Smaller copies (macOS sips).
for (const [size, out] of [[256, 'src/renderer/public/icon.png'], [256, 'docs/icon.png'], [512, 'docs/img/icon-512.png']])
  execFileSync('sips', ['-z', String(size), String(size), big, '--out', join(root, out)], { stdio: 'ignore' })
console.log('Wrote build/icon.png, src/renderer/public/icon.png, docs/icon.png and docs/img/icon-512.png')
