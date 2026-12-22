#!/usr/bin/env python3
"""Tests for tools/audit.py — run with:  python3 tools/test_audit.py

Every audit rule gets a test that makes it fire and, where the distinction
matters, a companion test proving it stays quiet on valid markup. The point
is not to re-check the repository (audit.py does that on real content) but to
catch a rule that silently stops matching: without these, a broken regex or a
renamed attribute would leave CI green while the check quietly does nothing.

Each test builds a throwaway repository under a temp dir and points
audit.ROOT at it, so nothing here touches the real tree.
"""
import contextlib
import hashlib
import importlib.util
import io
import json
import os
import tempfile
import unittest

HERE = os.path.dirname(os.path.abspath(__file__))
spec = importlib.util.spec_from_file_location("audit", os.path.join(HERE, "audit.py"))
audit = importlib.util.module_from_spec(spec)
spec.loader.exec_module(audit)


TALK = {
    "slug": "2026-01-01-demo",
    "date": "2026-01-01",
    "language": "en",
    "event": "Demo Conference",
    "venue": "Somewhere",
    "title": "A demonstration talk",
    "shortTitle": "Demo",
    "description": "A talk used by the tests.",
    "presenters": ["Frédérick Madore"],
}


class AuditCase(unittest.TestCase):
    """Base: build a fixture repo, point audit.ROOT at it, restore afterwards."""

    def setUp(self):
        self._tmp = tempfile.TemporaryDirectory()
        self.root = os.path.join(self._tmp.name, "repo")
        self._real_root = audit.ROOT
        audit.ROOT = self.root
        self.rep = audit.Report()

    def tearDown(self):
        audit.ROOT = self._real_root
        self._tmp.cleanup()

    # -- fixture helpers ---------------------------------------------------
    def write(self, rel, content, root=None):
        path = os.path.join(root or self.root, rel.replace("/", os.sep))
        os.makedirs(os.path.dirname(path), exist_ok=True)
        if isinstance(content, bytes):
            with open(path, "wb") as fh:
                fh.write(content)
        else:
            # newline="" keeps \n verbatim on Windows: the repository stores LF
            # (see .gitattributes) and the checksum tests hash what they wrote.
            with open(path, "w", encoding="utf-8", newline="") as fh:
                fh.write(content)
        return path

    def make_repo(self, talks=(TALK,), landing=None):
        """A minimal repo that audits clean, ready to be broken per test."""
        slugs = [t["slug"] for t in talks]
        self.write("talks/talks.json", json.dumps({
            "site": "https://slides.example.test",
            "talks": list(talks),
        }))
        for slug in slugs:
            self.write(f"talks/{slug}/index.html", "<html><body>deck</body></html>")
        if landing is None:
            landing = "<html><body>" + "".join(
                f'<a href="talks/{s}/">{s}</a>' for s in slugs) + "</body></html>"
        self.write("index.html", landing)
        return self.root

    # -- assertions --------------------------------------------------------
    def messages(self, kind="errors"):
        return [msg for _, msg in getattr(self.rep, kind)]

    def assertReports(self, needle, kind="errors"):
        found = self.messages(kind)
        self.assertTrue(any(needle in m for m in found),
                        f"expected {kind[:-1]} matching {needle!r}, got {found}")

    def assertSilent(self, kind="errors"):
        self.assertEqual(self.messages(kind), [])


class NestedCss(AuditCase):
    """Native nesting is read as the flat rules it stands for."""

    def audit(self, css):
        self.rep = audit.Report()
        audit.audit_deck_css(self.write("talks/2026-01-01-demo/index.html", f"<style>{css}</style>"), self.rep)

    def test_the_first_declaration_of_a_nested_rule_is_held_to_the_rules(self):
        self.audit(".reveal .x {\n  color: red;\n  &:hover { transition: all .2s; }\n}")
        self.assertReports(".reveal .x:hover {transition: all .2s} (line 3)")
        self.audit(".reveal .x { .y { font-size: .5rem } }")
        self.assertReports(".reveal .x .y {font-size: .5rem}")
        self.audit(".reveal .x { @media (min-width: 1px) { font-size: .5rem } }")
        self.assertReports(".reveal .x {font-size: .5rem}")
        self.audit("section.cover, .y { &.z { .w {} display: flex } }")
        self.assertReports("hand-patches the centring of section.cover.z")

    def test_every_finding_is_reported_once_and_own_declarations_survive(self):
        self.audit(".x { transition: all 1s; & .y { color: red } box-shadow: 0 1px 2px #000 }")
        self.assertEqual(len(self.rep.errors), 2)

    def test_flat_rules_keyframes_and_strings_are_untouched(self):
        css = '.a { content: "{"; color: red } @keyframes k { from { top: 0 } to { top: 1px } }'
        rules = list(audit.css_audit.iter_css_rules(css))
        self.assertEqual([rule.selector for rule in rules], [".a", "@keyframes k"])
        self.assertIn("to { top: 1px }", rules[1].body)

    def test_nested_reduced_motion_context_reaches_the_smil_rule(self):
        rules = list(audit.css_audit.iter_css_rules(
            ".x { top: 0; @media (prefers-reduced-motion: reduce) { display: none } }"))
        self.assertEqual((rules[1].selector, rules[1].context),
                         (".x", "@media (prefers-reduced-motion: reduce)"))


class StarterText(AuditCase):
    """audit_starter_text: a page nobody has edited yet is not a talk."""

    STARTER = ('<div class="slides"><section><h1>Talk title</h1>'
               '<p>A larger <em>opening</em> line that sets up the slide.</p><p>Thank you</p>'
               '<p>Frédérick Madore, Researcher and Data Curator, Bayreuth</p>'
               '<aside class="notes">Speaker notes for the cover, press S.</aside></section></div>')

    def audit(self, page):
        self.make_repo()
        self.write("talks/_template/index.html", self.STARTER)
        self.write("talks/2026-01-01-demo/index.html", page)
        audit.audit_starter_text(self.rep, ["2026-01-01-demo"])

    def test_untouched_sentences_and_titles_are_reported(self):
        self.audit(self.STARTER)
        self.assertReports("2 line(s) of starter text remain: 'Talk title'; 'A larger opening line")

    def test_edited_text_byline_courtesies_and_notes_are_not(self):
        self.audit(self.STARTER.replace("Talk title", "Archives").replace("sets up", "opens"))
        self.assertSilent()

    def test_every_short_placeholder_is_still_in_a_starter(self):
        repo = os.path.dirname(HERE)
        blocks = set()
        for starter in ("talks/_template", "talks/_template-zmo", "posters/_template"):
            blocks |= audit.starter_text(os.path.join(repo, starter, "index.html"))
        self.assertLessEqual(audit.STARTER_SHORT, blocks)


