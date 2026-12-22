# Slides — Frédérick Madore

Conference talks, lectures and keynotes by **[Frédérick Madore](https://www.frederickmadore.com/)** —
historian of Islam in West Africa, researcher and data curator at the [Africa Multiple Cluster of
Excellence](https://www.africamultiple.uni-bayreuth.de/en/index.html), University of Bayreuth.
The decks range across Islam in West Africa, digital humanities, artificial intelligence, and
the **[Islam West Africa Collection (IWAC)](https://islam.zmo.de/s/westafrica/)**.

Built as offline-capable [reveal.js](https://revealjs.com) decks on a shared **“Broadsheet”**
theme, using the Africa Multiple Cluster of Excellence logo and the University of Bayreuth
colour palette.

**Live: <https://slides.frederickmadore.com/>**

---

## Design philosophy — “Broadsheet”

A bold scholarly broadsheet, not a slide template. Three rules carry the whole system:

1. **Inverted type hierarchy.** The newspaper-gothic (**Libre Franklin**, set bold at
   700) is the *loud* display voice — headlines, statements and divider titles, set big
   and tight. The humanist book serif (**EB Garamond**) is the *quiet*
   counter-voice — body prose, leads and quotations. This is the reverse of a
   conventional academic deck, where a serif leads and a gothic is reduced to tiny
   labels. One pair of (variable, self-hosted) fonts; opposite personality.
2. **Colour is a field, not a sprinkle.** The Bayreuth palette is spent as flat
   structural planes and heavy rules, never as a timid accent wash. **Green leads**
   (full-bleed section dividers, the marker bar above every slide title, folios and
   links), **navy is the deep pole** (the closing field and the alternate divider),
   and **gold is the single spark** (plate rules on the dark fields).
3. **Crisp, high-contrast page.** Near-black ink on a cool near-white — no warm-paper
   wash. Structure is drawn with confident 3–6px rules instead of faint hairlines.

**Signature device:** a heavy green marker bar sits above every standard slide title
(add `.no-rule` to drop it); it is the slide's one mark. A slide carries one overline at
most (an authored `.kicker` replaces the engine's running head), labels inside the slide
are in sentence case, and metrics run oversized.

The design system is recorded in [`DESIGN.md`](DESIGN.md) — tokens, named rules and
component specs derived from the shipped theme (machine-readable sidecar in
`.impeccable/design.json`) — and the durable product context in [`PRODUCT.md`](PRODUCT.md).
How the rules were arrived at, and the values they replaced, is in
[`docs/design-history.md`](docs/design-history.md).

---

## Structure

```
slides/
├── index.html            ← landing page (GENERATED from both manifests)
├── shared/               ← the reusable ENGINE, one copy shared by every talk
│   ├── theme.css deck.js     GENERATED public bundles (stable deck URLs)
│   ├── poster.css poster.js  GENERATED Bayreuth Broadsheet poster engine (no reveal.js)
│   ├── src/
│   │   ├── theme/            focused CSS partials: foundations, layouts, chrome…
│   │   ├── deck/             focused JS partials: TOC, fitting, embeds, diagnostics…
│   │   └── poster/           focused CSS/JS partials for large-format A0/A1 posters
│   ├── highlight.min.js      slim vendored highlight.js (see vendor-manifest.json)
│   ├── logo-*.{png,svg}      Africa Multiple, Bayreuth, KCL marks
│   ├── favicon.svg (+ PNGs)  the tab icon: the house mark, not an institution's
│   ├── assets/               images used by more than one talk
│   ├── fonts/                self-hosted EB Garamond + Libre Franklin + JetBrains Mono
│   ├── brands/zmo/           opt-in ZMO skin (zmo.css/zmo.js, logos, Carlito)
│   └── reveal/               vendored reveal.js v6 + plugins (offline)
├── talks/
│   ├── talks.json            ← the TALK MANIFEST (one record per published talk)
│   ├── _template/            minimal starter (tools/new-talk.py copies this)
│   ├── _template-zmo/        ZMO-branded starter (new-talk.py --brand zmo)
│   ├── _showcase/            the full layout catalogue (never published)
│   └── YYYY-MM-DD-place-title/
│       ├── index.html            (slides + DECK_CONFIG; points to ../../shared)
│       ├── read.html             (GENERATED reading edition, with the citation)
│       ├── preview.jpg           (its picture on the landing page)
│       └── assets/               (this talk's images / embedded files)
├── posters/
│   ├── posters.json          ← the POSTER MANIFEST (Bayreuth Broadsheet posters)
│   ├── _template/            A0/A1 poster starter (tools/new-poster.py copies this)
│   └── YYYY-MM-DD-place-title/
│       ├── index.html            (semantic HTML + POSTER_CONFIG; points to ../../shared)
│       ├── read.html             (generated reflowing reading edition for QR visitors)
│       └── assets/               (this poster's QR code / figures)
├── tools/
│   ├── new-talk.py           scaffold a talk (slug, metadata, manifest, QR)
│   ├── new-poster.py         scaffold an A0/A1 Bayreuth poster (metadata, manifest, QR)
│   ├── build-index.py        render the landing page, slide search, reading
│   │                         editions + sitemap from the manifests and decks
│   ├── capture-previews.mjs  the landing page's picture of each talk
│   ├── preflight.py          offline inventory and rehearsal timing of a deck
│   ├── zenodo.py             prepare Zenodo drafts for DOIs (never publishes)
│   ├── audit.py              one-command repository audit (static checks + tests)
│   ├── browser-check.mjs     Playwright checks at 3 viewport sizes
│   ├── visual-diff.mjs       tolerant screenshot comparison (CI)
│   ├── build-shared.mjs      assemble/check the stable shared bundles
│   ├── validate.mjs          `npm run validate`: every CI check in one command
│   ├── export-pdf.mjs        per-deck slides.pdf + social-card.png, and the
│   │                         landing page's own card (CI)
│   ├── contact-sheet.mjs     `npm run sheets`: every slide on 3×3 review sheets,
│   │                         and posters
│   ├── capture-visual.mjs    the screenshots visual-diff.mjs compares (CI)
│   ├── browser-check-regression.mjs  proves the browser checks fail on broken pages
│   ├── fixtures/             the deck the engine tests drive (never published)
│   ├── check-links.py        external links in published decks (weekly, not CI)
│   ├── strip-notes.py        allowlisted publication build: no notes, no comments
│   ├── fetch-highlight.py    regenerate the slim highlight.js bundle
│   ├── fetch-fonts.py        transactionally re-vendor fonts + checksums
│   ├── lib/                  shared Node runtime/server/cache helpers
│   ├── slideslib/            validated manifest + generated deck metadata
│   └── test_*.py test-*.mjs  unit tests (Python unittest, node --test)
├── docs/                     design-history.md (why DESIGN.md's rules exist) and
│                             audits/ (dated repository reviews and what came of them)
├── package.json lock         pinned browser/visual tooling and local scripts
├── requirements-dev.txt      pinned QR-generation dependency
├── serve-deck.py             ← no-cache dev server (serves the whole repo)
├── .github/workflows/        pages.yml — validate, build and deploy
│                             link-check.yml — weekly link rot check;
│                             vendor-check.yml — weekly, opens a `vendor-update` issue;
│                             browser-smoke.yml — Firefox and WebKit
└── .nojekyll  CNAME  404.html  robots.txt  sitemap.xml  search.json  LICENSE.md
    THIRD_PARTY_NOTICES.md  CITATION.cff  PRODUCT.md  DESIGN.md  README.md
```

Each talk references the one shared engine via `../../shared/…`, so a fix to `theme.css`
or `deck.js` updates **every** talk. All paths are relative, so the site works whether it is
served from the custom domain or a subpath — `fmadore.github.io/slides/` still resolves and
redirects to `slides.frederickmadore.com`.

---

## Add a new talk

One command scaffolds everything:

```bash
python3 tools/new-talk.py \
  --date 2026-09-01 --place bayreuth \
  --title "My talk" --venue "Conference · Bayreuth · 1 Sept 2026" \
  --event "Conference · Bayreuth" --desc "One-line description." --lang en
```

It copies `talks/_template`, fills the metadata (DECK_CONFIG, cover, canonical
URL + social metadata), registers the talk in [`talks/talks.json`](talks/talks.json),
regenerates the landing page and writes a QR code pointing at the final URL
(install once with `python -m pip install -r requirements-dev.txt`). The entire
deck is staged first; if generation fails, the manifest and generated site files
are rolled back. `--dry-run` validates without writing, and `--no-qr` deliberately
removes the QR markup and avoids the Python dependency.
Then edit the slides; the full layout catalogue with copy-paste examples lives
in `talks/_showcase/` (preview at `/talks/_showcase/`).

For a talk in the Leibniz-Zentrum Moderner Orient's corporate design, add
`--brand zmo`: the deck starts from `talks/_template-zmo/`, which loads the
opt-in skin in `shared/brands/zmo/` and reproduces the ZMO PowerPoint template
(its starter slides double as the ZMO component catalogue). The Bayreuth deck
stays the default; see "Brand skin: ZMO" in [DESIGN.md](DESIGN.md).

Doing it by hand instead: copy `talks/_template`, add an entry to
`talks/talks.json`, and run `python3 tools/build-index.py`. The marked SEO and
DECK_CONFIG metadata blocks are generated from the manifest; use optional
`deckTitle` when the in-deck title should be longer than the landing-page title.
Edit slide content outside those generated markers.

### Add a poster

`tools/new-poster.py` does the same for an A0 or A1 conference poster:

```bash
python3 tools/new-poster.py \
  --date 2026-09-01 --place bayreuth --title "My poster" \
  --size a0 --orientation portrait --slides-slug 2026-09-01-bayreuth-my-talk
```

It copies `posters/_template`, registers the poster in
[`posters/posters.json`](posters/posters.json) and writes its QR code. With
`--slides-slug` the landing page shows it as a **Poster** link on that talk's row;
without one it gets its own entry. The QR code opens the poster page, so **do not
change the slug once the sheet is printed**. Print from the exported `poster.pdf`
(`node tools/export-pdf.mjs --posters <slug>`), which is checked to be one page at
the exact paper size.

**Citation metadata.** The same generated block makes every deck citable by
machine as well as by eye. Highwire `citation_*` tags (title, each presenter,
date, event, language, keywords and the PDF) are what Zotero's browser
connector and Google Scholar read: Zotero saves a deck as a *conference paper*
named for its event, with `slides.pdf` attached — `citation_conference_title`
is what stops it guessing "journal article". The JSON-LD block names the
presenters (the site owner with an ORCID), the event, the social card and the PDF.
A manifest `pdf` override (absolute, or relative to the site root) is followed
everywhere the PDF is named.

Every reading edition ends with **Cite this talk**: a reference in Chicago style
and a BibTeX record, each with a copy button. Both come from the manifest, in
the talk's language, and cite the DOI once there is one.

### After the talk

Add what exists to the talk's entry in `talks/talks.json`, then run
`python3 tools/build-index.py`. Each appears on the landing page and at the top
of the reading edition:

| Field | Holds |
|---|---|
| `video` | address of the recording |
| `paperUrl` | address of a related paper |
| `doi` | the bare identifier, `10.5281/zenodo.123` |
| `eventUrl` | the event's own page |
| `preview` | the slide pictured on the landing page, as in the address after `#/` (`7`, `14/1` or an id); then run `node tools/capture-previews.mjs --decks <slug>` |

**DOIs through Zenodo.** `python3 tools/zenodo.py` shows the record each talk
would get and sends nothing. With a Zenodo token in `ZENODO_TOKEN` (scope
`deposit:write` only), `--send` creates private drafts holding the published
PDF, or updates those it made before; `--posters` adds the posters and
`--sandbox` rehearses on Zenodo's test site. The script has no way to publish,
because a published record can be deleted only within 30 days, and leaves a
public notice behind: open each draft on zenodo.org,
have the co-authors agree, and press Publish there. Then
`python3 tools/zenodo.py --sync-dois` copies the DOIs into the manifests. Set
`"zenodo": false` on a talk in `talks/talks.json` to keep it off Zenodo.

---

## Preview locally

Decks must be served over HTTP (not `file://`). From the repo root:

```bash
python serve-deck.py          # no-cache server → http://localhost:8742
```

Open `http://localhost:8742/` for the landing page (rendered statically from
`talks/talks.json`, with client-side search over titles, events, people, topics
and the words on every slide, and language/year/topic filters whose state lives
in the URL), or a
talk directly at `/talks/<slug>/`. The no-cache server guarantees reloads always
show your latest edits. `--port N` picks another port; `--host 0.0.0.0` serves
the repo to other devices on the network (a phone checking the narrow layout).
(For just viewing, any static server works, e.g. `python -m http.server`.)

---

## Using the deck

**Keyboard:** `←/→` navigate · `G` jump to slide (type a number, Enter) · `T` table of
contents · `O` overview · `F` fullscreen · `S` speaker notes · `Ctrl/Cmd+Shift+F` search
across slides · `?` help · `Esc` close overlays. `Page Up`/`Page Down` (a presenter
remote) close an open overlay and move on. On-screen ‹ › buttons and a **Contents** button
sit in the footer.

**Read as a page:** append `?view=scroll` to a talk's URL for reveal's scroll view — the
deck as one scrolling page, the link to share after a talk. The footer becomes a fixed
identification band; counter, running head and Contents stand down (reveal's scrollbar is
the index). Slides keep their 1280×720 stage — the view reorders, it does not reflow.
Automatic activation on small screens stays off by design.

**Layouts** (see `talks/_showcase/index.html` for live examples): cover, section divider
(`.section` green field, `.section.navy` deep variant), standard content, numbered index
(`.index-list`), two-column (`.cols`, `.cols.ratio-3-2`), big statement (`.statement`,
`.statement.quote`), oversized metric (`.metric`), code (`<pre><code class="language-…">`),
full-bleed media (`.media`), figure + text (`.figrow`), framed website (`.site-frame`),
closing (`.closing`). Helpers: `.kicker` (`.warm`/`.navy`/`.green`), `.callout`
(`.warm`/`.navy`/`.green`), `.stat`, `.chip`, `.panel`, `.balance` (vertically centre a
sparse slide), `.no-rule` (drop a title's green marker), `data-toc="…"` to add a slide to
the table of contents, `<aside class="notes">` for speaker notes.

**Bylines & co-presenters.** The cover and closing carry a `.byline`: a `.name`, an optional
`.role` (job title), and an `.affil`. For a co-presented talk, swap it for the stacked
`.byline.authors` variant — one `.author` block per presenter, each keeping its own
affiliation — delete the `data-contact` row (it renders one person's links), and list every
name in `DECK_CONFIG.presenter` so the TOC footer matches. `_showcase` ships this as a
commented block on the cover.

**Build slides up incrementally** with reveal's fragments: add `class="fragment"` to any
element and it steps in on the next ←/→ (variants in the theme: `fade-up`, `highlight-green`;
`data-fragment-index="n"` controls order). For a smooth morph between two slides, put
`data-auto-animate` on both `<section>`s and give the shared elements the same `data-id` —
reveal interpolates position, size and style (a heading shrinking from centre to top, a
growing number, an evolving diagram). Both are demonstrated in `_showcase`. Press `B` (or
`.`) any time to black out the screen mid-talk.

**Animated pipelines.** Copy the `#pipeline-example` section from
`talks/_showcase/index.html`. Its five-stage example follows a scan through text
and entity extraction, authority matching and human review. Each click advances
one stage; **Play sequence** starts again from the source and advances every
1.4 seconds. **Pause sequence**, manual navigation, leaving the slide, opening
overview or hiding the tab stops playback. Playback ends on the final stage and
never advances to the next slide.

Author one `<figure class="pipeline" data-pipeline>` per slide, with an
`<ol class="pipeline-steps">` containing two to five `.pipeline-step` list items.
Use this component on a slide without other fragments. Each item has its own
heading and description, and an optional decorative
`<div data-pipeline-art="text" aria-hidden="true"></div>`. Available illustrations:
`scan`, `text`, `entities`, `match`, `review`, `audio`, `table`. Edit the HTML labels
to explain your own process; the illustrations contain no factual data. Do not
add fragment classes yourself: the engine supplies them in presentation mode.

Print/PDF, scroll view, reduced motion and `.no-draw` show the complete process
without playback controls or extra clicker steps. Reading editions keep every
step's text as an ordered list and omit decorative illustrations. There are no
new runtime dependencies or network requests. The shared illustration and
playback code lives in `shared/src/deck/08-pipeline.js`, with styles in
`shared/src/theme/10-pipeline.css`; rebuild both bundles with `npm run build:shared`.
Run `node tools/browser-pipeline.mjs` for playback/export regressions.

**Write slides in plain HTML.** Every slide is a `<section>`; slide-level attributes
(layout `class`, `data-toc`, `data-footer`) go on the tag, and the house classes above
style the content. Speaker notes go in `<aside class="notes">…</aside>` (press `S`). There
is no Markdown plugin — authoring is HTML only, so every slide stays fully under your
control and the markup carries no stray form elements. See `talks/_showcase/index.html`
for a worked example of each layout.

**Scrollable file embed** (e.g. a GitHub skill): a `<div class="scroll-panel"
data-embed-src="assets/file.md">` (the older `data-skill-src` still works) loads
and syntax-highlights a vendored file you can scroll on stage. Optional
`data-source-url` adds a link to the failure message and `data-error-message`
replaces it; loading and failure states are announced to screen readers. The
panel is a named, focusable region: Tab reaches it and the up/down arrows scroll
it, while ←/→, Page Up/Down and Space still drive the deck, so a presenter
remote is never captured by a panel clicked mid-talk. A deck's own scroller
opts into the same behaviour with `data-scroll-region="what it holds"`. GitHub pages can't be `<iframe>`d, so vendor the file (also keeps it
offline). Refresh the IWAC skill snapshot with:

```bash
curl -fsS "https://raw.githubusercontent.com/fmadore/iwac-mcp-server/main/.claude/skills/iwac-mcp/SKILL.md" \
  -o talks/2026-06-15-luxembourg-beyond-keywords/assets/iwac-skill.md
```

**Framed live site** (e.g. a live website overview): a `<div class="site-frame">` gives a
browser-style chrome bar over a fitted viewport holding an `<iframe>`. Put it on a
`class="balance"` slide — reveal forces the active slide to `display:block`, which stops the
frame's `flex:1` from growing and collapses the viewport to 0 height; `.balance` restores flex
on the present slide so the frame fills. Note two more caveats — a live frame needs a network
connection (it isn't offline like the rest of the deck), and many sites refuse to be framed
(`X-Frame-Options` / CSP `frame-ancestors`); verify in a browser. If a site blocks framing,
drop a screenshot into the talk's `assets/` and swap the `<iframe>` for an `<img>` (the same
`.site-frame-view` styling fits both). See the "A framed website" slide in `_showcase`
(screenshot form) or the Paris deck’s live website for the markup.

For an iframe whose PDF should reproduce a specific record or view, add `data-print-saved-view` to the iframe and supply its local fallback image. The exporter fits the whole image inside the frame and reports a missing image as an export error. The interactive deck still loads the live site.

**Export to PDF:** the deploy workflow generates a notes-free `slides.pdf` for
every published deck (linked from the landing page). For a manual export, open
a talk with `?print-pdf` appended, then print → Save as PDF (Landscape,
margins None, background graphics on). The automated exporter first visits
each live iframe in presentation mode and substitutes a screenshot into the
PDF. If framing is blocked, it retries the URL as a temporary top-level page;
if the site is still unavailable, it prints a labelled live-content placeholder
instead of an empty white box. Run it locally with
`npm run export -- --root _site --force`; `--no-frame-snapshots` restores the old behavior and
`--frame-timeout-ms N` changes the per-frame timeout.

**Check slides fit:** open a talk with `?check` appended. Overflowing slides are
outlined in red with a banner, and the banner also shows the auto-fit scale the
engine applied to a dense slide (green ≥ 0.95, amber below, red below 0.90 —
a red slide fails validation unless you accept it explicitly with a
`data-fit-allow="reason for the deliberate exception"` attribute on its
`<section>`). Add `?no-fit` (or use `?audit`)
to disable auto-fitting and see the raw authored overflow. (All off in normal
viewing and export.)

**Syntax highlighting — slim build.** Talks load `shared/highlight.min.js` — a
slim vendored highlight.js (core + only the grammars the decks use, ~40 KB
instead of the 921 KB full plugin). `deck.js` highlights every `<pre><code>`
via `window.hljs`. To add a language, edit `LANGUAGES` in
[`tools/fetch-highlight.py`](tools/fetch-highlight.py) and re-run it (the
version + checksum are recorded in `shared/vendor-manifest.json`). A talk with
no code slides and no file embed can simply drop the `<script>` line.

**Reader and slide links.** Each catalogue entry has a Read link to the talk's
generated `read.html` (see Reading editions below). To read the slides
themselves as one page, append `?view=scroll` to the deck URL, or
`?view=scroll&scrollLayout=compact` on a phone; slides keep their fixed canvas
in reading order. The footer's link button copies a URL to the current slide; author an
explicit `<section id="stable-name">` when the link must survive title edits.
Otherwise the engine derives an ID from the slide label/title.

**Rehearsal pacing.** Outside the generated metadata block in `DECK_CONFIG`,
set `totalTime: 1200` for a twenty-minute talk, or `defaultTiming: 90` for a
per-slide baseline (seconds). `totalTime` takes precedence. An individual
`<section data-timing="150">` overrides its allocation. These values drive
reveal's speaker-view pacing timer; they do not advance the slides. Run
`python tools/preflight.py --decks <slug> --json preflight.json` for an offline
inventory and a rough estimate from notes at 130 words/minute. Add `--rehearse`
for the clock slide by slide, with the slides likely to run long marked, and
`--slot 20` to compare with the minutes you were given. The report lists
live dependencies, local asset failures and QR images; it does not decode QR
targets or replace rehearsal. Add `--exports _site` to include export evidence.

Create a portable, notes-free copy with
`python tools/offline-pack.py rehearsal.zip --decks <slug>` (omit `--decks`
for every talk). Unzip it and run the included `serve.py`, then disconnect the
network and rehearse. The archive includes reading editions, shared fonts and
runtime, and authored fallback images. Posters are listed with a link to their
published PDF. Its readiness inventory distinguishes
missing assets, network dependencies and unverified live frames; packaging
alone does not establish that a live demo or QR destination works.

**Publication safety and evidence.** `strip-notes.py` builds into a fresh
staging directory and replaces only an output marked `.slides-build.json`
for this source repository. It rejects source inputs and unmarked existing
directories; choose a new output directory for the first build. Failed
validation preserves the previous output. Notes are removed using HTML-aware
source spans, and the resulting HTML is independently checked for note forms.

The exporter supports both reveal print URLs, waits for local media, checks
painted text/images against page/footer bounds, and compares PDF page counts
with the original leaf-slide inventory. Posters are checked for one page, the exact sheet size and full
print scale. Each deck gets `export-evidence.json`
with browser version, digest, options, page count and frame-capture outcomes.
Output-affecting options invalidate the cache; failed captures expire after an
hour. `--refresh-frames` retries immediately, and `--force` regenerates all
selected output. Render the affected PDF pages for visual review as well.

**Live frames show the site directly.** There is no opt-in step: a
`.site-frame` iframe loads when its slide is shown, and the frame bar's
`Open ↗` link (always `target="_blank"`, which `tools/audit.py` enforces) is
the way out. A load event is not taken as evidence, so the engine asks
whether the site is reachable with a no-cors request. A frame with no
fallback of its own is covered by a “Loading the site…” notice until that
request succeeds; if the site is offline, blocked or still pending after 8 s,
the notice says the live view is unavailable and keeps a persistent “Open
the site ↗” link. The state resets on each activation.

An authored saved view (`<img class="frame-fallback">` inside
`.site-frame-view`) is kept until the embed proves itself: for an owned
application, declare `data-ready-message="message-type"` on the iframe and
have it post that message to its parent (the engine checks origin and
source); otherwise `data-frame-trusted` (empty, or this page's origin) lets
the saved view give way once the site is reachable. A site that refuses
framing from an origin stays on its saved view there; `islam.zmo.de`, for
example, refuses `localhost`, so those frames show their screenshots in a
local preview. ZMO decks follow the same contract. The PDF exporter records the final
URL, HTTP status and capture mode; an error page is a failed capture, with
the authored local image retained when available. Failed captures remain
eligible for retry.

**Reading editions.** Each published talk has a generated `read.html` with
ordinary, reflowing text, headings, figures and source-slide links. The landing
page's Read link opens this edition; it works without JavaScript or a network
connection once the local files are available (`shared/reader.js` only reveals
the copy buttons). Speaker notes are excluded, from these pages and from
`search.json`, the slide text the landing page searches.
Edit the original slide HTML, then run `python tools/build-index.py` to update
the catalogue, metadata, search, sitemap and reading editions. Slide counts come from
the source; optional `durationMinutes` in `talks/talks.json` is an authored
estimate, never inferred from the number of slides. AI and IA share one topic
filter while each talk keeps its original language and labels.

**Figures show whole.** `.figrow` images use `object-fit: contain`, so a map,
manuscript or chart keeps its edges rather than being cropped. Add `class="figrow crop"`
for a photo you genuinely want to bleed/fill.

**Image assets: JPEG for photographs, PNG for flat art, never WebP.** Not a
browser-support rule — a PDF one. Chrome's print-to-PDF copies a JPEG into the
file byte-for-byte, but the PDF format has no WebP filter to copy into, so
every WebP is decoded and re-emitted as zlib-compressed RGB. Measured on the
Erlangen deck: 1.2 MB of WebP sources became **10.1 MB** of PDF images; the
same pictures as JPEG cost 1.7 MB. PNG round-trips at roughly its own weight,
so it stays the right choice for logos, QR codes, charts and anything with
transparency — as a palette PNG, not 32-bit RGBA (four QR codes shipped at
16–21 KB each; re-encoded to two colours they are under 1.5 KB).

Size images to what a deck can actually show. The slide canvas is 1280 px wide
and the lightbox tops out at 92vw, so **1800 px on the long edge** is the
ceiling for a zoomable `.shot`, and anything not zoomable needs no more than
3× the box it renders in (3× = a 4K projector showing the scaled canvas). A
1655×407 logo drawn at 75×18 in the footer is 22× more pixels than any screen
will ever ask for. `tools/audit.py` warns on WebP, on a raster over 1800 px,
and on one over 600 KB; CI's `--strict` turns those warnings into failures.

**A deck's own CSS is held to the theme's rules.** Per-deck CSS inherits
nothing, so a pattern the shared theme retired comes back the moment a deck
hand-rolls a component — which is how a `transition: all` that faded the focus
ring, a retired card and two type sizes below the theme's floor survived six
theme passes. `tools/audit.py` now reads every `<style>` block and `style=""`
attribute under `talks/` and fails on eight of the rules in
[`DESIGN.md`](DESIGN.md): viewport units or `clamp()` inside the scaled canvas,
`transition: all`, a shadow on in-flow slide content, the retired card shape (a
fill plus a hairline border plus a radius), a hand-written `font-size` under the
floor for where it sits (`--fs-caption` inside the canvas, `--fs-footer` in the
chrome), a corporate colour spelled out in hex where a token exists, hero
centring the theme already owns at `.present`, and an animation that does not
take its duration from `var(--draw-run)` (so no stiller can reach it). Each
check has a known-bad fixture in `tools/test_audit.py` that proves it still
fires. The hex rule also reads custom properties (a raw hex parked in a
local `--variable` is still a raw hex), the size floor also reads the `font:`
shorthand, and SVG SMIL (`<animate>`, `<animateMotion>`) must be hidden under
reduced motion, `.no-draw` and print, since `--draw-run` cannot reach it.
`tools/preflight.py` adds advisory craft notes per deck (long runs of plain
slides, dense slides, notes that repeat the screen, live frames with no saved
view); they never change its exit status. The landing and 404 pages are held to the two of those rules that hold
on any page — `transition: all` and a hand-spelled corporate hex — but not to
the canvas rules, since they are not slides.

**Customise the look:** edit the focused files under `shared/src/`, then run
`npm run build:shared`. The public `shared/theme.css` and `shared/deck.js` names
stay unchanged so every deck keeps working; `npm test` fails if either generated
bundle is stale. Design tokens live in `shared/src/theme/01-foundations.css`.
After changing the type choices, run `python3 tools/fetch-fonts.py` to download
all font responses before replacing anything and to refresh their recorded hashes.

**Responsive design.** The deck is responsive by reveal.js's design: a fixed 1280×720
canvas is uniformly scaled to fit any screen (`width/height/minScale/maxScale` in
`shared/deck.js`), so slides shrink to fit rather than reflow. That scaling *is* the
responsive mechanism — the type scale is therefore intentionally fixed `rem`, not fluid
`clamp(…vw…)`: viewport units would resolve against the real viewport and then be scaled
again by the canvas transform, fighting each other. The chrome that sits *outside* the
scaled canvas (footer, TOC overlay) is the only part that needs small-screen care, handled
by the `@media (max-width: 640px)` block and `clamp()` sizing in the overlay.

---

## Deploy (GitHub Pages)

Deployed by the **GitHub Actions** workflow in [`.github/workflows/pages.yml`](.github/workflows/pages.yml).
On every pull request and push it first **validates**: the Python and Node unit
tests, generated bundle/metadata checks, then `tools/audit.py` itself (repo and built
site, strict) — dead local references, duplicate ids, missing `alt`/`title`,
stale placeholders, the landing-page/manifest sync check, the **per-deck CSS
rules** below and the **vendored checksums** in
[`shared/vendor-manifest.json`](shared/vendor-manifest.json) —
and finally Playwright browser checks of every deck and poster at 1280×720, 844×390 and
390×844 (console errors, auto-fit failures, footer overlap, and an
[axe-core](https://github.com/dequelabs/axe-core) WCAG 2.2 A/AA pass over every
slide, its footer and the open contents dialog, plus the landing and 404
pages — see `tools/lib/a11y.mjs`; contrast axe cannot decide, text over a
background image or gradient, is measured from screenshots of the glyphs and
the ground behind them), plus one pass over
the catalogue proving the motion switch still works: `.no-draw` has to zero
`--draw-run` and reach every animated mark and every counting numeral. Pull requests
that touch the shared engine, fonts, site pages or talk HTML also get a
screenshot-based visual regression check. Both sides use the merge-base
component fixture; archive, 404, the posters, representative public decks and
every deck the change touches (its cover, middle and closing slides) retain
their actual content. Intentional differences require a reviewed entry in
`tools/visual-approvals.json`, tied to the exact merge base and resulting image
hash. Missing images and changed dimensions cannot be approved this way.
Failures retain screenshots, traces and diffs as workflow artifacts.

The **build** runs beside validation, and deployment waits for both. It makes an
allowlisted copy of the site with **speaker notes and authoring comments stripped**
(`tools/strip-notes.py` — the repo keeps both, the artifact carries neither,
licence comments aside, and excludes all development files), plus a generated
`slides.pdf` or `poster.pdf` and a `social-card.png` per talk and poster (cached,
regenerated when the page, a shared file it names, the exporter or the browser
changes, or a failed capture expires).
Deployment happens only from `main`. Live at
**<https://slides.frederickmadore.com/>**.

> The source repository is public, so notes remain readable on GitHub even
> though they are absent from the live site. Truly confidential notes must
> live outside this repository.

Run the same validation locally, in one command:

```bash
npm ci
python3 -m pip install -r requirements-test.txt
npm run validate                  # unit tests, sync check, strict audits, publication build
npm run validate -- --browser     # … plus source/publication/reader/export browser checks
```

`npm run test:export` exercises real browser failures (HTTP errors, denied
frames, offline and blank responses, missing images and interrupted exports).
`npm run check:publication -- --root _site --exports` checks the built site
and its PDF/card links. To review a whole deck at a glance,
`npm run sheets -- --out DIR --decks <slug>` renders every slide at 1280×720
(final fragment state, reduced motion) onto 3×3 contact sheets labelled with
slide number, annexe folio and any auto-fit scale, plus a `<slug>-info.json`;
`--full` keeps each slide as a JPEG, `--live` lets live frames load,
`--viewport 390x844` and `--columns N` change the grid, and omitting `--decks`
captures every public deck. `--posters <slug>` adds posters. The CI browser smoke also runs Firefox and
WebKit. When a newer reveal.js or highlight.js is released, a weekly check opens a
`vendor-update` issue; to look yourself, run
`python tools/check-vendors.py --json`; refresh reveal.js reproducibly with
`python tools/fetch-reveal.py <exact-version>` and commit its manifest hashes.

Python audit checks are separated into `tools/slideslib/html_refs.py`,
`css_audit.py`, `asset_audit.py`, `vendor_audit.py` and `publication.py`.
`tools/audit.py` remains the public command; publication and rehearsal builds
share the same local-reference and exclusion rules.

Every step runs even after one fails, so one pass reports everything. The
Python steps use the first of `python3`, `python` or (on Windows) `py -3` that
reports Python 3; set `SLIDES_PYTHON` to choose another. The browser checks use
Playwright's Chromium, or an installed Chrome/Edge as a fallback
(`SLIDES_CHROMIUM_PATH` points them at any other build). In CI the Chromium
download is cached against `package-lock.json`
(`.github/actions/setup-playwright`).

**Link rot** is checked separately by
[`.github/workflows/link-check.yml`](.github/workflows/link-check.yml), on a
weekly schedule rather than on pull requests: keeping CI hermetic means a slow
or unreachable third-party host can never make a PR flaky, but it also means
nothing would otherwise notice a link in a published deck going dead. The
weekly job probes every external URL and, when one is genuinely gone (404/410,
an unresolvable host, a refused connection), opens or updates a single
`link-rot` issue — and closes it again once the links resolve. Bot walls and
rate limits (403, 429, LinkedIn's 999) are reported as *could not verify* and
never raise an issue on their own. Run it yourself with:

```bash
python3 tools/check-links.py
```

Node tooling and Action versions are kept current by
[`.github/dependabot.yml`](.github/dependabot.yml), which proposes grouped
weekly dependency pull requests.

> **One-time setup:** repo *Settings → Pages → Build and deployment → Source* must be set to
> **GitHub Actions** (not "Deploy from a branch"), or the workflow won't publish.

Preview the stripped build locally before pushing (any static server works for a finished
build; `serve-deck.py`'s no-cache server is only for live editing of the repo root):

```bash
python3 tools/strip-notes.py _site && (cd _site && python -m http.server 8000)
# then open http://localhost:8000/  — speaker notes (S) should be gone
```

**Custom domain.** The site is served at **`slides.frederickmadore.com`**. The [`CNAME`](CNAME)
file plus the matching *Settings → Pages → Custom domain* entry bind the subdomain to this Pages
deployment; the DNS record itself lives in Cloudflare. `fmadore.github.io/slides/` redirects here.

---

## Credits

reveal.js (MIT, © Hakim El Hattab) · highlight.js (BSD 3-Clause) ·
**EB Garamond** (Georg Duffner & Octavio Pardo), **Libre Franklin**
(Pablo Impallari / Impallari Type) and **JetBrains Mono** (Philipp Nurullin &
Konstantin Bulenkov / JetBrains), SIL OFL · GitHub & ORCID marks © their
owners · logo and palette: Africa Multiple Cluster of Excellence / University
of Bayreuth. Full licence texts: [`LICENSE.md`](LICENSE.md) and
[`THIRD_PARTY_NOTICES.md`](THIRD_PARTY_NOTICES.md); vendored versions and
checksums: [`shared/vendor-manifest.json`](shared/vendor-manifest.json).
