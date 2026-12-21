#!/usr/bin/env python3
"""Unit tests for poster manifest, metadata sync, reader generation and catalogue rendering."""
import importlib.util
import json
import re
import sys
import tempfile
import unittest
from pathlib import Path

HERE = Path(__file__).resolve().parent
if str(HERE) not in sys.path:
    sys.path.insert(0, str(HERE))

from slideslib.manifest import (
    ManifestValidationError,
    load_poster_manifest,
    parse_poster_manifest,
    manifest_text,
)
from slideslib.metadata import (
    POSTER_CONFIG_END,
    POSTER_CONFIG_START,
    POSTER_HEAD_END,
    POSTER_HEAD_START,
    sync_html,
)
from slideslib.reader import render_poster_reader

_bi_spec = importlib.util.spec_from_file_location("build_index", HERE / "build-index.py")
build_index = importlib.util.module_from_spec(_bi_spec)
_bi_spec.loader.exec_module(build_index)


def poster_row(**changes):
    value = {
        "slug": "2027-01-21-hong-kong-demo",
        "date": "2027-01-21",
        "language": "en",
        "event": "HKADH 2027 · Hong Kong",
        "venue": "HKADH 2027 · Hong Kong · 21 January 2027",
        "title": "Defining Its Own Terms",
        "shortTitle": "Defining its own terms",
        "description": "Source-grounded concept definitions.",
        "presenters": ["Frédérick Madore", "Jiayu Yang"],
        "tags": ["AMIRA", "AI"],
        "size": "a0",
        "orientation": "portrait",
    }
    value.update(changes)
    return value


