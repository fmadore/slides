#!/usr/bin/env python3
"""Scaffold a new Bayreuth Broadsheet poster from posters/_template.

    python3 tools/new-poster.py \
      --date 2027-01-21 \
      --place hong-kong \
      --title "Defining Its Own Terms" \
      --venue "HKADH 2027 · Hong Kong · 21 January 2027" \
      --size a0 --orientation portrait

Validates and stages the complete poster before updating posters/posters.json,
then regenerates the landing page, sitemap and reading edition. Writes
assets/qr-poster.png pointing at the canonical URL unless --no-qr is given.
"""
import argparse
import datetime
import html as html_mod
import re
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path

TOOLS = Path(__file__).resolve().parent
if str(TOOLS) not in sys.path:
    sys.path.insert(0, str(TOOLS))

from slideslib.files import atomic_write
from slideslib.manifest import (
    Poster,
    POSTER_ORIENTATIONS,
    POSTER_SIZES,
    load_manifest,
    load_poster_manifest,
    parse_poster_manifest,
    ManifestValidationError,
    poster_manifest_text,
)
from slideslib.poster_metadata import sync_poster_html

# Reuse helpers from new-talk.py without duplicating logic.
import importlib.util

_new_talk_spec = importlib.util.spec_from_file_location("new_talk", TOOLS / "new-talk.py")
_new_talk = importlib.util.module_from_spec(_new_talk_spec)
_new_talk_spec.loader.exec_module(_new_talk)

ROOT = Path(__file__).resolve().parent.parent
TEMPLATE = ROOT / "posters" / "_template"
MANIFEST = ROOT / "posters" / "posters.json"


def omit_poster_qr_markup(source):
    return re.sub(
        r"\n[ \t]*<div class=\"poster-qr\">.*?</div>\s*</div>",
        "\n      </div>",
        source,
        count=1,
        flags=re.DOTALL,
    )


