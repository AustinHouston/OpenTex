---
version: 1
slug: "docs-index-html"
primary_target: "docs/index.html"
related_targets: ["docs/style.css"]
---

## Scope

The download page in `docs/` (index.html, style.css and its scripts), served by GitHub Pages. Mode: Persuade.

## Audience, job and proof

- **Who:** early- to mid-career researchers at national labs and universities, often on a managed work laptop. Three groups: people who already use LaTeX (Overleaf, TeXstudio, VS Code), people who are curious about it, and people coming from Word. Win the current LaTeX users first: "a nicer daily editor than mine, and here's why".
- **Action:** download the right build for this computer, then know the three first-launch steps.
- **Proof, shown rather than claimed:**
  - the Writing Garden and Forest Timer plugins' real code running on the page;
  - the app screenshots;
  - the drawn mock-ups;
  - facts from PRODUCT.md and README.md only. No testimonials, usage numbers or benchmarks beyond the README's own figures.
- **Untouched:** the Install section, the drawn mock-ups, the sepia palette, EB Garamond, and the app icon (protected by TRADEMARKS.md; it stays small, in the top bar).
- **Light on a work laptop:** no new photos, pixel art drawn in code, and nothing runs off-screen.
- **Anti-goals:**
  - no arcade or "PRESS START" framing;
  - no game to play or pages to flip before the download;
  - no handwriting font;
  - no clutter;
  - AI described as optional.

## Decisions

- **Headline:** "LaTeX on your own computer, and a pleasure to write in" (chosen by the user).
- **Labels:** one real date on page one (v0.5.2 · 7 Dec 2026); later pages get headings and corner page numbers only.
- **Open:** self-hosting the fonts. The site still loads Google Fonts, which is a follow-up.

## Direction contract

THESIS: The download page is one researcher's lab notebook page, with entries, taped-in pixel plates and blue-ink margin notes. It refuses the centred hero over a grid of feature cards.

OWN-WORLD: Cream graph-ruled paper (fine blue rules, a heavier rule every fifth) on a deep sienna bookcloth ground, with a red double margin rule. Margin notes are blue-ink Garamond italic. Small-caps printed header fields read Date, Version and Page. Plates are held by translucent paper tape. Pixel art sits at whole-pixel scale in the page's own colours. The action is an ink-filled sienna button.

STORY: A LaTeX user sees a better daily editor: their own TeX, local files, live preview and plain-English errors. They pick their chapter from the margin (already use LaTeX, new to it, coming from Word) and watch the garden grow as they read. They download the right build and get the three first-launch steps straight away.

FIRST VIEWPORT:
- A cloth band holds the name and the links.
- The page-one sheet carries printed header fields: Date 7 Dec 2026 · Version 0.5.2 · Page 1.
- The left margin holds notes that route to pp. 2–4.
- The headline sits large in the body column over the lede.
- A double-ruled box holds this computer's Download, the alternatives and the TinyTeX note.
- The right rail holds the live Writing Garden plate, taped at two corners, with a caption that counts the words read.
- The app screenshot, as Fig. 2, starts at the fold.

FORM: The Lab Notebook, first on my ordered list. It was the pick, chosen over the roll's fourth-place Lab Campus; seed:542a49ee4c7ba80d.
- **Signature:** the Writing Garden's real code, fed the page's words as you scroll, grows from a seed on page one to full bloom at "Ready to write?". It is sticky in the rail on wide screens and moves to the close on narrow ones.
- **Motion:** only the plugin's own sway and twinkles when a stage changes, plus the download box turning into the next steps.

FINISH: unreviewed and undocumented is unfinished; this build ends with the finish review, the verdict, DESIGN.md, and every shipping raster carrying its provenance
