#!/usr/bin/env python3
"""Repository audit — one command that checks the whole site's integrity.

Static checks (no browser, stdlib only):
  • missing local images / scripts / stylesheets / iframes / embedded files
  • duplicate HTML ids
  • <img> without alt, <iframe> without title
  • target="_blank" links without rel="noopener", and frame Open links
    (.site-frame-open) that would open in the deck's own tab
  • vendored third-party files still match shared/vendor-manifest.json
  • manifest sync: talks/talks.json ↔ talks/ folders ↔ the landing page
  • stale placeholders (TODO/FIXME/lorem), placeholder QR codes and text left
    over from the starters in published talks and posters
  • per-deck CSS against the rules the shared theme states in DESIGN.md:
    viewport units inside the scaled canvas, `transition: all`, shadows on
    in-flow content, the retired card shape, type under the chrome floor,
    corporate hex where a token exists, hand-patched hero centring, and
    animations no stiller can reach
  • the site pages outside talks/ (landing, 404) against the two of those
    rules that hold on any page: `transition: all` and hand-spelled hex
  • orphaned assets and exact duplicate files (warnings)
  • image weight: no WebP, nothing over 1800px or 600 KB (warnings)
  • with --site DIR: the publication build carries no speaker notes, no
    HTML comments, no notes plugin, and none of the excluded development files

Browser checks (console errors, slide fitting/overflow at the three standard
viewport sizes) live in tools/browser-check.mjs; pass --browser to run them
from here (requires node + playwright).

Exit status: 1 if any error was found (or any warning with --strict), else 0.

Usage:
  python3 tools/audit.py                 # static checks on the repo
  python3 tools/audit.py --site _site    # also check a publication build
  python3 tools/audit.py --browser       # also run the browser checks
"""
import argparse
import os
import re
import subprocess
import sys
from urllib.parse import urlparse

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
TOOLS = os.path.dirname(os.path.abspath(__file__))
if TOOLS not in sys.path:
    sys.path.insert(0, TOOLS)

from slideslib.manifest import (ManifestValidationError, PosterManifest, Talk, TalkManifest,
                                load_manifest, load_poster_manifest)
from slideslib.metadata import sync_html
from slideslib.publication import reference_errors
from slideslib.notes import remaining_notes
from slideslib.reader import Tree, text_blocks
from slideslib import asset_audit, css_audit, vendor_audit
from slideslib.html_refs import (DeckParser, PRUNED_DIRS, css_references, is_local, is_within,
                                 iter_html, local_path)
from slideslib.asset_audit import file_digest

# Landing-page links that are generated at build time (they exist on the live
# site, not in the repo).
GENERATED = {"slides.pdf", "poster.pdf", "social-card.png"}

# Directories the walks never descend into: PRUNED_DIRS, the one set every walk
# shares (slideslib/html_refs.py). `.claude` holds git worktrees, and a
# worktree is a second copy of this repository: walked, its `shared/src`
# partials fail the exclusion below (which tests a path relative to ROOT) and
# get audited as standalone stylesheets, so the bundle-relative `fonts/fonts.css`
# reads as a missing reference. One tree is audited at a time — its own. The
# gitignored `tmp` and `visual-diff` scratch folders are not part of it either.

# Files that must never appear in a publication build (see the allowlist in
# tools/strip-notes.py).
DEV_ONLY = ["README.md", ".gitignore", ".gitattributes", "PRODUCT.md",
            "DESIGN.md", ".impeccable",
            "serve-deck.py", "tools", ".github", "roadmap.md", "docs", "scratchpad",
            os.path.join("talks", "_template"), os.path.join("talks", "_showcase"),
            os.path.join("talks", "_template-zmo"),
            os.path.join("posters", "_template"),
            os.path.join("shared", "src"),
            os.path.join("shared", "vendor-manifest.json"),
            os.path.join("shared", "reveal", "plugin", "notes.js")]

PLACEHOLDER_RE = re.compile(r"\b(TODO|FIXME|XXX|lorem ipsum)\b", re.IGNORECASE)


class Report:
    def __init__(self):
        self.errors, self.warnings = [], []

    def error(self, where, msg):
        self.errors.append((where, msg))

    def warn(self, where, msg):
        self.warnings.append((where, msg))