class HtmlChecks(AuditCase):
    """audit_html: references, ids, accessibility attributes, placeholders."""

    def audit(self, html, published_deck=True, rel="talks/2026-01-01-demo/index.html"):
        path = self.write(rel, html)
        audit.audit_html(path, self.rep, published_deck=published_deck)

    def test_missing_local_image(self):
        self.audit('<img src="assets/nope.png" alt="x">')
        self.assertReports("missing local img: assets/nope.png")

    def test_present_local_image_is_silent(self):
        self.write("talks/2026-01-01-demo/assets/there.png", b"\x89PNG")
        self.audit('<img src="assets/there.png" alt="x">')
        self.assertSilent()

    def test_missing_local_script_stylesheet_and_iframe(self):
        self.audit('<script src="../../shared/gone.js"></script>'
                   '<link href="../../shared/gone.css" rel="stylesheet">'
                   '<iframe src="embed/gone.html" title="An embed"></iframe>')
        self.assertReports("missing local script:")
        self.assertReports("missing local link:")
        self.assertReports("missing local iframe:")

    def test_missing_srcset_video_poster_and_object_references(self):
        self.audit('<img srcset="one.png 1x, two.png 2x" alt="x">'
                   '<video poster="poster.jpg"></video><object data="file.pdf"></object>')
        for reference in ("one.png", "two.png", "poster.jpg", "file.pdf"):
            self.assertReports(reference)

    def test_slide_backgrounds_are_references(self):
        self.audit('<section data-background-image="assets/one.png, assets/two.png"></section>'
                   '<section data-background-video="talk.mp4" data-background-color="#fff"></section>'
                   '<section data-background="three.jpg"></section><section data-background="navy"></section>'
                   '<section data-background-iframe="four.html"></section>')
        for reference in ("one.png", "two.png", "talk.mp4", "three.jpg", "four.html"):
            self.assertReports(reference)
        self.assertEqual(len(self.rep.errors), 5)

    def test_an_image_used_only_as_a_background_is_no_orphan(self):
        self.make_repo()
        self.write("talks/2026-01-01-demo/assets/bg.png", b"\x89PNG")
        self.write("talks/2026-01-01-demo/index.html", '<section data-background-image="assets/bg.png"></section>')
        audit.audit_assets(self.rep)
        self.assertSilent("warnings")

    def test_missing_inline_css_url(self):
        self.audit('<style>.cover{background:url("assets/missing.jpg")}</style>')
        self.assertReports("missing local inline CSS reference")

    def test_missing_data_embed_sources(self):
        self.audit('<div data-skill-src="a.md"></div><div data-embed-src="b.md"></div>')
        self.assertReports("missing local embed: a.md")
        self.assertReports("missing local embed: b.md")

    def test_root_absolute_reference_resolves_against_repo_root(self):
        self.write("shared/logo.svg", "<svg/>")
        self.audit('<img src="/shared/logo.svg" alt="logo">')
        self.assertSilent()
        self.audit('<img src="/shared/absent.svg" alt="logo">')
        self.assertReports("missing local img: /shared/absent.svg")

    def test_local_reference_cannot_escape_repository(self):
        self.audit('<img src="../../../../outside.png" alt="x">')
        self.assertReports("escapes the repository")

    def test_remote_and_anchor_references_are_not_checked(self):
        self.audit('<img src="https://example.org/a.png" alt="x">'
                   '<a href="#next">next</a><a href="mailto:x@example.org">mail</a>'
                   '<img src="data:image/gif;base64,R0lGOD" alt="y">')
        self.assertSilent()

    def test_build_generated_downloads_are_exempt(self):
        self.audit('<a href="slides.pdf">PDF</a><a href="social-card.png">card</a>')
        self.assertSilent()

    def test_malformed_url_does_not_crash_the_audit(self):
        """urlparse raises on an unclosed IPv6 literal; the audit must not.
        Reporting the typo is tools/check-links.py's job, not this one's."""
        self.audit('<a href="http://[bad">typo</a><img src="http://[bad" alt="x">')
        self.assertSilent()

    def test_duplicate_id(self):
        self.audit('<section id="intro"></section><section id="intro"></section>')
        self.assertReports("duplicate id: #intro")

    def test_distinct_ids_are_silent(self):
        self.audit('<section id="a"></section><section id="b"></section>')
        self.assertSilent()

    def test_img_without_alt(self):
        self.write("talks/2026-01-01-demo/a.png", b"x")
        self.audit('<img src="a.png">')
        self.assertReports("<img> without alt attribute")

    def test_empty_alt_is_allowed(self):
        self.write("talks/2026-01-01-demo/a.png", b"x")
        self.audit('<img src="a.png" alt="">')
        self.assertSilent()

    def test_iframe_without_title(self):
        self.audit('<iframe src="https://example.org/"></iframe>')
        self.assertReports("<iframe> without title")

    def test_iframe_with_blank_title(self):
        self.audit('<iframe src="https://example.org/" title="   "></iframe>')
        self.assertReports("<iframe> without title")

    def test_blank_target_without_noopener(self):
        self.audit('<a href="https://example.org/" target="_blank">out</a>')
        self.assertReports('target="_blank" without rel="noopener"')

    def test_blank_target_with_noopener_is_silent(self):
        self.audit('<a href="https://example.org/" target="_blank" '
                   'rel="noopener noreferrer">out</a>')
        self.assertSilent()

    def test_frame_open_link_in_the_same_tab(self):
        self.audit('<a class="site-frame-open" href="https://example.org/" '
                   'data-preview-link="https://example.org/">Open</a>')
        self.assertReports('link without target="_blank"')

    def test_external_link_in_a_slide_opens_a_new_tab(self):
        for href in ("https://example.org/", "HTTP://example.org/", "//example.org/"):
            self.rep.errors.clear()
            self.audit(f'<section><section><p>1</p></section><a href="{href}">out</a></section>')
            self.assertReports('link without target="_blank"')

    def test_links_that_stay_in_the_deck_or_open_over_it_are_silent(self):
        self.audit('<section><a href="#s-map">Map</a><a href="mailto:a@example.org">Mail</a>'
                   '<a href="https://example.org/" data-preview-link>Preview</a>'
                   '<a href="https://example.org/" target="_blank" rel="noopener">out</a></section>'
                   '<a href="https://example.org/">outside the slides</a>')
        self.assertSilent()

    def test_the_reading_edition_opens_links_in_place(self):
        self.audit('<section><a href="https://example.org/">out</a></section>',
                   rel="talks/2026-01-01-x/read.html")
        self.assertSilent()

    def test_frame_open_link_in_a_new_tab_is_silent(self):
        self.audit('<a class="site-frame-open" href="https://example.org/" '
                   'target="_blank" rel="noopener">Open</a>')
        self.assertSilent()

    def test_stale_placeholders_in_a_published_deck(self):
        self.audit("<p>TODO: rewrite</p><!-- FIXME --><p>lorem ipsum dolor</p>")
        for word in ("TODO", "FIXME", "lorem ipsum"):
            self.assertReports(f"stale placeholder {word!r}")

    def test_placeholders_allowed_outside_published_decks(self):
        self.audit("<!-- TODO: fill this in -->", published_deck=False,
                   rel="talks/_template/index.html")
        self.assertSilent()

    def test_placeholder_error_carries_a_line_number(self):
        self.audit("<p>one</p>\n<p>two</p>\n<p>TODO</p>")
        self.assertReports("(line 3)")

    def test_fit_override_requires_a_reason(self):
        self.audit('<section data-fit-allow></section>')
        self.assertReports("data-fit-allow needs a non-empty reason")

    def test_fit_override_with_reason_is_silent(self):
        self.audit('<section data-fit-allow="full-bleed map"></section>')
        self.assertSilent()


