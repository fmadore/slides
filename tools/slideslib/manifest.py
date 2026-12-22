"""Validated talk and poster manifests shared by generators and audits.

A talk and a poster are the same record in two collections: `Entry` holds what
they share, and each subclass adds its own fields and says what they may hold.
"""
from __future__ import annotations

import datetime as dt
import json
import os
import re
from dataclasses import dataclass, field, replace
from typing import Any, ClassVar, Iterable
from urllib.parse import unquote, urlparse

REQUIRED_TEXT = (
    "slug", "date", "language", "event", "venue", "title",
    "shortTitle", "description",
)
POSTER_SIZES = {"a0", "a1"}
POSTER_ORIENTATIONS = {"portrait", "landscape"}
SLUG_RE = re.compile(r"^[0-9]{4}-[0-9]{2}-[0-9]{2}-[a-z0-9]+(?:-[a-z0-9]+)*$")
DOI_RE = re.compile(r"^10\.[0-9]{4,9}/[^\s\"<>]+$")
# A slide as the address bar names it: "7", "14/1" in a stack, or its id.
SLIDE_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9_-]*(?:/[0-9]+)?$")
LANG_RE = re.compile(r"^[a-z]{2}(?:-[A-Z]{2})?$")


class ManifestValidationError(ValueError):
    def __init__(self, errors: Iterable[str]):
        self.errors = list(errors)
        super().__init__("; ".join(self.errors))


@dataclass(frozen=True)
class Entry:
    COLLECTION: ClassVar[str]           # folder and manifest key
    NOUN: ClassVar[str]
    TITLE_KEY: ClassVar[str]            # manifest name of `own_title`
    PDF: ClassVar[str]                  # the export the deploy writes beside the page
    LINKS: ClassVar[tuple[str, ...]]    # optional fields kept in `optional`
    EXTRA: ClassVar[tuple[str, ...]]    # fields read by `parse_extra`

    slug: str
    date: str
    language: str
    event: str
    venue: str
    title: str
    short_title: str
    description: str
    presenters: tuple[str, ...]
    tags: tuple[str, ...] = ()
    own_title: str | None = None        # the page's title where it is longer than the catalogue's
    optional: dict[str, str] = field(default_factory=dict)

    @property
    def display_title(self) -> str:
        return self.own_title or self.title

    @property
    def french(self) -> bool:
        return self.language.startswith("fr")

    def canonical_url(self, site: str) -> str:
        return f"{site.rstrip('/')}/{self.COLLECTION}/{self.slug}/"

    def base_dict(self) -> dict[str, Any]:
        return {
            "slug": self.slug,
            "date": self.date,
            "language": self.language,
            "event": self.event,
            "venue": self.venue,
            "title": self.title,
            "shortTitle": self.short_title,
            "description": self.description,
            "presenters": list(self.presenters),
            "tags": list(self.tags),
        }

    def titles_and_links(self) -> dict[str, str]:
        return ({self.TITLE_KEY: self.own_title} if self.own_title else {}) | self.optional


@dataclass(frozen=True)
class Talk(Entry):
    COLLECTION = "talks"
    NOUN = "talk"
    TITLE_KEY = "deckTitle"
    PDF = "slides.pdf"
    LINKS = ("video", "paperUrl", "doi", "pdf", "eventUrl", "preview")
    EXTRA = ("durationMinutes", "zenodo")

    duration_minutes: int | None = None
    zenodo: bool = True                 # false keeps the talk off Zenodo (tools/zenodo.py)

    def to_dict(self) -> dict[str, Any]:
        value = self.base_dict() | self.titles_and_links()
        if self.duration_minutes is not None:
            value["durationMinutes"] = self.duration_minutes
        if not self.zenodo:
            value["zenodo"] = False
        return value

    @staticmethod
    def parse_extra(raw: dict, label: str, errors: list[str]) -> dict[str, Any]:
        duration = raw.get("durationMinutes")
        if duration is not None and (type(duration) is not int or duration <= 0):
            errors.append(f"{label}: durationMinutes must be a positive integer")
        zenodo = raw.get("zenodo", True)
        if type(zenodo) is not bool:
            errors.append(f"{label}: zenodo must be true or false")
        return {"duration_minutes": duration, "zenodo": zenodo}


