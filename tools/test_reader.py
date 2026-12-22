"""Regression coverage for the public, static reading edition."""
import re
import unittest
import tempfile
from dataclasses import replace
from html.parser import HTMLParser
from pathlib import Path

from slideslib.manifest import Talk
from slideslib.reader import render_reader, search_slides


TALK = Talk("2026-01-02-reader", "2026-01-02", "en", "Event", "Venue",
            "Reading test", "Test", "Public summary", ("Author",))


def render(content, talk=TALK):
    source = f'<html><body><div class="reveal"><div class="slides">{content}</div></div></body></html>'
    return render_reader(source, talk, "https://slides.example.test")


def slides_of(page):
    """The page without its citation, which has buttons and a script of its own."""
    return page.partition('<section class="reader-cite"')[0]


class Scan(HTMLParser):
    def __init__(self, source):
        super().__init__()
        self.tags = []
        self.feed(source)

    def handle_starttag(self, tag, attrs):
        self.tags.append((tag, dict(attrs)))


class Search(unittest.TestCase):
    @staticmethod
    def search(content):
        return search_slides(f'<html><body><div class="reveal"><div class="slides">{content}</div></div></body></html>')

    def test_each_slide_is_found_at_the_address_it_opens_at(self):
        found = self.search('''<section><h1>First</h1><p>One</p></section>
          <section><section><h2>Second</h2></section><section><h2>Below</h2></section></section>
          <section id="s-named"><h2>Named</h2></section>''')
        self.assertEqual([(at, title) for at, _, title, _ in found],
                         [("0", "First"), ("1/0", "Second"), ("1/1", "Below"), ("s-named", "Named")])

    def test_words_stay_apart_and_nothing_private_is_indexed(self):
        [(_, _, title, text)] = self.search('''<section><h2>Count<br>of all</h2>
          <div class="stat"><span class="stat-num">57</span><span class="stat-label">articles</span></div>
          <aside class="notes">Secret 1</aside><p data-notes="Secret 2" hidden>Secret 3</p><!-- Secret 4 --></section>''')
        self.assertEqual(title, "Count of all")
        self.assertIn("57 articles", text)
        self.assertNotIn("Secret", text)


class After(unittest.TestCase):
    def test_the_citation_stands_under_every_talk(self):
        page, _ = render('<section><h1>A</h1></section>')
        self.assertIn('<a href="#cite">', page)
        self.assertIn("@misc{author2026reading,", page)
        self.assertEqual(len(re.findall(r"<button[^>]* hidden>", page)), 2)
        self.assertNotIn("reader-after", page)

    def test_recording_paper_and_doi_show_once_they_exist(self):
        links = {"video": "https://video.test/1", "paperUrl": "https://journal.test/1", "doi": "10.5281/zenodo.7"}
        page, _ = render('<section><h1>A</h1></section>', replace(TALK, optional=links))
        header = page.partition("<main")[0]
        for address in ("https://video.test/1", "https://journal.test/1", "https://doi.org/10.5281/zenodo.7"):
            self.assertIn(f'href="{address}"', header)
        self.assertIn('Event, 2 January 2026. <a href="https://doi.org/10.5281/zenodo.7">', page)


