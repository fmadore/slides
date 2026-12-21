#!/usr/bin/env python3
"""Published CSS and JavaScript lose their comments and nothing else.

The unit cases pin the hard spots; the last class compares, token by token,
every script the site ships with its stripped copy, using the parser inside
Node. A change to a bundle that the stripper misreads fails here, not live.
"""
import json
import subprocess
import tempfile
import unittest
from html.parser import HTMLParser
from pathlib import Path

from slideslib.comments import strip_css, strip_js
from slideslib.notes import SCRIPT_TYPES, remaining_notes, strip_html_notes

ROOT = Path(__file__).resolve().parent.parent

# Token types, values and "a line break came before" flags, from Node's own
# copy of acorn; the positions differ by design and are left out.
TOKENS = r"""
const acorn = require('internal/deps/acorn/acorn/dist/acorn');
const fs = require('node:fs');
const tokens = file => {
  const source = fs.readFileSync(file, 'utf8');
  acorn.parse(source, {ecmaVersion: 'latest', sourceType: 'script'});
  let end = 0;
  return [...acorn.tokenizer(source, {ecmaVersion: 'latest'})].map(token => {
    const broken = end > 0 && /\n/.test(source.slice(end, token.start));
    end = token.end;
    return [token.type.label, source.slice(token.start, token.end), broken];
  });
};
for (const [before, after] of JSON.parse(process.argv[1])) {
  if (JSON.stringify(tokens(before)) !== JSON.stringify(tokens(after))) {
    console.error('tokens differ: ' + before); process.exitCode = 1;
  }
}
"""


class Css(unittest.TestCase):
    def test_comments_go_and_strings_urls_and_licences_stay(self):
        source = ('/*! Licence */\n/* rationale\n   over two lines */\n.a { color: red; /* why */ }\n'
                  '.b::before { content: "/* text */"; background: url(img/*.png); }\n'
                  ".c { background: url('/* q */.png'); }\n/* @license MIT */\n")
        self.assertEqual(strip_css(source),
                         '/*! Licence */\n.a { color: red;  }\n'
                         '.b::before { content: "/* text */"; background: url(img/*.png); }\n'
                         ".c { background: url('/* q */.png'); }\n/* @license MIT */\n")

    def test_a_comment_that_separates_two_tokens_still_separates_them(self):
        self.assertEqual(strip_css(".a/* x */.b{margin:1px/* y */2px}"), ".a/**/.b{margin:1px/**/2px}")
        self.assertEqual(strip_css("url/* x */(a)"), "url/**/(a)")
        self.assertEqual(strip_css(".a /* x */.b{/* y */top:0}"), ".a .b{top:0}")

    def test_an_unclosed_comment_is_an_error(self):
        with self.assertRaises(ValueError):
            strip_css(".a{} /* never closed")


class Js(unittest.TestCase):
    def test_whole_line_comments_go_and_trailing_ones_stay(self):
        self.assertEqual(strip_js('// one\nlet a = 1; // two\n  /* three\n     four */\nlet b; /* five */ let c;\n'),
                         'let a = 1; // two\nlet b; /* five */ let c;\n')

    def test_comment_syntax_inside_literals_is_code(self):
        for source in ('const a = "\\\n// text\\\n";\n',
                       'const a = `\n// text ${ b(`\n/* x */\n`) }\n// more\n`;\n',
                       "const a = b.replace(/[/*]\\/\\//g, '');\n",
                       'const a = b / c;\nconst d = e / f;\n'):
            self.assertEqual(strip_js(source), source)

    def test_a_comment_inside_a_template_expression_is_a_comment(self):
        self.assertEqual(strip_js('a = `${\n// note\n{ b: 1 }.b\n}`;\n// note\n'), 'a = `${\n{ b: 1 }.b\n}`;\n')

    def test_licences_and_source_maps_stay(self):
        for source in ('/*! MIT */\na;\n', '/* @license MIT */\na;\n', 'a;\n//# sourceMappingURL=a.map\n'):
            self.assertEqual(strip_js(source), source)

    def test_an_ambiguous_slash_leaves_the_file_alone(self):
        source = '// note\nif (a) { b }\n/c/.test(d);\n'
        self.assertEqual(strip_js(source), source)


