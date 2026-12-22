"""How to cite one talk or poster: a formatted reference and its BibTeX."""
from __future__ import annotations

import re
import unicodedata
from html import escape

from .manifest import Entry, Poster

MONTHS = {
    "en": ("January", "February", "March", "April", "May", "June", "July", "August",
           "September", "October", "November", "December"),
    "fr": ("janvier", "février", "mars", "avril", "mai", "juin", "juillet", "août",
           "septembre", "octobre", "novembre", "décembre"),
}
BIBTEX_MONTHS = ("jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec")
KINDS = {("en", False): "Presentation", ("en", True): "Poster",
         ("fr", False): "Communication", ("fr", True): "Affiche"}
# Words that open a title without telling it apart from another.
SMALL_WORDS = {"a", "an", "the", "le", "la", "les", "l", "un", "une", "des", "du", "de", "its"}
BIBTEX_ESCAPES = {"\\": r"\textbackslash{}", "{": r"\{", "}": r"\}", "&": r"\&", "%": r"\%",
                  "$": r"\$", "#": r"\#", "_": r"\_", "~": r"\textasciitilde{}", "^": r"\textasciicircum{}"}


def _language(entry: Entry) -> str:
    return "fr" if entry.french else "en"


def kind(entry: Entry) -> str:
    return KINDS[_language(entry), isinstance(entry, Poster)]


def date_text(entry: Entry) -> str:
    year, month, day = (int(part) for part in entry.date.split("-"))
    ordinal = "1er" if entry.french and day == 1 else str(day)
    return f"{ordinal} {MONTHS[_language(entry)][month - 1]} {year}"


def link(entry: Entry, site: str) -> str:
    """The address to cite: the DOI once there is one, else the page."""
    doi = entry.optional.get("doi")
    return f"https://doi.org/{doi}" if doi else entry.canonical_url(site)


def split_name(name: str) -> tuple[str, str]:
    """(given names, family name); the family name is the last word."""
    given, _, family = name.strip().rpartition(" ")
    return given, family


def inverted(name: str) -> str:
    given, family = split_name(name)
    return f"{family}, {given}" if given else family


def authors(entry: Entry) -> str:
    """Bibliography order: only the first name is inverted."""
    first, *others = entry.presenters
    names = [inverted(first), *others]
    if len(names) == 1:
        return names[0]
    last = " et " if entry.french else ", and "
    return ", ".join(names[:-1]) + last + names[-1]


def quoted(entry: Entry) -> str:
    """The title in the quotation marks of its language, with its own inside."""
    title = entry.display_title
    if entry.french:
        inner = re.sub(r"«\s*(.*?)\s*»", r"“\1”", title)
        return f"«\u00a0{inner}\u00a0»."
    inner = title.replace("“", "‘").replace("”", "’")
    return f"“{inner}{'' if inner[-1] in '.?!' else '.'}”"


def place(entry: Entry) -> str:
    return entry.event.replace(" · ", ", ")


def reference(entry: Entry, site: str) -> str:
    """Chicago bibliography style, for a presentation or a poster."""
    names = authors(entry)
    return (f"{names}{'' if names.endswith('.') else '.'} {quoted(entry)} "
            f"{kind(entry)}, {place(entry)}, {date_text(entry)}. {link(entry, site)}.")


def reference_html(entry: Entry, site: str) -> str:
    url = link(entry, site)
    return escape(reference(entry, site)).replace(escape(url), f'<a href="{escape(url, quote=True)}">{escape(url)}</a>')


def _ascii(text: str) -> str:
    folded = unicodedata.normalize("NFD", text)
    return re.sub(r"[^a-z0-9]", "", "".join(c for c in folded if not unicodedata.combining(c)).lower())


def bibtex_key(entry: Entry) -> str:
    words = [_ascii(word) for word in re.split(r"[\W_]+", entry.title)]
    word = next((word for word in words if word and word not in SMALL_WORDS), "talk")
    suffix = "poster" if isinstance(entry, Poster) else ""
    return f"{_ascii(split_name(entry.presenters[0])[1])}{entry.date[:4]}{word}{suffix}"


def _tex(text: str) -> str:
    return "".join(BIBTEX_ESCAPES.get(char, char) for char in text)


def bibtex(entry: Entry, site: str) -> str:
    year, month, _ = entry.date.split("-")
    fields = [
        ("author", " and ".join(_tex(inverted(name)) for name in entry.presenters)),
        # Double braces keep the capitals of names and acronyms.
        ("title", "{" + _tex(entry.display_title) + "}"),
        ("howpublished", _tex(f"{kind(entry)}, {place(entry)}, {date_text(entry)}")),
        ("year", year),
        ("month", BIBTEX_MONTHS[int(month) - 1]),
        ("language", "french" if entry.french else "english"),
    ]
    if entry.optional.get("doi"):
        fields.append(("doi", entry.optional["doi"]))
    fields.append(("url", link(entry, site)))
    lines = [f"  {name:<12} = " + (value if name == "month" else "{" + value + "}") + ","
             for name, value in fields]
    return "\n".join([f"@misc{{{bibtex_key(entry)},", *lines, "}"])