class PosterManifestTests(unittest.TestCase):
    def test_round_trip_valid_poster_manifest(self):
        raw = {
            "$comment": "poster manifest",
            "site": "https://slides.example.test/",
            "posters": [poster_row(slidesSlug="2027-01-21-hong-kong-demo")],
        }
        parsed = parse_poster_manifest(raw)
        self.assertEqual(parsed.site, "https://slides.example.test")
        self.assertEqual(parsed.posters[0].size, "a0")
        self.assertEqual(parsed.posters[0].orientation, "portrait")
        self.assertEqual(
            json.loads(manifest_text(parsed)),
            raw | {"site": "https://slides.example.test"},
        )

    def test_invalid_size_and_orientation_fail(self):
        with self.assertRaises(ManifestValidationError) as raised:
            parse_poster_manifest({
                "site": "https://slides.example.test",
                "posters": [poster_row(size="a4", orientation="square")],
            })
        message = str(raised.exception)
        self.assertIn("size must be one of", message)
        self.assertIn("orientation must be one of", message)

    def test_load_poster_manifest_wraps_bad_json(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "posters.json"
            path.write_text("{bad", encoding="utf-8")
            with self.assertRaisesRegex(ManifestValidationError, "unreadable poster manifest"):
                load_poster_manifest(path)


class PosterMetadataAndReaderTests(unittest.TestCase):
    SAMPLE_HTML = f"""<!DOCTYPE html>
<html lang="fr">
<head>
{POSTER_HEAD_START}
  <title>Old</title>
{POSTER_HEAD_END}
</head>
<body class="poster-page" data-size="a0" data-orientation="portrait">
<script>
  window.POSTER_CONFIG = {{
{POSTER_CONFIG_START}
    title: "Old",
{POSTER_CONFIG_END}
    readUrl: "read.html"
  }};
</script>
<main class="poster-sheet">
  <header class="poster-head"><h1>Defining Its Own Terms</h1></header>
  <div class="poster-body">
    <section class="poster-section">
      <div class="poster-section-head"><h2>1 Question</h2></div>
      <p>Can models write cited definitions?</p>
    </section>
  </div>
  <footer class="poster-foot navy">
    <p class="poster-foot-thesis">Archive grounding helped most where models knew least.</p>
  </footer>
</main>
</body>
</html>
"""

    def test_sync_poster_html_updates_head_config_and_lang(self):
        poster = parse_poster_manifest({
            "site": "https://slides.example.test",
            "posters": [poster_row(slidesSlug="2027-01-21-hong-kong-demo")],
        }).posters[0]
        synced = sync_html(self.SAMPLE_HTML, poster, "https://slides.example.test")
        self.assertIn('<html lang="en">', synced)
        self.assertIn('"@type": "Poster"', synced)
        self.assertIn('citation_pdf_url" content="https://slides.example.test/posters/2027-01-21-hong-kong-demo/poster.pdf"', synced)
        self.assertIn('slidesUrl: "../../talks/2027-01-21-hong-kong-demo/"', synced)

    def test_format_and_pdf_override_reach_both_editions(self):
        poster = parse_poster_manifest({"site": "https://example.org", "posters": [
            poster_row(size="a1", orientation="landscape", pdf="downloads/sheet.pdf")
        ]}).posters[0]
        page = sync_html(self.SAMPLE_HTML, poster, "https://example.org")
        self.assertIn('data-size="a1" data-orientation="landscape"', page)
        self.assertIn('pdfUrl: "../../downloads/sheet.pdf"', page)
        reader, _ = render_poster_reader(page, poster, "https://example.org")
        self.assertIn("A1 landscape", reader)
        self.assertIn('href="../../downloads/sheet.pdf"', reader)

    def test_adjacent_inline_labels_remain_separate(self):
        poster = parse_poster_manifest({"site": "https://example.org", "posters": [poster_row()]}).posters[0]
        source = self.SAMPLE_HTML.replace("1 Question", "<span>1</span>Question").replace(
            "Can models write cited definitions?", "<b>4 judges</b><span>Flagship models</span>")
        reader, _ = render_poster_reader(source, poster, "https://example.org")
        self.assertIn("<span>1</span> Question", reader)
        self.assertIn("<b>4 judges</b> <span>Flagship models</span>", reader)

    def test_reader_drops_sections_with_private_ancestors(self):
        poster = parse_poster_manifest({"site": "https://example.org", "posters": [poster_row()]}).posters[0]
        private = '<section class="poster-section"><h2>Rehearsal cue</h2></section>'
        source = self.SAMPLE_HTML.replace('<footer', f'<aside class="notes">{private}</aside><div data-private>{private}</div><footer')
        reader, count = render_poster_reader(source, poster, "https://example.org")
        self.assertEqual(count, 1)
        self.assertNotIn("Rehearsal cue", reader)

    def read(self, body, foot="", head="", **row):
        poster = parse_poster_manifest({"site": "https://example.org", "posters": [poster_row(**row)]}).posters[0]
        page, _ = render_poster_reader(f'''<main class="poster-sheet"><header class="poster-head"><h1>T</h1>{head}</header>
          <div class="poster-body">{body}</div><footer class="poster-foot">{foot}</footer></main>''',
                                       poster, "https://example.org")
        return page

    def test_masthead_affiliation_and_authored_kicker_are_kept(self):
        page = self.read('<section class="poster-section"><h2>A</h2></section>',
                         foot='''<p class="poster-foot-kicker">Main finding</p><p class="poster-foot-thesis">It <em>helped</em>.</p>
                              <p>Funded by the DFG.</p><div class="poster-qr"><img src="assets/qr-poster.png" alt="QR">
                              <span>slides.example.org</span></div>''',
                         head='<p class="poster-subtitle">A question</p><p class="affiliation">Cluster · Bayreuth</p>')
        self.assertIn('<p class="reader-affiliation">Cluster · Bayreuth</p>', page)
        self.assertIn('<p class="subtitle">A question</p>', page)
        self.assertIn('<h2 id="takeaway-title">Main finding</h2>', page)
        self.assertNotIn("Takeaway", page)
        self.assertEqual(page.count("Main finding"), 2)     # heading and outline
        self.assertIn('<p class="lead"><strong>It <em>helped</em>.</strong></p>', page)
        self.assertIn("Funded by the DFG.", page)
        self.assertNotIn("slides.example.org", page)

    def test_everything_public_on_the_sheet_is_read_once(self):
        page = self.read('''<p>Before the sections.</p>
          <section class="poster-section" id="s"><h3 id="h">Third level</h3><p>Claim<a href="#fn1">1</a></p>
            <section class="poster-section"><h3>Inner</h3><p>Nested text.</p></section></section>
          <div class="note" id="fn1">Footnote one. <a href="#h">Back</a></div>
          <section><h2>Plain section</h2><svg role="img" aria-label="Bars: 4 and 2"><text>4</text></svg>
            <iframe data-src="https://map.test/" title="Map"></iframe></section>''')
        for text in ("Before the sections.", "Nested text.", "Footnote one.", "Plain section"):
            self.assertEqual(page.count(f">{text}"), 1 if text != "Plain section" else 2, text)
        self.assertIn('<h2 id="section-1-title">Third level</h2>', page)
        self.assertIn('<a href="#section-1-title">Back</a>', page)
        self.assertIn('<p class="reader-figure">Bars: 4 and 2</p>', page)
        self.assertIn('<a href="https://map.test/">', page)
        ids = re.findall(r' id="([^"]+)"', page)
        self.assertEqual(len(ids), len(set(ids)))
        for target in re.findall(r'href="#([^"]+)"', page):
            self.assertIn(target, ids)

    def test_a_section_named_only_for_screen_readers_keeps_that_name(self):
        page = self.read('<section class="poster-section" aria-label="Key numbers"><p>16 vs 2</p></section>')
        self.assertIn('class="reader-fallback-title">Key numbers</h2>', page)

    def test_render_poster_reader_extracts_sections_and_takeaway(self):
        poster = parse_poster_manifest({
            "site": "https://slides.example.test",
            "posters": [poster_row()],
        }).posters[0]
        reader_html, section_count = render_poster_reader(
            self.SAMPLE_HTML, poster, "https://slides.example.test"
        )
        self.assertEqual(section_count, 1)
        self.assertIn("Can models write cited definitions?", reader_html)
        self.assertIn("Archive grounding helped most where models knew least.", reader_html)
        self.assertIn('href="poster.pdf">PDF</a>', reader_html)


class PosterLandingRenderingTests(unittest.TestCase):
    def test_posters_block_and_sitemap_include_posters(self):
        posters_manifest = {"posters": [poster_row(slidesSlug="2027-01-21-hong-kong-demo")]}
        block = build_index.build_posters_block(posters_manifest)
        self.assertIn('id="posters-heading">The posters</h2>', block)
        self.assertIn('href="posters/2027-01-21-hong-kong-demo/"', block)
        self.assertIn('A0 portrait</span>', block)
        self.assertIn('href="posters/2027-01-21-hong-kong-demo/poster.pdf">PDF</a>', block)
        self.assertIn('href="talks/2027-01-21-hong-kong-demo/">Slides</a>', block)

    def test_a_poster_made_for_a_listed_talk_is_a_link_on_its_row(self):
        slug = "2027-01-21-hong-kong-demo"
        shared = {key: value for key, value in poster_row().items() if key not in {"size", "orientation"}}
        talks = {"talks": [shared | {"slug": slug, "title": "A talk", "tags": ["OCR"]}]}
        posters = {"posters": [poster_row(slidesSlug=slug, posterTitle="Uncommon words"),
                               poster_row(slug="2026-05-05-alone", date="2026-05-05", title="Alone")]}
        talk_row = build_index.build_block(talks, posters)
        self.assertIn(f'<a href="posters/{slug}/">Poster</a>', talk_row)
        self.assertIn('data-tags="OCR|AMIRA|AI"', talk_row)
        search = talk_row.split('data-search="', 1)[1].split('"', 1)[0]
        self.assertIn("poster defining its own terms uncommon words", search)
        section = build_index.build_posters_block(posters, talks)
        self.assertNotIn(slug, section)
        self.assertIn('href="posters/2026-05-05-alone/" data-no="P01"', section)
        self.assertIn('data-total="1">01 poster<', section)
        only = {"posters": posters["posters"][:1]}
        self.assertNotIn("<section", build_index.build_posters_block(only, talks))

    def test_sitemap_lists_posters(self):
        posters_manifest = {"posters": [poster_row()]}
        sitemap = build_index.build_sitemap({"site": "https://slides.example.test", "talks": []}, posters_manifest)
        self.assertIn("<loc>https://slides.example.test/posters/2027-01-21-hong-kong-demo/</loc>", sitemap)
        self.assertIn("<loc>https://slides.example.test/posters/2027-01-21-hong-kong-demo/read.html</loc>", sitemap)


if __name__ == "__main__":
    unittest.main()
