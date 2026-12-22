"""Build a static reading edition from the authored, public slide content.

No Reveal runtime, per-talk styling or script is copied. The HTML parser keeps
semantic content and local asset paths, so read.html can live beside index.html
and work on a static host or offline. Speaker notes are removed before parsing.
"""
from __future__ import annotations

import re
from html import escape
from html.parser import HTMLParser
from pathlib import Path
from urllib.parse import unquote, urlsplit

from .citation import bibtex, reference_html
from .metadata import pdf_href, render_citation
from .notes import strip_html_notes
from .publication import is_excluded

VOID = {"area", "base", "br", "col", "embed", "hr", "img", "input", "link", "meta", "param", "source", "track", "wbr"}
DROP = {"script", "style", "button", "input", "form", "textarea", "template", "object", "embed"}
TAGS = {"a", "abbr", "aside", "b", "blockquote", "br", "caption", "cite", "code", "col", "colgroup", "dd", "del", "details", "dfn", "div", "dl", "dt", "em", "figcaption", "figure", "h1", "h2", "h3", "h4", "h5", "h6", "hr", "i", "img", "kbd", "li", "mark", "ol", "p", "pre", "q", "s", "samp", "section", "small", "span", "strong", "sub", "summary", "sup", "table", "tbody", "td", "tfoot", "th", "thead", "time", "tr", "u", "ul", "var", "wbr"}
ATTRS = {"class", "title", "lang", "dir", "alt", "width", "height", "colspan", "rowspan", "scope", "start", "reversed", "value", "datetime", "cite", "open"}
FALLBACK_CLASSES = {"frame-fallback", "viz-fallback", "amrc-fallback"}
QR_CLASSES = {"slides-qr", "site-qr", "demo-qr", "poster-qr"}
CHROME_CLASSES = QR_CLASSES | {"scroll-hint", "flow-arrow", "dot", "folio-ghost", "note-cue", "poster-logos"}
# The code each page prints for itself: a reader is already there.
SELF_QR = {"qr-slides.png", "qr-poster.png"}
PRINTED_ADDRESS = re.compile(r"(?:[a-z0-9-]+\.)+[a-z]{2,}(?:/[^\s↗]*)?", re.I)
HEADINGS = {"h1", "h2", "h3", "h4", "h5", "h6"}


class Element:
    def __init__(self, tag="", attrs=()):
        self.tag = tag
        self.attrs = dict(attrs)
        self.children = []

    @property
    def classes(self):
        return set((self.attrs.get("class") or "").split())


class Tree(HTMLParser):
    def __init__(self, source):
        super().__init__(convert_charrefs=True)
        self.root = Element()
        self.stack = [self.root]
        self.feed(source)
        self.close()

    def handle_starttag(self, tag, attrs):
        node = Element(tag, attrs)
        self.stack[-1].children.append(node)
        if tag not in VOID:
            self.stack.append(node)

    def handle_startendtag(self, tag, attrs):
        self.handle_starttag(tag, attrs)
        if tag not in VOID:
            self.handle_endtag(tag)

    def handle_endtag(self, tag):
        for index in range(len(self.stack) - 1, 0, -1):
            if self.stack[index].tag == tag:
                del self.stack[index:]
                break

    def handle_data(self, text):
        self.stack[-1].children.append(text)


def walk(node):
    yield node
    for child in node.children:
        if isinstance(child, Element):
            yield from walk(child)


def private(node):
    return (node.tag in DROP or "notes" in node.classes or "data-private" in node.attrs
            or node.attrs.get("data-visibility") == "hidden"
            or node.attrs.get("aria-hidden") == "true"
            or ("hidden" in node.attrs and not node.classes & FALLBACK_CLASSES))


def excluded(node):
    return private(node) or bool(node.classes & CHROME_CLASSES)


def public_text(node):
    if isinstance(node, str):
        return node
    if excluded(node):
        return ""
    return " ".join(public_text(child) for child in node.children)


# Elements a browser lays out as blocks without any stylesheet: a boundary
# next to one of them is a line break already, in print and to a screen reader.
BLOCK = {"aside", "blockquote", "caption", "col", "colgroup", "dd", "details", "div", "dl", "dt",
         "figcaption", "figure", "h1", "h2", "h3", "h4", "h5", "h6", "hr", "li", "ol", "p", "pre",
         "section", "summary", "table", "tbody", "td", "tfoot", "th", "thead", "tr", "ul"}
