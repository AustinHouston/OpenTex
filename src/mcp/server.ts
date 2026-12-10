// OpenTex's MCP server: lets an AI app (Claude Code, Claude Desktop and others) review a paper.
// It reads the paper's files and proposes changes and comments, which appear in OpenTex's
// Changes panel for the author to accept or reject. It never edits a .tex file, uses no network
// and needs no keys; it works whether or not OpenTex is open.
//
// Run with OpenTex's own Electron as Node (Settings → AI reviewers shows the exact command):
//   ELECTRON_RUN_AS_NODE=1 <OpenTex executable> <resources>/app.asar.unpacked/out/main/mcp.js [--project <folder>]
// The paper's folder defaults to the working directory (or the nearest folder above it with a paper,
// or the one folder below it with a paper).

import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js'
import { z } from 'zod'
import { findProject } from './paper'
import { INSTRUCTIONS, PROMPTS } from './prompts'
import { addComment, getDecisions, Result, ReviewSession, reviewerName, submitReview, suggestEdit } from './review'
import { overview, problemsText, readFile, readPaper, searchPaper } from './tools'

const VERSION = '1.0.0'

function argValue(flag: string): string | undefined {
  const i = process.argv.indexOf(flag)
  if (i >= 0 && process.argv[i + 1]) return process.argv[i + 1]
  const eq = process.argv.find((a) => a.startsWith(`${flag}=`))
  return eq ? eq.slice(flag.length + 1) : undefined
}

const answer = (r: Result): { content: { type: 'text'; text: string }[]; isError?: boolean } =>
  r.ok ? { content: [{ type: 'text', text: r.text }] } : { content: [{ type: 'text', text: r.error }], isError: true }

