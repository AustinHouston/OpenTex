# OpenTex

A simple, reliable LaTeX editor for writing papers. OpenTex opens one project folder at a time, compiles with **your own TeX installation**, and shows the PDF beside your text. Share the folder with collaborators however you like (email, Dropbox, git): OpenTex notices when files change on disk and reloads them.

## Features

- A welcome page with your recent folders, **New Project** (a blank paper or the example), Open Folder and Import Word
- **Multiple windows**, each working in its own folder (File → New Window, Open Folder in New Window, Open Recent)
- An **example paper** (File → Open the Example Paper) laid out like a real paper (abstract, introduction, methods, results, conclusions) that teaches LaTeX as you read it: one sentence per line, paragraphs, citations, figures, tables, equations and cross-references
- Project folder with file tree (folder and file-type icons, plus tags for main, tex, pdf, refs and images); main `.tex` file is detected automatically (`% !TEX root = …`, or the file with `\documentclass`). Compile builds the main file, or the file you're editing when it is a document of its own (it has its own `\documentclass`, like a supplement `si.tex` next to the paper) or names its root with `% !TEX root = …`; the PDF panel follows
- LaTeX syntax highlighting, search, bracket matching, tabs
- Autocomplete for `\cite{…}` (from your `.bib` files), `\ref{…}` (from your `\label`s), environments and commands
- Spellcheck that ignores LaTeX commands and math (right-click for suggestions), live word count
- **SyncTeX:** double-click the PDF to jump to that line of source; `Ctrl/Cmd+J` shows the current line in the PDF
- **Live preview:** the PDF follows your typing. About a second after you pause, OpenTex builds your current text, saved or not, in the background in its own temporary folder (your files are only written by Save or Autosave) and swaps the new PDF in at the same place, briefly marking the line you edited. If the text has a mistake, the last good PDF stays and a small **Paused: error on line N** note appears on it; click it to go there. It reuses the cross-references and bibliography of your last compile, runs one TeX pass at low priority (about half a second for a 70-page paper), waits longer on battery, and pauses while the window or the PDF is hidden. Turn it off in Settings → Compiling. **Compile** still makes the final PDF in your folder
- Git branch and change count in the status bar
- Compile with latexmk (or pdfLaTeX/XeLaTeX/LuaLaTeX + BibTeX/Biber directly), compile-on-save, clickable error list
- **Errors in plain English:** each LaTeX error or warning gets a short explanation (what went wrong and where) and, where the fix is clear, a one-click fix: add the missing package, change `_` to `\_`, use the closest citation key or label, fix a picture's path, combine clashing package options, and many more
- **File management in the file list:** rename, move (drag onto a folder), duplicate, new folder, and delete (to the Trash). Comments, open tabs and the main file stay attached, and OpenTex offers to update `\input`, `\includegraphics` and `\bibliography` lines that point at the old name
- **Find in All Files** (`Ctrl/Cmd+Shift+F`; `Ctrl/Cmd+F` finds in the open file): search and replace across all the paper's files, with match case, whole word and pattern options
- **Outline panel:** the whole paper's sections, figures and tables in reading order across all its files, with word counts per section; click to jump there
- **Paste a picture** (a screenshot, or an image copied from PowerPoint or a browser) or drop image files on the text to make a figure: OpenTex saves it in `figures/` and writes the figure, caption and label. **Paste cells from Excel**, Google Sheets or Word to get a LaTeX table (Undo gives you the plain text instead; `Ctrl/Cmd+Shift+V` always pastes plain text), or use Insert → Table → From a CSV file
- **Add a reference by DOI** (Insert → Citation → Add by DOI, or File → Add Reference by DOI…): paste one or more DOIs or arXiv IDs, and OpenTex fetches the reference, adds it to your `.bib` and cites it. Pasting a DOI in the text offers the same
- **Add references from Stacks** (Citations → From Stacks, or File → Add References from Stacks…): [Stacks](https://github.com/AustinHouston/Stacks) is OpenTex's companion citation manager, which keeps your papers in a plain folder. Search or pick a collection, tick papers, and OpenTex adds them to your `.bib` with their Stacks cite keys and cites them at the cursor. Papers already in your `.bib` are only cited. OpenTex reads the library folder directly, so Stacks doesn't need to be open; a library inside the paper's folder (`library/`) is offered first
- Built-in PDF viewer that keeps your place between compiles
- **Saves automatically** 2 seconds after you stop typing (without compiling), and brings back unsaved changes if OpenTex closes unexpectedly. **File → Version History…** shows earlier versions of each file with what changed, and restores any of them (Undo works); **Changes Since…** lists what changed in the project since a time you pick, or since you last had it open, including changes a co-author made outside OpenTex. Versions are kept in OpenTex's own folder, not in your project.
- 12 built-in themes with previews in Settings, plus your own
- **A ribbon like Word's**, with five tabs (Home, Insert, Design, Citations, Review) plus **Settings**, and, at the right end of the tab row, a **Help** menu and a button that collapses the ribbon:
  - **Home:** New Project, Open (a folder, or a recent one), Save, Import Word and Export Word, then Word's formatting tools, each writing ordinary LaTeX: **Font** (Computer Modern, Times, Helvetica, Courier, Palatino and other common fonts; ones not installed yet are listed apart, with a download button), **size** in points, grow and shrink, **bold**, *italic*, superscript, subscript and **font color**; **Paragraph** (bulleted, numbered and description lists, quote; align left, center, right or justify); and **Styles**, a box showing the line's style (Normal, Title, Chapter, Section, Subsection, Subsubsection, Paragraph) with **Promote** and **Demote** to change a heading's level. The buttons show what applies at the cursor, the way Word's do, and the same tools are in the **Format** menu.
  - **Insert:** **Table** (pick a size from a grid), **Equation** (numbered, aligned, inline, and templates for fractions, roots, sums, integrals, derivatives, matrices, cases), **Symbol** (150+ symbols: every Greek letter in both cases, operators, relations, arrows, sets, physics symbols and accents, with search), **Figure** (from your project's images), **Link**, **Cross-reference** (with autocomplete), **Footnote** and **Contents**. Symbols are wrapped in `$…$` automatically when you're not already in math, and OpenTex offers to add packages such as `amssymb` when something needs one.
  - **Design:** switch the whole paper's look with one click: Article, Nature-style, Science-style, Physical Review-style, IEEE conference (official IEEEtran class) and Review draft (double spaced, line numbers). Only the class, margins, font, line spacing and citation/reference style change, in the main file and in a preamble file it pulls in with `\input{preamble}`; your text isn't touched. Your own setup is saved as **Custom** the first time you switch, so you can always go back to it exactly. (The "-style" presets imitate each journal's look with standard packages; for a final submission, use the journal's own template.)
  - **Citations:** Cite, From Stacks, Add by DOI, Import References, Open .bib
  - **Review:** Send to Coworker, Open Returned File, Review PDF, Suggestions (the panel, with its Markup setting), Accept, Reject, Add Comment, Comments, Version History, Compare with Earlier…
  - **Help** (menu): Report a Bug, Suggest a Feature, See All Issues on GitHub, How to Make a Plugin, Open the Example Paper, Check for Updates. All but How to Make a Plugin are also in the app's own Help menu.
  - **Settings** (after Review): opens Settings, where **Plugins** turns each plugin on or off and opens the plugins folder
  Click the open tab, or the arrow at the right end of the tab row, to collapse the ribbon to its tabs; `Ctrl/Cmd+Shift+I` hides or shows it. In a narrow window the tiles drop their labels (the tooltips still say what each does), and anything that still doesn't fit scrolls sideways with a faded edge.
- Interface zoom with `Ctrl/Cmd +` and `Ctrl/Cmd −`
- **Free layout and several file windows:** every panel (Project, Files, PDF, Comments, Outline, Search, Problems and plugin panels) can be dragged by its title bar onto another one: drop it on a panel's edge to split it there, in the middle to swap the two, or on the edge of the window for a full-height or full-width column. Right-click a panel and choose **Split Right… / Left… / Down… / Up…** to put any panel, or a new file window, beside it. Each **Files** window has its own tabs; drag a tab to another window, along the tab bar to reorder, or onto a panel's edge to open it in a new window there. Pictures and PDF figures open in a file window too. Panels can be resized, collapsed (click the arrow or double-click the title) or hidden; the **Panels** button in the toolbar shows hidden panels, saves the arrangement under a name (**Save Layout…**) and switches between saved layouts under **My Layouts**; **Reset Layout** returns to the layout you saved or picked last, or to the standard one. Suggested changes show in the text only while the Changes panel is open, the way comment highlights follow the Comments panel. Each project reopens exactly as you left it: its panels, file windows, open tabs, the cursor in each file and the folders open in the Project list (kept in OpenTex's own folder, not in the project). Folders in the Project list start closed.
- **Plugins** that add panels on the right, such as the built-in **Forest Timer** (a Pomodoro timer with a pixel forest that grows while you work)
- **Writing Garden** plugin: a pixel windowsill where each day's writing grows a plant, with past days resting on a shelf and rare plants for milestones
- **Focus mode** (`Ctrl/Cmd+Shift+D`, `Esc` to leave): hides everything except the text, centers it, and dims all but the current paragraph
- **Comments** like Word's, kept in a small file beside your `.tex` files so they travel with the folder (see below)
- **Send to a coworker, review their changes like Word's Track Changes:** coworkers get an ordinary Word file, edit it in Word and send it back; their edits show up in your LaTeX as suggested changes you accept or reject one by one. **AI reviewers** (Claude Code, Claude Desktop and other MCP apps) can suggest changes the same way (see below)
- **One-click TinyTeX install** if you don't have TeX, and missing packages are installed when a paper needs them
- **Report a bug or suggest a feature** (Help menu, or Settings → Help and feedback): opens a new GitHub issue in your browser with your OpenTex version, system and TeX already filled in (never names, file paths or text from your papers)
- **Updates:** once a day OpenTex checks GitHub for a newer version and says so in the status bar. Click **Install** and OpenTex downloads it, checks it against GitHub's SHA-256, and installs it when you quit (or straight away with **Restart now**); nothing downloads until you click. Where OpenTex can't replace itself (the Windows portable zip, or a Mac app still running from the disk image), the notice offers **Download** instead, which opens the release page. Help → Check for Updates… checks now; turn the daily check off in Settings

## Download

| Your computer | Download |
| --- | --- |
| **Mac** with Apple silicon (M1 or newer) | **[OpenTex-mac-apple-silicon.dmg](https://github.com/AustinHouston/OpenTex/releases/latest/download/OpenTex-mac-apple-silicon.dmg)** |
| **Mac** with an Intel processor | **[OpenTex-mac-intel.dmg](https://github.com/AustinHouston/OpenTex/releases/latest/download/OpenTex-mac-intel.dmg)** |
| **Windows** | **[OpenTex-windows-setup.exe](https://github.com/AustinHouston/OpenTex/releases/latest/download/OpenTex-windows-setup.exe)** (installs just for you, no admin needed) |
| **Windows**, if installers are blocked | **[OpenTex-windows-portable.zip](https://github.com/AustinHouston/OpenTex/releases/latest/download/OpenTex-windows-portable.zip)** (nothing to install: unzip and run) |
| **Linux**, 64-bit Intel or AMD | **[OpenTex-linux.AppImage](https://github.com/AustinHouston/OpenTex/releases/latest/download/OpenTex-linux.AppImage)** (nothing to install: make it executable and run) |

There's also a download page at <https://austinhouston.github.io/OpenTex/>. All versions are on the [Releases page](https://github.com/AustinHouston/OpenTex/releases).

## Installing

No administrator rights are needed on any of them.

### Mac

Not sure which Mac you have? Apple menu → **About This Mac**: "Chip: Apple M…" means Apple silicon, "Processor: … Intel" means Intel.

1. Open the **.dmg** and drag **OpenTex** to **Applications**. If you aren't allowed to change Applications, drag it to your **Desktop** or **Documents** folder instead. It runs from anywhere.
2. Open OpenTex. The first time, macOS says it can't verify the developer. Click **Done**.
3. Open **System Settings → Privacy & Security**, scroll down to the message about OpenTex, and click **Open Anyway**. You only do this once.
   (On macOS 14 or earlier, you can instead right-click the app, choose **Open**, then **Open** again.)

### Windows

- **Installer:** double-click **OpenTex-windows-setup.exe**. If Windows says *"Windows protected your PC"*, click **More info → Run anyway**. OpenTex installs into your own user folder and adds a Start menu and desktop shortcut.
- **Portable (if the installer is blocked):** right-click **OpenTex-windows-portable.zip → Properties**, tick **Unblock**, and click **OK**. Then right-click it, choose **Extract All**, and double-click **OpenTex.exe** in the extracted folder. Keep that folder somewhere like Documents.

### Linux

Download **OpenTex-linux.AppImage** (64-bit Intel and AMD). Make it executable (right-click → **Properties → Permissions → Allow executing file as program**, or `chmod +x OpenTex-linux.AppImage`), then double-click it. Nothing is installed, so keep the file somewhere like your home folder.

To connect an AI reviewer, copy the command from **Settings → AI reviewers** as on the other systems. On Linux it points at a small `opentex-mcp` script in OpenTex's settings folder, which starts the server from inside the AppImage. If you move the AppImage, open it once from its new place and the script follows.

### On work or government computers

Some managed computers hide the *Open Anyway* / *Run anyway* buttons because policy only allows signed apps. If you don't see them, ask your IT help desk to approve OpenTex. It's open source, so they can review the code or build it themselves. Signed releases (see [Code signing](#code-signing)) remove this step entirely.

## Bringing in your existing work

### Word documents

Choose **File → Import Word Document…**, or drag a `.docx` file onto the OpenTex window. OpenTex makes a new project folder next to it (you can pick another place), laid out like the example paper:

```
Timing paper/
  main.tex              a short preamble (the Article design), title and authors, one \input per section
  sections/
    abstract.tex        a real abstract, if the document has an "Abstract" heading
    introduction.tex    one file per top-level Word heading, in order
    methods.tex …
  figures/
    fig1.png …          numbered in the order they appear; each figure is labelled fig:1, fig:2 … for \ref
  refs.bib              if the document has citations from Zotero, Mendeley or EndNote that Pandoc can read
  original/
    Timing paper.docx   a copy of the Word file, for reference
```

Headings, formatting, lists, tables and footnotes come across, and Word equations become LaTeX math. Sections are numbered, and the text is written one sentence per line (it compiles the same, and is easier to edit and compare). Only packages that come with small TeX installations such as TinyTeX are used.

Tracked changes are accepted, and Word comments become [OpenTex comments](#comments). Your Word file isn't changed.

The conversion uses [Pandoc](https://pandoc.org), a free document converter. The first time, OpenTex offers to download it (about 35 MB) into its own folder, with no administrator rights needed. If your network blocks that, install Pandoc from pandoc.org (on Windows, the `.msi` installs just for you), and OpenTex will find it.

Older `.doc` files must be saved as `.docx` in Word first. Pictures stored in Windows-only formats (EMF/WMF) must be re-saved as PNG under the same name (`fig3.emf` → `fig3.png`); OpenTex lists any it finds.

To send a paper to a co-author or journal as a Word file, choose **File → Export to Word…** (or **Export Word** on the ribbon). The main file and everything it includes become one `.docx`, with figures, equations (numbered), tables, numbered sections, and citations and the reference list written out as text. The Word file looks like the paper: the same page size, margins, columns, fonts, heading styles and citation style. When the paper has been compiled, section, equation, figure and reference numbers are the ones in the PDF, IEEE's Roman numerals and appendix letters included. Open comments become Word comments; resolved ones are left out. Your `.tex` files aren't changed. Word can't reproduce every LaTeX layout, so check tables and figure placement; PDF and EPS figures are turned into PNG on macOS and Windows.

For co-authors and supervisors who just want to read and print, choose **File → Export Review PDF…** (or **Review PDF** on the ribbon). It makes a PDF with a wider right margin where the comments appear as notes, with their replies, next to the highlighted text. Comments in headings, captions, equations or tables go to the nearest place a note fits. You can also mark the changes since you last had the project open, since a date and time, or since a saved version: added words are underlined in blue and removed words struck through in red (OpenTex uses latexdiff when it's installed). Everything happens in a temporary copy, so your files aren't changed, and if the marked-up copy won't compile, OpenTex tries simpler versions and tells you what it left out.

### EndNote, Zotero and Mendeley libraries

Choose **File → Import References…**, or drag the exported file onto the window. OpenTex adds the references to your project's `.bib` file with readable keys (like `novoselov2004electric`), and skips ones already there. If your main file has no bibliography yet, it offers to add one.

- **EndNote:** select all references, choose **File → Export…**, and pick **XML** as the type.
- **Zotero / Mendeley:** export the library or collection as **BibTeX** or **RIS**. Zotero's CSL JSON works too.
- Downloads from Web of Science, Scopus or PubMed in RIS format also work.

## Comments

Comments work like comments in Word. Select a word, a sentence or several paragraphs, in the editor or in the PDF, and click the **+ Comment** bubble (or right-click). To comment on a single spot, put the cursor there and press `Ctrl/Cmd+Shift+M`. Commented text is highlighted, and clicking it shows the comment in the **Comments** panel, where you can reply, resolve or delete it.

Your `.tex` files are never touched. Comments are kept in `comments.opentex.json` in the project folder, so they travel with the folder (email, Dropbox, git) and never appear in the PDF. Each comment remembers the text it's on and the words around it:

- When you edit in OpenTex, comments move with the text.
- When a file is changed outside OpenTex (another editor, a collaborator, git), OpenTex finds each comment's text again.
- If a comment's text was rewritten or deleted, the comment is marked **Not found in the text**. Select the right text and click **Re-link** to attach it again.

Projects that used the older format (`%@comment` lines in the `.tex` files) are converted when you open them, and comments from Word documents come across the same way. Set your name once in Settings.

## Sending a paper for review

Coworkers don't need LaTeX, OpenTex or git: they get a Word file and send it back. Coworkers who have OpenTex get an OpenTex review copy instead (below).

1. **Review → Send to Coworker…**. Type their name, choose **Word**, and tick **Include my comments** if you want them in the file. OpenTex makes a Word copy of the paper, such as *My paper – for Jane.docx*, with **Track Changes already on**.
   - On a Mac the share menu opens (Mail, Outlook, Messages, AirDrop) with the file attached. On Windows a new Outlook email opens with it attached; without classic Outlook, the file is shown in its folder so you can attach it yourself.
2. They edit and comment in Word as usual, and reply with the file attached. Google Docs works too: open it, edit in **Suggesting** mode, then **File → Download → Microsoft Word**.
3. **Drag the returned file onto the OpenTex window** (or use Review → **Open Returned File**). Saving it into the paper's folder works too: OpenTex notices it and offers to show it. OpenTex recognises which copy it is, then tells you what came back, for example *"Jane's copy (sent 3 Dec): 23 changes and 4 comments; 2 overlap edits you've made since."*

Their changes then appear in your LaTeX, the way Word shows tracked changes: the words they replaced are struck through and their new words underlined, in their colour, with a bar beside each changed line. Nothing in your `.tex` files changes until you accept.

- **Accept or reject** each change from its card in the **Suggestions** panel, from the card that appears when you point at it, or with the keyboard (below). **Accept ▾** and **Reject ▾** on the Review tab also do every change, or every change from one person. Undo works, and Version History keeps the text from before Accept All.
- **Markup ▾** switches between **All Markup**, **Simple Markup** (only the bars), **No Markup** (your text as it is) and **With Suggestions** (a preview of the paper with every change applied).
- **Several people can review at once.** Each gets a colour, and the panel can show one person or one review at a time.
- **If you edited the same sentence after sending it**, the card says so and shows both versions: **Use theirs** or **Keep yours**.
- **Changes OpenTex can't place** in the source (for example inside an equation or a table) are listed at the end with their text, so nothing is lost: **Copy** it, or **Go near it**.
- **Their Word comments and replies** come in as comments. Word-only formatting (fonts, colours) isn't brought over.

Suggested changes are kept in `changes.opentex.json` in the project folder, and each copy you sent in `.opentex/sent/`, so a reply can be reviewed on any computer that has the folder.

### If your coworker has OpenTex

Choose **OpenTex** instead of Word in **Send to Coworker…** (OpenTex remembers which each person uses). They get one `.opentex` file, for example *My paper – for Jane.opentex*, with the paper's LaTeX, figures and bibliography, and your comments if you include them.

- **They double-click it** (or drop it on OpenTex). It opens as a folder of its own, a *review copy*, that they can edit and compile. Their edits are tracked the way Word's Track Changes does: new text underlined, removed text struck through, a bar beside each changed line, and **Undo this change** on each one. A bar at the top says whose paper it is.
- **Send Back to Austin…** (in that bar, or on the Review tab) makes one reply file and opens the share menu or Outlook, as above.
- **You drop the reply on your window** (or double-click it). Their changes appear in the **Changes** panel like a Word reply's, but compared on the LaTeX itself, so edits inside equations, tables and commands land exactly. Their new comments and replies to your comments come in too; files they added are saved in `.opentex/received/`.

### AI reviewers

An AI app that supports MCP (Claude Code, Claude Desktop and others) can review your paper through OpenTex's small built-in MCP server. It reads the paper and suggests changes and comments, which arrive in the **Changes** panel while it works, marked **AI**. It never edits your `.tex` files itself: you accept or reject each change as above.

- **Set it up:** Settings → **AI reviewers** shows the exact command for Claude Code (with a Copy button) and the setting for Claude Desktop.
- **Ask for a review:** in Claude Code, in the paper's folder, use one of the ready-made reviews: `/mcp__opentex__referee`, `copy_edit`, `consistency`, `clarity`, `abstract_and_title`, or `journal_fit` (give the journal's name). Or simply ask it to review the paper with OpenTex.
- **Standing instructions:** write them in `.opentex/review-guide.md` (Settings → AI reviewers → **Write notes for reviewers…**), for example your field's style or what not to change. Reviewers read it first.
- **What you decided is remembered:** an AI reviewer can see which of its changes you accepted or rejected and your reasons, and take them into account next time.
- **Privacy:** OpenTex itself sends nothing anywhere. Your AI app sends what it reads to its provider, as it does for anything else you ask it.

## Plugins

Plugins add panels you can place anywhere. Turn them on or off in **Settings → Plugins** (or the app's **Plugins** menu). Built in: **Forest Timer** (a Pomodoro timer with a growing pixel forest), **Lava Lamp** (a retro pixel lava lamp in several colors) and **Starship** (a pixel spaceship flying through space that speeds up the more you type) and **Writing Garden** 🌱 (see below). To write one, make a folder in the plugins folder (Settings → *Open plugins folder*) with:

- `plugin.json`: `{ "id": "my-plugin", "name": "My Plugin", "description": "…", "icon": "🔖", "panel": "index.html" }`
- `index.html`: an ordinary web page. Add `<script src="opentex-sdk.js"></script>` to get:
  - `OpenTex.onTheme(fn)`: the current theme (its colors are also set as CSS variables such as `--bg`, `--text`, `--accent`)
  - `OpenTex.onContext(fn)`: the open project, file and word count
  - `OpenTex.onActivity(fn)`: called while you type, with how many characters changed since the last call
  - `OpenTex.storage.get(key)` / `OpenTex.storage.set(key, value)`: saved between sessions
  - `OpenTex.notify(title, body)`: a system notification

Plugin pages run in a sandboxed frame. They can't read your files or reach the rest of OpenTex, only this API. See [`plugins/forest-timer`](plugins/forest-timer) for a complete example.

**Writing Garden** turns each day's writing into a little pixel plant on a windowsill. It counts the words you add to a paper each day (net, so cutting text counts too, but a day never goes below zero; switching files or papers never counts). The plant grows from a seed to a sprout, a young plant, buds and flowers, blooming when you reach your daily goal, or at about 750 words if you leave the goal off (set it with the ⚙ button). Each day you write leaves a pot on the shelf above; hover to see the date and words, and use the arrows for older days. Milestones bring rare plants with a small note: a sunflower at 1,000 words in a paper, a moon cactus at 10,000, a blossom tree that changes with the seasons for 7 days in a row, and a golden laurel when you mark a paper finished. Days you don't write simply rest. Your counts stay on your computer, in the plugin's own storage. It only redraws when something changes, so it uses almost no CPU while open.

## Keyboard shortcuts

| Action | macOS | Windows |
| --- | --- | --- |
| New window | ⇧⌘N | Ctrl+Shift+N |
| Open folder | ⌘O | Ctrl+O |
| Save | ⌘S | Ctrl+S |
| Compile | ⌘↩ | Ctrl+Enter |
| New file | ⌘N | Ctrl+N |
| Bold / italic | ⌘B / ⌘I | Ctrl+B / Ctrl+I |
| Grow / shrink font | ⇧⌘. / ⇧⌘, | Ctrl+Shift+. / Ctrl+Shift+, |
| Normal text / Section / Subsection / Subsubsection | ⌥⌘0 / ⌥⌘1 / ⌥⌘2 / ⌥⌘3 | Ctrl+Alt+0 / 1 / 2 / 3 |
| Focus mode | ⇧⌘D | Ctrl+Shift+D |
| Show or hide Project / Comments / PDF | ⇧⌘T / ⇧⌘C / ⇧⌘P | Ctrl+Shift+T / Ctrl+Shift+C / Ctrl+Shift+P |
| Add comment | ⇧⌘M | Ctrl+Shift+M |
| Next / previous suggested change | ⌥⌘] / ⌥⌘[ | Ctrl+Alt+] / Ctrl+Alt+[ |
| Accept / reject suggested change | ⌥⌘↩ / ⌥⌘⌫ | Ctrl+Alt+Enter / Ctrl+Alt+Backspace |
| Find in file / all files | ⌘F / ⇧⌘F | Ctrl+F / Ctrl+Shift+F |
| Paste as plain text | ⇧⌘V | Ctrl+Shift+V |
| Show line in PDF | ⌘J | Ctrl+J |
| Bigger / smaller / actual size | ⌘+ / ⌘− / ⌘0 (Ctrl works too) | Ctrl++ / Ctrl+− / Ctrl+0 |
| Settings | ⌘, | Ctrl+, |

## You need TeX installed

OpenTex uses the TeX on your computer. If none is found, OpenTex offers to install **TinyTeX** for you (~100 MB, a standard TeX Live, installed in your user folder with no administrator password). You can also do it any time from **Build → Install TinyTeX…**. With TinyTeX, when a paper needs a package you don't have, OpenTex offers to install it.

You can also use a full distribution: **MacTeX** (<https://tug.org/mactex/>) on macOS or **MiKTeX** (<https://miktex.org/>) on Windows.

OpenTex looks in the usual install locations. If it can't find yours, set the folder in **Settings → TeX folder**.

## Customizing

- **Themes:** Settings → *Open themes folder*, then drop in a `.json` file shaped like [`src/renderer/src/themes/dark.json`](src/renderer/src/themes/dark.json). Any key you leave out falls back to the default.
- **Settings file:** Settings → *Open settings.json*.
- **Per-project options** (main file, engine) live in `<project>/.opentex/project.json`, so collaborators get the same setup.

## Development

```bash
npm install
npm run dev        # run with hot reload
npm run typecheck
npm test           # unit tests (vitest)
npm run dist:mac   # build a .dmg (dist/)
npm run dist:win   # build a Windows installer (dist/)
```

### Making a release

Bump `version` in `package.json`, then push a tag:

```bash
git tag v0.2.0 && git push origin v0.2.0
```

GitHub Actions ([.github/workflows/release.yml](.github/workflows/release.yml)) builds the Mac, Windows and Linux downloads and publishes them as a release. The file names stay the same every time, so the download links above always get the newest version.

### Code signing

Unsigned apps trigger the one-time security prompts described in [Installing](#installing), and some managed computers block them outright. Signing removes that:

- **Mac:** an Apple Developer ID (Apple Developer Program, $99/year). With it, the release is signed and notarized, and it opens with no warning.
- **Windows:** a code-signing certificate. Open-source projects can get one free from the [SignPath Foundation](https://signpath.org/); Azure Trusted Signing is a low-cost alternative.
- Your institution may already have certificates its IT department can sign with.

Add the certificates as repository secrets (names are listed at the top of the release workflow) and every release after that is signed automatically.

Code layout:

- `src/main/`: Electron main process (project folder, TeX detection and compiling, TinyTeX installer, settings)
- `src/preload/`: the small API the page is allowed to use
- `src/renderer/`: the UI (CodeMirror 6 editor, pdf.js viewer, themes, focus mode, comments, plugin dock)
- `plugins/`: built-in plugins and the plugin SDK
- `scripts/make-icon.cjs`: draws the app icon (`npx electron scripts/make-icon.cjs`)

## License

Copyright © 2026 Austin Houston

OpenTex is free software: you can redistribute it and/or modify it under the terms of the
[GNU Affero General Public License](LICENSE) as published by the Free Software Foundation, either
version 3 of the License, or (at your option) any later version.

OpenTex is distributed in the hope that it will be useful, but WITHOUT ANY WARRANTY; without even
the implied warranty of MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE. See the
[GNU Affero General Public License](LICENSE) for more details.

In short: you can use OpenTex for anything, including at work. If you share a copy or a changed
version, or offer it to people over a network, it must stay open source under the same license,
keep the copyright notices, and say what you changed.

The OpenTex name and icon are not covered by the license: a changed version needs its own name and
icon. See [TRADEMARKS.md](TRADEMARKS.md).

Versions up to and including v0.4.2 were released under the MIT License.