@dataclass(frozen=True)
class Poster(Entry):
    COLLECTION = "posters"
    NOUN = "poster"
    TITLE_KEY = "posterTitle"
    PDF = "poster.pdf"
    LINKS = ("paperUrl", "doi", "pdf", "eventUrl", "slidesSlug")
    EXTRA = ("size", "orientation")

    size: str = "a0"
    orientation: str = "portrait"

    def to_dict(self) -> dict[str, Any]:
        return (self.base_dict() | {"size": self.size, "orientation": self.orientation}
                | self.titles_and_links())

    @staticmethod
    def parse_extra(raw: dict, label: str, errors: list[str]) -> dict[str, Any]:
        found = {}
        for name, allowed, default in (("size", POSTER_SIZES, "a0"),
                                       ("orientation", POSTER_ORIENTATIONS, "portrait")):
            value = raw.get(name, default)
            if not isinstance(value, str) or value.lower() not in allowed:
                errors.append(f"{label}: {name} must be one of {sorted(allowed)}")
                value = default
            found[name] = value.lower()
        return found


@dataclass(frozen=True)
class Manifest:
    KIND: ClassVar[type[Entry]]
    LABEL: ClassVar[str]

    site: str
    entries: tuple[Entry, ...]
    comment: str | None = None

    def to_dict(self) -> dict[str, Any]:
        value: dict[str, Any] = {} if self.comment is None else {"$comment": self.comment}
        value["site"] = self.site
        value[self.KIND.COLLECTION] = [entry.to_dict() for entry in self.entries]
        return value

    def with_entry(self, entry: Entry) -> "Manifest":
        entries = sorted((*self.entries, entry), key=lambda item: item.date, reverse=True)
        return replace(self, entries=tuple(entries))


class TalkManifest(Manifest):
    KIND = Talk
    LABEL = "manifest"

    @property
    def talks(self) -> tuple[Talk, ...]:
        return self.entries


class PosterManifest(Manifest):
    KIND = Poster
    LABEL = "poster manifest"

    @property
    def posters(self) -> tuple[Poster, ...]:
        return self.entries


def _valid_http_url(value: str) -> bool:
    if any(char.isspace() or ord(char) < 32 for char in value):
        return False
    try:
        parsed = urlparse(value)
        return (parsed.scheme in {"http", "https"} and bool(parsed.hostname)
                and parsed.port != 0 and not parsed.username and not parsed.password)
    except ValueError:
        return False


def _valid_asset_url(value: str) -> bool:
    """Allow http(s) and site-relative asset paths; reject active URL schemes."""
    if _valid_http_url(value):
        return True
    try:
        parsed = urlparse(value)
    except ValueError:
        return False
    return (not parsed.scheme and not parsed.netloc and not value.startswith("//")
            and bool(parsed.path) and "\\" not in value
            and not any(char.isspace() or ord(char) < 32 for char in value)
            and ".." not in unquote(parsed.path).split("/"))


def _is_text(value: Any) -> bool:
    return isinstance(value, str) and bool(value.strip())


def _parse_links(kind: type[Entry], raw: dict, label: str, errors: list[str]) -> dict[str, str]:
    links = {}
    for name in (kind.TITLE_KEY, *kind.LINKS):
        value = raw.get(name)
        if value is not None and not _is_text(value):
            errors.append(f"{label}: optional field {name!r} must be a non-empty string")
        elif value is None or name == kind.TITLE_KEY:
            continue
        elif name == "slidesSlug":
            if not SLUG_RE.fullmatch(value):
                errors.append(f"{label}: slidesSlug must be a dated lowercase hyphenated identifier")
        elif name == "doi":
            if not DOI_RE.fullmatch(value):
                errors.append(f"{label}: doi must be the bare identifier, e.g. 10.5281/zenodo.123456")
        elif name == "preview":
            if not SLIDE_RE.fullmatch(value):
                errors.append(f"{label}: preview must name a slide by its number in the address or its id")
        elif name == "pdf" and not _valid_asset_url(value):
            errors.append(f"{label}: pdf must be an http(s) URL or site-relative asset path")
        elif name != "pdf" and not _valid_http_url(value):
            errors.append(f"{label}: {name} must be an absolute http(s) URL")
        links[name] = value
    return links