class CssChecks(AuditCase):
    def test_missing_css_url_is_an_error(self):
        path = self.write("shared/theme.css", ".x { background: url('./missing.png'); }")
        audit.audit_css(path, self.rep)
        self.assertReports("missing local CSS reference")

    def test_present_css_url_and_remote_url_are_silent(self):
        self.write("shared/image.png", b"png")
        path = self.write(
            "shared/theme.css",
            "@import 'other.css'; .a{background:url(image.png)} .b{background:url(https://example.org/x.png)}",
        )
        self.write("shared/other.css", "")
        audit.audit_css(path, self.rep)
        self.assertSilent()

    def test_css_reference_cannot_escape_repository(self):
        path = self.write("shared/theme.css", ".x{background:url('../../outside.png')}")
        audit.audit_css(path, self.rep)
        self.assertReports("escapes the repository")


# Every theme rule the per-deck sweep checks, as a known-bad fixture and the
# clean construction it drifted from. A rule that quietly stops matching would
# leave CI green while the check does nothing — which is how the first
# hand-rolled sweep read one rule out of a 128-line stylesheet and pronounced
# the archives clean. Each fixture trips exactly one rule.
DRIFT = [
    ("viewport unit inside the canvas",
     ".reveal .figrow img { max-height: 62vh; }",
     "sizing against the viewport"),
    ("clamp() inside the canvas",
     ".reveal .stat-num { font-size: clamp(2rem, 6vw, 5rem); }",
     "sizing against the viewport"),
    ("transition: all",
     ".reveal .kvm-btn { transition: all 220ms var(--ease); }",
     "transition: all"),
    ("shadow on in-flow content",
     ".reveal .bio-gallery img { box-shadow: var(--shadow-1); }",
     "a shadow on in-flow slide content"),
    ("the retired card",
     ".reveal .extract { background: var(--sunken); border: var(--hair);"
     " border-radius: var(--radius-md); }",
     "is the retired card"),
    ("type under the in-canvas floor",
     ".reveal .kvm-tag { font-size: 0.62rem; }",
     "under the 1.00rem floor for the canvas"),
    ("type under the chrome floor, outside the canvas",
     ".deck-runhead { font-size: 0.74rem; }",
     "under the 0.80rem floor for chrome"),
    ("corporate hex where a token exists",
     ".reveal .cg-label { border-top: 3px solid #009260; }",
     "use var(--green)"),
    ("hand-patched hero centring",
     ".reveal .slides > section.cover { display: flex !important; }",
     "hand-patches the centring"),
    ("animation no stiller can reach",
     ".reveal .ruse .n { animation: count-up 900ms var(--ease) both; }",
     "the duration does not come from var(--draw-run)"),
    # Issue #31: three loopholes the first sweep left open.
    ("corporate hex parked in a custom property",
     ".reveal .pl { --pl-green: #009260; }",
     "even inside a custom property"),
    ("type under the floor, spelled in the font shorthand",
     ".reveal .kvm-tag { font: 600 0.62rem/1.2 var(--font-label); }",
     "under the 1.00rem floor for the canvas"),
    ("type under the chrome floor on the PDF imprint",
     ".pdf-imprint { font-size: 0.70rem; }",
     "under the 0.80rem floor for chrome"),
]

CLEAN = [
    ("rem caps inside the canvas",
     ".reveal .figrow img { max-height: var(--block-max-h); }"),
    ("viewport units in the chrome outside it",
     ".toc-panel { width: min(92vw, 60rem); max-height: 90vh;"
     " padding: clamp(1.6rem, 3vw, 2.6rem); }"),
    ("a transition that names its properties",
     ".reveal .kvm-btn { transition: background-color var(--dur) var(--ease),"
     " color var(--dur) var(--ease); }"),
    ("a shadow on something that genuinely floats",
     ".reveal .site-frame.amira-embed { height: 558px; box-shadow: var(--shadow-2); }"),
    ("a shadow turned off, and an inset fade",
     ".reveal pre { box-shadow: none; }"
     " .reveal .scroll-panel { box-shadow: inset 0 6px 14px -12px oklch(0.2 0.02 258 / 0.5); }"),
    ("a flat Sunken inset — the fill is the surface",
     ".reveal .extract { background: var(--sunken); border: none;"
     " border-radius: var(--radius-md); }"),
    ("an outline chip: a border and a radius, no fill",
     ".reveal .kvm-tag { border: 1.5px solid var(--line); border-radius: var(--radius-sm); }"),
    ("a plate: the image border the theme itself draws",
     ".reveal .clip-row img.shot { border: 1px solid var(--line-strong);"
     " border-radius: var(--radius-sm); }"),
    ("type at each floor, and type taken from a token",
     ".reveal .fig-cap { font-size: 1.00rem; } .deck-runhead { font-size: 0.80rem; }"
     " .reveal .demo-qr span { font-size: var(--fs-footer); }"),
    ("a size in units the check cannot resolve",
     ".reveal .model-tag img { font-size: 0.9em; }"),
    ("the one white a QR quiet zone needs",
     ".reveal .demo-qr img { background: #fff; }"),
    ("styling something inside a hero, not the hero box",
     ".reveal section.closing.final-question h2 { font-size: var(--fs-h2); }"
     " .reveal section.cover .slides-qr { display: flex; justify-content: center; }"),
    ("restoring flex on a slide the theme does not centre",
     ".reveal .slides > section.live-frame { display: flex !important;"
     " flex-direction: column; }"),
    ("an animation on the one clock",
     ".reveal .bar { animation: grow-up var(--draw-run) var(--ease) both; }"),
    ("an animation turned off",
     ".reveal .bar { animation: none; }"),
    ("a custom property that takes the token",
     ".reveal .pl { --pl-green: var(--green);"
     " --pl-wash: color-mix(in oklch, var(--green), #ffffff 90%); --pl-gap: 0.5rem; }"),
    ("the font shorthand at the floor, and with no length at all",
     ".reveal .r-h { font: 700 18px/1.15 var(--font-label); }"
     " .reveal .r-p { font: inherit; } .reveal .r-q { font: italic 600 1rem/1.2 serif; }"),
    ("the PDF imprint is chrome, outside the canvas",
     ".pdf-imprint { font-size: 0.80rem; }"),
]


class DeckCssCase(AuditCase):
    """Base for the per-deck CSS rules: one throwaway deck, styled to order."""

    # Four lines of preamble, so the first line of `css` is always line 5.
    HEAD = '<!doctype html>\n<html lang="en">\n<head>\n<style>\n'

    def audit(self, css="", body=""):
        html = f"{self.HEAD}{css}\n</style>\n</head>\n<body>{body}</body>\n</html>\n"
        path = self.write("talks/2026-01-01-demo/index.html", html)
        audit.audit_deck_css(path, self.rep)
        return path


