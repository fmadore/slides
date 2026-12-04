"""Validate poster authoring before registration and preserve the catalogue on failure."""
import importlib.util
import json
import subprocess
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

TOOLS = Path(__file__).resolve().parent
spec = importlib.util.spec_from_file_location("new_poster", TOOLS / "new-poster.py")
new_poster = importlib.util.module_from_spec(spec)
spec.loader.exec_module(new_poster)


class PosterScaffoldTests(unittest.TestCase):
    def setUp(self):
        temporary = tempfile.TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        self.root = Path(temporary.name)
        for collection in ("talks", "posters"):
            directory = self.root / collection
            directory.mkdir()
            (directory / f"{collection}.json").write_text(json.dumps({
                "site": "https://example.org", collection: []}))
        self.manifest = self.root / "posters/posters.json"
        self.original = self.manifest.read_bytes()
        self.args = ["--title", "Demo", "--date", "2027-01-21", "--place", "Berlin", "--no-qr"]
        self.enterContext(patch.multiple(new_poster, ROOT=self.root, MANIFEST=self.manifest))

    def test_invalid_companion_fails_dry_run(self):
        for slug in ("typo", "2027-01-21-missing"):
            with self.subTest(slug=slug), self.assertRaises(SystemExit):
                new_poster.main([*self.args, "--slides-slug", slug, "--dry-run"])
        self.assertEqual(self.manifest.read_bytes(), self.original)

    def test_failed_build_restores_generated_files_and_allows_retry(self):
        index = self.root / "index.html"
        index.write_bytes(b"old index")
        def failed_build(*args, **kwargs):
            index.write_bytes(b"partial output")
            (self.root / "sitemap.xml").write_bytes(b"partial sitemap")
            raise subprocess.CalledProcessError(1, args[0])
        with patch.object(new_poster.subprocess, "run", side_effect=failed_build):
            with self.assertRaises(subprocess.CalledProcessError):
                new_poster.main(self.args)
        self.assertEqual(self.manifest.read_bytes(), self.original)
        self.assertEqual(index.read_bytes(), b"old index")
        self.assertFalse((self.root / "sitemap.xml").exists())
        self.assertEqual(list(self.manifest.parent.iterdir()), [self.manifest])
        with patch.object(new_poster.subprocess, "run"):
            self.assertEqual(new_poster.main(self.args), 0)