# Inline elements that attach to the word beside them on purpose (a footnote
# mark, an exponent, a line-break opportunity).
GLUED = {"sup", "sub", "wbr", "br"}


def edge_text(node):
    """The public text of a node exactly as it runs, with nothing inserted."""
    if isinstance(node, str):
        return node
    if excluded(node):
        return ""
    return "".join(edge_text(child) for child in node.children)


def text_blocks(node, read=edge_text):
    """The public text of a tree, one string per innermost block."""
    if isinstance(node, str) or excluded(node):
        return
    if node.tag and not any(child.tag in BLOCK and not excluded(child)
                            for child in walk(node) if child is not node):
        text = " ".join(read(node).split())
        if text:
            yield text
        return
    for child in node.children:
        yield from text_blocks(child, read)


def runs_together(before, after, previous_text, text):
    """True if two adjacent inline siblings would read as one word.

    A slide often sets a row of spans apart with a flex or grid gap alone
    (`<span>Personae</span><span>Texts</span>`): the reading edition carries no
    slide CSS, so those words run together on the page and in a screen
    reader. A boundary between two word characters, with at least one side an
    element and neither side a block or a deliberately glued mark, needs a
    space — unless lower-case text simply finishes the element's word.
    """
    if not previous_text or not text:
        return False
    if not (previous_text[-1].isalnum() and text[0].isalnum()):
        return False
    if isinstance(before, str) and isinstance(after, str):
        return False
    # Plain text that carries on in lower case after an element finishes its
    # word: a plural on an italic term (<i>ocak</i>s), an acronym spelled out
    # letter by letter (<strong>A</strong>tlas).
    if isinstance(after, str) and text[0].islower():
        return False
    for side in (before, after):
        if isinstance(side, Element) and (side.tag in BLOCK or side.tag in GLUED):
            return False
    return True


def render_siblings(node, render_child, verbatim):
    parts, before, previous_text = [], None, ""
    for child in node.children:
        text = edge_text(child)
        if not verbatim and runs_together(before, child, previous_text, text):
            parts.append(" ")
        parts.append(render_child(child))
        if text:
            before, previous_text = child, text
    return "".join(parts)


def public_walk(node):
    if excluded(node):
        return
    yield node
    for child in node.children:
        if isinstance(child, Element):
            yield from public_walk(child)


def plain(node):
    return " ".join(public_text(node).split())


def first_with(node, class_name):
    return next((item for item in public_walk(node) if class_name in item.classes), None)


def load_text_asset(url, source_dir, root_dir):
    """Inline the same local text the slide runtime fetches, within public trees."""
    if source_dir is None or root_dir is None:
        raise ValueError("data-skill-src requires the deck and repository directories")
    parsed = urlsplit(url)
    if parsed.scheme or parsed.netloc or parsed.query or parsed.fragment:
        raise ValueError(f"reading edition requires a local data-skill-src: {url}")
    root, directory = Path(root_dir).resolve(), Path(source_dir).resolve()
    asset = (directory / unquote(parsed.path)).resolve()
    public_roots = (directory, root / "shared")
    if not asset.is_relative_to(root) or not any(asset.is_relative_to(public) for public in public_roots) or any(
            part.startswith((".", "_")) for part in asset.relative_to(root).parts) or is_excluded(asset.relative_to(root)):
        raise ValueError(f"data-skill-src is outside public asset directories: {url}")
    if asset.suffix.lower() not in {".md", ".txt", ".json", ".py", ".js", ".css", ".html", ".xml", ".yaml", ".yml", ".csv", ".tsv", ".toml"}:
        raise ValueError(f"data-skill-src is not a text asset: {url}")
    try:
        return asset.read_text(encoding="utf-8")
    except (OSError, UnicodeError) as exc:
        raise ValueError(f"cannot read data-skill-src {url}: {exc}") from exc


