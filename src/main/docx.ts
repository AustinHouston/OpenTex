// Small edits inside .docx files (zip archives of XML), shared by Send to Coworker and reading
// a returned copy. Pure functions over the archive's bytes: no Electron, so they can be tested.
//   - Track Changes on, and the id of the sent copy, in word/settings.xml
//   - reading that id back (docVar, or the custom document property Pandoc writes with -M)
//   - turning OpenTex's hidden line bookmarks (_ot<n>) into marker text Pandoc keeps

import { strFromU8, strToU8, unzipSync, zipSync, Zippable } from 'fflate'
import { BOOKMARK_RE, lineMark } from '../shared/changes'

export type Docx = Record<string, Uint8Array>

export function readDocx(data: Uint8Array): Docx {
  return unzipSync(data)
}

export function writeDocx(files: Docx): Uint8Array {
  const z: Zippable = {}
  // [Content_Types].xml first, as Word writes it; everything deflated except pictures, which are already compressed.
  const names = Object.keys(files).sort((a, b) => (a === '[Content_Types].xml' ? -1 : b === '[Content_Types].xml' ? 1 : 0))
  for (const n of names) z[n] = [files[n], { level: /\.(png|jpe?g|gif|emf|wmf)$/i.test(n) ? 0 : 6 }]
  return zipSync(z)
}

export const text = (files: Docx, name: string): string | null => (files[name] ? strFromU8(files[name]) : null)
export const setText = (files: Docx, name: string, xml: string): void => {
  files[name] = strToU8(xml)
}

const escAttr = (s: string): string => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!)

/** Elements of w:settings that come after w:trackRevisions in the schema's order (Word is strict about the order). */
const AFTER_TRACK = ['doNotTrackMoves', 'doNotTrackFormatting', 'documentProtection', 'autoFormatOverride', 'styleLockTheme', 'styleLockQFSet', 'defaultTabStop']
/** Elements that come after w:docVars. */
const AFTER_DOCVARS = ['rsids', 'mathPr', 'attachedSchema', 'themeFontLang', 'clrSchemeMapping', 'doNotIncludeSubdocsInStats', 'doNotAutoCompressPictures', 'forceUpgrade', 'captions', 'readModeInkLockDown', 'smartTagType', 'schemaLibrary', 'shapeDefaults', 'doNotEmbedSmartTags', 'decimalSymbol', 'listSeparator']

function insertBefore(xml: string, tag: string, candidates: string[]): string {
  for (const c of candidates) {
    const i = xml.search(new RegExp(`<(?:m|w):${c}[\\s/>]`))
    if (i >= 0) return xml.slice(0, i) + tag + xml.slice(i)
  }
  return xml.replace(/<\/w:settings>\s*$/, `${tag}</w:settings>`)
}

/** settings.xml with Track Changes on and the sent copy's id as a document variable (kept by Word when it saves). */
export function markSettings(xml: string, sentId: string): string {
  let out = xml
  if (!/<w:trackRevisions[\s/>]/.test(out)) out = insertBefore(out, '<w:trackRevisions/>', AFTER_TRACK)
  const v = `<w:docVar w:name="OpenTexSent" w:val="${escAttr(sentId)}"/>`
  if (/<w:docVars>/.test(out)) out = out.replace(/<w:docVar w:name="OpenTexSent"[^>]*\/>/, '').replace('<w:docVars>', `<w:docVars>${v}`)
  else out = insertBefore(out, `<w:docVars>${v}</w:docVars>`, AFTER_DOCVARS)
  return out
}

/** The id of the copy this file was made from, or null (not sent by OpenTex, or the id was lost, e.g. by Google Docs). */
export function sentIdOf(files: Docx): string | null {
  const settings = text(files, 'word/settings.xml') ?? ''
  const m = /<w:docVar\s+w:name="OpenTexSent"\s+w:val="([^"]+)"/.exec(settings) ?? /<w:docVar\s+w:val="([^"]+)"\s+w:name="OpenTexSent"/.exec(settings)
  if (m) return m[1]
  const custom = text(files, 'docProps/custom.xml') ?? ''
  const c = /name="OpenTexSent"[^>]*>\s*<vt:lpwstr>([^<]+)<\/vt:lpwstr>/.exec(custom)
  return c ? c[1] : null
}

/** Track Changes is on in this file (it was when sent; a coworker may have turned it off). */
export function tracksChanges(files: Docx): boolean {
  return /<w:trackRevisions(?:\s*\/>|\s+w:val="(?:true|1|on)")/.test(text(files, 'word/settings.xml') ?? '')
}

/**
 * document.xml with each line bookmark (_ot<n>) inside a paragraph replaced by a run holding the
 * marker text XQOTXL<n>QX, so Pandoc's reader (which drops bookmarks) keeps it. Bookmarks that
 * aren't inside a paragraph, or sit inside a tracked deletion, are dropped. Returns the new XML
 * and how many markers were written.
 */
export function bookmarksToMarkers(xml: string): { xml: string; count: number } {
  let depthP = 0
  let depthDel = 0
  let count = 0
  const out = xml.replace(/<(\/?)w:(p|del|moveFrom|bookmarkStart)\b([^>]*?)(\/?)>/g, (all, close: string, tag: string, attrs: string, self: string) => {
    if (tag === 'p') {
      if (close) depthP = Math.max(0, depthP - 1)
      else if (!self) depthP++
      return all
    }
    if (tag === 'del' || tag === 'moveFrom') {
      if (close) depthDel = Math.max(0, depthDel - 1)
      else if (!self) depthDel++
      return all
    }
    const name = /w:name="([^"]*)"/.exec(attrs)?.[1] ?? ''
    const m = BOOKMARK_RE.exec(name)
    if (!m) return all
    if (depthP === 0 || depthDel > 0) return '' // the matching bookmarkEnd stays: harmless without a start
    count++
    return `<w:r><w:t>${lineMark(Number(m[1]))}</w:t></w:r>`
  })
  return { xml: out, count }
}

/** The whole archive with bookmarksToMarkers applied to the body (and footnotes, where Pandoc may put lines). */
export function withLineMarkers(files: Docx): { files: Docx; count: number } {
  const next: Docx = { ...files }
  let count = 0
  for (const name of ['word/document.xml', 'word/footnotes.xml', 'word/endnotes.xml']) {
    const xml = text(files, name)
    if (xml === null) continue
    const r = bookmarksToMarkers(xml)
    count += r.count
    setText(next, name, r.xml)
  }
  return { files: next, count }
}
