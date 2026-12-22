"""Render and synchronise the machine-owned metadata in a deck or poster page."""
from __future__ import annotations

import html
import json
import re
from urllib.parse import urlparse

from .manifest import Entry, Poster

HEAD_START = "  <!-- DECK_META:START (generated from talks/talks.json) -->"
HEAD_END = "  <!-- DECK_META:END -->"
CONFIG_START = "    // DECK_CONFIG_META:START (generated from talks/talks.json)"
CONFIG_END = "    // DECK_CONFIG_META:END"
POSTER_HEAD_START = "  <!-- POSTER_META:START (generated from posters/posters.json) -->"
POSTER_HEAD_END = "  <!-- POSTER_META:END -->"
POSTER_CONFIG_START = "    // POSTER_CONFIG_META:START (generated from posters/posters.json)"
POSTER_CONFIG_END = "    // POSTER_CONFIG_META:END"


def _esc(value: str) -> str:
    return html.escape(value, quote=True)


def _json_script(value) -> str:
    return json.dumps(value, ensure_ascii=False).replace("</", "<\\/")


# The site's owner and publisher. Co-presenters are named from the manifest
# alone; the owner's record also carries the identifiers a citation manager or
# a knowledge graph can resolve the owner by.
OWNER = {
    "name": "Frédérick Madore",
    "url": "https://www.frederickmadore.com/",
    "orcid": "https://orcid.org/0000-0003-0959-2092",
}


def _person(name: str) -> dict:
    person = {"@type": "Person", "name": name}
    if name == OWNER["name"]:
        person.update(url=OWNER["url"], sameAs=OWNER["orcid"])
    return person


def _is_remote(url: str) -> bool:
    return urlparse(url).scheme in {"http", "https"}


def pdf_url(entry: Entry, site: str) -> str:
    """Absolute URL of the PDF: the manifest's `pdf` override, resolved against
    the site root as the landing page resolves it, else the export the deploy
    writes beside the page."""
    override = entry.optional.get("pdf")
    if not override:
        return entry.canonical_url(site) + entry.PDF
    return override if _is_remote(override) else f"{site.rstrip('/')}/{override.lstrip('/')}"


def pdf_href(entry: Entry) -> str:
    """The same PDF, as a link from the page itself."""
    override = entry.optional.get("pdf")
    if not override:
        return entry.PDF
    return override if _is_remote(override) else "../../" + override.lstrip("/")


def render_citation(entry: Entry, site: str) -> list[str]:
    """Highwire Press tags, which Zotero's connector and Google Scholar read.

    citation_conference_title is what makes Zotero file a talk as a conference
    paper named for its event — with citation_title alone it guesses "journal
    article" — and citation_pdf_url attaches the exported slides in place of a
    snapshot of a page that needs JavaScript to show anything.
    """
    lines = [f'  <meta name="citation_title" content="{_esc(entry.display_title)}">']
    lines += [f'  <meta name="citation_author" content="{_esc(name)}">' for name in entry.presenters]
    lines += [
        f'  <meta name="citation_publication_date" content="{entry.date.replace("-", "/")}">',
        f'  <meta name="citation_conference_title" content="{_esc(entry.event)}">',
        f'  <meta name="citation_language" content="{_esc(entry.language)}">',
        f'  <meta name="citation_pdf_url" content="{_esc(pdf_url(entry, site))}">',
    ]
    if entry.optional.get("doi"):
        lines.append(f'  <meta name="citation_doi" content="{_esc(entry.optional["doi"])}">')
    lines += [f'  <meta name="citation_keywords" content="{_esc(tag)}">' for tag in entry.tags]
    return lines


def title_author_label(presenters) -> str:
    """The author part of a deck's <title>, in citation style.

    One presenter by full name; two by surname, "A & B"; three or more as
    "First et al." — six surnames joined by " & " made a tab title nobody
    could read.
    """
    surnames = [presenter.rsplit(" ", 1)[-1] for presenter in presenters]
    if len(presenters) == 1:
        return presenters[0]
    if len(presenters) == 2:
        return " & ".join(surnames)
    return f"{surnames[0]} et al."


