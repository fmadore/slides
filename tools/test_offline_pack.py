"""ZIP contents, private-note removal, and publication failure atomicity."""
import importlib.util
import json
import tempfile
import unittest
import zipfile
from pathlib import Path

from test_manifest import talk

spec = importlib.util.spec_from_file_location('offline_pack', Path(__file__).with_name('offline-pack.py'))
offline = importlib.util.module_from_spec(spec)
spec.loader.exec_module(offline)


class OfflineBundle(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name) / 'repo'
        self.deck = self.root / 'talks' / talk()['slug']
        (self.deck / 'assets' / 'src').mkdir(parents=True)
        (self.root / 'shared' / 'reveal' / 'plugin').mkdir(parents=True)
        (self.root / 'shared' / 'src').mkdir()
        self.output = Path(self.temp.name) / 'rehearsal.zip'
        (self.root / 'talks' / 'talks.json').write_text(json.dumps({'site': 'https://slides.example.test', 'talks': [talk()]}))
        (self.root / 'index.html').write_text('<html>Landing</html>')
        (self.root / 'CNAME').write_text('slides.example.test')
        (self.root / 'shared' / 'deck.js').write_text('/* runtime */')
        (self.root / 'shared' / 'src' / 'part.js').write_text('/* development source */')
        (self.root / 'shared' / 'reveal' / 'plugin' / 'notes.js').write_text('/* notes plugin */')
        (self.deck / 'assets' / 'src' / 'snapshot.png').write_bytes(b'local fallback image')
        (self.deck / 'index.html').write_text('<html><section data-notes="private attribute"><aside class="notes">private cue</aside>'
            '<img class="frame-fallback" src="assets/src/snapshot.png" alt="Snapshot"></section>'
            '<script src="../../shared/deck.js"></script><script src="../../shared/reveal/plugin/notes.js"></script></html>')

    def test_archive_contains_runtime_fallbacks_and_no_notes(self):
        (self.deck / 'speaker-notes.md').write_text('private rehearsal')
        offline.pack(self.root, self.output)
        with zipfile.ZipFile(self.output) as archive:
            self.assertFalse(any(name.endswith('/speaker-notes.md') for name in archive.namelist()))
            names = archive.namelist()
            self.assertIn('shared/deck.js', names)
            self.assertIn(f'talks/{talk()["slug"]}/assets/src/snapshot.png', names)
            self.assertIn('serve.py', names)
            self.assertNotIn('shared/src/part.js', names)
            self.assertNotIn('shared/reveal/plugin/notes.js', names)
            self.assertNotIn('.slides-build.json', names)
            self.assertNotIn('CNAME', names)
            source = archive.read(f'talks/{talk()["slug"]}/index.html').decode()
            self.assertNotIn('private', source)
            self.assertNotIn('data-notes', source)
            self.assertNotIn('plugin/notes.js', source)
            self.assertIn("127.0.0.1", archive.read('serve.py').decode())
            self.assertFalse(json.loads(archive.read('offline-manifest.json'))['networkRehearsalVerified'])
        first = self.output.read_bytes()
        offline.pack(self.root, self.output)
        self.assertEqual(self.output.read_bytes(), first)

    def test_selected_talk_excludes_unrelated_companion_poster(self):
        from test_posters import poster_row
        other = dict(talk(), slug="2026-01-02-other")
        (self.root / 'talks/talks.json').write_text(json.dumps({
            'site': 'https://slides.example.test', 'talks': [talk(), other]}))
        other_dir = self.root / 'talks' / other['slug']
        other_dir.mkdir()
        (other_dir / 'index.html').write_text('<html>Other talk</html>')
        row = poster_row(slidesSlug=other['slug'])
        poster = self.root / 'posters' / row['slug']
        poster.mkdir(parents=True)
        (poster / 'index.html').write_text(f'<a href="../../talks/{other["slug"]}/">Slides</a>'
                                           '<script>window.POSTER_CONFIG = { pdfUrl: "poster.pdf" };</script>')
        (poster.parent / 'posters.json').write_text(json.dumps({
            'site': 'https://slides.example.test', 'posters': [row]}))
        offline.pack(self.root, self.output, {talk()['slug']})
        with zipfile.ZipFile(self.output) as archive:
            self.assertFalse(any(name.startswith('posters/') for name in archive.namelist()))
        offline.pack(self.root, self.output, {other['slug']})
        with zipfile.ZipFile(self.output) as archive:
            page = archive.read(f'posters/{row["slug"]}/index.html').decode()
            self.assertIn(f'pdfUrl: "https://slides.example.test/posters/{row["slug"]}/poster.pdf"', page)
            index = archive.read('index.html').decode()
            self.assertIn(f'<h2>Posters</h2><ul><li><a href="posters/{row["slug"]}/">', index)
            self.assertEqual(json.loads(archive.read('offline-manifest.json'))['posters'], [row['slug']])

    def test_a_full_pack_lists_a_poster_without_a_talk_and_skips_an_unregistered_folder(self):
        from test_posters import poster_row
        row = poster_row(pdf='shared/sheet.pdf')
        (self.root / 'shared' / 'sheet.pdf').write_bytes(b'%PDF')
        for slug in (row['slug'], '2027-01-22-unregistered'):
            folder = self.root / 'posters' / slug
            folder.mkdir(parents=True)
            (folder / 'index.html').write_text('<script>window.POSTER_CONFIG = { pdfUrl: "../../shared/sheet.pdf" };</script>')
        (self.root / 'posters' / 'posters.json').write_text(json.dumps({
            'site': 'https://slides.example.test', 'posters': [row]}))
        offline.pack(self.root, self.output)
        with zipfile.ZipFile(self.output) as archive:
            self.assertIn(f'href="posters/{row["slug"]}/"', archive.read('index.html').decode())
            self.assertFalse(any('unregistered' in name for name in archive.namelist()))
            # A PDF that is in the archive keeps its local link.
            self.assertIn('pdfUrl: "../../shared/sheet.pdf"',
                          archive.read(f'posters/{row["slug"]}/index.html').decode())

    def test_unbundled_pdf_links_use_public_url(self):
        (self.deck / 'read.html').write_text('<html><a href="slides.pdf">PDF</a></html>')
        offline.pack(self.root, self.output)
        with zipfile.ZipFile(self.output) as archive:
            source = archive.read(f'talks/{talk()["slug"]}/read.html').decode()
            self.assertIn(f'href="https://slides.example.test/talks/{talk()["slug"]}/slides.pdf"', source)
            self.assertNotIn('href="slides.pdf"', source)

    def test_unknown_deck_does_not_replace_existing_archive(self):
        self.output.write_bytes(b'old archive')
        with self.assertRaisesRegex(ValueError, 'unknown decks'):
            offline.pack(self.root, self.output, {'missing'})
        self.assertEqual(self.output.read_bytes(), b'old archive')

    def test_missing_published_reference_preserves_archive(self):
        self.output.write_bytes(b'old archive')
        (self.deck / 'assets' / 'src' / 'snapshot.png').unlink()
        with self.assertRaisesRegex(ValueError, 'missing published img'):
            offline.pack(self.root, self.output)
        self.assertEqual(self.output.read_bytes(), b'old archive')


if __name__ == '__main__':
    unittest.main()
