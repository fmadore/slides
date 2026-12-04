"""Render and synchronise the machine-owned metadata in a poster HTML page."""
from __future__ import annotations

import html
import json
import re
from urllib.parse import urlparse

from .deck_metadata import OWNER, _person, title_author_label
from .manifest import Poster

POSTER_HEAD_START = "  <!-- POSTER_META:START (generated from posters/posters.json) -->"
POSTER_HEAD_END = "  <!-- POSTER_META:END -->"
POSTER_CONFIG_START = "    // POSTER_CONFIG_META:START (generated from posters/posters.json)"
POSTER_CONFIG_END = "    // POSTER_CONFIG_META:END"


def _esc(value: str) -> str:
    return html.escape(value, quote=True)


def _json_script(value) -> str:
    return json.dumps(value, ensure_ascii=False).replace("</", "<\\/")


def poster_pdf_href(poster: Poster) -> str:
    override = poster.optional.get("pdf")
    if not override:
        return "poster.pdf"
    return override if urlparse(override).scheme else "../../" + override.lstrip("/")


def poster_pdf_url(poster: Poster, site: str) -> str:
    override = poster.optional.get("pdf")
    if override:
        if urlparse(override).scheme in {"http", "https"}:
            return override
        return f"{site.rstrip('/')}/{override.lstrip('/')}"
    return poster.canonical_url(site) + "poster.pdf"


def render_poster_citation(poster: Poster, site: str) -> list[str]:
    lines = [f'  <meta name="citation_title" content="{_esc(poster.display_title)}">']
    lines += [f'  <meta name="citation_author" content="{_esc(name)}">' for name in poster.presenters]
    lines += [
        f'  <meta name="citation_publication_date" content="{poster.date.replace("-", "/")}">',
        f'  <meta name="citation_conference_title" content="{_esc(poster.event)}">',
        f'  <meta name="citation_language" content="{_esc(poster.language)}">',
        f'  <meta name="citation_pdf_url" content="{_esc(poster_pdf_url(poster, site))}">',
    ]
    lines += [f'  <meta name="citation_keywords" content="{_esc(tag)}">' for tag in poster.tags]
    return lines


def render_poster_head(poster: Poster, site: str) -> str:
    url = poster.canonical_url(site)
    locale = "fr_FR" if poster.language.startswith("fr") else "en_US"
    author_label = title_author_label(poster.presenters)
    authors = [_person(presenter) for presenter in poster.presenters]
    cover_alt = (f"Poster : {poster.display_title}"
                 if poster.language.startswith("fr")
                 else f"Poster: {poster.display_title}")
    event = {"@type": "Event", "name": poster.event, "startDate": poster.date}
    if poster.optional.get("eventUrl"):
        event["url"] = poster.optional["eventUrl"]
    structured = {
        "@context": "https://schema.org",
        "@type": "Poster",
        "name": poster.title,
        "description": poster.description,
        "url": url,
        "inLanguage": poster.language,
        "datePublished": poster.date,
        "author": authors,
        "keywords": ", ".join(poster.tags),
        "image": f"{url}social-card.png",
        "encoding": {
            "@type": "MediaObject",
            "contentUrl": poster_pdf_url(poster, site),
            "encodingFormat": "application/pdf",
        },
        "publisher": _person(OWNER["name"]),
        "releasedEvent": event,
    }
    return "\n".join([
        POSTER_HEAD_START,
        f"  <title>{_esc(poster.title)} — {_esc(author_label)}</title>",
        f'  <meta name="description" content="{_esc(poster.description)}">',
        f'  <link rel="canonical" href="{_esc(url)}">',
        '  <meta property="og:type" content="article">',
        '  <meta property="og:site_name" content="Slides — Frédérick Madore">',
        f'  <meta property="og:title" content="{_esc(poster.title)}">',
        f'  <meta property="og:description" content="{_esc(poster.description)}">',
        f'  <meta property="og:url" content="{_esc(url)}">',
        f'  <meta property="og:image" content="{_esc(url)}social-card.png">',
        '  <meta property="og:image:width" content="1280">',
        '  <meta property="og:image:height" content="720">',
        f'  <meta property="og:image:alt" content="{_esc(cover_alt)}">',
        f'  <meta property="og:locale" content="{locale}">',
        '  <meta name="twitter:card" content="summary_large_image">',
        f'  <script type="application/ld+json">{_json_script(structured)}</script>',
        f'  <meta name="author" content="{_esc(", ".join(poster.presenters))}">',
        *render_poster_citation(poster, site),
        POSTER_HEAD_END,
    ])


def render_poster_config(poster: Poster) -> str:
    values = [
        ("title", poster.display_title),
        ("shortTitle", poster.short_title),
        ("venue", poster.venue),
        ("pdfUrl", poster_pdf_href(poster)),
    ]
    slides_slug = poster.optional.get("slidesSlug")
    if slides_slug:
        values.append(("slidesUrl", f"../../talks/{slides_slug}/"))
    lines = [POSTER_CONFIG_START]
    for key, value in values:
        lines.append(f"    {key}: {_json_script(value)},")
    lines.append(POSTER_CONFIG_END)
    return "\n".join(lines)


def sync_poster_html(source: str, poster: Poster, site: str) -> str:
    source = re.sub(
        r"<html\s+lang=(['\"]).*?\1>",
        f'<html lang="{_esc(poster.language)}">',
        source,
        count=1,
        flags=re.IGNORECASE,
    )
    def sheet_attributes(match):
        tag = match.group()
        for name, value in (("data-size", poster.size), ("data-orientation", poster.orientation)):
            tag = re.sub(rf"""\s+{name}\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)""", "", tag, flags=re.I)
            tag = tag[:-1] + f' {name}="{value}">'
        return tag

    source = re.sub(r"<body\b[^>]*>", sheet_attributes, source, count=1, flags=re.I)
    if POSTER_HEAD_START not in source or POSTER_HEAD_END not in source:
        raise ValueError("generated POSTER_META markers missing")
    source = re.sub(
        re.escape(POSTER_HEAD_START) + r".*?" + re.escape(POSTER_HEAD_END),
        lambda _: render_poster_head(poster, site),
        source,
        count=1,
        flags=re.DOTALL,
    )
    if POSTER_CONFIG_START not in source or POSTER_CONFIG_END not in source:
        raise ValueError("generated POSTER_CONFIG_META markers missing")
    return re.sub(
        re.escape(POSTER_CONFIG_START) + r".*?" + re.escape(POSTER_CONFIG_END),
        lambda _: render_poster_config(poster),
        source,
        count=1,
        flags=re.DOTALL,
    )
