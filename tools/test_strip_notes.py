#!/usr/bin/env python3
"""Tests for tools/strip-notes.py — run with:  python3 tools/test_strip_notes.py"""
import importlib.util
import io
import os
import tempfile
import unittest
from contextlib import redirect_stderr, redirect_stdout
from unittest.mock import patch

from slideslib import publisher
from slideslib.notes import strip_html_notes


def script(name):
    spec = importlib.util.spec_from_file_location(name[:-3].replace("-", "_"),
                                                  os.path.join(os.path.dirname(os.path.abspath(__file__)), name))
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def strip(html):
    counts = {"aside": 0, "attr": 0, "note": 0, "plugin": 0}
    return strip_html_notes(html, counts), counts


class StripHtmlNotes(unittest.TestCase):
    def test_unquoted_nested_and_quoted_greater_than(self):
        out, counts = strip('<p title="keep > this">before</p><aside title=cue class=notes><aside>secret</aside>also secret</aside><p>after</p>')
        self.assertEqual(out, '<p title="keep > this">before</p><p>after</p>')
        self.assertEqual(counts['aside'], 1)

    def test_note_syntax_inside_other_attributes_or_scripts_is_preserved(self):
        html = '''<p title='data-notes="example"'>visible</p><script>const example = '<aside class=notes>example</aside>';</script>'''
        self.assertEqual(strip(html)[0], html)

    def test_unclosed_note_fails_instead_of_truncating(self):
        with self.assertRaises(ValueError):
            strip('<aside class=notes>unfinished')

    def test_plain_double_quotes(self):
        out, c = strip('<p>x</p><aside class="notes">secret</aside><p>y</p>')
        self.assertNotIn("secret", out)
        self.assertEqual(c["aside"], 1)

    def test_multiple_classes_either_side(self):
        for cls in ("notes wide", "wide notes", "a notes b"):
            out, c = strip(f'<aside class="{cls}">secret</aside>')
            self.assertNotIn("secret", out, cls)
            self.assertEqual(c["aside"], 1, cls)

    def test_single_quotes(self):
        out, c = strip("<aside class='notes'>secret</aside>")
        self.assertNotIn("secret", out)
        self.assertEqual(c["aside"], 1)

    def test_uppercase_markup(self):
        out, c = strip('<ASIDE CLASS="NOTES">secret</ASIDE>')
        self.assertNotIn("secret", out)
        self.assertEqual(c["aside"], 1)

    def test_multiline_attributes(self):
        html = '<aside\n    data-x="1"\n    class="notes"\n>multi\nline secret</aside>'
        out, c = strip(html)
        self.assertNotIn("secret", out)
        self.assertEqual(c["aside"], 1)

    def test_attribute_after_class(self):
        out, c = strip('<aside class="notes" data-markdown>secret</aside>')
        self.assertNotIn("secret", out)
        self.assertEqual(c["aside"], 1)

    def test_does_not_eat_non_note_asides(self):
        html = '<aside class="notesque">keep</aside><aside class="sidebar">keep2</aside>'
        out, c = strip(html)
        self.assertIn("keep", out)
        self.assertIn("keep2", out)
        self.assertEqual(c["aside"], 0)

    def test_data_notes_attribute(self):
        out, c = strip('<section class="cover" data-notes="secret">slide</section>')
        self.assertNotIn("secret", out)
        self.assertEqual(out, '<section class="cover">slide</section>')
        self.assertEqual(c["attr"], 1)

    def test_data_notes_quoting_variants(self):
        cases = ("<section data-notes='secret'>x</section>",
                 '<SECTION DATA-NOTES="secret">x</SECTION>',
                 '<section data-notes = "secret">x</section>',
                 '<section data-notes="multi\nline secret">x</section>',
                 "<section data-notes=secret>x</section>")
        for html in cases:
            out, c = strip(html)
            self.assertNotIn("secret", out, html)
            self.assertEqual(c["attr"], 1, html)

    def test_does_not_eat_other_data_attributes(self):
        html = '<section data-toc="Intro" data-notes-visible="1" data-note="keep">x</section>'
        out, c = strip(html)
        self.assertEqual(out, html)
        self.assertEqual(c["attr"], 0)

    def test_markdown_note_block(self):
        html = "<textarea data-template>\n## Slide\n\nNote:\nsecret cue</textarea>"
        out, c = strip(html)
        self.assertNotIn("secret cue", out)
        self.assertEqual(c["note"], 1)

    def test_notes_plugin_script_removed(self):
        html = '<script src="../../shared/reveal/plugin/notes.js"></script>\n<script src="x.js"></script>'
        out, c = strip(html)
        self.assertNotIn("notes.js", out)
        self.assertIn("x.js", out)
        self.assertEqual(c["plugin"], 1)