async function main(): Promise<void> {
  const { root, error } = findProject(argValue('--project') ?? process.env.OPENTEX_PROJECT ?? process.cwd())
  // Started above several papers: every tool explains, rather than reading or writing the wrong folder.
  const run = async (f: () => Result | Promise<Result>): Promise<ReturnType<typeof answer>> => answer(error ? { ok: false, error } : await f())
  const server = new McpServer({ name: 'opentex', title: 'OpenTex', version: VERSION }, { instructions: INSTRUCTIONS })
  const author = (): string => argValue('--name') ?? process.env.OPENTEX_REVIEWER ?? reviewerName(server.server.getClientVersion()?.title ?? server.server.getClientVersion()?.name)
  const session = new ReviewSession(root, author)
  const read = { readOnlyHint: true, openWorldHint: false }
  const write = { readOnlyHint: false, destructiveHint: false, openWorldHint: false }

  server.registerTool(
    'paper_overview',
    {
      title: 'Paper overview',
      description: "The paper's main file, its files in reading order, the outline with word counts, and the author's standing instructions for reviewers. Call this first.",
      annotations: read
    },
    () => run(() => overview(root))
  )

  server.registerTool(
    'read_paper',
    {
      title: 'Read the paper',
      description: 'The whole paper as LaTeX source: the main file with every \\input and \\include pasted in. Each line starts with file:line. Long papers come in parts: call again with start for the next part.',
      inputSchema: {
        start: z.number().int().min(1).optional().describe('First line to show (1-based, counted through the whole paper). Default 1.'),
        limit: z.number().int().min(1).max(2000).optional().describe('How many lines to show. Default 600.')
      },
      annotations: read
    },
    ({ start, limit }) => run(() => readPaper(root, start ?? 1, limit ?? 600))
  )

  server.registerTool(
    'read_file',
    {
      title: 'Read a file',
      description: 'One text file of the paper (.tex, .bib, .sty, .cls, .md...) with line numbers.',
      inputSchema: {
        file: z.string().describe('Path relative to the paper’s folder, e.g. "sections/intro.tex" or "refs.bib".'),
        start: z.number().int().min(1).optional().describe('First line (default 1).'),
        end: z.number().int().min(1).optional().describe('Last line (default: 2000 lines from start).')
      },
      annotations: read
    },
    ({ file, start, end }) => run(() => readFile(root, file, start ?? 1, end))
  )

  server.registerTool(
    'search',
    {
      title: 'Search the paper',
      description: "Find text in all of the paper's .tex and .bib files. Use it to check how a term, abbreviation, symbol or citation key is used everywhere.",
      inputSchema: {
        query: z.string().describe('The text to find, or a JavaScript regular expression if regex is true.'),
        regex: z.boolean().optional().describe('Treat query as a regular expression. Default false.'),
        case_sensitive: z.boolean().optional().describe('Match upper and lower case exactly. Default false.')
      },
      annotations: read
    },
    ({ query, regex, case_sensitive }) => run(() => searchPaper(root, query, regex ?? false, case_sensitive ?? false))
  )

  server.registerTool(
    'problems',
    {
      title: 'Compile problems',
      description: 'Errors and warnings from the last time the paper was compiled (undefined references, missing citations, overfull lines...), with file:line.',
      annotations: read
    },
    () => run(() => problemsText(root))
  )

  server.registerTool(
    'get_decisions',
    {
      title: 'What the author decided',
      description: 'What the author did with your earlier suggestions: accepted, rejected (with their reasons), or still waiting, and replies to your comments. Use it before reviewing the same paper again.',
      inputSchema: {
        review: z.string().optional().describe('A review id, or "all" for every review of yours. Default: your latest review that the author has worked through.')
      },
      annotations: read
    },
    ({ review }) => run(() => getDecisions(root, author(), review))
  )

  server.registerTool(
    'suggest_edit',
    {
      title: 'Suggest an edit',
      description:
        'Propose one change to the paper. It does not edit the file: it appears in OpenTex as a tracked change the author accepts or rejects. `find` must be copied exactly from the source and occur exactly once in the file; include neighbouring words if needed. Keep each suggestion small (a word, phrase or sentence) and keep LaTeX commands and \\cite/\\ref/\\label keys intact.',
      inputSchema: {
        file: z.string().describe('The .tex or .bib file, relative to the paper’s folder (as read_paper shows it).'),
        find: z.string().describe('The exact text to replace, copied from the file. Must occur exactly once in it.'),
        replace: z.string().describe('The new text. An empty string deletes the text.'),
        note: z.string().describe('One line: why this change helps. The author sees it on the change.'),
        category: z.string().optional().describe('e.g. grammar, spelling, punctuation, clarity, concision, consistency, typography, substance, citation, journal.'),
        severity: z.enum(['minor', 'major']).optional().describe('major: it changes the meaning or fixes an error of substance. Default minor.')
      },
      annotations: write
    },
    (a) => run(() => suggestEdit(session, a))
  )

  server.registerTool(
    'add_comment',
    {
      title: 'Add a comment',
      description: 'Comment on a passage, for anything that needs the author’s judgement: a question, a claim that needs support, a missing reference, a structural problem. Quote the passage exactly (it must occur once in the file), or give a line for a comment at the start of that line.',
      inputSchema: {
        file: z.string().describe('The .tex or .bib file, relative to the paper’s folder.'),
        quote: z.string().optional().describe('The exact text the comment is about, copied from the file. Must occur exactly once.'),
        line: z.number().int().min(1).optional().describe('Instead of quote: the line the comment is about.'),
        text: z.string().describe('The comment.')
      },
      annotations: write
    },
    (a) => run(() => addComment(session, a))
  )

  server.registerTool(
    'submit_review',
    {
      title: 'Submit the review',
      description: 'Finish the review with a short title and a report in Markdown (for a referee review: summary, assessment, major and minor issues). The author sees it above your suggestions. Anything suggested afterwards starts a new review.',
      inputSchema: {
        title: z.string().describe('A short title, e.g. "Copy edit" or "Referee report".'),
        summary: z.string().describe('The report, in Markdown.')
      },
      annotations: write
    },
    (a) => run(() => submitReview(session, a))
  )

  for (const p of PROMPTS) {
    const argsSchema = p.args ? Object.fromEntries(p.args.map((a) => [a.name, a.required ? z.string().describe(a.description) : z.string().optional().describe(a.description)])) : undefined
    server.registerPrompt(p.name, { title: p.title, description: p.description, ...(argsSchema ? { argsSchema } : {}) }, ((args: Record<string, string | undefined>) => {
      session.begin(p.title)
      return { description: p.description, messages: [{ role: 'user' as const, content: { type: 'text' as const, text: p.text(args ?? {}) } }] }
    }) as never)
  }

  await server.connect(new StdioServerTransport())
  // stdout is the protocol; notes go to stderr, which MCP clients show in their logs.
  console.error(error ? `OpenTex MCP server ${VERSION}: ${error}` : `OpenTex MCP server ${VERSION}: reviewing the paper in ${root}`)
}

main().catch((e) => {
  console.error('OpenTex MCP server failed to start:', e)
  process.exit(1)
})
