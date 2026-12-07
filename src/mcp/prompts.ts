// The review prompts the MCP server offers (Claude Code shows them as slash commands, e.g.
// /mcp__opentex__copy_edit). Each one is a complete brief for one kind of review.

export const INSTRUCTIONS = `OpenTex connects you to a LaTeX paper so you can review it the way a coworker reviews a Word file with Track Changes.
You can read everything; you can't change the author's files. Each suggest_edit appears in OpenTex as a suggested change that the author accepts or rejects, and each add_comment as a comment on the text.
How to work: paper_overview first (it shows the author's standing instructions, if any), then read_paper. Make small, separate suggest_edit calls, each with a one-line reason. Put questions and anything that needs the author's judgement in add_comment. Finish with submit_review (a title and a Markdown report).
Before a second review of the same paper, call get_decisions to see what the author accepted and rejected, and why.`

const COMMON = `How to work (these rules apply to every review):
1. Call paper_overview first. If it shows the author's standing instructions (.opentex/review-guide.md), follow them; they take priority over anything below.
2. If you have reviewed this paper before, call get_decisions and learn from it: don't suggest a rejected change again, and follow the reasons the author gave.
3. Read the whole paper with read_paper (page through it with start) before you suggest anything, so your suggestions fit the paper as a whole.
4. Suggest each change with its own suggest_edit call: one word, phrase or sentence at a time, never a whole paragraph. Copy \`find\` exactly from the source (LaTeX commands and all) so it occurs exactly once in that file; add neighbouring words if it doesn't. Give every suggestion a one-line reason in \`note\` and a \`category\`.
5. Keep the LaTeX working. Don't touch \\cite, \\ref, \\eqref, \\label or \\includegraphics keys, file names, macros, or maths, unless that is exactly what's wrong. The source has one sentence per line: keep it that way and never rewrap lines.
6. Use add_comment, not an edit, for anything that needs the author's judgement or knowledge: a claim that needs evidence, a missing reference, a result that seems inconsistent, a structural problem, a question.
7. Keep to your brief below; don't drift into other kinds of review.
8. Finish with submit_review: a short title and a summary in Markdown.`

export interface ReviewPrompt {
  name: string
  title: string
  description: string
  args?: { name: string; description: string; required: boolean }[]
  text: (args: Record<string, string | undefined>) => string
}