def public_slides(source):
    """Every public leaf slide as (section, reveal hash position, folio).

    The folio is the number the deck shows for it (shared/src/deck/02-chrome.js):
    a vertical stack is one stop on the main line, so its slides share a number,
    and data-visibility="uncounted" slides take an A-series of their own.
    """
    tree = Tree(strip_html_notes(source))
    container = next((node for node in walk(tree.root) if "slides" in node.classes), None)
    if container is None:
        raise ValueError("reading edition requires a .slides container")
    slides = []
    horizontal = counted = annexe = 0
    for section in container.children:
        if not isinstance(section, Element) or section.tag != "section" or excluded(section):
            continue
        children = [child for child in section.children if isinstance(child, Element) and child.tag == "section"]
        vertical = [child for child in children if not excluded(child)]
        if children and not vertical:
            continue
        if section.attrs.get("data-visibility") == "uncounted":
            annexe += 1
            folio = f"A{annexe:02d}"
        else:
            counted += 1
            folio = str(counted)
        if children:
            slides.extend((child, f"{horizontal}/{index}", folio) for index, child in enumerate(vertical))
        else:
            slides.append((section, str(horizontal), folio))
        horizontal += 1
    return slides


def safe_url(value):
    """Keep authored relative/http links; never copy executable URL schemes."""
    return value if value and urlsplit(value).scheme.lower() in {"", "http", "https", "mailto", "tel"} else None


def address(url):
    """A URL as it is printed: no scheme, no trailing slash."""
    return re.sub(r"^https?://(?:www\.)?", "", url.strip(), flags=re.I).rstrip("/").lower()


