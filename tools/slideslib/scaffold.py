"""What new-talk.py and new-poster.py share: one validated, all-or-nothing scaffold.

Nothing in the repository changes until the entry has passed the manifest's own
validation and the page is complete in a staging folder. Whatever fails after
that, the manifest and every generated file go back to what they were.
"""
from __future__ import annotations

import datetime
import html
import re
import shutil
import subprocess
import sys
import tempfile
import unicodedata
from pathlib import Path
from typing import Callable

from .files import atomic_write, restore, snapshot
from .manifest import Entry, Manifest, manifest_text, validate
from .metadata import OWNER, sync_html

MONTHS = {
    "en": ("January", "February", "March", "April", "May", "June",
           "July", "August", "September", "October", "November", "December"),
    "fr": ("janvier", "février", "mars", "avril", "mai", "juin",
           "juillet", "août", "septembre", "octobre", "novembre", "décembre"),
}


class ScaffoldError(ValueError):
    """A request that cannot be met; nothing has been changed."""


def slugify(text, max_words=5):
    text = unicodedata.normalize("NFKD", text).encode("ascii", "ignore").decode()
    return "-".join(re.findall(r"[a-z0-9]+", text.lower())[:max_words])


def format_human_date(value, language):
    return f"{value.day} {MONTHS.get(language, MONTHS['en'])[value.month - 1]} {value.year}"


def text(value):
    return html.escape(value, quote=False)


def replace_once(source, old, new, label):
    count = source.count(old)
    if count != 1:
        raise ScaffoldError(f"template drift: expected one {label}, found {count}")
    return source.replace(old, new, 1)


def add_arguments(parser, *, footer_label):
    """The options that describe an entry, the same for both collections."""
    parser.add_argument("--date", required=True, help="YYYY-MM-DD")
    parser.add_argument("--place", required=True, help="city, used in the slug (e.g. hong-kong)")
    parser.add_argument("--title", required=True)
    parser.add_argument("--venue", default="", help='e.g. "Conference · City · 1 September 2026"')
    parser.add_argument("--lang", default="en", choices=["en", "fr"])
    parser.add_argument("--event", default="", help='landing-page event line, e.g. "Conference · City"')
    parser.add_argument("--short-title", default="", help=f"{footer_label} (defaults to --title)")
    parser.add_argument("--desc", default="", help="one-line description for the landing page")
    parser.add_argument("--presenters", default=OWNER["name"],
                        help='comma-separated, e.g. "A. Author, B. Author"')
    parser.add_argument("--tags", default="", help="comma-separated subject tags")
    parser.add_argument("--no-qr", action="store_true",
                        help="omit QR markup and do not require qrcode[pil]")
    parser.add_argument("--dry-run", action="store_true",
                        help="validate and stage without changing the repository")


def _listed(value):
    return tuple(item.strip() for item in value.split(",") if item.strip())


def entry_fields(args, *, describe: Callable[[str, str], str]) -> dict:
    """The Entry arguments the options stand for, defaults filled in.

    A blank option counts as one that was not given.
    """
    try:
        date = datetime.date.fromisoformat(args.date)
    except ValueError:
        date = None
    # fromisoformat also reads 20260901 and 2026-W36-2; a slug starts with the
    # one form the manifest accepts.
    if date is None or date.isoformat() != args.date:
        raise ScaffoldError(f"--date {args.date!r} is not a valid YYYY-MM-DD date")
    place, title = slugify(args.place, 2), slugify(args.title)
    if not place:
        raise ScaffoldError("--place must contain at least one letter or number")
    if not title:
        raise ScaffoldError("--title must contain at least one letter or number")
    presenters = _listed(args.presenters)
    if not presenters:
        raise ScaffoldError("--presenters must contain at least one name")
    name = args.title.strip()
    event = args.event.strip() or args.venue.strip() or args.place.strip().title()
    return dict(
        slug=f"{args.date}-{place}-{title}",
        date=args.date,
        language=args.lang,
        event=event,
        venue=args.venue.strip() or f"{event} · {format_human_date(date, args.lang)}",
        title=name,
        short_title=args.short_title.strip() or name,
        description=args.desc.strip() or describe(name, event),
        presenters=presenters,
        tags=_listed(args.tags),
    )


def human_date(entry: Entry) -> str:
    return format_human_date(datetime.date.fromisoformat(entry.date), entry.language)


def is_owner_alone(entry: Entry) -> bool:
    return entry.presenters == (OWNER["name"],)


def require_qr():
    try:
        import qrcode  # noqa: F401 — fail before any repository mutation
    except ImportError:
        raise ScaffoldError(
            "QR generation requires qrcode[pil]; run "
            f"{sys.executable} -m pip install -r requirements-dev.txt, or use --no-qr") from None


def write_qr(path, url):
    import qrcode
    from qrcode.constants import ERROR_CORRECT_M

    qr = qrcode.QRCode(error_correction=ERROR_CORRECT_M, box_size=12, border=2)
    qr.add_data(url)
    qr.make(fit=True)
    qr.make_image(fill_color="black", back_color="white").save(path)


def _generated_files(root: Path):
    """Every file build-index.py may write, whether or not it exists yet."""
    yield from (root / "index.html", root / "sitemap.xml", root / "search.json")
    for collection in ("talks", "posters"):
        folder = root / collection
        for page in sorted(folder.iterdir()) if folder.is_dir() else ():
            if page.is_dir() and not page.name.startswith((".", "_")):
                yield from (page / "index.html", page / "read.html")


def scaffold(root: Path, manifest_path: Path, manifest: Manifest, entry: Entry, template: Path,
             fill: Callable[[str], str], *, qr_asset: str, with_qr: bool, dry_run: bool) -> str:
    """Stage the page, register it and rebuild the catalogue; return its URL.

    `fill` turns the starter's index.html into this entry's; the generated
    metadata is synced after it. `qr_asset` is the starter's placeholder code,
    replaced by one for this page or, without `with_qr`, dropped.
    """
    collection = root / entry.COLLECTION
    destination = collection / entry.slug
    if destination.exists():
        raise ScaffoldError(f"{entry.COLLECTION}/{entry.slug} already exists — refusing to overwrite it")
    if any(item.slug == entry.slug for item in manifest.entries):
        raise ScaffoldError(f"{entry.COLLECTION}/{entry.COLLECTION}.json already contains {entry.slug!r}")
    updated = manifest.with_entry(entry)
    validate(updated)
    if with_qr:
        require_qr()
    url = entry.canonical_url(manifest.site)

    with tempfile.TemporaryDirectory(prefix="_new-", dir=collection) as temporary:
        staged = Path(temporary) / entry.slug
        shutil.copytree(template, staged)
        page = staged / "index.html"
        source = sync_html(fill(page.read_text(encoding="utf-8")), entry, manifest.site)
        if with_qr:
            write_qr(staged / "assets" / qr_asset, url)
        else:
            (staged / "assets" / qr_asset).unlink(missing_ok=True)
        page.write_text(source, encoding="utf-8", newline="\n")
        if dry_run:
            return url

        before = snapshot((manifest_path, *_generated_files(root)))
        try:
            staged.replace(destination)
            atomic_write(manifest_path, manifest_text(updated))
            subprocess.run([sys.executable, str(root / "tools" / "build-index.py")], cwd=root, check=True)
        except BaseException:
            restore(before)
            shutil.rmtree(destination, ignore_errors=True)
            raise
    return url