def render_head(entry: Entry, site: str) -> str:
    url = entry.canonical_url(site)
    locale = "fr_FR" if entry.french else "en_US"
    author_label = title_author_label(entry.presenters)
    authors = [_person(presenter) for presenter in entry.presenters]
    # The card is a capture of the cover slide (tools/export-pdf.mjs).
    # A colon rather than quotation marks: titles carry quotes of their own.
    if isinstance(entry, Poster):
        kind, start, end = "Poster", POSTER_HEAD_START, POSTER_HEAD_END
        shows = "Poster"
    else:
        kind, start, end = "PresentationDigitalDocument", HEAD_START, HEAD_END
        shows = "Diapositive de couverture" if entry.french else "Cover slide"
    cover_alt = f"{shows}{' :' if entry.french else ':'} {entry.display_title}"
    event = {"@type": "Event", "name": entry.event, "startDate": entry.date}
    if entry.optional.get("eventUrl"):
        event["url"] = entry.optional["eventUrl"]
    structured = {
        "@context": "https://schema.org",
        "@type": kind,
        "name": entry.title,
        "description": entry.description,
        "url": url,
        "inLanguage": entry.language,
        "datePublished": entry.date,
        "author": authors,
        "keywords": ", ".join(entry.tags),
        "image": f"{url}social-card.png",
        "encoding": {
            "@type": "MediaObject",
            "contentUrl": pdf_url(entry, site),
            "encodingFormat": "application/pdf",
        },
        "publisher": _person(OWNER["name"]),
        "releasedEvent": event,
    }
    if entry.optional.get("doi"):
        structured["identifier"] = f"https://doi.org/{entry.optional['doi']}"
    return "\n".join([
        start,
        f"  <title>{_esc(entry.title)} — {_esc(author_label)}</title>",
        f'  <meta name="description" content="{_esc(entry.description)}">',
        f'  <link rel="canonical" href="{_esc(url)}">',
        '  <meta property="og:type" content="article">',
        '  <meta property="og:site_name" content="Slides — Frédérick Madore">',
        f'  <meta property="og:title" content="{_esc(entry.title)}">',
        f'  <meta property="og:description" content="{_esc(entry.description)}">',
        f'  <meta property="og:url" content="{_esc(url)}">',
        f'  <meta property="og:image" content="{_esc(url)}social-card.png">',
        '  <meta property="og:image:width" content="1280">',
        '  <meta property="og:image:height" content="720">',
        f'  <meta property="og:image:alt" content="{_esc(cover_alt)}">',
        f'  <meta property="og:locale" content="{locale}">',
        '  <meta name="twitter:card" content="summary_large_image">',
        f'  <script type="application/ld+json">{_json_script(structured)}</script>',
        f'  <meta name="author" content="{_esc(", ".join(entry.presenters))}">',
        *render_citation(entry, site),
        end,
    ])


def _config_lines(values, pad) -> list[str]:
    return [f"    {key}:{' ' * max(1, pad - len(key))}{_json_script(value)}," for key, value in values]


def render_config(entry: Entry) -> str:
    if isinstance(entry, Poster):
        values = [
            ("title", entry.display_title),
            ("shortTitle", entry.short_title),
            ("venue", entry.venue),
            ("pdfUrl", pdf_href(entry)),
        ]
        if entry.optional.get("slidesSlug"):
            values.append(("slidesUrl", f"../../talks/{entry.optional['slidesSlug']}/"))
        return "\n".join([POSTER_CONFIG_START, *_config_lines(values, 0), POSTER_CONFIG_END])
    values = [
        ("presenter", " · ".join(entry.presenters)),
        ("talkTitle", entry.display_title),
        ("talkShort", entry.short_title),
        ("venue", entry.venue),
        ("tocEyebrow", "Sommaire" if entry.french else "Outline"),
    ]
    return "\n".join([CONFIG_START, *_config_lines(values, 10), CONFIG_END])


def _replace_block(source: str, start: str, end: str, rendered: str) -> str:
    if start not in source or end not in source:
        raise ValueError(f"generated {re.search(r'[A-Z_]+_META', start)[0]} markers missing")
    return re.sub(re.escape(start) + r".*?" + re.escape(end), lambda _: rendered,
                  source, count=1, flags=re.DOTALL)


def _set_sheet_format(source: str, poster: Poster) -> str:
    def attributes(match):
        tag = match.group()
        for name, value in (("data-size", poster.size), ("data-orientation", poster.orientation)):
            tag = re.sub(rf"""\s+{name}\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)""", "", tag, flags=re.I)
            tag = tag[:-1] + f' {name}="{value}">'
        return tag
    return re.sub(r"<body\b[^>]*>", attributes, source, count=1, flags=re.I)


def sync_html(source: str, entry: Entry, site: str) -> str:
    """The page with every generated part brought in line with its manifest entry."""
    source = re.sub(
        r"<html\s+lang=(['\"]).*?\1>",
        f'<html lang="{_esc(entry.language)}">',
        source,
        count=1,
        flags=re.IGNORECASE,
    )
    head, config = (HEAD_START, HEAD_END), (CONFIG_START, CONFIG_END)
    if isinstance(entry, Poster):
        source = _set_sheet_format(source, entry)
        head = (POSTER_HEAD_START, POSTER_HEAD_END)
        config = (POSTER_CONFIG_START, POSTER_CONFIG_END)
    source = _replace_block(source, *head, render_head(entry, site))
    return _replace_block(source, *config, render_config(entry))