class Renderer:
    """Public markup for the parts of one page, slides or poster sections alike.

    `ids` maps every authored id to the one it takes in the reading edition, so
    a link may point forward to a part that has not been rendered yet.
    """

    def __init__(self, french, ids, *, source_dir=None, root_dir=None):
        self.ids, self.source_dir, self.root_dir = ids, source_dir, root_dir
        self.table = "Tableau\u00a0" if french else "Table"
        self.code = "Texte source" if french else "Source text"
        self.open = "Ouvrir la ressource interactive" if french else "Open interactive resource"
        self.part = self.main_heading = self.heading_id = None
        self.under = ""             # the heading the current content sits under
        self.table_names = {}

    def render_part(self, node, anchor, *, heading, fallback):
        """(content, title) of one slide or section, its main heading an h2
        with the id the outline points to."""
        self.part, self.main_heading, self.heading_id = node, heading, anchor + "-title"
        self.under = title = plain(heading) if heading else fallback
        content = self.children(node)
        if heading is None:
            content = (f'<h2 id="{escape(self.heading_id)}" class="reader-fallback-title">{escape(title)}</h2>'
                       + content)
        return content, title

    def children(self, node, inside_link=False, verbatim=False):
        return render_siblings(node, lambda child: self.render(child, inside_link, verbatim), verbatim)

    def render(self, node, inside_link=False, verbatim=False):
        if isinstance(node, str):
            return escape(node)
        if excluded(node):
            return "" if private(node) or not node.classes & QR_CLASSES else self.qr_target(node)
        if node.tag == "iframe":
            return self.interactive(node)
        if "site-frame" in node.classes and (framed := self.framed_site(node)):
            return framed
        if node.tag == "svg" and node.attrs.get("role") == "img" and node.attrs.get("aria-label"):
            return f'<p class="reader-figure">{escape(node.attrs["aria-label"])}</p>'
        if node.attrs.get("data-embed-src") or node.attrs.get("data-skill-src"):
            return self.embedded_text(node)
        if node.tag in HEADINGS:
            self.under = plain(node) or self.under
        content = self.children(node, inside_link or node.tag == "a",
                                verbatim or node.tag in {"pre", "code", "kbd", "samp"})
        if node.tag not in TAGS:
            return content
        return self.element(node, content, inside_link)

    def element(self, node, content, inside_link):
        tag = "h2" if node is self.main_heading or node.tag == "h1" else node.tag
        attrs = {key: value for key, value in node.attrs.items() if key in ATTRS}
        if node.tag == "pre":
            attrs.update(tabindex="0", role="region", **{"aria-label": self.code})
        if node.attrs.get("id") in self.ids:
            attrs["id"] = self.ids[node.attrs["id"]]
        if node is self.main_heading:
            attrs["id"] = self.heading_id
        if node.tag == "a":
            href = node.attrs.get("href") or node.attrs.get("data-preview-link")
            if href and href.startswith("#/"):
                href = "index.html" + href
            elif href and href.startswith("#") and href[1:] in self.ids:
                href = "#" + self.ids[href[1:]]
            if safe_url(href):
                attrs["href"] = href
        if node.tag == "img":
            src = safe_url(node.attrs.get("data-src") or node.attrs.get("src"))
            if not src:
                return ""
            attrs.update(src=src, loading="lazy", decoding="async")
        serialized = "".join(f' {key}' if value is None else f' {key}="{escape(str(value), quote=True)}"'
                             for key, value in attrs.items())
        result = f"<{tag}{serialized}>" + ("" if tag in VOID else content + f"</{tag}>")
        if node.tag == "img" and attrs.get("alt") and not inside_link and not any(
                "logo" in name or name == "mcp-mark" for name in node.classes):
            result = f'<a class="reader-image" href="{escape(attrs["src"], quote=True)}">{result}</a>'
        if node.tag == "table":
            result = (f'<div class="reader-table" role="region" aria-label="{escape(self.table_name(node), quote=True)}"'
                      f' tabindex="0">{result}</div>')
        return result

    def table_name(self, node):
        """A scrolling region is announced by name: its caption, or the heading
        it stands under, numbered where one heading has several tables."""
        caption = next((child for child in public_walk(node) if child.tag == "caption"), None)
        about = plain(caption) if caption else self.under
        count = self.table_names[about] = self.table_names.get(about, 0) + 1
        name = f"{self.table}: {about}" if about else self.table.strip()
        return name if count == 1 else f"{name} ({count})"

    def interactive(self, node):
        url = safe_url(node.attrs.get("data-src") or node.attrs.get("src"))
        title = node.attrs.get("title") or self.open
        return (f'<p class="reader-interactive"><a href="{escape(url, quote=True)}">'
                f'{escape(self.open)}: {escape(title)}</a></p>' if url else "")

    def framed_site(self, node):
        """A live site as its saved view and one link, to the page the frame's
        own Open link names; the slide's browser bar has no use here."""
        frame = next((item for item in public_walk(node) if item.tag == "iframe"), None)
        opener = first_with(node, "site-frame-open")
        if frame is None or opener is None or not safe_url(opener.attrs.get("href")):
            return ""
        views = [item for item in public_walk(node) if item.classes & FALLBACK_CLASSES]
        target = Element("iframe", {"src": opener.attrs["href"], "title": frame.attrs.get("title")})
        return "".join(map(self.render, views)) + self.interactive(target)

    def embedded_text(self, node):
        text = load_text_asset(node.attrs.get("data-embed-src") or node.attrs.get("data-skill-src"),
                               self.source_dir, self.root_dir)
        attribution = safe_url(node.attrs.get("data-source-url"))
        language = "".join(f' {name}="{escape(node.attrs[name], quote=True)}"'
                           for name in ("lang", "dir") if node.attrs.get(name))
        content = (f'<pre{language} tabindex="0" role="region" aria-label="{self.code}">'
                   f'<code>{escape(text)}</code></pre>')
        if attribution:
            content += (f'<p class="source"><a href="{escape(attribution, quote=True)}">'
                        f'{escape(attribution)}</a></p>')
        return content

    def qr_target(self, node):
        """Where a code leads, as a link: nobody scans the page they are reading.

        The page's own code goes, and so does one whose target the same slide
        or section already links.
        """
        inside = list(walk(node))
        sources = {(item.attrs.get("data-src") or item.attrs.get("src") or "").rsplit("/", 1)[-1]
                   for item in inside if item.tag == "img"}
        if sources & SELF_QR:
            return ""
        links = [(item.attrs["href"], edge_text(item)) for item in inside
                 if item.tag == "a" and safe_url(item.attrs.get("href"))]
        label = next((" ".join(edge_text(item).split()) for item in inside if item.tag == "b"), "")
        if re.match("scan", label, re.I):
            label = ""              # an instruction for the printed code
        if not links:
            printed = [" ".join(edge_text(item).split()) for item in inside
                       if item.tag == "span" and not any(child.tag in {"span", "b"} for child in list(walk(item))[1:])]
            links = [(f"https://{text}", text) for text in printed if PRINTED_ADDRESS.fullmatch(text)][:1]
        linked = {address(item.attrs["href"]) for item in public_walk(self.part)
                  if item.tag == "a" and item.attrs.get("href")}
        links = [(href, text) for href, text in links if address(href) not in linked]
        if not links:
            return ""
        return ('<p class="source">' + (f"{escape(label)}: " if label else "")
                + " · ".join(f'<a href="{escape(href, quote=True)}">{escape(" ".join(text.split()))}</a>'
                             for href, text in links) + "</p>")


