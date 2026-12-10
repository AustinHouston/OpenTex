// Look up a reference's BibTeX by DOI (doi.org, falling back to Crossref) or arXiv ID (arxiv.org).
// The page cleans the result and adds it to the project's .bib file (see renderer/src/doi.ts).
import { ipcMain, net } from 'electron'

export type DoiResult = { ok: true; bibtex: string; source: string } | { ok: false; reason: 'not-found' | 'network' | 'no-bibtex' | 'bad-reply'; detail?: string }

const UA = 'OpenTex (https://github.com/AustinHouston/OpenTex)'
const TIMEOUT_MS = 10_000

type Got = { status: number; text: string } | { error: string }

async function get(url: string, accept: string): Promise<Got> {
  try {
    const r = await net.fetch(url, {
      headers: { Accept: accept, 'User-Agent': UA },
      redirect: 'follow',
      signal: AbortSignal.timeout(TIMEOUT_MS)
    })
    const text = r.status === 200 ? await r.text() : ''
    return { status: r.status, text }
  } catch (e) {
    return { error: (e as Error).name === 'TimeoutError' ? 'timed out' : (e as Error).message }
  }
}

const isBibtex = (s: string): boolean => /^\s*@\w+\s*\{/.test(s)

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec']

/** The first version's date from arXiv's API (Atom): <published>, not <updated> (the latest revision). */
export function arxivPublished(atom: string): { year: string; month: string } | null {
  const m = atom.match(/<entry\b[\s\S]*?<published>\s*(\d{4})-(\d{2})-\d{2}/)
  return m ? { year: m[1], month: MONTHS[Number(m[2]) - 1] ?? '' } : null
}

/**
 * arxiv.org's BibTeX gives the year of the latest revision (Attention Is All You Need, 2017, comes
 * out as 2023). Put the first version's year in, and its month if the entry has a month.
 */
export function withArxivDate(bibtex: string, date: { year: string; month: string }): string {
  let out = bibtex.replace(/(\byear\s*=\s*)(\{\s*\d{4}\s*\}|"\s*\d{4}\s*"|\d{4})/i, (_m, a: string, v: string) => a + v.replace(/\d{4}/, date.year))
  if (date.month) out = out.replace(/(\bmonth\s*=\s*)(\{[^{}]*\}|"[^"]*"|[a-z]+)/i, (_m, a: string, v: string) => a + (/^[a-z]+$/i.test(v) ? date.month : `${v[0]}${date.month[0].toUpperCase()}${date.month.slice(1)}${v[v.length - 1]}`))
  return out
}

/** `id` is a bare DOI (10.xxxx/…) or a bare arXiv ID (2101.00001, hep-th/9901001). */
export async function lookUp(id: string, kind: 'doi' | 'arxiv'): Promise<DoiResult> {
  if (kind === 'arxiv') {
    const enc = encodeURIComponent(id).replace(/%2F/gi, '/')
    // The API knows when the first version came out; the BibTeX only the latest revision's year.
    const [r, api] = await Promise.all([get(`https://arxiv.org/bibtex/${enc}`, 'text/plain'), get(`https://export.arxiv.org/api/query?id_list=${enc}`, 'application/atom+xml')])
    if ('error' in r) return { ok: false, reason: 'network', detail: r.error }
    if (r.status === 404 || (r.status === 200 && !isBibtex(r.text))) return { ok: false, reason: 'not-found' }
    if (r.status !== 200) return { ok: false, reason: 'bad-reply', detail: `arxiv.org answered ${r.status}` }
    const date = 'error' in api ? null : arxivPublished(api.text)
    return { ok: true, bibtex: date ? withArxivDate(r.text, date) : r.text, source: 'arxiv.org' }
  }
  // DOIs may contain characters like < > # ; keep the slashes readable.
  const path = id.split('/').map(encodeURIComponent).join('/')
  const first = await get(`https://doi.org/${path}`, 'application/x-bibtex')
  if (!('error' in first)) {
    if (first.status === 200 && isBibtex(first.text)) return { ok: true, bibtex: first.text, source: 'doi.org' }
    if (first.status === 404) return { ok: false, reason: 'not-found' }
  }
  // doi.org unreachable, or the DOI's registrar didn't send BibTeX: ask Crossref directly.
  const second = await get(`https://api.crossref.org/works/${path}/transform/application/x-bibtex`, 'application/x-bibtex')
  if (!('error' in second) && second.status === 200 && isBibtex(second.text)) return { ok: true, bibtex: second.text, source: 'Crossref' }
  if ('error' in first) return { ok: false, reason: 'network', detail: first.error }
  // doi.org knows the DOI (it answered, just not with BibTeX), but Crossref doesn't have it.
  if (first.status === 200) return { ok: false, reason: 'no-bibtex' }
  return { ok: false, reason: 'bad-reply', detail: `doi.org answered ${first.status}` }
}

export function registerDoiIpc(): void {
  ipcMain.handle('doi:lookup', (_e, id: string, kind: 'doi' | 'arxiv') => lookUp(String(id).slice(0, 300), kind === 'arxiv' ? 'arxiv' : 'doi'))
}