def audit_html(path, rep, published_deck):
    rel = os.path.relpath(path, ROOT)
    with open(path, encoding="utf-8") as fh:
        html = fh.read()
    p = DeckParser()
    p.feed(html)

    base = os.path.dirname(path)
    for kind, url in p.refs:
        if not is_local(url):
            continue
        if kind == "a" and os.path.basename(urlparse(url).path) in GENERATED:
            continue
        target = local_path(base, url, root=ROOT)
        if target and not is_within(target, ROOT):
            rep.error(rel, f"local {kind} escapes the repository: {url}")
        elif target and not os.path.exists(target):
            rep.error(rel, f"missing local {kind}: {url}")
    for url in css_references(html):
        if not is_local(url):
            continue
        target = local_path(base, url, root=ROOT)
        if target and not is_within(target, ROOT):
            rep.error(rel, f"inline CSS reference escapes the repository: {url}")
        elif target and not os.path.exists(target):
            rep.error(rel, f"missing local inline CSS reference: {url}")

    seen, dups = set(), set()
    for i in p.ids:
        (dups if i in seen else seen).add(i)
    for d in sorted(dups):
        rep.error(rel, f"duplicate id: #{d}")

    for src in p.imgs_without_alt:
        rep.error(rel, f"<img> without alt attribute: {src}")
    for src in p.iframes_without_title:
        rep.error(rel, f"<iframe> without title: {src}")
    for href in p.blank_without_noopener:
        rep.error(rel, f'target="_blank" without rel="noopener": {href}')
    # The reading edition is a plain document with no presentation to leave;
    # its builder opens every link in place on purpose.
    if os.path.basename(path) != "read.html":
        for href in p.external_same_tab:
            rep.error(rel, f'link without target="_blank" (it would leave the deck): {href}')

    if published_deck:
        # Comments may legitimately say TODO in the template; a published talk
        # should carry no unresolved placeholders anywhere in its markup.
        for m in PLACEHOLDER_RE.finditer(html):
            line = html.count("\n", 0, m.start()) + 1
            rep.error(rel, f"stale placeholder {m.group(0)!r} (line {line})")
        for section in p.fit_allow_without_reason:
            rep.error(rel, f"data-fit-allow needs a non-empty reason: {section}")



def audit_css(path, rep):
    rel = os.path.relpath(path, ROOT)
    with open(path, encoding="utf-8") as handle:
        source = handle.read()
    for url in css_references(source):
        if not is_local(url):
            continue
        target = local_path(os.path.dirname(path), url, root=ROOT)
        if target and not is_within(target, ROOT):
            rep.error(rel, f"local CSS reference escapes the repository: {url}")
        elif target and not os.path.exists(target):
            rep.error(rel, f"missing local CSS reference: {url}")


def audit_deck_css(path, rep):
    return css_audit.audit_deck_css(path, rep, ROOT)


def audit_page_css(path, rep):
    return css_audit.audit_page_css(path, rep, ROOT)




def audit_manifest(rep):
    """talks.json ↔ talk folders ↔ landing page, all in sync."""
    return _audit_collection(rep, TalkManifest, "deck")


def audit_poster_manifest(rep):
    """posters.json ↔ poster folders ↔ landing page, all in sync."""
    if not os.path.isdir(os.path.join(ROOT, "posters")):
        return []
    return _audit_collection(rep, PosterManifest, "poster")