def _parse_entry(kind: type[Entry], raw: dict, errors: list[str]) -> Entry | None:
    label = raw.get("slug") if isinstance(raw.get("slug"), str) else "?"
    unknown = set(raw) - {*REQUIRED_TEXT, kind.TITLE_KEY, *kind.LINKS, *kind.EXTRA, "presenters", "tags"}
    if unknown:
        errors.append(f"{label}: unknown field(s): " + ", ".join(sorted(unknown)))
    missing = [name for name in REQUIRED_TEXT if not _is_text(raw.get(name))]
    errors.extend(f"{label}: missing field {name!r}" for name in missing)

    slug, date, language = (raw[name] if isinstance(raw.get(name), str) else ""
                            for name in ("slug", "date", "language"))
    if slug and not SLUG_RE.fullmatch(slug):
        errors.append(f"{label}: slug must be a dated lowercase hyphenated identifier")
    if date:
        try:
            dt.date.fromisoformat(date)
        except ValueError:
            errors.append(f"{label}: date must be a valid YYYY-MM-DD date")
        else:
            if slug and not slug.startswith(date + "-"):
                errors.append(f"{label}: slug must begin with its date")
    if language and not LANG_RE.fullmatch(language):
        errors.append(f"{label}: language must be a two-letter code")

    presenters = raw.get("presenters")
    if not isinstance(presenters, list) or not presenters or not all(map(_is_text, presenters)):
        errors.append(f"{label}: field 'presenters' must be a non-empty string list")
        presenters = []
    tags = raw.get("tags", [])
    if not isinstance(tags, list) or not all(map(_is_text, tags)):
        errors.append(f"{label}: field 'tags' must be a string list")
        tags = []
    optional = _parse_links(kind, raw, label, errors)
    extra = kind.parse_extra(raw, label, errors)
    if missing or not presenters:
        return None
    return kind(
        slug=slug,
        date=date,
        language=language,
        event=raw["event"],
        venue=raw["venue"],
        title=raw["title"],
        short_title=raw["shortTitle"],
        description=raw["description"],
        presenters=tuple(item.strip() for item in presenters),
        tags=tuple(item.strip() for item in tags),
        own_title=raw.get(kind.TITLE_KEY),
        optional=optional,
        **extra,
    )


def _parse(model: type[Manifest], data: Any) -> Manifest:
    kind, key = model.KIND, model.KIND.COLLECTION
    errors: list[str] = []
    if not isinstance(data, dict):
        raise ManifestValidationError([f"{model.LABEL} root must be a JSON object"])
    unknown = set(data) - {"$comment", "site", key}
    if unknown:
        errors.append(f"unknown {model.LABEL} field(s): " + ", ".join(sorted(unknown)))
    if "$comment" in data and not isinstance(data["$comment"], str):
        errors.append("field '$comment' must be a string")

    site = data.get("site")
    if not _is_text(site):
        errors.append("missing field 'site'")
        site = ""
    elif not _valid_http_url(site):
        errors.append("site must be an absolute http(s) URL")

    rows = data.get(key)
    if not isinstance(rows, list):
        errors.append(f"field {key!r} must be a list")
        rows = []
    entries, slugs = [], []
    for index, raw in enumerate(rows):
        if not isinstance(raw, dict):
            errors.append(f"{kind.NOUN} #{index + 1}: entry must be an object")
            continue
        if isinstance(raw.get("slug"), str) and raw["slug"]:
            slugs.append(raw["slug"])
        entry = _parse_entry(kind, raw, errors)
        if entry is not None:
            entries.append(entry)

    if len(slugs) != len(set(slugs)):
        errors.append(f"duplicate slugs in {model.LABEL}")
    dates = [entry.date for entry in entries]
    if dates != sorted(dates, reverse=True):
        errors.append(f"{key} must be sorted newest first")
    if errors:
        raise ManifestValidationError(errors)
    return model(site.rstrip("/"), tuple(entries), data.get("$comment"))


def _load(model: type[Manifest], path: str | os.PathLike[str]) -> Manifest:
    try:
        with open(path, encoding="utf-8") as handle:
            data = json.load(handle)
    except (OSError, json.JSONDecodeError) as exc:
        raise ManifestValidationError([f"unreadable {model.LABEL}: {exc}"]) from exc
    return _parse(model, data)


def parse_manifest(data: Any) -> TalkManifest:
    return _parse(TalkManifest, data)


def parse_poster_manifest(data: Any) -> PosterManifest:
    return _parse(PosterManifest, data)


def load_manifest(path: str | os.PathLike[str]) -> TalkManifest:
    return _load(TalkManifest, path)


def load_poster_manifest(path: str | os.PathLike[str]) -> PosterManifest:
    return _load(PosterManifest, path)


def validate(manifest: Manifest) -> None:
    """Raise what loading this manifest from disk would raise."""
    _parse(type(manifest), manifest.to_dict())


def manifest_text(manifest: Manifest) -> str:
    return json.dumps(manifest.to_dict(), ensure_ascii=False, indent=2) + "\n"