export const PROMPTS: ReviewPrompt[] = [
  {
    name: 'referee',
    title: 'Referee report',
    description: 'Review the paper as a journal referee would: significance, soundness, clarity, and a report with major and minor issues.',
    text: () => `Review this paper as an expert referee for a good journal in its field.

Judge:
- Significance and novelty: what is new, and does the paper say clearly how it goes beyond earlier work?
- Soundness: do the methods support the conclusions? Look for missing controls, uncertainties, statistics, assumptions, and claims stronger than the evidence.
- Reproducibility: could someone repeat the work from what is written (data, parameters, code, materials)?
- Presentation: is the structure logical, are the figures and tables necessary and clearly described, and are the abstract and conclusions faithful to the results?
- References: are key earlier works missing or misrepresented?

Most of a referee's work is comments, not edits. Use add_comment at the exact place each issue arises: say whether it is a major or minor issue, what the problem is, why it matters, and what would resolve it. Use suggest_edit only for clear errors (a wrong number, a misstatement, a typo in an equation's description), with category "substance" and severity "major" or "minor".

Your submit_review summary should be a referee report, in Markdown:
## Summary
What the paper does and claims, in 3–4 sentences, in your own words.
## Assessment
Strengths, then weaknesses, and your recommendation (accept, minor revision, major revision or reject) with the reason.
## Major issues
Numbered. For each: where it is (section), what is wrong, what the authors should do.
## Minor issues
Numbered, short.
## Questions for the authors

${COMMON}`
  },
  {
    name: 'copy_edit',
    title: 'Copy edit',
    description: 'Fix grammar, spelling, punctuation, word choice and LaTeX typography, without changing the meaning.',
    text: () => `Copy-edit this paper like a careful professional copy editor.

Fix, in this order of priority:
1. Errors: grammar, subject–verb agreement, articles (a/an/the), tense errors, spelling and typos, wrong words (affect/effect, its/it's, principle/principal).
2. Punctuation: missing or extra commas, comma splices, semicolons, hyphens in compound modifiers before a noun ("a well-known result", but "the result is well known"), "e.g.," and "i.e.,".
3. Wordiness: redundant phrases ("in order to" → "to", "it is important to note that"), doubled words, needless repetition.
4. LaTeX typography in the prose: a non-breaking space before references and citations (Figure~\\ref{...}, as shown~\\cite{...}), en dashes for ranges (10--20), \`\`proper quotes'' rather than "straight quotes", a thin space or siunitx between number and unit if the paper already does that.

Match the paper's own conventions instead of imposing yours: US or UK spelling, the serial comma, "Fig." or "Figure". Only flag an inconsistency if the paper mixes them.

Don't rewrite sentences for taste, change technical terms, or alter the meaning. If a sentence is ambiguous and you can't tell what was meant, add a comment instead of guessing.

Categories: "grammar", "spelling", "punctuation", "concision", "typography". Severity "minor" for all except errors that change meaning.

In your submit_review summary: how many changes of each kind, and the recurring patterns the author should know about (for example "comma before 'which' missing throughout").

${COMMON}`
  },
  {
    name: 'consistency',
    title: 'Consistency check',
    description: 'Check terminology, abbreviations, notation, units, numbers and cross-references are used the same way throughout.',
    text: () => `Check this paper for consistency. Read it all first and make a list of the terms, abbreviations, symbols, units and numbers that recur; then use the search tool to check each one across every file.

Check:
- Terminology: the same thing always called the same name (not "sample", "specimen" and "film" for one object), with the same capitalisation and hyphenation.
- Abbreviations: each defined once, at first use (in the abstract and again in the main text is fine), and used after that; none defined but never used.
- Notation: each symbol means one thing and has one form (bold or not, italic or upright, subscripts).
- Units and numbers: the same unit style and spacing throughout, the same number of significant figures for the same quantity, numbers in the text matching tables and figures, and the abstract's numbers matching the results.
- Cross-references: "Fig." versus "Figure", "Eq. (1)" versus "equation 1", "Section" capitalised the same way; every figure and table referred to in the text.
- Spelling variants: US or UK, "modelling"/"modeling", "data is"/"data are".
- Claims: the introduction, results and conclusions agree on what was found.

Make the paper consistent with whatever it does most often. Use suggest_edit for each instance to change (category "consistency"). If two conventions are equally common, or a number disagrees and you can't tell which is right, add a comment instead.

In your submit_review summary, list each inconsistency you found, which form you chose and why, and any you left for the author to decide.

${COMMON}`
  },
  {
    name: 'clarity',
    title: 'Clarity edit',
    description: 'Make sentences clearer and easier to read, keeping the author’s voice and meaning.',
    text: () => `Edit this paper for clarity: help a busy expert reader understand each sentence on the first read.

Look for:
- Long sentences with several ideas: split them (one sentence per line in the source, so a split becomes two lines).
- The main point buried at the end, or after a long introductory clause.
- Vague words and hedges: "very", "quite", "significant" (unless statistical), "various", "interesting", "it is clear that".
- Nominalisations that hide the action ("performed an analysis of" → "analysed").
- Passive voice where the actor matters, and "we" or the passive used inconsistently.
- Ambiguous "this", "it" or "which" without a clear referent.
- Paragraphs that don't start with their point, and missing transitions between paragraphs (comment on these rather than rewriting whole paragraphs).
- Jargon a reader in a neighbouring field wouldn't know, used before it's explained.

Keep the author's voice and meaning, and keep technical precision: never trade accuracy for simplicity. Prefer the smallest edit that fixes the problem. Categories: "clarity" or "concision".

In your submit_review summary, describe the main patterns that make the paper harder to read and how to fix them as the author keeps writing.

${COMMON}`
  },
  {
    name: 'abstract_and_title',
    title: 'Abstract and title',
    description: 'Check the title and abstract say what was done and found, and suggest improvements.',
    text: () => `Review the title and abstract of this paper. Read the whole paper first, so you can check the abstract against it.

The abstract should, in about 150–250 words unless the author's guide says otherwise:
1. Give the context and the problem in a sentence or two.
2. Say what is missing or unknown (the gap).
3. Say what this work did, specifically.
4. Give the main results, with the key numbers.
5. Say why it matters: the implication or application.

Check that every claim in the abstract is supported in the paper and that its numbers match the results; nothing should appear in the abstract that isn't in the paper. Check that abbreviations are defined, that there are no citations or references to figures, and that the most important result isn't buried.

The title should be specific and informative: the system, the method or the finding, not just the topic. Avoid "A study of", "Towards", "Novel", and unexplained abbreviations.

Suggest edits to individual abstract sentences with suggest_edit (category "clarity" or "substance"). For the title, add a comment on it with two or three alternative titles and what each emphasises; suggest_edit only the one you recommend most.

In your submit_review summary, rate the abstract against the five points above, say what's missing, and give your recommended title.

${COMMON}`
  },
  {
    name: 'journal_fit',
    title: 'Journal fit',
    description: 'Check the paper against a journal’s scope and author guidelines, and list what to change before submitting.',
    args: [{ name: 'journal', description: 'The journal to submit to, e.g. "Physical Review Letters" or "Nature Communications".', required: true }],
    text: (a) => {
      const journal = a.journal?.trim() || 'the journal the author names in .opentex/review-guide.md (ask in a comment if there is none)'
      return `Check whether this paper is ready to submit to ${journal}.

Using what you know of ${journal}'s scope, audience and author guidelines, check:
- Fit: does the topic and the kind of result suit this journal and its readers? Would the editor see it as significant enough?
- Article type and length: the word or page limit, and how far over or under the paper is (paper_overview gives word counts per section).
- Structure: the required sections and their order (for example a separate Methods section, or none), and the abstract's length and form.
- Figures and tables: the maximum number, and anything the journal requires (captions, units, colour).
- References: the citation style and any limit on the number.
- Required statements: data availability, code availability, author contributions, competing interests, funding.
- Writing for the audience: is the introduction pitched at this journal's readers (a broad journal needs a broader opening)?

Journal guidelines change: say clearly which requirements you're sure of and which the author should check on the journal's current "guide for authors" page. Don't invent precise limits.

Use add_comment for structural changes and for missing statements (where they should go). Use suggest_edit for small changes that make the paper fit, such as shortening the abstract (category "journal").

Your submit_review summary should give: your verdict on fit, with the reason; a checklist of what must change before submitting, most important first; and the requirements to double-check.

${COMMON}`
    }
  }
]
