#!/usr/bin/env python3
"""Posters end to end: scaffold, catalogue build and audit on a throwaway site.

test_posters.py pins the pieces (manifest, metadata, reader). These run the
real generators over the real starter, so switching off the poster half of
build-index.py or audit.py cannot leave the suite green.
"""
import contextlib
import importlib.util
import io
import json
import re
import shutil
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

TOOLS = Path(__file__).resolve().parent
REPO = TOOLS.parent
SITE = "https://slides.example.test"
SLUG = "2099-03-04-test-city-archives-ai"


def load(name):
    spec = importlib.util.spec_from_file_location(name.replace("-", "_") + "_pipeline", TOOLS / f"{name}.py")
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


audit = load("audit")
build_index = load("build-index")
new_poster = load("new-poster")


class PosterRepository(unittest.TestCase):
    """The real poster starter, landing page and generators in a temp root."""

    def setUp(self):
        temporary = tempfile.TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        self.root = Path(temporary.name)
        shutil.copytree(REPO / "posters" / "_template", self.root / "posters" / "_template")
        shutil.copytree(TOOLS / "slideslib", self.root / "tools" / "slideslib",
                        ignore=shutil.ignore_patterns("__pycache__"))
        shutil.copy2(TOOLS / "build-index.py", self.root / "tools" / "build-index.py")
        shutil.copy2(REPO / "index.html", self.root / "index.html")
        (self.root / "talks").mkdir()
        self.talks = self.root / "talks" / "talks.json"
        self.posters = self.root / "posters" / "posters.json"
        self.poster = self.root / "posters" / SLUG
        self.talks.write_text(json.dumps({"site": SITE, "talks": []}), encoding="utf-8")
        self.posters.write_text(json.dumps({"site": SITE, "posters": []}), encoding="utf-8")
        root = str(self.root)
        self.enterContext(patch.object(audit, "ROOT", root))
        self.enterContext(patch.multiple(build_index, ROOT=root, INDEX=str(self.root / "index.html"),
                                         MANIFEST=str(self.talks), POSTER_MANIFEST=str(self.posters)))
        self.enterContext(patch.multiple(new_poster, ROOT=self.root, MANIFEST=self.posters,
                                         TEMPLATE=self.root / "posters" / "_template"))

    def scaffold(self, *extra):
        with contextlib.redirect_stdout(io.StringIO()):
            self.assertEqual(new_poster.main([
                "--date", "2099-03-04", "--place", "Test City", "--title", "Archives & <AI>",
                "--venue", "Event & Lab · Test City", *extra]), 0)

    def build(self, *argv):
        with contextlib.redirect_stdout(io.StringIO()) as out:
            return build_index.main(list(argv)), out.getvalue()

    def edit_manifest(self, **changes):
        data = json.loads(self.posters.read_text(encoding="utf-8"))
        data["posters"][0].update(changes)
        self.posters.write_text(json.dumps(data), encoding="utf-8")

    def audit_errors(self):
        rep = audit.Report()
        self.published = audit.audit_poster_manifest(rep)
        return [message for _, message in rep.errors]


class Scaffold(PosterRepository):
    def test_real_starter_is_registered_built_and_audits_in_sync(self):
        import zxingcpp
        from PIL import Image
        self.scaffold("--size", "a1", "--orientation", "landscape", "--presenters", "A. Author, B. Author")
        page = (self.poster / "index.html").read_text(encoding="utf-8")
        self.assertIn("<h1>Archives &amp; &lt;AI&gt;</h1>", page)
        self.assertIn('<p class="names">A. Author, B. Author</p>', page)
        self.assertIn('data-size="a1" data-orientation="landscape"', page)
        self.assertIn(f'<link rel="canonical" href="{SITE}/posters/{SLUG}/">', page)
        with Image.open(self.poster / "assets" / "qr-poster.png") as picture:
            self.assertEqual(zxingcpp.read_barcode(picture).text, f"{SITE}/posters/{SLUG}/")
        self.assertIn(f'href="posters/{SLUG}/"', (self.root / "index.html").read_text(encoding="utf-8"))
        sitemap = (self.root / "sitemap.xml").read_text(encoding="utf-8")
        self.assertIn(f"<loc>{SITE}/posters/{SLUG}/read.html</loc>", sitemap)
        self.assertTrue((self.poster / "read.html").is_file())
        self.assertEqual(self.build("--check")[0], 0)
        self.assertEqual(self.audit_errors(), [])
        self.assertEqual(self.published, [SLUG])

    def test_no_qr_leaves_no_code_and_balanced_markup(self):
        self.scaffold("--no-qr")
        page = (self.poster / "index.html").read_text(encoding="utf-8")
        self.assertNotIn("qr-poster.png", page)
        self.assertFalse((self.poster / "assets" / "qr-poster.png").exists())
        self.assertEqual(page.count("<div"), page.count("</div>"))

    def test_an_untouched_starter_code_is_reported(self):
        self.scaffold()
        shutil.copy2(self.root / "posters/_template/assets/qr-poster.png", self.poster / "assets/qr-poster.png")
        rep = audit.Report()
        audit.audit_placeholder_qr(rep, [], [SLUG])
        self.assertIn("placeholder QR", rep.errors[0][1])

    def test_an_unedited_scaffold_does_not_pass_as_a_poster(self):
        self.scaffold("--no-qr")
        rep = audit.Report()
        audit.audit_starter_text(rep, [], [SLUG])
        self.assertIn("starter text remain", rep.errors[0][1])
        self.assertEqual(rep.errors[0][0], f"posters/{SLUG}/index.html")

    def test_missing_qr_dependency_is_a_message_before_any_change(self):
        with patch.dict("sys.modules", qrcode=None), contextlib.redirect_stderr(io.StringIO()) as err, \
                self.assertRaises(SystemExit):
            self.scaffold()
        self.assertIn("requirements-dev.txt", err.getvalue())
        self.assertFalse(self.poster.exists())
        self.assertEqual(json.loads(self.posters.read_text(encoding="utf-8"))["posters"], [])

    def test_the_owners_affiliation_is_not_printed_under_other_names(self):
        self.scaffold("--no-qr", "--presenters", "A. Other, Frédérick Madore")
        page = (self.poster / "index.html").read_text(encoding="utf-8")
        self.assertIn('<p class="names">A. Other, Frédérick Madore</p>', page)
        self.assertNotIn('class="affiliation"', page)

    def test_the_starter_invents_no_figures(self):
        page = (REPO / "posters/_template/index.html").read_text(encoding="utf-8")
        for figure in re.findall(r'class="(?:num|poster-stat-num)">([^<]+)<', page):
            if not figure.startswith("Metric"):
                self.assertRegex(figure, r"^[0,Y–]+$")