def article(anchor, content, folio=""):
    return f'''<section class="reader-slide" id="{escape(anchor)}" aria-labelledby="{escape(anchor)}-title">
{folio}{content.strip()}
</section>'''


def outline_item(anchor, title):
    return f'<li><a href="#{escape(anchor)}">{escape(title)}</a></li>'


def after_links(entry):
    """[(kind, url)] of what followed the event, in the order a reader wants it."""
    found = [(name, entry.optional.get(field)) for name, field in
             (("recording", "video"), ("paper", "paperUrl"), ("event", "eventUrl"))]
    if entry.optional.get("doi"):
        found.insert(2, ("doi", f"https://doi.org/{entry.optional['doi']}"))
    return [(name, url) for name, url in found if url]


AFTER_LABELS = {
    "en": {"recording": "Recording", "paper": "Related paper", "doi": "DOI", "event": "Event page"},
    "fr": {"recording": "Enregistrement", "paper": "Article associé", "doi": "DOI", "event": "Page de l'événement"},
}
CITE_LABELS = {
    "en": {"talk": "Cite this talk", "poster": "Cite this poster", "reference": "Copy reference",
           "bibtex": "Copy BibTeX", "copied": "Copied", "selected": "Selected: press Ctrl+C or ⌘C"},
    "fr": {"talk": "Citer cette présentation", "poster": "Citer cette affiche", "reference": "Copier la référence",
           "bibtex": "Copier le BibTeX", "copied": "Copié", "selected": "Sélectionné : Ctrl+C ou ⌘C"},
}


def render_after(entry):
    labels = AFTER_LABELS["fr" if entry.french else "en"]
    links = [f'<a href="{escape(url, quote=True)}">{escape(labels[name])}'
             + (f" {escape(entry.optional['doi'])}" if name == "doi" else "") + "</a>"
             for name, url in after_links(entry)]
    return f'    <p class="reader-after">{" · ".join(links)}</p>\n' if links else ""


def render_cite(entry, site):
    labels = CITE_LABELS["fr" if entry.french else "en"]

    def button(target):
        return (f'<button type="button" data-copy="cite-{target}" data-copied="{labels["copied"]}" '
                f'data-selected="{labels["selected"]}" aria-live="polite" hidden>{labels[target]}</button>')
    return f'''<section class="reader-cite" id="cite" aria-labelledby="cite-title">
      <h2 id="cite-title">{labels[entry.NOUN]}</h2>
      <p id="cite-reference">{reference_html(entry, site)}</p>
      {button("reference")}
      <pre id="cite-bibtex" tabindex="0" role="region" aria-label="BibTeX"><code>{escape(bibtex(entry, site))}</code></pre>
      {button("bibtex")}
    </section>'''


def render_page(entry, site, labels, *, page_label, companion="", byline="", meta, contents, articles):
    """The document around the articles, the same for a talk and a poster."""
    canonical = entry.canonical_url(site) + "read.html"
    return f'''<!DOCTYPE html>
<html lang="{escape(entry.language)}">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>{escape(entry.title)} — {labels['read']}</title>
  <meta name="description" content="{escape(entry.description, quote=True)}">
{chr(10).join(render_citation(entry, site))}
  <link rel="canonical" href="{escape(canonical, quote=True)}">
  <link rel="icon" href="../../shared/favicon.svg" type="image/svg+xml">
  <link rel="stylesheet" href="../../shared/fonts/fonts.css">
  <link rel="stylesheet" href="../../shared/reader.css">
</head>
<body id="top">
  <a class="reader-skip" href="#content">{labels['skip']}</a>
  <header class="reader-header">
    <nav aria-label="Navigation"><a href="../../index.html">{labels['back']}</a><a href="index.html">{page_label}</a>{companion}<a href="{escape(pdf_href(entry), quote=True)}">PDF</a><a href="#cite">{labels['cite']}</a></nav>
    <p class="reader-label">{labels['read']}</p>
    <h1>{escape(entry.display_title)}</h1>
    <p class="reader-byline">{escape(' · '.join(entry.presenters))}</p>
{byline}    <p>{escape(entry.venue)}</p>
    <p class="reader-meta">{meta}</p>
{render_after(entry)}  </header>
  <main id="content">
    <details class="reader-contents"><summary>{labels['contents']}</summary><nav aria-label="{labels['contents']}"><ol>{''.join(contents)}</ol></nav></details>
    {chr(10).join(articles)}
    {render_cite(entry, site)}
  </main>
  <footer class="reader-footer"><a href="#top">{labels['top']}</a> · <a href="index.html">{page_label}</a> · <a href="../../index.html">{labels['back']}</a></footer>
  <script src="../../shared/reader.js" defer></script>
</body>
</html>
'''