class DeckCssRules(DeckCssCase):
    """audit_deck_css: the theme's own rules, where the theme cannot reach."""

    def test_every_rule_fires_on_its_known_bad_fixture(self):
        for name, css, needle in DRIFT:
            with self.subTest(name):
                self.rep = audit.Report()
                self.audit(css)
                self.assertReports(needle)

    def test_no_rule_fires_on_the_construction_it_drifted_from(self):
        for name, css in CLEAN:
            with self.subTest(name):
                self.rep = audit.Report()
                self.audit(css)
                self.assertSilent()

    def test_one_stylesheet_carrying_every_defect_reports_them_all(self):
        self.audit("\n".join(css for _, css, _ in DRIFT))
        self.assertEqual(len(self.messages()), len(DRIFT), self.messages())

    def test_the_report_points_at_the_line_in_the_file(self):
        self.audit("\n".join([
            ".reveal .a { color: var(--ink); }",              # line 5
            ".reveal .b { color: var(--ink); }",              # line 6
            ".reveal .c { transition: all 220ms; }",          # line 7
        ]))
        self.assertReports("(line 7)")

    def test_an_inline_style_is_read_as_canvas_content(self):
        self.audit(body='<p style="font-size:0.5rem">fine print</p>')
        self.assertReports("under the 1.00rem floor for the canvas")

    def test_a_clean_inline_style_is_silent(self):
        self.audit(body='<p style="font-size: var(--fs-section); max-width: none;">big</p>')
        self.assertSilent()

    def test_the_repository_decks_read_as_whole_stylesheets_and_pass(self):
        """The real archive — because a stylesheet that stops parsing early
        looks exactly like a clean one. Both halves are asserted: the rule
        count stays proportional to the file (the bug read one rule out of 128
        lines), and no deck breaks a rule the theme states."""
        rep = audit.Report()
        talks = os.path.join(self._real_root, "talks")
        audit.ROOT = self._real_root
        try:
            for slug in sorted(os.listdir(talks)):
                deck = os.path.join(talks, slug, "index.html")
                if not os.path.exists(deck):
                    continue
                parser = audit.DeckParser()
                with open(deck, encoding="utf-8") as handle:
                    parser.feed(handle.read())
                with self.subTest(slug):
                    for source, first_line in parser.styles:
                        rules = list(audit.css_audit.iter_css_rules(source, first_line))
                        self.assertGreater(len(rules), source.count("\n") // 10)
                    audit.audit_deck_css(deck, rep)
        finally:
            audit.ROOT = self.root
        self.assertEqual([f"{where}: {msg}" for where, msg in rep.errors], [])


class CssRuleParser(AuditCase):
    """iter_css_rules / iter_css_declarations: read the WHOLE stylesheet.

    The parser's first draft never reset its brace depth, so it read one rule
    out of a 128-line stylesheet and reported five clean decks. Nothing built
    on top of it can be trusted unless these hold.
    """

    def rules(self, css, first_line=1):
        return list(audit.css_audit.iter_css_rules(css, first_line))

    def test_every_rule_of_a_long_stylesheet_is_read(self):
        css = "\n".join(f".reveal .r{n} {{ color: var(--ink); }}" for n in range(64))
        self.assertEqual(len(self.rules(css)), 64)

    def test_a_defect_in_the_last_rule_of_a_long_stylesheet_still_fires(self):
        css = "\n".join([f".reveal .r{n} {{ color: var(--ink); }}" for n in range(64)]
                        + [".reveal .last { transition: all 220ms; }"])
        path = self.write("talks/2026-01-01-demo/index.html",
                          f"<html><head><style>\n{css}\n</style></head></html>")
        audit.audit_deck_css(path, self.rep)
        self.assertReports("transition: all")

    def test_braces_inside_comments_and_strings_do_not_move_the_depth(self):
        css = ("/* a brace { in a comment, and a } too */\n"
               '.reveal .a::before { content: "{"; }\n'
               '.reveal .b::after { content: "}"; }\n'
               ".reveal .c { color: var(--ink); }\n")
        self.assertEqual([r.selector for r in self.rules(css)],
                         [".reveal .a::before", ".reveal .b::after", ".reveal .c"])

    def test_rules_inside_a_media_query_are_read_like_any_other(self):
        css = ("@media (max-width: 640px) {\n"
               "  .reveal .a { font-size: 0.5rem; }\n"
               "}\n"
               ".reveal .b { color: var(--ink); }\n")
        self.assertEqual([r.selector for r in self.rules(css)], [".reveal .a", ".reveal .b"])

    def test_an_at_rule_statement_is_not_mistaken_for_a_selector(self):
        css = "@import 'other.css';\n.reveal .a { color: var(--ink); }\n"
        self.assertEqual([r.selector for r in self.rules(css)], [".reveal .a"])

    def test_keyframes_carry_no_slide_styling(self):
        path = self.write("talks/2026-01-01-demo/index.html",
                          "<html><head><style>\n"
                          "@keyframes count { from { opacity: 0; } to { opacity: 1; } }\n"
                          "</style></head></html>")
        audit.audit_deck_css(path, self.rep)
        self.assertSilent()

    def test_declarations_carry_their_own_line_number(self):
        rule = self.rules(".reveal .a {\n  color: var(--ink);\n  font-size: 0.62rem;\n}", 5)[0]
        sizes = [d for d in audit.css_audit.iter_css_declarations(rule.body, rule.line)
                 if d.prop == "font-size"]
        self.assertEqual(rule.line, 5)
        self.assertEqual(sizes[0].line, 7)

    def test_a_semicolon_or_comma_inside_a_value_does_not_split_it(self):
        rule = self.rules('.reveal .a { background: url("a;b.png") no-repeat;'
                          ' font-family: "Libre Franklin", sans-serif; }')[0]
        decls = list(audit.css_audit.iter_css_declarations(rule.body, rule.line))
        self.assertEqual([d.prop for d in decls], ["background", "font-family"])

    def test_a_comment_inside_a_block_is_not_read_as_a_declaration(self):
        rule = self.rules(".reveal .a { /* never `all`: it sweeps the focus ring in */"
                          " transition: color 220ms; }")[0]
        decls = list(audit.css_audit.iter_css_declarations(rule.body, rule.line))
        self.assertEqual([(d.prop, d.value) for d in decls], [("transition", "color 220ms")])

    def test_important_is_not_part_of_the_value(self):
        rule = self.rules(".reveal .a { display: flex !important; }")[0]
        self.assertEqual(list(audit.css_audit.iter_css_declarations(rule.body))[0].value, "flex")

    def test_custom_properties_are_left_to_the_theme(self):
        rule = self.rules(".reveal .a { --fs-local: 0.5rem; font-size: var(--fs-local); }")[0]
        decls = list(audit.css_audit.iter_css_declarations(rule.body, rule.line))
        self.assertEqual([d.prop for d in decls], ["font-size"])

    def test_custom_properties_are_read_when_asked_for(self):
        rule = self.rules(".reveal .a { --pl-green: #009260; color: var(--pl-green); }")[0]
        decls = list(audit.css_audit.iter_css_declarations(rule.body, rule.line,
                                                           custom_properties=True))
        self.assertEqual([d.prop for d in decls], ["--pl-green", "color"])

    def test_a_custom_property_below_the_floor_is_not_a_size(self):
        """Only the hex rule reads custom properties: `--gap: 0.5rem` is not
        type until a font-size takes it."""
        path = self.write("talks/2026-01-01-demo/index.html",
                          "<html><head><style>.reveal .a { --gap: 0.5rem; --w: 40vw; }"
                          "</style></head></html>")
        audit.audit_deck_css(path, self.rep)
        self.assertSilent()

    def test_a_rule_knows_the_media_query_it_sits_in(self):
        css = ("@media print {\n  .reveal .a { display: none; }\n}\n"
               "@media (prefers-reduced-motion: reduce) { @supports (display: grid) {"
               " .reveal .b { color: red; } } }\n"
               ".reveal .c { color: var(--ink); }\n")
        self.assertEqual([(r.selector, r.context) for r in self.rules(css)],
                         [(".reveal .a", "@media print"),
                          (".reveal .b", "@media (prefers-reduced-motion: reduce) "
                                         "@supports (display: grid)"),
                          (".reveal .c", "")])


# SVG SMIL (<animate>, <animateMotion>, ...) runs on the SVG's own timeline, out
# of reach of var(--draw-run): the deck has to hide the animated element itself
# under every stiller.
SMIL_SVG = ('<svg viewBox="0 0 10 10"><path id="route" d="M0 0 H10"/><g class="lane">'
            '<circle class="pulse" r="1"><animateMotion dur="1s" repeatCount="indefinite">'
            '<mpath href="#route"/></animateMotion></circle></g></svg>')
SMIL_GATED = (".reveal .pulse { fill: var(--green); }\n"
              "@media (prefers-reduced-motion: reduce) { .reveal .pulse { display: none; } }\n"
              ".reveal.no-draw .pulse, html.reveal-print .reveal .pulse { display: none; }\n")


class SmilMotion(DeckCssCase):
    """check_smil: SVG animations the motion switch cannot reach."""

    def test_an_ungated_smil_animation_fails(self):
        self.audit(".reveal .pulse { fill: var(--green); }", body=SMIL_SVG)
        self.assertReports("<animateMotion> (line")
        self.assertReports("prefers-reduced-motion, .no-draw, print")

    def test_reduced_motion_alone_is_not_enough(self):
        self.audit("@media (prefers-reduced-motion: reduce) { .reveal .pulse { display: none; } }",
                   body=SMIL_SVG)
        self.assertReports("under .no-draw, print")

    def test_hidden_under_every_stiller_is_silent(self):
        self.audit(SMIL_GATED, body=SMIL_SVG)
        self.assertSilent()

    def test_media_print_and_an_ancestor_count(self):
        self.audit(SMIL_GATED.replace("html.reveal-print .reveal .pulse",
                                      ".reveal section.no-draw .pulse")
                   + "@media print { .reveal .lane { visibility: hidden; } }", body=SMIL_SVG)
        self.assertSilent()

    def test_a_hide_rule_for_another_class_does_not_count(self):
        self.audit(SMIL_GATED.replace(".pulse", ".pulsar"), body=SMIL_SVG)
        self.assertReports("runs on the SVG's own clock")

    def test_an_animation_with_nothing_to_hide_it_by(self):
        self.audit(SMIL_GATED, body='<svg><rect width="1" height="1">'
                                    '<animate attributeName="x" dur="1s"/></rect></svg>')
        self.assertReports("no class or id")

    def test_an_href_target_is_hidden_by_its_id(self):
        body = ('<svg><rect id="blink" width="1" height="1"/>'
                '<set href="#blink" attributeName="opacity" to="0" begin="1s"/></svg>')
        self.audit("@media (prefers-reduced-motion: reduce) { #blink { display: none; } }\n"
                   ".no-draw #blink, html.reveal-print #blink { display: none; }", body=body)
        self.assertSilent()

    def test_markup_outside_svg_is_not_mistaken_for_smil(self):
        self.audit("", body="<p>A <span>set</span> of slides.</p><set></set>")
        self.assertSilent()


class ManifestSync(AuditCase):
    """audit_manifest: talks.json ↔ talk folders ↔ the landing page."""

    def test_clean_repo_is_silent(self):
        self.make_repo()
        published = audit.audit_manifest(self.rep)
        self.assertEqual(published, [TALK["slug"]])
        self.assertSilent()

    def test_missing_manifest(self):
        self.write("index.html", "<html></html>")
        audit.audit_manifest(self.rep)
        self.assertReports("manifest missing")

    def test_missing_required_field(self):
        incomplete = {k: v for k, v in TALK.items() if k != "venue"}
        self.make_repo(talks=(incomplete,))
        audit.audit_manifest(self.rep)
        self.assertReports("missing field 'venue'")

    def test_manifest_entry_without_a_deck(self):
        self.make_repo()
        os.remove(os.path.join(self.root, "talks", TALK["slug"], "index.html"))
        audit.audit_manifest(self.rep)
        self.assertReports("manifest entry without a deck")

    def test_published_deck_absent_from_the_manifest(self):
        self.make_repo()
        self.write("talks/2026-02-02-unlisted/index.html", "<html></html>")
        audit.audit_manifest(self.rep)
        self.assertReports("published deck missing from talks/talks.json: 2026-02-02-unlisted")

    def test_underscore_folders_are_not_published_decks(self):
        self.make_repo()
        self.write("talks/_template/index.html", "<html></html>")
        published = audit.audit_manifest(self.rep)
        self.assertNotIn("_template", published)
        self.assertSilent()

    def test_a_named_preview_needs_its_picture(self):
        self.make_repo(talks=({**TALK, "preview": "7"},))
        audit.audit_manifest(self.rep)
        self.assertReports("run tools/capture-previews.mjs")

    def test_duplicate_slugs(self):
        self.make_repo(talks=(TALK, dict(TALK)))
        audit.audit_manifest(self.rep)
        self.assertReports("duplicate slugs in manifest")

    def test_landing_page_missing_a_talk(self):
        self.make_repo(landing="<html><body>no links here</body></html>")
        audit.audit_manifest(self.rep)
        self.assertReports("landing page does not link talk")


class PlaceholderQr(AuditCase):
    """audit_placeholder_qr: a published deck must not ship the starter's QR."""

    def setUp(self):
        super().setUp()
        self.make_repo()
        self.write("talks/_template/assets/qr-slides.png", b"placeholder-qr-bytes")

    def test_template_qr_copied_into_a_published_deck(self):
        self.write(f"talks/{TALK['slug']}/assets/qr-slides.png", b"placeholder-qr-bytes")
        audit.audit_placeholder_qr(self.rep, [TALK["slug"]])
        self.assertReports("qr-slides.png is the template's placeholder QR")

    def test_the_zmo_starter_placeholder_is_caught_even_when_it_differs(self):
        self.write("talks/_template-zmo/assets/qr-slides.png", b"zmo-placeholder-bytes")
        self.write(f"talks/{TALK['slug']}/assets/qr-slides.png", b"zmo-placeholder-bytes")
        audit.audit_placeholder_qr(self.rep, [TALK["slug"]])
        self.assertReports("talks/_template-zmo/assets/qr-slides.png")

    def test_real_qr_is_silent(self):
        self.write(f"talks/{TALK['slug']}/assets/qr-slides.png", b"a-real-qr-code")
        audit.audit_placeholder_qr(self.rep, [TALK["slug"]])
        self.assertSilent()

    def test_a_code_copied_from_another_page_is_an_error(self):
        self.write(f"talks/{TALK['slug']}/assets/qr-slides.png", b"a-real-qr-code")
        self.write("posters/2026-01-02-sheet/assets/qr-poster.png", b"a-real-qr-code")
        audit.audit_placeholder_qr(self.rep, [TALK["slug"]], ["2026-01-02-sheet"])
        self.assertReports(f"qr-poster.png is the code of talks/{TALK['slug']}")

    def test_deck_without_a_qr_is_silent(self):
        audit.audit_placeholder_qr(self.rep, [TALK["slug"]])
        self.assertSilent()


class VendorIntegrity(AuditCase):
    """audit_vendor: vendored third-party files match the recorded digests."""

    def vendor(self, manifest, files):
        for rel, content in files.items():
            self.write(f"shared/{rel}", content)
        self.write("shared/vendor-manifest.json", json.dumps(manifest))
        audit.audit_vendor(self.rep)

    @staticmethod
    def sha256(text):
        return hashlib.sha256(text.encode("utf-8")).hexdigest()

    def test_single_file_with_a_bare_digest(self):
        body = "window.hljs={};\n"
        self.vendor({"highlight.js": {"file": "highlight.min.js",
                                      "sha256": self.sha256(body)}},
                    {"highlight.min.js": body})
        self.assertSilent()
        self.assertSilent("warnings")

    def test_tampered_file_is_an_error(self):
        body = "window.hljs={};\n"
        self.vendor({"highlight.js": {"file": "highlight.min.js",
                                      "sha256": self.sha256(body)}},
                    {"highlight.min.js": body + "/* injected */\n"})
        self.assertReports("no longer matches the manifest")

    def test_error_names_both_digests(self):
        body = "window.hljs={};\n"
        tampered = body + "x"
        self.vendor({"highlight.js": {"file": "highlight.min.js",
                                      "sha256": self.sha256(body)}},
                    {"highlight.min.js": tampered})
        self.assertReports(self.sha256(tampered))
        self.assertReports(self.sha256(body))

    def test_file_list_with_a_digest_map(self):
        files = {"reveal/reveal.js": "reveal();\n", "reveal/reveal.css": ".reveal{}\n"}
        self.vendor({"reveal.js": {
            "files": list(files),
            "sha256": {rel: self.sha256(body) for rel, body in files.items()},
        }}, files)
        self.assertSilent()
        self.assertSilent("warnings")

    def test_digest_key_may_be_a_basename(self):
        files = {"reveal/reveal.js": "reveal();\n", "reveal/reveal.css": ".reveal{}\n"}
        self.vendor({"reveal.js": {
            "files": list(files),
            "sha256": {"reveal.js": self.sha256(files["reveal/reveal.js"]),
                       "reveal.css": self.sha256(files["reveal/reveal.css"])},
        }}, files)
        self.assertSilent()

    def test_unresolvable_digest_key(self):
        self.vendor({"reveal.js": {"files": ["reveal/reveal.js"],
                                   "sha256": {"nowhere.js": "0" * 64}}},
                    {"reveal/reveal.js": "reveal();\n"})
        self.assertReports("does not name one listed file")

    def test_vendored_file_missing_from_disk(self):
        self.vendor({"reveal.js": {"files": ["reveal/reveal.js", "reveal/plugin/zoom.js"],
                                   "sha256": {"reveal/reveal.js": self.sha256("reveal();\n")}}},
                    {"reveal/reveal.js": "reveal();\n"})
        self.assertReports("vendored file missing: shared/reveal/plugin/zoom.js")

    def test_listed_file_without_a_digest_warns(self):
        files = {"reveal/reveal.js": "reveal();\n", "reveal/reset.css": "*{}\n"}
        self.vendor({"reveal.js": {
            "files": list(files),
            "sha256": {"reveal/reveal.js": self.sha256(files["reveal/reveal.js"])},
        }}, files)
        self.assertSilent()
        self.assertReports("no sha256 recorded for shared/reveal/reset.css", "warnings")

    def test_missing_manifest(self):
        audit.audit_vendor(self.rep)
        self.assertReports("vendor manifest missing")

    def test_unreadable_manifest(self):
        self.write("shared/vendor-manifest.json", "{not json")
        audit.audit_vendor(self.rep)
        self.assertReports("unreadable vendor manifest")

    def test_every_vendored_font_is_in_the_repository_manifest(self):
        """A font the manifest does not list is a font nobody verifies: the
        Carlito subsets of the ZMO skin went unchecked this way (#31)."""
        shared = os.path.join(self._real_root, "shared")
        with open(os.path.join(shared, "vendor-manifest.json"), encoding="utf-8") as handle:
            manifest = json.load(handle)
        listed = {f for entry in manifest.values()
                  for f in entry.get("files") or [entry.get("file")]}
        fonts = sorted(os.path.relpath(os.path.join(d, n), shared).replace(os.sep, "/")
                       for d, _, names in os.walk(shared) for n in names
                       if n.endswith(".woff2") and "src" not in os.path.relpath(d, shared).split(os.sep))
        self.assertTrue(any("carlito" in f for f in fonts))
        self.assertEqual([f for f in fonts if f not in listed], [])

    def test_repository_manifest_matches_its_vendored_files(self):
        """The real shared/ tree, not a fixture — the check CI actually runs."""
        audit.ROOT = self._real_root
        audit.audit_vendor(self.rep)
        self.assertSilent()
        self.assertSilent("warnings")


class PublicationBuild(AuditCase):
    """audit_site: the deployed copy carries no notes and no dev-only files."""

    def make_site(self, extra=None):
        site = os.path.join(self._tmp.name, "_site")
        self.write("index.html", "<html>landing</html>", root=site)
        self.write("shared/theme.css", "css", root=site)
        self.write(".nojekyll", "", root=site)
        for rel, content in (extra or {}).items():
            self.write(rel, content, root=site)
        return site

    def test_clean_build_is_silent(self):
        audit.audit_site(self.rep, self.make_site())
        self.assertSilent()

    def test_build_directory_absent(self):
        audit.audit_site(self.rep, os.path.join(self._tmp.name, "nowhere"))
        self.assertReports("publication build directory not found")

    def test_required_entries_missing(self):
        site = self.make_site()
        os.remove(os.path.join(site, ".nojekyll"))
        audit.audit_site(self.rep, site)
        self.assertReports("missing from publication build: .nojekyll")

    def test_development_only_files_published(self):
        for dev, content in (("README.md", "docs"), ("tools/audit.py", "tool"),
                             (".github/workflows/pages.yml", "ci"),
                             ("talks/_template/index.html", "starter")):
            with self.subTest(dev=dev):
                self.rep = audit.Report()
                audit.audit_site(self.rep, self.make_site({dev: content}))
                self.assertReports("development-only file published")

    def test_speaker_notes_left_in_the_build(self):
        for markup in ('<aside class="notes">cue</aside>',
                       "<aside class='notes'>cue</aside>",
                       '<ASIDE CLASS="NOTES">cue</ASIDE>',
                       '<aside data-x="1" class="wide notes">cue</aside>'):
            with self.subTest(markup=markup):
                self.rep = audit.Report()
                audit.audit_site(self.rep, self.make_site({"talks/d/index.html": markup}))
                self.assertReports("speaker notes remain in the publication build")

    def test_surviving_html_comment_is_reported(self):
        audit.audit_site(self.rep, self.make_site({"talks/d/index.html": "<!-- for me only -->"}))
        self.assertReports("HTML comments remain in the publication build")
        self.assertFalse(any("speaker notes" in message for message in self.messages()))

    def test_notes_lookalike_aside_is_left_alone(self):
        audit.audit_site(self.rep, self.make_site(
            {"talks/d/index.html": '<aside class="notesque">keep</aside>'}))
        self.assertSilent()

    def test_notes_plugin_still_referenced(self):
        audit.audit_site(self.rep, self.make_site(
            {"talks/d/index.html": '<script src="../../shared/reveal/plugin/notes.js"></script>'}))
        self.assertReports("reveal notes plugin still referenced")


class AssetHygiene(AuditCase):
    """audit_assets: orphans and byte-identical duplicates (warnings)."""

    def test_unreferenced_asset_warns(self):
        self.make_repo()
        self.write("shared/assets/nobody-uses-this.png", b"bytes")
        audit.audit_assets(self.rep)
        self.assertReports("asset has no path-resolved reference", "warnings")

    def test_referenced_asset_is_silent(self):
        self.make_repo()
        self.write("shared/assets/in-use.png", b"bytes")
        self.write(f"talks/{TALK['slug']}/index.html",
                   '<img src="../../shared/assets/in-use.png" alt="x">')
        audit.audit_assets(self.rep)
        self.assertSilent("warnings")

    def test_same_basename_in_another_folder_does_not_hide_an_orphan(self):
        self.make_repo()
        self.write("shared/used/logo.png", b"used")
        self.write("shared/orphan/logo.png", b"orphan")
        self.write(f"talks/{TALK['slug']}/index.html",
                   '<img src="../../shared/used/logo.png" alt="x">')
        audit.audit_assets(self.rep)
        warned_paths = [where for where, _ in self.rep.warnings]
        self.assertIn(os.path.join("shared", "orphan", "logo.png"), warned_paths)
        self.assertNotIn(os.path.join("shared", "used", "logo.png"), warned_paths)

    def test_local_export_outputs_at_deck_root_are_silent(self):
        self.make_repo()
        for name in ("slides.pdf", "social-card.png", ".extras-hash", "export-evidence.json"):
            self.write(f"talks/{TALK['slug']}/{name}", b"generated")
        audit.audit_assets(self.rep)
        self.assertSilent("warnings")

    def test_export_output_names_inside_assets_still_warn(self):
        self.make_repo()
        self.write(f"talks/{TALK['slug']}/assets/social-card.png", b"bytes")
        audit.audit_assets(self.rep)
        self.assertReports("asset has no path-resolved reference", "warnings")

    def test_duplicate_files_warn(self):
        self.make_repo()
        self.write(f"talks/{TALK['slug']}/index.html",
                   '<img src="assets/copy.png" alt="a">'
                   '<img src="../../shared/assets/copy.png" alt="b">')
        self.write(f"talks/{TALK['slug']}/assets/copy.png", b"identical")
        self.write("shared/assets/copy.png", b"identical")
        audit.audit_assets(self.rep)
        self.assertReports("exact duplicate files", "warnings")

    def test_duplicate_files_warn_whatever_the_case_of_the_extension(self):
        self.make_repo()
        self.write(f"talks/{TALK['slug']}/index.html",
                   '<img src="assets/COPY.PNG" alt="a">'
                   '<img src="../../shared/assets/copy.Png" alt="b">')
        self.write(f"talks/{TALK['slug']}/assets/COPY.PNG", b"identical")
        self.write("shared/assets/copy.Png", b"identical")
        audit.audit_assets(self.rep)
        self.assertReports("exact duplicate files", "warnings")

    def test_starter_and_showcase_may_share_placeholders(self):
        self.make_repo()
        self.write("talks/_template/index.html",
                   '<img src="assets/shared-placeholder.png" alt="starter">')
        self.write("talks/_showcase/index.html",
                   '<img src="assets/shared-placeholder.png" alt="showcase">')
        self.write("talks/_template/assets/shared-placeholder.png", b"identical")
        self.write("talks/_showcase/assets/shared-placeholder.png", b"identical")
        audit.audit_assets(self.rep)
        self.assertSilent("warnings")


class ImageWeight(AuditCase):
    """audit_image_weight: the pixel, byte and format ceilings (warnings)."""

    def png(self, width, height, pad=0):
        """A PNG header the parser can read, padded to a chosen byte weight."""
        ihdr = (b"IHDR" + width.to_bytes(4, "big") + height.to_bytes(4, "big")
                + b"\x08\x06\x00\x00\x00")
        return (b"\x89PNG\r\n\x1a\n" + (13).to_bytes(4, "big") + ihdr
                + b"\x00\x00\x00\x00" + b"\x00" * pad)

    def test_oversized_raster_warns(self):
        self.make_repo()
        self.write(f"talks/{TALK['slug']}/index.html", '<img src="assets/huge.png" alt="x">')
        self.write(f"talks/{TALK['slug']}/assets/huge.png", self.png(4000, 2000))
        audit.audit_image_weight(self.rep)
        self.assertReports("nothing can display more than", "warnings")

    def test_raster_within_the_ceilings_is_silent(self):
        self.make_repo()
        self.write(f"talks/{TALK['slug']}/index.html", '<img src="assets/fine.png" alt="x">')
        self.write(f"talks/{TALK['slug']}/assets/fine.png", self.png(1200, 800))
        audit.audit_image_weight(self.rep)
        self.assertSilent("warnings")

    def test_heavy_raster_warns(self):
        self.make_repo()
        self.write(f"talks/{TALK['slug']}/index.html", '<img src="assets/fat.png" alt="x">')
        self.write(f"talks/{TALK['slug']}/assets/fat.png",
                   self.png(800, 600, pad=audit.asset_audit.BYTE_CEILING + 1))
        audit.audit_image_weight(self.rep)
        self.assertReports("people download as a PDF", "warnings")

    def test_webp_warns_whatever_its_size(self):
        self.make_repo()
        self.write(f"talks/{TALK['slug']}/index.html", '<img src="assets/small.webp" alt="x">')
        self.write(f"talks/{TALK['slug']}/assets/small.webp", b"RIFF\x00\x00\x00\x00WEBPVP8 ")
        audit.audit_image_weight(self.rep)
        self.assertReports("WebP ships to the PDF export", "warnings")

    def test_the_warning_names_the_file_from_the_repository_root(self):
        self.make_repo()
        self.write(f"talks/{TALK['slug']}/index.html", '<img src="assets/huge.png" alt="x">')
        self.write(f"talks/{TALK['slug']}/assets/huge.png", self.png(4000, 2000))
        audit.audit_image_weight(self.rep)
        self.assertEqual([where for where, _ in self.rep.warnings],
                         [os.path.join("talks", TALK["slug"], "assets", "huge.png")])

    def test_unpublished_decks_are_not_policed(self):
        self.make_repo()
        self.write("talks/_showcase/index.html", '<img src="assets/demo.png" alt="x">')
        self.write("talks/_showcase/assets/demo.png", self.png(4000, 2000))
        audit.audit_image_weight(self.rep)
        self.assertSilent("warnings")

    def test_image_size_reads_every_format_it_claims_to(self):
        cases = {
            "png": (self.png(640, 480), (640, 480)),
            "gif": (b"GIF89a" + (320).to_bytes(2, "little") + (200).to_bytes(2, "little"),
                    (320, 200)),
            "jpg": (b"\xff\xd8\xff\xc0" + (17).to_bytes(2, "big") + b"\x08"
                    + (480).to_bytes(2, "big") + (640).to_bytes(2, "big"), (640, 480)),
            "webp": (b"RIFF\x00\x00\x00\x00WEBPVP8 " + b"\x00" * 10
                     + (300).to_bytes(2, "little") + (150).to_bytes(2, "little"), (300, 150)),
        }
        for ext, (blob, expected) in cases.items():
            with self.subTest(ext):
                path = self.write(f"probe.{ext}", blob)
                self.assertEqual(audit.asset_audit.image_size(path), expected)

    def test_image_size_returns_none_for_a_non_image(self):
        self.assertIsNone(audit.asset_audit.image_size(self.write("notes.txt", b"not an image at all")))


class EndToEnd(AuditCase):
    """main(): exit status, and --strict promoting warnings to failures."""

    def setUp(self):
        super().setUp()
        self.make_repo()
        body = "window.hljs={};\n"
        self.write("shared/highlight.min.js", body)
        # loaded by the landing page so the path-aware orphan check stays quiet
        self.write("index.html",
                   f'<html><a href="talks/{TALK["slug"]}/">t</a>'
                   '<script src="shared/highlight.min.js"></script></html>')
        self.write("shared/vendor-manifest.json", json.dumps(
            {"highlight.js": {"file": "highlight.min.js",
                              "sha256": VendorIntegrity.sha256(body)}}))

    @staticmethod
    def run_audit(argv):
        """audit.main prints its report; the exit status is what we assert on."""
        with contextlib.redirect_stdout(io.StringIO()):
            return audit.main(argv)

    def test_clean_repo_exits_zero(self):
        self.assertEqual(self.run_audit([]), 0)
        self.assertEqual(self.run_audit(["--strict"]), 0)

    def test_error_exits_one(self):
        self.write(f"talks/{TALK['slug']}/index.html", '<img src="gone.png" alt="x">')
        self.assertEqual(self.run_audit([]), 1)

    def test_theme_rule_drift_in_a_deck_fails_the_audit(self):
        self.write(f"talks/{TALK['slug']}/index.html",
                   "<html><head><style>.reveal .x { transition: all 220ms; }"
                   "</style></head></html>")
        self.assertEqual(self.run_audit([]), 1)

    def landing(self, css):
        self.write("index.html",
                   f'<html><style>{css}</style><a href="talks/{TALK["slug"]}/">t</a>'
                   '<script src="shared/highlight.min.js"></script></html>')

    def test_a_site_page_is_not_held_to_the_canvas_rules(self):
        """The landing page is not a slide: it sizes against the viewport,
        takes its own type scale and floats nothing over a hall."""
        self.landing(".mast { font-size: clamp(3rem, 11vw, 8rem); }"
                     ".tag { font-size: 0.68rem; }"
                     ".x { box-shadow: 0 2px 8px black; animation: spin 1s; }")
        self.assertEqual(self.run_audit([]), 0)

    def test_a_site_page_is_held_to_the_page_wide_rules(self):
        """…but `transition: all` fades a focus ring on any page, and a
        hand-spelled corporate colour drifts from its token on any page."""
        for css in (".go { transition: all 220ms; }",
                    ".go { transition-property: all; }",
                    ".go { color: #009260; }",
                    ".go { border-bottom: 3px solid #00268A; }"):
            with self.subTest(css=css):
                self.landing(css)
                self.assertEqual(self.run_audit([]), 1)

    def test_a_site_page_may_define_the_palette_as_tokens(self):
        self.landing(":root { --green: #009260; --navy: #00268a; }"
                     ".go { color: var(--green); transition: opacity 220ms, transform 220ms; }")
        self.assertEqual(self.run_audit([]), 0)

    def test_gitignored_scratch_folders_are_not_audited(self):
        for folder in ("tmp", "visual-diff"):
            with self.subTest(folder):
                self.write(f"{folder}/review/page.html", '<img src="gone.png">')
                self.write(f"{folder}/review/page.css", '.x { background: url(gone.png); }')
                self.assertEqual(self.run_audit(["--strict"]), 0)

    def test_a_folder_that_is_not_scratch_is_still_audited(self):
        self.write("scratch-not-ignored/page.html", '<img src="gone.png" alt="x">')
        self.assertEqual(self.run_audit([]), 1)

    def test_tampered_vendor_file_fails_the_audit(self):
        self.write("shared/highlight.min.js", "window.hljs={};\n/* injected */\n")
        self.assertEqual(self.run_audit([]), 1)

    def test_warning_only_fails_under_strict(self):
        self.write("shared/assets/orphan-asset.png", b"bytes")
        self.assertEqual(self.run_audit([]), 0)
        self.assertEqual(self.run_audit(["--strict"]), 1)

    def test_site_argument_audits_the_build(self):
        site = os.path.join(self._tmp.name, "_site")
        self.write("index.html", "<html>landing</html>", root=site)
        self.write("shared/theme.css", "css", root=site)
        self.write(".nojekyll", "", root=site)
        self.assertEqual(self.run_audit(["--site", site]), 0)
        self.write("README.md", "docs", root=site)
        self.assertEqual(self.run_audit(["--site", site]), 1)


if __name__ == "__main__":
    unittest.main(verbosity=2)