def _audit_collection(rep, model, page_noun):
    kind = model.KIND
    folder = os.path.join(ROOT, kind.COLLECTION)
    where = f"{kind.COLLECTION}/{kind.COLLECTION}.json"
    path = os.path.join(folder, f"{kind.COLLECTION}.json")
    if not os.path.exists(path):
        rep.error(where, f"{model.LABEL} missing")
        return []
    try:
        manifest = (load_manifest if kind is Talk else load_poster_manifest)(path)
    except ManifestValidationError as exc:
        for message in exc.errors:
            rep.error(where, message)
        return []
    slugs = [entry.slug for entry in manifest.entries]
    for entry in manifest.entries:
        page = os.path.join(folder, entry.slug, "index.html")
        if not os.path.exists(page):
            rep.error(where, f"manifest entry without a {page_noun}: {entry.slug}")
            continue
        if "preview" in entry.optional and not os.path.exists(os.path.join(folder, entry.slug, "preview.jpg")):
            rep.error(where, f"{entry.slug} names a preview slide but has no preview.jpg; run tools/capture-previews.mjs")
        with open(page, encoding="utf-8") as handle:
            source = handle.read()
        if "_META:START" not in source:
            continue        # build-index.py --check refuses a page without markers
        try:
            expected = sync_html(source, entry, manifest.site)
        except ValueError as exc:
            rep.error(os.path.relpath(page, ROOT), f"generated metadata markers are incomplete: {exc}")
        else:
            if expected != source:
                rep.error(os.path.relpath(page, ROOT),
                          f"generated metadata differs from {where}; run tools/build-index.py")
    published = sorted(name for name in os.listdir(folder)
                       if os.path.isdir(os.path.join(folder, name)) and not name.startswith("_"))
    for name in published:
        if name not in slugs:
            rep.error(f"{kind.COLLECTION}/", f"published {page_noun} missing from {where}: {name}")
    landing_path = os.path.join(ROOT, "index.html")
    if not os.path.exists(landing_path):
        if kind is Talk:
            rep.error("index.html", "landing page missing")
        return published
    with open(landing_path, encoding="utf-8") as fh:
        landing = fh.read()
    for slug in slugs:
        if f"{kind.COLLECTION}/{slug}/" not in landing:
            rep.error("index.html", f"landing page does not link {kind.NOUN}: {slug}")
    return published


def audit_one_site(rep):
    """Both manifests give canonical URLs; they must be on the same site."""
    try:
        talks = load_manifest(os.path.join(ROOT, "talks", "talks.json"))
        posters = load_poster_manifest(os.path.join(ROOT, "posters", "posters.json"))
    except ManifestValidationError:
        return      # reported above, or no posters
    if posters.site != talks.site:
        rep.error("posters/posters.json", f"site {posters.site} differs from talks/talks.json ({talks.site})")


# Every starter tools/new-talk.py copies; each carries its own placeholder QR.
STARTERS = ("_template", "_template-zmo")


def audit_placeholder_qr(rep, published, published_posters=()):
    """A page's own QR code must be neither a starter's nor another page's."""
    pages = ([("talks", name, "qr-slides.png") for name in STARTERS]
             + [("posters", "_template", "qr-poster.png")]
             + [("talks", slug, "qr-slides.png") for slug in published]
             + [("posters", slug, "qr-poster.png") for slug in published_posters])
    seen = {}
    for collection, slug, name in pages:
        path = os.path.join(ROOT, collection, slug, "assets", name)
        if not os.path.exists(path):
            continue
        digest, here = file_digest(path), f"{collection}/{slug}"
        first = seen.setdefault(digest, here)
        if first == here or slug.startswith("_"):
            continue
        if first.split("/")[1].startswith("_"):
            rep.error(here, f"{name} is the template's placeholder QR ({first}/assets/{name})")
        else:
            rep.error(here, f"{name} is the code of {first}; it opens the wrong page")


# Starter text a finished page must not still carry. Sentences of the starters
# are compared whole; shorter strings could turn up in a real deck, so only the
# ones that are plainly placeholders count. A byline or address in a starter is
# the author's own and belongs on the page.
STARTER_SENTENCE_WORDS = 5
STARTER_SHORT = {"Talk title", "A slide title", "The first section", "First point", "A closing line.",
                 "Poster title", "Conference · City · Date"}
STARTER_OWN = ("madore", "university of bayreuth")


def starter_text(path):
    with open(path, encoding="utf-8") as handle:
        blocks = set(text_blocks(Tree(handle.read()).root))
    return {text for text in blocks
            if text in STARTER_SHORT or len(text.split()) >= STARTER_SENTENCE_WORDS
            and not any(own in text.lower() for own in STARTER_OWN)}


def audit_starter_text(rep, published, published_posters=()):
    """A scaffold nobody has edited yet is valid HTML; it is not a talk."""
    for collection, slugs, starters in (("talks", published, STARTERS),
                                        ("posters", published_posters, ("_template",))):
        pages = [os.path.join(ROOT, collection, name, "index.html") for name in starters]
        placeholders = set().union(*(starter_text(page) for page in pages if os.path.exists(page)))
        for slug in slugs:
            page = os.path.join(ROOT, collection, slug, "index.html")
            if not placeholders or not os.path.exists(page):
                continue
            with open(page, encoding="utf-8") as handle:
                left = [text for text in text_blocks(Tree(handle.read()).root) if text in placeholders]
            if left:
                rep.error(f"{collection}/{slug}/index.html",
                          f"{len(left)} line(s) of starter text remain: "
                          + "; ".join(repr(text) for text in left[:3]) + ("; …" if len(left) > 3 else ""))


