"""HTML-aware removal of speaker notes and authoring comments.

A slide cut for time is often commented out with its notes inside, and the
comments that explain a deck to its author were never written for a reader:
the published copy carries neither. All unrelated source bytes are preserved.
"""
import re
from html.parser import HTMLParser
from urllib.parse import urlsplit

from .comments import strip_css, strip_js

ATTR = re.compile(r'''\s+([^\s=/>]+)(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+))?''')
NOTE = re.compile(r"^[ \t]*notes?:", re.I | re.M)
# Where a browser ends a comment, including the two empty short forms. A
# declaration it cannot read (`<!x>`, `<?x>`) is a comment to it as well.
COMMENT = re.compile(r"<!--(?:-?>|.*?--!?>)|<(?!!--)[!?/][^>]*>", re.S)
SCRIPT_TYPES = {"", "text/javascript", "application/javascript", "module"}


def note_kind(tag, attrs):
    values = dict(attrs)
    if tag == "aside" and "notes" in (values.get("class") or "").lower().split():
        return "aside"
    if tag == "script" and urlsplit(values.get("src") or "").path.endswith("/plugin/notes.js"):
        return "plugin"
    return None


class NoteScan(HTMLParser):
    """Independent output assertion: inspect semantics, not removal spans."""
    def __init__(self):
        super().__init__(convert_charrefs=True)
        self.found = set()
        self.template = False

    def handle_starttag(self, tag, attrs):
        kind = note_kind(tag, attrs)
        if kind:
            self.found.add(kind)
        if any(name == "data-notes" for name, _ in attrs):
            self.found.add("attr")
        if tag == "textarea":
            self.template = "data-template" in dict(attrs)

    handle_startendtag = handle_starttag

    def handle_endtag(self, tag):
        if tag == "textarea":
            self.template = False

    def handle_data(self, data):
        if self.template and NOTE.search(data):
            self.found.add("note")

    def handle_comment(self, data):
        self.found.add("comment")


def remaining_notes(html):
    parser = NoteScan()
    parser.feed(html)
    parser.close()
    return parser.found


class NoteRemover(HTMLParser):
    def __init__(self, html, counts):
        super().__init__(convert_charrefs=False)
        self.html, self.counts = html, counts
        self.lines = [0] + [m.end() for m in re.finditer("\n", html)]
        self.spans = []                 # (start, end) to drop
        self.rewrites = []              # (start, end, replacement)
        self.removing = None
        self.depth = 0
        self.template_start = None
        self.code = None                # (start, stripper) of an open <style>/<script>

    def count(self, kind):
        self.counts[kind] = self.counts.get(kind, 0) + 1

    def source_offset(self):
        line, col = self.getpos()
        return self.lines[line - 1] + col

    def handle_starttag(self, tag, attrs):
        start, raw = self.source_offset(), self.get_starttag_text()
        if self.removing:
            if tag == self.removing[0]:
                self.depth += 1
            return
        kind = note_kind(tag, attrs)
        if kind:
            self.removing, self.depth = (tag, start), 1
            self.count(kind)
            return
        for match in ATTR.finditer(raw):
            if match[1].lower() == "data-notes":
                self.spans.append((start + match.start(), start + match.end()))
                self.count("attr")
        if tag == "textarea" and "data-template" in dict(attrs):
            self.template_start = start + len(raw)
        if tag == "style":
            self.code = (start + len(raw), strip_css)
        elif tag == "script" and (dict(attrs).get("type") or "").strip().lower() in SCRIPT_TYPES:
            self.code = (start + len(raw), strip_js)

    def handle_comment(self, data):
        if self.removing or self.template_start is not None:
            return
        start = self.source_offset()
        match = COMMENT.match(self.html, start)
        if not match:
            raise ValueError("unclosed HTML comment; refusing to discard the rest of the document")
        self.spans.append((start, match.end()))
        self.count("comment")

    def handle_startendtag(self, tag, attrs):
        self.handle_starttag(tag, attrs)
        self.code = None
        if self.removing and self.removing[0] == tag:
            self.depth -= 1
            if not self.depth:
                self.spans.append((self.removing[1], self.source_offset() + len(self.get_starttag_text())))
                self.removing = None

    def handle_endtag(self, tag):
        if self.code and tag in {"style", "script"}:
            (start, strip), self.code = self.code, None
            source = self.html[start:self.source_offset()]
            if (stripped := strip(source)) != source:
                self.rewrites.append((start, start + len(source), stripped))
        if self.removing and self.removing[0] == tag:
            self.depth -= 1
            if not self.depth:
                self.spans.append((self.removing[1], self.html.index(">", self.source_offset()) + 1))
                self.removing = None
        if tag == "textarea" and self.template_start is not None:
            match = NOTE.search(self.html[self.template_start:self.source_offset()])
            if match:
                self.spans.append((self.template_start + match.start(), self.source_offset()))
                self.count("note")
            self.template_start = None


def strip_html_notes(html, counts=None):
    parser = NoteRemover(html, {} if counts is None else counts)
    parser.feed(html)
    parser.close()
    if parser.removing:
        raise ValueError("unclosed speaker-note element; refusing to discard the rest of the document")
    edits = [(start, end, "") for start, end in parser.spans] + parser.rewrites
    for start, end, replacement in sorted(edits, reverse=True):
        html = html[:start] + replacement + html[end:]
    return html
