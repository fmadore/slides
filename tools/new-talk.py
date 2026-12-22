#!/usr/bin/env python3
"""Scaffold a new talk from the minimal starter.

    python3 tools/new-talk.py \
      --date 2026-09-01 \
      --place bayreuth \
      --title "My talk" \
      --venue "Conference · Bayreuth" \
      --lang en

Add --brand zmo to start from the ZMO (Leibniz-Zentrum Moderner Orient)
starter instead; without it the deck is the Bayreuth house deck.

It validates and stages the complete deck before updating talks/talks.json,
then regenerates the landing page and sitemap. By default it also writes an
assets/qr-slides.png pointing at the canonical URL. Use --dry-run to validate
without changing the repository or --no-qr to omit the QR markup and asset.
"""
import argparse
import re
import sys
from pathlib import Path

TOOLS = Path(__file__).resolve().parent
if str(TOOLS) not in sys.path:
    sys.path.insert(0, str(TOOLS))

from slideslib.manifest import ManifestValidationError, Talk, load_manifest
from slideslib.metadata import OWNER
from slideslib.scaffold import (ScaffoldError, add_arguments, entry_fields, human_date,
                                is_owner_alone, replace_once, scaffold, text)

ROOT = Path(__file__).resolve().parent.parent
TEMPLATE = ROOT / "talks" / "_template"
# Brand starters beside the default Bayreuth one: --brand NAME copies
# talks/<folder>. Each must carry the same cover strings the default does.
BRAND_TEMPLATES = {"zmo": "_template-zmo"}
MANIFEST = ROOT / "talks" / "talks.json"

BYLINE = re.compile(r'<div class="byline">(.*?)</div>', re.S)


def omit_qr_markup(source):
    return re.sub(
        r"\n[ \t]*(?:<!--[^\n]*QR[^\n]*-->\s*)?"
        r"<div class=\"slides-qr[^\"]*\">.*?</div>",
        "",
        source,
        flags=re.DOTALL,
    )


def write_bylines(source, talk):
    """Name every presenter, on the cover and on the closing slide.

    The starter's role and affiliation are the owner's: nobody else may
    inherit them, so a co-presenter starts with a name alone.
    """
    def byline(match):
        own = match[1].strip()
        people = [own if name == OWNER["name"] else f'<span class="name">{text(name)}</span>'
                  for name in talk.presenters]
        if len(people) == 1:
            return f'<div class="byline">\n        {people[0]}\n      </div>'
        return ('<div class="byline authors">\n'
                + "\n".join('        <div class="author">\n          ' + person.replace("\n", "\n  ")
                            + "\n        </div>" for person in people)
                + "\n      </div>")

    if not BYLINE.search(source):
        raise ScaffoldError("template drift: no byline found")
    return source if is_owner_alone(talk) else BYLINE.sub(byline, source)


def fill_cover(source, talk):
    source = replace_once(source, '<p class="eyebrow">Event · Place, DD Month YYYY</p>',
                          f'<p class="eyebrow">{text(talk.event)} · {human_date(talk)}</p>', "cover event line")
    source = replace_once(source, "<h1>Talk title</h1>", f"<h1>{text(talk.title)}</h1>", "cover title")
    source = replace_once(source, '<p class="subtitle">A one-line description of the talk.</p>',
                          f'<p class="subtitle">{text(talk.description)}</p>', "cover description")
    return write_bylines(source, talk)


def main(argv=None):
    # The closing summary prints "→"; a cp1252 Windows console cannot encode it
    # and crashed after a scaffold that had already succeeded.
    if hasattr(sys.stdout, "reconfigure"):
        sys.stdout.reconfigure(errors="replace")
    ap = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    add_arguments(ap, footer_label="footer label")
    ap.add_argument("--brand", default="bayreuth", choices=["bayreuth", *BRAND_TEMPLATES],
                    help="starter to copy: the Bayreuth house deck (default) or a brand skin")
    args = ap.parse_args(argv)
    try:
        talk = Talk(**entry_fields(args, describe=lambda title, event: title))

        def fill(source):
            source = fill_cover(source, talk)
            return omit_qr_markup(source) if args.no_qr else source

        url = scaffold(ROOT, MANIFEST, load_manifest(MANIFEST), talk,
                       ROOT / "talks" / BRAND_TEMPLATES[args.brand] if args.brand in BRAND_TEMPLATES else TEMPLATE,
                       fill, qr_asset="qr-slides.png", with_qr=not args.no_qr, dry_run=args.dry_run)
    except (ScaffoldError, ManifestValidationError) as exc:
        ap.error(str(exc))
    slug = talk.slug
    if args.dry_run:
        print(f"validated talks/{slug}/ (dry run; no files changed)\n  canonical URL: {url}")
        return 0

    qr_note = ("QR markup and asset omitted (--no-qr)" if args.no_qr else
               f"QR code written: talks/{slug}/assets/qr-slides.png → {url}")
    byline_note = "" if is_owner_alone(talk) else (
        "\n     Add each co-presenter's role and affiliation to both bylines (cover and closing).")
    print(f"""
created talks/{slug}/
  registered in talks/talks.json and the landing page was regenerated
  {qr_note}

next steps:
  1. Edit talks/{slug}/index.html — the slides and speaker notes.{byline_note}
  2. Preview:  python3 serve-deck.py   →  http://localhost:8742/talks/{slug}/
     (append ?check to see auto-fit / overflow diagnostics)
  3. Validate: npm run validate
  4. Commit and push — the Pages workflow publishes {url}
""")
    return 0


if __name__ == "__main__":
    sys.exit(main())