TALK_LABELS = {
    "en": {"read": "Reading edition", "slides": "Slides", "contents": "Contents", "slide": "Slide",
           "back": "All talks", "top": "Back to top", "skip": "Skip to content", "cite": "Cite"},
    "fr": {"read": "Lecture", "slides": "Diapositives", "contents": "Sommaire", "slide": "Diapositive",
           "back": "Toutes les présentations", "top": "Haut de page", "skip": "Aller au contenu", "cite": "Citer"},
}
POSTER_LABELS = {
    "en": {"read": "Reading edition", "slides": "Slides", "contents": "Sections", "section": "Section",
           "back": "All talks & posters", "top": "Top", "skip": "Skip to content", "cite": "Cite", "takeaway": "Takeaway"},
    "fr": {"read": "Version de lecture", "slides": "Diapositives", "contents": "Sections", "section": "Section",
           "back": "Toutes les présentations", "top": "Haut de page", "skip": "Aller au contenu", "cite": "Citer",
           "takeaway": "À retenir"},
}


def anchored_ids(parts):
    """Reading-edition ids for the authored ids of (node, anchor, heading) parts."""
    ids = {node.attrs["id"]: f"{anchor}--{node.attrs['id']}"
           for part, anchor, _ in parts for node in public_walk(part) if node.attrs.get("id")}
    for part, anchor, _ in parts:
        if part.attrs.get("id"):
            ids[part.attrs["id"]] = anchor
    # Resolve all heading targets before rendering: a citation may point to a
    # heading on a later slide, whose reader outline uses a normalized ID.
    for _, anchor, heading in parts:
        if heading and heading.attrs.get("id"):
            ids[heading.attrs["id"]] = anchor + "-title"
    return ids


def main_heading(part, tags):
    return next((node for node in public_walk(part) if node.tag in tags), None)


def spaced_text(node):
    """edge_text for searching: a line break is a space, and so is the gap a
    slide puts between a figure and its unit (<b>57</b>articles)."""
    if isinstance(node, str):
        return node
    if excluded(node):
        return ""
    if node.tag in {"br", "img", "iframe"}:
        return " "
    text = ""
    for child in node.children:
        piece = spaced_text(child)
        if text and piece and (text[-1].isdigit() and piece[0].isalpha()
                               or not isinstance(child, str) and text[-1].isalnum() and piece[0].isalnum()
                               and child.tag not in GLUED):
            text += " "
        text += piece
    return text


def search_slides(source):
    """[(address, folio, title, text)] of every public slide, as a visitor sees it.

    The text is what stands on the slide: no speaker notes, no embedded file,
    and not the title again.
    """
    found = []
    for slide, position, folio in public_slides(source):
        heading = main_heading(slide, {"h1", "h2"})
        title = " ".join(spaced_text(heading).split()) if heading else slide.attrs.get("data-toc") or ""
        blocks = list(text_blocks(slide, spaced_text))
        if heading and title in blocks:
            blocks.remove(title)
        found.append((slide.attrs.get("id") or position, folio, title, " · ".join(blocks)))
    return found


def render_reader(source, talk, site, *, source_dir=None, root_dir=None):
    """Return (complete document, number of public slides)."""
    slides = public_slides(source)
    labels = TALK_LABELS["fr" if talk.french else "en"]
    parts = [(slide, "slide-" + (slide.attrs.get("id") or str(index)), main_heading(slide, {"h1", "h2"}))
             for index, (slide, *_) in enumerate(slides, 1)]
    renderer = Renderer(talk.french, anchored_ids(parts), source_dir=source_dir, root_dir=root_dir)
    articles, contents = [], []
    for (slide, anchor, heading), (_, position, folio) in zip(parts, slides):
        name = f"{labels['slide']} {folio}"
        content, title = renderer.render_part(slide, anchor, heading=heading,
                                              fallback=slide.attrs.get("data-toc") or name)
        source_hash = escape(slide.attrs.get("id") or position, quote=True)
        articles.append(article(anchor, content,
                                f'<p class="reader-folio"><a href="index.html#/{source_hash}">{name}</a></p>\n'))
        contents.append(outline_item(anchor, title))
    meta = f"{len(slides)} {labels['slides'].lower()}"
    if talk.duration_minutes:
        meta += f" · {talk.duration_minutes} min"
    return render_page(talk, site, labels, page_label=labels["slides"], meta=meta,
                       contents=contents, articles=articles), len(slides)