class CatalogueBuild(PosterRepository):
    def setUp(self):
        super().setUp()
        self.scaffold("--no-qr")

    def test_manifest_edits_reach_the_page_reader_and_catalogue(self):
        self.edit_manifest(title="Renamed poster", shortTitle="Renamed")
        status, out = self.build("--check")
        self.assertEqual(status, 1)
        for path in ("index.html/sitemap.xml", f"posters/{SLUG}/index.html", f"posters/{SLUG}/read.html"):
            self.assertIn(path, out)
        self.assertEqual(self.build()[0], 0)
        for path in (self.root / "index.html", self.poster / "index.html", self.poster / "read.html"):
            self.assertIn("Renamed poster", path.read_text(encoding="utf-8"), path)
        self.assertEqual(self.build("--check")[0], 0)

    def test_a_hand_edited_reader_is_stale(self):
        reader = self.poster / "read.html"
        reader.write_text(reader.read_text(encoding="utf-8") + "drift", encoding="utf-8")
        self.assertEqual(self.build("--check")[0], 1)

    def test_a_missing_reader_is_generated(self):
        (self.poster / "read.html").unlink()
        self.assertEqual(self.build()[0], 0)
        self.assertTrue((self.poster / "read.html").is_file())

    def test_invalid_manifest_or_broken_markers_stop_the_build(self):
        page = self.poster / "index.html"
        source = page.read_text(encoding="utf-8")
        page.write_text(source.replace("<!-- POSTER_META:END -->", ""), encoding="utf-8")
        status, out = self.build()
        self.assertEqual(status, 2)
        self.assertIn(f"posters/{SLUG}/index.html", out)
        page.write_text(source, encoding="utf-8")
        self.edit_manifest(size="a4")
        status, out = self.build()
        self.assertEqual(status, 2)
        self.assertIn("posters/posters.json", out)


class ManifestSync(PosterRepository):
    def setUp(self):
        super().setUp()
        self.scaffold("--no-qr")

    def assertReports(self, needle):
        errors = self.audit_errors()
        self.assertTrue(any(needle in error for error in errors), errors)

    def test_the_two_manifests_must_name_one_site(self):
        data = json.loads(self.posters.read_text(encoding="utf-8")) | {"site": "https://other.example.test"}
        self.posters.write_text(json.dumps(data), encoding="utf-8")
        status, out = self.build("--check")
        self.assertEqual(status, 2)
        self.assertIn("https://other.example.test differs from talks/talks.json", out)
        rep = audit.Report()
        audit.audit_one_site(rep)
        self.assertEqual([where for where, _ in rep.errors], ["posters/posters.json"])

    def test_missing_manifest(self):
        self.posters.unlink()
        self.assertReports("poster manifest missing")

    def test_unreadable_manifest(self):
        self.posters.write_text("{bad", encoding="utf-8")
        self.assertReports("unreadable poster manifest")

    def test_entry_without_a_poster(self):
        shutil.rmtree(self.poster)
        self.assertReports("manifest entry without a poster")

    def test_unregistered_poster(self):
        shutil.copytree(self.poster, self.root / "posters" / "2099-05-05-stray")
        self.assertReports("published poster missing from posters/posters.json: 2099-05-05-stray")

    def test_metadata_drift(self):
        self.edit_manifest(title="Renamed poster")
        self.assertReports("generated metadata differs from posters/posters.json")

    def test_incomplete_markers(self):
        page = self.poster / "index.html"
        page.write_text(page.read_text(encoding="utf-8").replace("<!-- POSTER_META:END -->", ""), encoding="utf-8")
        self.assertReports("markers are incomplete")

    def test_unlinked_poster(self):
        (self.root / "index.html").write_text("<html></html>", encoding="utf-8")
        self.assertReports("landing page does not link poster")

    def test_no_posters_folder_is_a_valid_site(self):
        shutil.rmtree(self.root / "posters")
        self.assertEqual(self.audit_errors(), [])


if __name__ == "__main__":
    unittest.main()