def main(argv=None):
    if hasattr(sys.stdout, "reconfigure"):
        sys.stdout.reconfigure(errors="replace")
    ap = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    ap.add_argument("--date", required=True, help="YYYY-MM-DD")
    ap.add_argument("--place", required=True, help="city, used in the slug (e.g. hong-kong)")
    ap.add_argument("--title", required=True)
    ap.add_argument("--venue", default="", help='eyebrow line, e.g. "Conference · City · 21 January 2027"')
    ap.add_argument("--lang", default="en", choices=["en", "fr"])
    ap.add_argument("--event", default="", help='landing-page event line, e.g. "Conference · City"')
    ap.add_argument("--short-title", default="", help="toolbar label (defaults to --title)")
    ap.add_argument("--desc", default="", help="one-line description for the landing page")
    ap.add_argument("--presenters", default="Frédérick Madore",
                    help='comma-separated, e.g. "A. Author, B. Author"')
    ap.add_argument("--tags", default="", help="comma-separated subject tags")
    ap.add_argument("--size", default="a0", choices=sorted(POSTER_SIZES), help="paper size (a0 or a1)")
    ap.add_argument("--orientation", default="portrait", choices=sorted(POSTER_ORIENTATIONS),
                    help="paper orientation (portrait or landscape)")
    ap.add_argument("--slides-slug", default="", help="optional companion slide deck slug under talks/")
    ap.add_argument("--no-qr", action="store_true", help="omit QR markup and do not require qrcode[pil]")
    ap.add_argument("--dry-run", action="store_true", help="validate and stage without changing the repository")
    args = ap.parse_args(argv)

    try:
        parsed_date = datetime.date.fromisoformat(args.date)
    except ValueError:
        sys.exit(f"error: --date must be YYYY-MM-DD, got {args.date!r}")

    place_slug = _new_talk.slugify(args.place, 2)
    title_slug = _new_talk.slugify(args.title, 5)
    if not place_slug or not title_slug:
        sys.exit("error: --place and --title must contain ASCII letters or digits")
    slug = f"{args.date}-{place_slug}-{title_slug}"
    dest = ROOT / "posters" / slug
    if dest.exists():
        sys.exit(f"error: {dest} already exists")

    manifest = load_poster_manifest(MANIFEST)
    if any(p.slug == slug for p in manifest.posters):
        sys.exit(f"error: {slug} is already in posters/posters.json")

    human_date = _new_talk.format_human_date(parsed_date, args.lang)
    event = args.event.strip() or f"{args.place.title()}"
    venue = args.venue.strip() or f"{event} · {human_date}"
    short_title = args.short_title.strip() or args.title.strip()
    desc = args.desc.strip() or f"Academic poster presented at {event}."
    presenters = tuple(p.strip() for p in args.presenters.split(",") if p.strip())
    if not presenters:
        sys.exit("error: --presenters must name at least one presenter")
    tags = tuple(t.strip() for t in args.tags.split(",") if t.strip())
    optional = {}
    if args.slides_slug.strip():
        optional["slidesSlug"] = args.slides_slug.strip()

    poster = Poster(
        slug=slug,
        date=args.date,
        language=args.lang,
        event=event,
        venue=venue,
        title=args.title.strip(),
        short_title=short_title,
        description=desc,
        presenters=presenters,
        tags=tags,
        size=args.size,
        orientation=args.orientation,
        optional=optional,
    )
    updated = manifest.with_poster(poster)
    try:
        parse_poster_manifest(updated.to_dict())
    except ManifestValidationError as exc:
        ap.error(str(exc))
    talks = load_manifest(ROOT / "talks" / "talks.json")
    if optional.get("slidesSlug") and optional["slidesSlug"] not in {talk.slug for talk in talks.talks}:
        ap.error("--slides-slug must name a published companion talk")
    url = poster.canonical_url(manifest.site)

    with tempfile.TemporaryDirectory(prefix="_new-poster-", dir=dest.parent) as tmp:
        stage = Path(tmp) / slug
        shutil.copytree(TEMPLATE, stage)
        index = stage / "index.html"
        source = index.read_text(encoding="utf-8")
        source = _new_talk.replace_once(
            source,
            'data-size="a0" data-orientation="portrait"',
            f'data-size="{args.size}" data-orientation="{args.orientation}"',
            "paper size attributes",
        )
        source = _new_talk.replace_once(
            source,
            "<p class=\"poster-eyebrow\">Conference · City · Date</p>",
            f"<p class=\"poster-eyebrow\">{html_mod.escape(venue)}</p>",
            "eyebrow",
        )
        source = _new_talk.replace_once(
            source,
            "<h1>Poster title</h1>",
            f"<h1>{html_mod.escape(poster.title)}</h1>",
            "title",
        )
        source = _new_talk.replace_once(
            source,
            "<p class=\"names\">Frédérick Madore</p>",
            f"<p class=\"names\">{html_mod.escape(', '.join(presenters))}</p>",
            "authors",
        )
        if args.no_qr:
            source = omit_poster_qr_markup(source)
            qr_file = stage / "assets" / "qr-poster.png"
            if qr_file.exists():
                qr_file.unlink()
        else:
            _new_talk.write_qr(stage / "assets" / "qr-poster.png", url)

        source = sync_poster_html(source, poster, manifest.site)
        index.write_text(source, encoding="utf-8")

        if args.dry_run:
            print(f"dry-run ok → posters/{slug}/ ({args.size.upper()} {args.orientation})")
            return 0

        generated = [MANIFEST, ROOT / "index.html", ROOT / "sitemap.xml"]
        for collection, entries in (("talks", talks.talks), ("posters", manifest.posters)):
            for item in entries:
                generated.extend(ROOT / collection / item.slug / name for name in ("index.html", "read.html"))
        backups = {path: path.read_bytes() if path.exists() else None for path in generated}
        stage.rename(dest)
        try:
            atomic_write(MANIFEST, poster_manifest_text(updated))
            subprocess.run([sys.executable, str(ROOT / "tools" / "build-index.py")], cwd=ROOT, check=True)
        except BaseException:
            for path, before in backups.items():
                if before is None:
                    path.unlink(missing_ok=True)
                elif not path.exists() or path.read_bytes() != before:
                    path.write_bytes(before)
            shutil.rmtree(dest)
            raise
    print(f"created posters/{slug}/ ({args.size.upper()} {args.orientation})")
    return 0


if __name__ == "__main__":
    sys.exit(main())
