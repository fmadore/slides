#!/usr/bin/env python3
"""Build the publishable copy of the site: allowlisted files, speaker notes
stripped.

GitHub Pages would otherwise serve the repo as-is, exposing every speaker
note (via the `S` speaker view and view-source) along with development-only
files. This builds the artifact from an explicit ALLOWLIST — the live site,
not a near-complete copy of the repository:

  index.html · CNAME · .nojekyll · shared/ · talks/<slug>/  (non-underscored)

and strips notes from every copied HTML file. Four forms are removed:

  • <aside class="notes"> … </aside>       — any quoting style, any position
    of "notes" in the class list, any case, attributes across several lines
  • a data-notes="…" attribute on any element   (reveal's attribute form)
  • a `Note:` block inside a <textarea data-template>   (Markdown slides)
  • the reveal notes-plugin <script> tag (the plugin file is not copied)

Authoring comments go too: every HTML comment (a slide cut for time is often
commented out with its notes inside), and the comments in our own CSS and
JavaScript (slideslib/comments.py). Licence comments and the checksummed
files of shared/vendor-manifest.json are published as they are.

After writing, the build re-scans its own output and fails loudly if any
note block or HTML comment survived. Your repo keeps both — only the
published copy is stripped. (The source repository is public, so notes remain
readable on GitHub; truly confidential notes must live outside this repository.)

Usage:
  python3 tools/strip-notes.py <dest>          # build CWD → <dest>
  python3 tools/strip-notes.py <src> <dest>
"""
import os
import argparse
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from slideslib.publisher import build


def main(argv):
    ap = argparse.ArgumentParser(description=__doc__.splitlines()[0], usage="%(prog)s [-h] [src] dest")
    ap.add_argument("paths", nargs="+", metavar="path", help="the folder to build, after the repository if not this one")
    paths = ap.parse_args(argv).paths
    if len(paths) > 2:
        ap.error("expected [src] dest")
    src, dest = [".", *paths][-2:]

    counts = build(src, dest)
    print(f"published to {dest!r}: stripped {counts['aside']} <aside class=notes>, "
          f"{counts['attr']} data-notes attribute(s), {counts['note']} Markdown Note: block(s), "
          f"{counts['plugin']} notes-plugin tag(s) and {counts['comment']} HTML comment(s) across {counts['files']} file(s)")


if __name__ == "__main__":
    main(sys.argv[1:])