def poster_regions(node):
    """The sheet in reading order: its sections, and whatever stands outside one.

    A section inside another belongs to the outer one.
    """
    for child in node.children:
        if isinstance(child, str) or excluded(child) or "poster-head" in child.classes or (
                "poster-foot" in child.classes):
            continue
        if child.tag == "section":
            yield "section", child
        elif any(inner.tag == "section" for inner in public_walk(child)):
            yield from poster_regions(child)
        else:
            yield "loose", child


def render_poster_foot(foot, renderer, labels):
    """The footer as a closing section, under the kicker its author gave it."""
    kicker, thesis = first_with(foot, "poster-foot-kicker"), first_with(foot, "poster-foot-thesis")
    title = plain(kicker) if kicker else labels["takeaway"]
    if kicker:
        kicker.children, kicker.attrs = [], {"hidden": None}
    if thesis:
        strong = Element("strong")
        strong.children = thesis.children
        thesis.tag, thesis.attrs, thesis.children = "p", {"class": "lead"}, [strong]
    renderer.part, renderer.under = foot, title
    return title, renderer.children(foot)


def render_poster_reader(source, poster, site, source_dir=None, root_dir=None):
    """Return (complete document, number of sections) for a poster."""
    labels = POSTER_LABELS["fr" if poster.french else "en"]
    tree = Tree(strip_html_notes(source))
    sheet = first_with(tree.root, "poster-sheet")
    if sheet is None:
        raise ValueError("poster has no .poster-sheet element")
    regions = list(poster_regions(sheet))
    foot = first_with(sheet, "poster-foot")
    parts = [(node, f"section-{index}", main_heading(node, {"h2", "h3"}))
             for index, node in enumerate((node for kind, node in regions if kind == "section"), 1)]
    everywhere = ([(node, "poster", None) for kind, node in regions if kind == "loose"] + parts
                  + ([(foot, "takeaway", None)] if foot else []))
    renderer = Renderer(poster.french, anchored_ids(everywhere), source_dir=source_dir, root_dir=root_dir)

    articles, contents, pending = [], [], iter(parts)
    for kind, node in regions:
        if kind == "loose":
            renderer.part, renderer.main_heading = node, None
            if text := renderer.render(node).strip():
                articles.append(text)
            continue
        _, anchor, heading = next(pending)
        content, title = renderer.render_part(node, anchor, heading=heading,
                                              fallback=(node.attrs.get("aria-label")
                                                        or f'{labels["section"]} {len(contents) + 1}'))
        articles.append(article(anchor, content))
        contents.append(outline_item(anchor, title))
    if foot:
        title, content = render_poster_foot(foot, renderer, labels)
        if content.strip():
            articles.append(article("takeaway", f'<h2 id="takeaway-title">{escape(title)}</h2>\n{content.strip()}'))
            contents.append(outline_item("takeaway", title))

    slides_slug = poster.optional.get("slidesSlug")
    subtitle, affiliation = first_with(sheet, "poster-subtitle"), first_with(sheet, "affiliation")
    byline = f'    <p class="reader-affiliation">{escape(plain(affiliation))}</p>\n' if affiliation else ""
    if subtitle and plain(subtitle).lower() not in poster.display_title.lower():
        byline = f'    <p class="subtitle">{escape(plain(subtitle))}</p>\n' + byline
    return render_page(
        poster, site, labels, page_label="Poster", byline=byline,
        companion=(f'<a href="../../talks/{escape(slides_slug, quote=True)}/">{labels["slides"]}</a>'
                   if slides_slug else ""),
        meta=f"{poster.size.upper()} {escape(poster.orientation)} · {len(parts)} {labels['contents'].lower()}",
        contents=contents, articles=articles), len(parts)