class BuildTree(unittest.TestCase):
    def test_rejects_source_children_and_unowned_outputs(self):
        with tempfile.TemporaryDirectory() as tmp:
            src = self.make_repo(tmp)
            for path in ('talks', 'shared', 'talks/2026-01-01-demo', 'shared/new-output'):
                with self.assertRaises(SystemExit):
                    publisher.build(src, os.path.join(src, path))
            with self.assertRaises(SystemExit):
                publisher.build(src, os.path.join(src, 'tools'))
            self.assertTrue(os.path.isfile(os.path.join(src, 'talks/2026-01-01-demo/index.html')))
            other = os.path.join(tmp, 'other')
            os.mkdir(other)
            with self.assertRaises(SystemExit):
                publisher.build(src, other)
            self.assertTrue(os.path.isdir(other))

    def test_rebuild_and_failure_preserve_previous_output(self):
        with tempfile.TemporaryDirectory() as tmp:
            src = self.make_repo(tmp)
            dest = os.path.join(tmp, 'site')
            publisher.build(src, dest)
            publisher.build(src, dest)
            with open(os.path.join(src, 'index.html'), 'w') as fh:
                fh.write('<aside class=notes>broken')
            with self.assertRaises(ValueError):
                publisher.build(src, dest)
            with open(os.path.join(dest, 'index.html')) as fh:
                self.assertEqual(fh.read(), '<html>landing</html>')

    def make_repo(self, tmp):
        src = os.path.join(tmp, "repo")
        for d in ("shared/src/theme", "talks/2026-01-01-demo/assets", "talks/_template", "tools", ".github", ".impeccable"):
            os.makedirs(os.path.join(src, d), exist_ok=True)
        deck = ('<html><body><section data-notes="attribute secret">slide</section>'
                '<aside class="notes">secret</aside>'
                '<script src="../../shared/reveal/plugin/notes.js"></script></body></html>')
        writes = {
            "index.html": "<html>landing</html>",
            "CNAME": "example.com",
            ".nojekyll": "",
            "README.md": "dev docs",
            ".gitignore": "x",
            ".gitattributes": "x",
            "PRODUCT.md": "product truth",
            "DESIGN.md": "design system",
            ".impeccable/config.json": "{}",
            "serve-deck.py": "print()",
            "shared/theme.css": "css",
            "shared/src/theme/01.css": "source css",
            "shared/vendor-manifest.json": "{}",
            "shared/notes.js": "application-owned code",
            "talks/2026-01-01-demo/index.html": deck,
            "talks/2026-01-01-demo/speaker-notes.md": "private rehearsal",
            "talks/_template/index.html": "<html>template</html>",
            "tools/strip-notes.py": "tool",
        }
        for rel, content in writes.items():
            with open(os.path.join(src, rel), "w") as fh:
                fh.write(content)
        return src

    def test_allowlist_and_strip(self):
        with tempfile.TemporaryDirectory() as tmp:
            src = self.make_repo(tmp)
            dest = os.path.join(tmp, "_site")
            counts = publisher.build(src, dest)
            # published
            for keep in ("index.html", "CNAME", ".nojekyll", "shared/theme.css", "shared/notes.js",
                         "talks/2026-01-01-demo/index.html"):
                self.assertTrue(os.path.exists(os.path.join(dest, keep)), keep)
            # excluded
            for gone in ("talks/2026-01-01-demo/speaker-notes.md", "README.md", ".gitignore", ".gitattributes", "PRODUCT.md",
                         "DESIGN.md", ".impeccable",
                         "serve-deck.py", "tools", ".github", "talks/_template",
                         "shared/reveal/plugin/notes.js", "shared/src", "shared/vendor-manifest.json"):
                self.assertFalse(os.path.exists(os.path.join(dest, gone)), gone)
            with open(os.path.join(dest, "talks/2026-01-01-demo/index.html")) as fh:
                html = fh.read()
            self.assertNotIn("secret", html)
            self.assertNotIn("data-notes", html)
            self.assertNotIn("notes.js", html)
            self.assertEqual(counts["aside"], 1)
            self.assertEqual(counts["attr"], 1)
            self.assertEqual(counts["plugin"], 1)

    def test_authoring_comments_go_and_vendored_files_are_untouched(self):
        with tempfile.TemporaryDirectory() as tmp:
            src = self.make_repo(tmp)
            vendored = "/* upstream */\n// upstream\nrun();\n"
            for rel, content in {
                "index.html": "<!-- LEAK 1 --><html><style>/* LEAK 2 */ .a{}</style>landing</html>",
                "shared/theme.css": "/* LEAK 3 */\n.a{}\n",
                "shared/deck.js": "// LEAK 4\nrun();\n",
                "shared/vendor.js": vendored,
                "shared/vendor-manifest.json": '{"x": {"files": ["vendor.js"]}, "y": {"file": "gone.js"}}',
                "talks/2026-01-01-demo/index.html":
                    '<!-- cut:\n<section><aside class="notes">LEAK 5</aside></section> --><section>slide</section>',
            }.items():
                with open(os.path.join(src, rel), "w") as fh:
                    fh.write(content)
            dest = os.path.join(tmp, "site")
            counts = publisher.build(src, dest)
            self.assertEqual(counts["comment"], 2)
            for root, _, names in os.walk(dest):
                for name in names:
                    with open(os.path.join(root, name)) as fh:
                        self.assertNotIn("LEAK", fh.read(), name)
            with open(os.path.join(dest, "shared/vendor.js")) as fh:
                self.assertEqual(fh.read(), vendored)
            with open(os.path.join(dest, "shared/deck.js")) as fh:
                self.assertEqual(fh.read(), "run();\n")

    def test_a_posters_rehearsal_script_is_private_too(self):
        with tempfile.TemporaryDirectory() as tmp:
            src = self.make_repo(tmp)
            poster = os.path.join(src, "posters", "2026-01-01-demo")
            os.makedirs(poster)
            for name in ("index.html", "speaker-notes.md"):
                with open(os.path.join(poster, name), "w") as fh:
                    fh.write("poster")
            dest = os.path.join(tmp, "site")
            publisher.build(src, dest)
            self.assertEqual(os.listdir(os.path.join(dest, "posters", "2026-01-01-demo")), ["index.html"])

    def test_talk_src_assets_and_app_notes_js_are_preserved(self):
        with tempfile.TemporaryDirectory() as tmp:
            src = self.make_repo(tmp)
            assets = os.path.join(src, 'talks/2026-01-01-demo/assets/src')
            os.makedirs(assets)
            with open(os.path.join(assets, 'notes.js'), 'w') as handle:
                handle.write('/* app code */')
            with open(os.path.join(src, 'talks/2026-01-01-demo/index.html'), 'a') as handle:
                handle.write('<script src="assets/src/notes.js"></script>')
            dest = os.path.join(tmp, 'site')
            publisher.build(src, dest)
            self.assertTrue(os.path.isfile(os.path.join(dest, 'talks/2026-01-01-demo/assets/src/notes.js')))

    def test_dropped_runtime_reference_fails_before_replacing_build(self):
        with tempfile.TemporaryDirectory() as tmp:
            src = self.make_repo(tmp)
            dest = os.path.join(tmp, 'site')
            publisher.build(src, dest)
            with open(os.path.join(src, 'talks/2026-01-01-demo/index.html'), 'a') as handle:
                handle.write('<script src="../../shared/src/private.js"></script>')
            with self.assertRaisesRegex(ValueError, 'missing published script'):
                publisher.build(src, dest)
            with open(os.path.join(dest, 'talks/2026-01-01-demo/index.html')) as handle:
                self.assertNotIn('private.js', handle.read())

    def test_external_symlinks_are_rejected(self):
        with tempfile.TemporaryDirectory() as tmp:
            src = self.make_repo(tmp)
            outside = os.path.join(tmp, 'private.txt')
            with open(outside, 'w') as handle:
                handle.write('private outside file')
            link = os.path.join(src, 'shared/leak.txt')
            os.symlink(outside, link)
            with self.assertRaisesRegex(ValueError, 'refusing symlink'):
                publisher.build(src, os.path.join(tmp, 'site'))
            self.assertFalse(os.path.exists(os.path.join(tmp, 'site')))

    def test_assertion_catches_a_surviving_data_notes(self):
        # The post-build scan is the safety net: if stripping ever regressed,
        # the build must fail rather than publish the note. Disable stripping
        # and build a deck whose only note is the attribute form.
        with tempfile.TemporaryDirectory() as tmp:
            src = os.path.join(tmp, "repo")
            os.makedirs(os.path.join(src, "talks", "2026-01-01-demo"))
            with open(os.path.join(src, "talks", "2026-01-01-demo", "index.html"), "w") as fh:
                fh.write('<html><body><section data-notes="secret">x</section></body></html>')
            with patch.object(publisher, "strip_html_notes", lambda html, counts: html), \
                    self.assertRaises(SystemExit) as caught:
                publisher.build(src, os.path.join(tmp, "_site"))
            self.assertIn("index.html", str(caught.exception))

    def test_counts_reset_between_builds(self):
        with tempfile.TemporaryDirectory() as tmp:
            src = self.make_repo(tmp)
            c1 = publisher.build(src, os.path.join(tmp, "a"))
            c2 = publisher.build(src, os.path.join(tmp, "b"))
            self.assertEqual(c1, c2)

    def test_failed_rollback_preserves_backup(self):
        with tempfile.TemporaryDirectory() as tmp:
            src = self.make_repo(tmp)
            dest = os.path.join(tmp, "site")
            publisher.build(src, dest)
            replace = os.replace

            def fail_publication_and_restore(source, target):
                if target == dest:
                    raise OSError("simulated destination lock")
                return replace(source, target)

            with patch.object(publisher.os, "replace", side_effect=fail_publication_and_restore):
                with self.assertRaises(OSError):
                    publisher.build(src, dest)
            backups = [os.path.join(tmp, name) for name in os.listdir(tmp)
                       if name.startswith(".slides-backup-")]
            self.assertEqual(len(backups), 1)
            self.assertTrue(os.path.isfile(os.path.join(backups[0], "index.html")))

    def test_refuses_source_destination(self):
        with tempfile.TemporaryDirectory() as tmp:
            src = self.make_repo(tmp)
            with self.assertRaises(SystemExit):
                publisher.build(src, src)

    def test_refuses_ancestor_destination(self):
        with tempfile.TemporaryDirectory() as tmp:
            src = self.make_repo(tmp)
            with self.assertRaises(SystemExit):
                publisher.build(src, tmp)  # tmp contains src


class CommandLine(unittest.TestCase):
    def setUp(self):
        self.tool = script("strip-notes.py")

    def test_source_defaults_to_this_folder(self):
        for argv, paths in ((["_site"], (".", "_site")), (["repo", "_site"], ("repo", "_site"))):
            with patch.object(self.tool, "build", side_effect=RuntimeError) as build:
                self.assertRaises(RuntimeError, self.tool.main, argv)
            build.assert_called_once_with(*paths)

    def test_an_option_is_never_a_destination(self):
        for argv in (["--help"], ["--site"], [], ["a", "b", "c"]):
            with patch.object(self.tool, "build") as build, redirect_stdout(io.StringIO()), \
                    redirect_stderr(io.StringIO()), self.assertRaises(SystemExit):
                self.tool.main(argv)
            build.assert_not_called()


if __name__ == "__main__":
    unittest.main(verbosity=2)
