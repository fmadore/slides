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
import re
import sys
from pathlib import Path

TOOLS = Path(__file__).resolve().parent
if str(TOOLS) not in sys.path:
    sys.path.insert(0, str(TOOLS))

from slideslib.manifest import (
    POSTER_ORIENTATIONS,
    POSTER_SIZES,
    ManifestValidationError,
    Poster,
    load_manifest,
    load_poster_manifest,
)
from slideslib.scaffold import (ScaffoldError, add_arguments, entry_fields, is_owner_alone,
                                replace_once, scaffold, text)

ROOT = Path(__file__).resolve().parent.parent
TEMPLATE = ROOT / "posters" / "_template"
MANIFEST = ROOT / "posters" / "posters.json"

AFFILIATION = '\n      <p class="affiliation">Africa Multiple Cluster of Excellence · University of Bayreuth</p>'


def omit_poster_qr_markup(source):
    return re.sub(
        r"\n[ \t]*<div class=\"poster-qr\">.*?</div>\s*</div>",
        "\n      </div>",
        source,
        count=1,
        flags=re.DOTALL,
    )


def fill_head(source, poster):
    source = replace_once(source, '<p class="poster-eyebrow">Conference · City · Date</p>',
                          f'<p class="poster-eyebrow">{text(poster.venue)}</p>', "eyebrow")
    source = replace_once(source, "<h1>Poster title</h1>", f"<h1>{text(poster.title)}</h1>", "title")
    source = replace_once(source, '<p class="names">Frédérick Madore</p>',
                          f'<p class="names">{text(", ".join(poster.presenters))}</p>', "authors")
    # The starter's affiliation is the owner's; printed under other names it
    # would be a claim about them.
    return source if is_owner_alone(poster) else replace_once(source, AFFILIATION, "", "affiliation")


def main(argv=None):
    if hasattr(sys.stdout, "reconfigure"):
        sys.stdout.reconfigure(errors="replace")
    ap = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    add_arguments(ap, footer_label="toolbar label")
    ap.add_argument("--size", default="a0", choices=sorted(POSTER_SIZES), help="paper size (a0 or a1)")
    ap.add_argument("--orientation", default="portrait", choices=sorted(POSTER_ORIENTATIONS),
                    help="paper orientation (portrait or landscape)")
    ap.add_argument("--slides-slug", default="", help="optional companion slide deck slug under talks/")
    args = ap.parse_args(argv)
    companion = args.slides_slug.strip()
    try:
        poster = Poster(**entry_fields(args, describe=lambda title, event: f"Academic poster presented at {event}."),
                        size=args.size, orientation=args.orientation,
                        optional={"slidesSlug": companion} if companion else {})
        talks = load_manifest(ROOT / "talks" / "talks.json").talks
        if companion and companion not in {talk.slug for talk in talks}:
            raise ScaffoldError("--slides-slug must name a published companion talk")

        def fill(source):
            source = fill_head(source, poster)
            return omit_poster_qr_markup(source) if args.no_qr else source

        scaffold(ROOT, MANIFEST, load_poster_manifest(MANIFEST), poster, TEMPLATE, fill,
                 qr_asset="qr-poster.png", with_qr=not args.no_qr, dry_run=args.dry_run)
    except (ScaffoldError, ManifestValidationError) as exc:
        ap.error(str(exc))
    done = "dry-run ok →" if args.dry_run else "created"
    print(f"{done} posters/{poster.slug}/ ({args.size.upper()} {args.orientation})")
    if not is_owner_alone(poster):
        print("  add each presenter's affiliation under the names")
    return 0


if __name__ == "__main__":
    sys.exit(main())