class Html(unittest.TestCase):
    def test_a_commented_out_slide_goes_with_its_notes(self):
        counts = {}
        out = strip_html_notes('<p>a</p><!-- cut for time:\n<section><h2>Cut</h2>'
                               '<aside class="notes">SECRET</aside></section>\n--><p>b</p>', counts)
        self.assertEqual(out, "<p>a</p><p>b</p>")
        self.assertEqual(counts, {"comment": 1})

    def test_every_way_a_browser_ends_a_comment(self):
        for comment in ("<!---->", "<!-- a -- b -->", "<!-- a > b -->", "<!-- a --!>", "<!x>"):
            with self.subTest(comment):
                out = strip_html_notes(f"<p>a</p>{comment}<p>b</p>")
                self.assertEqual(out, "<p>a</p><p>b</p>")
                self.assertEqual(remaining_notes(out), set())

    def test_an_unclosed_comment_is_an_error(self):
        with self.assertRaisesRegex(ValueError, "unclosed"):
            strip_html_notes("<p>a</p><!-- SECRET <p>b</p>")

    def test_comments_inside_removed_notes_and_code_text_are_handled_once(self):
        source = ('<aside class="notes">x <!-- y --> z</aside><p title="<!-- kept -->">&lt;!-- shown --&gt;</p>'
                  '<script>const a = "<!-- kept -->";</script><!DOCTYPE html>')
        self.assertEqual(strip_html_notes(source), source.split("</aside>")[1])

    def test_inline_styles_and_scripts_lose_theirs_but_data_blocks_do_not(self):
        out = strip_html_notes('<style>\n/* why */\n.a{}\n</style><script>\n// why\nrun();\n</script>'
                               '<script type="application/ld+json">\n// data\n</script>')
        self.assertEqual(out, '<style>\n.a{}\n</style><script>\nrun();\n</script>'
                              '<script type="application/ld+json">\n// data\n</script>')

    def test_the_scan_reports_a_surviving_comment(self):
        self.assertEqual(remaining_notes("<p>a</p><!-- b -->"), {"comment"})


class InlineScripts(HTMLParser):
    def __init__(self, source):
        super().__init__()
        self.scripts, self.open = [], False
        self.feed(source)

    def handle_starttag(self, tag, attrs):
        attrs = dict(attrs)
        self.open = tag == "script" and "src" not in attrs and (attrs.get("type") or "") in SCRIPT_TYPES
        if self.open:
            self.scripts.append("")

    def handle_endtag(self, tag):
        self.open = False

    def handle_data(self, data):
        if self.open:
            self.scripts[-1] += data


class EveryPublishedScript(unittest.TestCase):
    def test_tokens_are_unchanged(self):
        bundles = [ROOT / "shared/deck.js", ROOT / "shared/poster.js", *ROOT.glob("shared/brands/*/*.js")]
        sources = [(path, path.read_text(encoding="utf-8")) for path in bundles]
        pages = [ROOT / "index.html", ROOT / "404.html",
                 *ROOT.glob("talks/*/index.html"), *ROOT.glob("posters/*/index.html")]
        for page in pages:
            sources += [(page, script) for script in InlineScripts(page.read_text(encoding="utf-8")).scripts]
        self.assertGreater(len(sources), len(pages))
        for path, source in sources[:len(bundles)]:
            self.assertLess(len(strip_js(source)), len(source), f"{path}: nothing stripped")
        with tempfile.TemporaryDirectory() as directory:
            pairs = []
            for index, (path, source) in enumerate(sources):
                before, after = (Path(directory) / f"{index}-{path.parent.name}.{kind}.js" for kind in ("a", "b"))
                before.write_text(source, encoding="utf-8")
                after.write_text(strip_js(source), encoding="utf-8")
                pairs.append([str(before), str(after)])
            run = subprocess.run(["node", "--expose-internals", "-e", TOKENS, json.dumps(pairs)],
                                 capture_output=True, text=True)
        self.assertEqual(run.returncode, 0, run.stderr)


if __name__ == "__main__":
    unittest.main()