def audit_vendor(rep):
    return vendor_audit.audit_vendor(rep, ROOT)



def reference_targets():
    return asset_audit.reference_targets(ROOT)


def audit_image_weight(rep):
    return asset_audit.audit_image_weight(rep, ROOT)


def audit_assets(rep):
    return asset_audit.audit_assets(rep, ROOT)



def audit_site(rep, site):
    """A publication build must be notes-free and contain no dev-only files."""
    site = os.path.abspath(site)
    if not os.path.isdir(site):
        rep.error(site, "publication build directory not found")
        return
    for required in ("index.html", "shared", ".nojekyll"):
        if not os.path.exists(os.path.join(site, required)):
            rep.error("_site", f"missing from publication build: {required}")
    for dev in DEV_ONLY:
        if os.path.exists(os.path.join(site, dev)):
            rep.error("_site", f"development-only file published: {dev}")
    for where, message in reference_errors(site):
        rep.error(os.path.join("_site", where), message)
    for path in iter_html(site):
        rel = os.path.join("_site", os.path.relpath(path, site))
        with open(path, encoding="utf-8") as fh:
            html = fh.read()
        remaining = remaining_notes(html)
        if remaining - {"comment"}:
            rep.error(rel, "speaker notes remain in the publication build")
        if "comment" in remaining:
            rep.error(rel, "HTML comments remain in the publication build")
        if "plugin/notes.js" in html:
            rep.error(rel, "reveal notes plugin still referenced in the publication build")


def main(argv=None):
    ap = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    ap.add_argument("--site", metavar="DIR", help="also audit a publication build directory")
    ap.add_argument("--browser", action="store_true",
                    help="also run the browser checks (node tools/browser-check.mjs)")
    ap.add_argument("--strict", action="store_true", help="treat warnings as errors")
    args = ap.parse_args(argv)

    rep = Report()
    published = audit_manifest(rep)
    published_posters = audit_poster_manifest(rep)
    audit_one_site(rep)
    for path in iter_html(ROOT):
        rel = os.path.relpath(path, ROOT)
        in_talks = rel.startswith("talks" + os.sep)
        in_posters = rel.startswith("posters" + os.sep)
        underscore = (in_talks or in_posters) and rel.split(os.sep)[1].startswith("_")
        audit_html(path, rep, published_deck=(in_talks or in_posters) and not underscore)
        if in_talks and os.path.basename(path) != "read.html":
            audit_deck_css(path, rep)
        else:
            audit_page_css(path, rep)
    for dirpath, dirnames, filenames in os.walk(ROOT):
        dirnames[:] = [d for d in dirnames if d not in PRUNED_DIRS]
        for name in filenames:
            if name.endswith(".css"):
                path = os.path.join(dirpath, name)
                if not os.path.relpath(path, ROOT).startswith(os.path.join("shared", "src") + os.sep):
                    audit_css(path, rep)
    audit_placeholder_qr(rep, published, published_posters)
    audit_starter_text(rep, published, published_posters)
    audit_vendor(rep)
    audit_assets(rep)
    audit_image_weight(rep)
    if args.site:
        audit_site(rep, args.site)

    browser_ok = True
    if args.browser:
        print("running browser checks (tools/browser-check.mjs)…")
        r = subprocess.run(["node", os.path.join(ROOT, "tools", "browser-check.mjs")])
        browser_ok = r.returncode == 0

    for where, msg in rep.errors:
        print(f"ERROR  {where}: {msg}")
    for where, msg in rep.warnings:
        print(f"warn   {where}: {msg}")
    poster_summary = f", {len(published_posters)} published poster(s)" if published_posters else ""
    print(f"\naudit: {len(rep.errors)} error(s), {len(rep.warnings)} warning(s) "
          f"across {len(published)} published talk(s){poster_summary}"
          + ("" if browser_ok else " — browser checks FAILED"))

    failed = rep.errors or (args.strict and rep.warnings) or not browser_ok
    return 1 if failed else 0


if __name__ == "__main__":
    sys.exit(main())
