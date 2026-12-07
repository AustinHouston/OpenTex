import { describe, expect, it } from 'vitest'
import { bookmarksToMarkers, markSettings, readDocx, sentIdOf, setText, tracksChanges, writeDocx } from './docx'

const SETTINGS = `<?xml version="1.0" encoding="UTF-8"?><w:settings xmlns:w="x"><w:zoom w:percent="100" /><w:proofState w:spelling="clean" /><w:doNotTrackMoves /><w:defaultTabStop w:val="720" /><w:rsids>
  </w:rsids><w:themeFontLang w:val="en-US" /></w:settings>`

describe('docx settings', () => {
  it('turns on Track Changes and records the sent id, in schema order', () => {
    const out = markSettings(SETTINGS, 'abc123')
    expect(out.indexOf('<w:trackRevisions/>')).toBeLessThan(out.indexOf('<w:doNotTrackMoves'))
    expect(out.indexOf('<w:docVars>')).toBeLessThan(out.indexOf('<w:rsids>'))
    expect(out.indexOf('<w:docVars>')).toBeGreaterThan(out.indexOf('<w:defaultTabStop'))
    expect(markSettings(out, 'abc123').match(/OpenTexSent/g)).toHaveLength(1)
  })
  it('reads the id back after a zip round trip', () => {
    const files = { 'word/settings.xml': new TextEncoder().encode(SETTINGS) }
    setText(files, 'word/settings.xml', markSettings(SETTINGS, 's-42'))
    const back = readDocx(writeDocx(files))
    expect(sentIdOf(back)).toBe('s-42')
    expect(tracksChanges(back)).toBe(true)
    expect(sentIdOf({})).toBeNull()
  })
})

describe('line bookmarks', () => {
  it('become marker runs inside paragraphs, and are dropped elsewhere', () => {
    const xml =
      '<w:body><w:bookmarkStart w:id="1" w:name="__ot9" /><w:p><w:bookmarkStart w:id="2" w:name="__ot2" /><w:bookmarkEnd w:id="2" /><w:r><w:t>Hi.</w:t></w:r>' +
      '<w:del w:id="5"><w:bookmarkStart w:id="3" w:name="_ot3"/><w:r><w:delText>Gone.</w:delText></w:r></w:del>' +
      '<w:bookmarkStart w:id="4" w:name="_Toc123" /></w:p></w:body>'
    const r = bookmarksToMarkers(xml)
    expect(r.count).toBe(1)
    expect(r.xml).toContain('<w:r><w:t>XQOTXL2QX</w:t></w:r><w:bookmarkEnd w:id="2" />')
    expect(r.xml).not.toContain('__ot9')
    expect(r.xml).not.toContain('_ot3')
    expect(r.xml).toContain('_Toc123')
  })
})