class Reader(unittest.TestCase):
    def test_a_framed_site_is_its_picture_and_one_link(self):
        page, _ = render('''<section><h2>Live</h2><figure class="site-frame"><div class="site-frame-bar">
          <span class="site-frame-url">site.test</span><a class="site-frame-open" href="https://site.test/page">Open</a></div>
          <iframe data-src="https://site.test/embed" title="The site"></iframe>
          <img class="frame-fallback" data-src="assets/site.png" alt="Saved view"></figure></section>''')
        self.assertIn('src="assets/site.png"', page)
        self.assertEqual(re.findall(r'href="(https://site[^"]*)"', page), ["https://site.test/page"])
        self.assertNotIn("site.test</", page)

    def test_pipeline_keeps_all_authored_steps_without_runtime_or_controls(self):
        source = (Path(__file__).resolve().parents[1] / "talks/_showcase/index.html").read_text(encoding="utf-8")
        page, _ = render_reader(source, TALK, "https://slides.example.test")
        for label in ("Source scan", "Text extraction", "Entity extraction", "Authority matching", "Human review"):
            self.assertIn(label, page)
        self.assertIn("Check the context before accepting a match.", page)
        self.assertNotIn("data-pipeline-art", page)
        self.assertNotIn("<button", slides_of(page))
        self.assertNotIn("<script", slides_of(page))

    def test_notes_private_hidden_slides_comments_and_scripts_are_not_published(self):
        page, count = render('''<section><h1>Public</h1><aside class="notes">Secret 1</aside>
          <p data-notes="Secret 2">Visible</p><div data-private>Secret 3</div>
          <script>const privateData = "Secret 4";</script><!-- Secret 5 -->
          <p hidden>Secret 6</p><div aria-hidden="true">Decoration</div></section>
          <section data-visibility="hidden"><h2>Secret 7</h2></section>''')
        self.assertEqual(count, 1)
        self.assertIn("Visible", page)
        self.assertNotIn("Secret", page)
        self.assertNotIn("Decoration", page)
        self.assertEqual(re.findall(r"<script[^>]*>", page), ['<script src="../../shared/reader.js" defer>'])
        self.assertNotIn("data-notes", page)

    def test_images_figures_attribution_and_semantic_content_survive(self):
        page, _ = render('''<section><h2>Evidence</h2><figure>
          <img data-src="assets/source.png" width="900" height="600" alt="Archive page">
          <figcaption><a href="https://archive.test/item/1">Source: archive 1</a></figcaption></figure>
          <pre><code class="language-python">x = 1 &lt; 2</code></pre>
          <table><thead><tr><th scope="col">Count</th></tr></thead><tbody><tr><td>5</td></tr></tbody></table></section>''')
        self.assertIn('src="assets/source.png"', page)
        self.assertNotIn('data-src', page)
        self.assertIn('alt="Archive page"', page)
        self.assertIn('<a class="reader-image" href="assets/source.png">', page)
        self.assertIn('<figcaption><a href="https://archive.test/item/1">Source: archive 1</a></figcaption>', page)
        self.assertIn('<code class="language-python">x = 1 &lt; 2</code></pre>', page)
        self.assertIn('<pre tabindex="0" role="region" aria-label="Source text">', page)
        self.assertIn('class="reader-table" role="region" aria-label="Table: Evidence" tabindex="0"', page)
        self.assertIn('<th scope="col">Count</th>', page)

    def test_live_content_becomes_link_and_authored_fallback_is_visible(self):
        page, _ = render('''<section><h2>Map</h2><div class="site-frame-view">
          <iframe data-src="https://maps.test/?a=1&amp;b=2" title="Research map"></iframe>
          <div class="frame-fallback" hidden><img src="assets/map.png" alt="Authored map screenshot"><button onclick="showLive()">Show live</button></div>
          </div></section>''')
        self.assertIn('href="https://maps.test/?a=1&amp;b=2"', page)
        self.assertIn('src="assets/map.png"', page)
        self.assertNotIn('<iframe', page)
        self.assertNotIn(' hidden', slides_of(page))
        self.assertNotIn('<button', slides_of(page))
        self.assertNotIn('onclick', page)

    def test_outline_one_h1_source_links_and_vertical_navigation(self):
        page, count = render('''<section id="cover"><h1>Cover</h1></section>
          <section><section><h2>First</h2></section><section><h2>Second</h2></section></section>
          <section data-visibility="uncounted"><p>Appendix</p></section>''')
        self.assertEqual(count, 4)
        self.assertEqual(sum(tag == "h1" for tag, _ in Scan(page).tags), 1)
        self.assertIn('href="index.html#/cover"', page)
        self.assertIn('href="index.html#/1/0"', page)
        self.assertIn('href="index.html#/1/1"', page)
        self.assertIn('href="../../index.html"', page)
        self.assertIn('id="slide-cover"', page)
        self.assertIn('id="slide-4-title"', page)
        self.assertIn('aria-labelledby="slide-4-title"', page)

    def test_folios_follow_the_deck_a_stack_counts_once_and_annexes_take_an_a_series(self):
        page, count = render('''<section><h1>Cover</h1></section>
          <section data-visibility="hidden"><h2>Draft</h2></section>
          <section><section><h2>First</h2></section><section data-visibility="hidden"><h2>Cut</h2></section>
            <section><h2>Second</h2></section></section>
          <section><p>No heading</p></section>
          <section data-visibility="uncounted"><section><p>Backup</p></section><section><h2>More</h2></section></section>
          <section data-visibility="uncounted"><h2>Last</h2></section>''')
        self.assertEqual(count, 7)
        self.assertEqual(re.findall(r'reader-folio"><a href="([^"]+)">([^<]+)<', page), [
            ("index.html#/0", "Slide 1"),
            ("index.html#/1/0", "Slide 2"), ("index.html#/1/1", "Slide 2"),
            ("index.html#/2", "Slide 3"),
            ("index.html#/3/0", "Slide A01"), ("index.html#/3/1", "Slide A01"),
            ("index.html#/4", "Slide A02")])
        # The ids keep counting leaves, so links into older editions hold.
        self.assertEqual(re.findall(r'<section class="reader-slide" id="([^"]+)"', page),
                         [f"slide-{index}" for index in range(1, 8)])
        self.assertIn('>Slide 3</h2>', page)

    def test_scripts_styles_event_handlers_and_executable_urls_do_not_leak(self):
        page, _ = render('''<section style="height:720px"><h2>Test</h2>
          <img src="assets/test.png" style="width:4000px" onerror="secret()" alt="Test">
          <a href="javascript:secret()">Bad link</a><style>.x{display:none}</style></section>''')
        self.assertNotIn('style=', page)
        self.assertNotIn('onerror', page)
        self.assertNotIn('javascript:', page)
        self.assertNotIn('secret()', page)
        self.assertNotIn('<style', page)

    def test_anchors_are_unique_and_internal_content_links_are_preserved(self):
        page, _ = render('''<section id="first"><h2>First</h2><p id="ref">Reference</p>
          <a href="#ref">Cite</a><a href="#first">Start</a><a href="#/2">Reveal link</a></section>''')
        self.assertIn('id="slide-first--ref"', page)
        self.assertIn('href="#slide-first--ref"', page)
        self.assertIn('href="#slide-first"', page)
        self.assertIn('href="index.html#/2"', page)
        ids = [attrs["id"] for _, attrs in Scan(page).tags if "id" in attrs]
        self.assertEqual(len(ids), len(set(ids)))

    def test_no_slides_container_is_a_generation_error(self):
        with self.assertRaisesRegex(ValueError, "slides container"):
            render_reader('<html><p>Wrong file</p></html>', TALK, "https://slides.example.test")

    def test_runtime_text_assets_are_inlined_offline_and_cannot_read_private_paths(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            shared = root / "shared" / "assets"
            deck = root / "talks" / TALK.slug
            shared.mkdir(parents=True)
            deck.mkdir(parents=True)
            (shared / "extraction.md").write_text("Public extraction: <tag> & detail", encoding="utf-8")
            (shared / "with space.md").write_text("Public encoded filename", encoding="utf-8")
            private = root / "shared" / "src"
            private.mkdir()
            (private / "private.md").write_text("PRIVATE SOURCE", encoding="utf-8")
            (root / "private.md").write_text("PRIVATE FILE", encoding="utf-8")
            source = '<div class="slides"><section><h2>Extraction</h2><div data-skill-src="../../shared/assets/extraction.md"><pre>Loading…</pre></div></section></div>'
            page, _ = render_reader(source, TALK, "https://example.test", source_dir=deck, root_dir=root)
            self.assertIn("Public extraction: &lt;tag&gt; &amp; detail", page)
            self.assertNotIn("Loading", page)
            with self.assertRaisesRegex(ValueError, "public asset directories"):
                render_reader(source.replace("shared/assets/extraction", "private"), TALK,
                              "https://example.test", source_dir=deck, root_dir=root)
            with self.assertRaisesRegex(ValueError, "public asset directories"):
                render_reader(source.replace("shared/assets/extraction", "shared/src/private"), TALK,
                              "https://example.test", source_dir=deck, root_dir=root)
            page, _ = render_reader(source.replace("extraction.md", "with%20space.md").replace("data-skill-src", "data-embed-src"), TALK,
                                    "https://example.test", source_dir=deck, root_dir=root)
            self.assertIn("Public encoded filename", page)

    def test_a_heading_in_a_hidden_container_cannot_label_a_public_slide(self):
        page, _ = render('<section><div hidden><h2>PRIVATE HEADING</h2></div><p>Visible</p></section>')
        self.assertIn('id="slide-1-title"', page)
        self.assertNotIn("PRIVATE HEADING", page)

    def test_forward_links_target_normalized_later_heading_ids(self):
        page, _ = render('<section id="a"><h2>A</h2><a href="#future">Later</a></section><section id="b"><h2 id="future">B</h2></section>')
        self.assertIn('href="#slide-b-title"', page)
        self.assertIn('id="slide-b-title"', page)
        self.assertNotIn('slide-b--future', page)

    def test_items_a_slide_spaced_with_css_gaps_do_not_run_together(self):
        page, _ = render('<section><h2>Pills</h2>'
                         '<div class="pill-row"><span>Personae</span><span>Texts</span><span>Time</span></div>'
                         '<div class="tier"><span class="t-dot">C</span><span class="t-name">Critical</span>'
                         '<p><strong>Direct witnessing</strong>Physically documenting.</p></div>'
                         '<div class="stat"><span class="stat-num">3,975</span><span class="stat-label">Research items</span></div>'
                         '</section>')
        self.assertIn('<span>Personae</span> <span>Texts</span> <span>Time</span>', page)
        self.assertIn('<span class="t-dot">C</span> <span class="t-name">Critical</span>', page)
        self.assertIn('<strong>Direct witnessing</strong> Physically', page)
        self.assertIn('<span class="stat-num">3,975</span> <span class="stat-label">', page)

    def test_words_that_are_meant_to_join_stay_joined(self):
        page, _ = render('<section><h2>Joins</h2>'
                         '<p>The <i>ocak</i>s of one name, <strong>A</strong>tlas, '
                         'IWAC<sup>1</sup>, <a href="https://x.test">link</a>.</p>'
                         '<p><span>a</span>\n<span>b</span></p><ul><li>One</li><li>Two</li></ul>'
                         '<pre><code><span>def</span><span>name</span></code></pre></section>')
        self.assertIn('<i>ocak</i>s', page)
        self.assertIn('<strong>A</strong>tlas', page)
        self.assertIn('IWAC<sup>1</sup>', page)
        self.assertIn('<li>One</li><li>Two</li>', page)
        self.assertIn('<span>def</span><span>name</span>', page)
        self.assertIn('<span>a</span>\n<span>b</span>', page)

    def test_the_table_label_follows_the_deck_language(self):
        table = '<section><h2>T &amp; "U"</h2><table><tr><td>1</td></tr></table></section>'
        english, _ = render(table)
        french_talk = Talk("2026-01-02-lecture", "2026-01-02", "fr", "Événement", "Lieu",
                           "Lecture", "Test", "Résumé", ("Auteur",))
        french, _ = render(table, french_talk)
        self.assertIn('aria-label="Table: T &amp; &quot;U&quot;"', english)
        self.assertIn('aria-label="Tableau\u00a0: T &amp; &quot;U&quot;"', french)

    def test_each_table_region_has_its_own_name(self):
        table = "<table><tr><td>1</td></tr></table>"
        page, _ = render(f'''<section><h2>Counts</h2>{table}{table}<h3>By year</h3>{table}
          <table><caption>Languages</caption><tr><td>2</td></tr></table></section>
          <section data-toc="Bare">{table}</section>''')
        self.assertEqual(re.findall(r'class="reader-table" role="region" aria-label="([^"]+)"', page),
                         ["Table: Counts", "Table: Counts (2)", "Table: By year", "Table: Languages", "Table: Bare"])

    def test_a_qr_code_leaves_its_target_behind_unless_it_is_this_page(self):
        page, _ = render('''<section><h2>Codes</h2>
          <div class="demo-qr"><img data-src="assets/colab.png" alt="QR"><span><a href="https://a.test/x">a.test/x ↗</a></span></div>
          <div class="slides-qr"><img src="assets/code.png" alt="QR"><span><b>Code</b><span class="qr-url">b.test/<wbr>y</span></span></div>
          <div class="slides-qr"><img src="assets/c.png" alt="QR"><span><b>Scan to open</b><span class="qr-url">c.test</span></span></div>
          <p><a href="https://www.d.test/">D</a></p>
          <div class="slides-qr"><img src="assets/d.png" alt="QR"><span class="qr-url">d.test</span></div>
          <div class="demo-qr"><img src="assets/e.png" alt="QR"><span>Live demo · scan it</span></div>
          <div class="slides-qr corner"><img src="assets/qr-slides.png" alt="QR"><span><b>Scan</b><span class="qr-url">slides.test</span></span></div>
          <div class="demo-qr" data-private><a href="https://secret.test/">secret</a></div></section>''')
        self.assertEqual(re.findall(r'<p class="source">(.*?)</p>', page), [
            '<a href="https://a.test/x">a.test/x ↗</a>',
            'Code: <a href="https://b.test/y">b.test/y</a>',
            '<a href="https://c.test">c.test</a>'])
        self.assertNotIn("slides.test", page)
        self.assertNotIn("secret", page)
        self.assertNotIn("QR", page)

    def test_embedded_text_keeps_the_language_of_its_panel(self):
        with tempfile.TemporaryDirectory() as tmp:
            deck = Path(tmp) / "talks" / TALK.slug
            deck.mkdir(parents=True)
            (deck / "ocr.md").write_text("Miele ƒe", encoding="utf-8")
            page, _ = render_reader('<div class="slides"><section><h2>OCR</h2><div data-skill-src="ocr.md" lang="ee"></div>'
                                    '</section></div>', TALK, "https://x.test", source_dir=deck, root_dir=tmp)
        self.assertIn('<pre lang="ee" tabindex="0"', page)

    def test_reader_css_restores_the_gap_components_and_theme_rules(self):
        css = (Path(__file__).resolve().parents[1] / "shared/reader.css").read_text(encoding="utf-8")
        for selector in (".pipeline-steps {", ".pill-row {", ".tier {"):
            self.assertIn(selector, css)
        self.assertIn(".pipeline-steps { list-style: none;", css)
        self.assertIn(":focus-visible { outline: 3px solid var(--green);", css)
        self.assertNotIn("font-weight: 800", css)

    def test_existing_image_links_keep_their_destination_without_nested_anchors(self):
        page, _ = render('<section><h2>Source</h2><a href="https://archive.test"><img src="assets/a.png" alt="Document"></a></section>')
        self.assertIn('<a href="https://archive.test"><img', page)
        self.assertNotIn('class="reader-image"', page)


if __name__ == "__main__":
    unittest.main()
