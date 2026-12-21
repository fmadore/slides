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
published copy is stripped. (The source repository is public, so notes remain readable on
GitHub; truly confidential notes must live outside this repository.)

Usage:
  python3 tools/strip-notes.py <dest>          # build CWD → <dest>
  python3 tools/strip-notes.py <src> <dest>
"""
import os
import json
import shutil
import sys
import tempfile

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from slideslib.comments import strip_css, strip_js
from slideslib.notes import remaining_notes, strip_html_notes
from slideslib.publication import is_excluded, reference_errors

# What gets published (relative to the source root). Talk folders are added
# dynamically: every talks/<dir>/ that does not start with "_".
ALLOWLIST = ["index.html", "404.html", "robots.txt", "sitemap.xml",
             "CNAME", ".nojekyll", "shared"]


def strip_notes(html, counts):
    return strip_html_notes(html, counts)


def copy_tree(src, dest, relative=""):
    if os.path.islink(src):
        raise ValueError(f"refusing symlink in publication: {relative}")
    os.makedirs(dest, exist_ok=True)
    for name in sorted(os.listdir(src)):
        child_relative = os.path.join(relative, name)
        if is_excluded(child_relative):
            continue
        s, d = os.path.join(src, name), os.path.join(dest, name)
        if os.path.islink(s):
            raise ValueError(f"refusing symlink in publication: {child_relative}")
        if os.path.isdir(s):
            copy_tree(s, d, child_relative)
        else:
            shutil.copy2(s, d)


BUILD_MARKER = ".slides-build.json"


def within(path, parent):
    try:
        return os.path.commonpath([os.path.normcase(path), os.path.normcase(parent)]) == os.path.normcase(parent)
    except ValueError:
        return False


def build(src, dest):
    """Stage and verify before replacing an output owned by this builder."""
    src, dest = os.path.realpath(src), os.path.realpath(dest)
    inputs = [os.path.join(src, name) for name in ALLOWLIST + ["talks", "posters", "tools", ".git", "docs"]]
    if within(src, dest) or any(within(dest, path) or within(path, dest) for path in inputs):
        raise SystemExit(f"refusing destination {dest!r}: overlaps source inputs")
    if os.path.exists(dest):
        try:
            with open(os.path.join(dest, BUILD_MARKER), encoding="utf-8") as fh:
                owned = json.load(fh) == {"source": src}
        except (OSError, ValueError):
            owned = False
        if not owned:
            raise SystemExit(f"refusing destination {dest!r}: not a marked slides build; choose a new directory")
    parent = os.path.dirname(dest)
    os.makedirs(parent, exist_ok=True)
    stage = tempfile.mkdtemp(prefix=".slides-stage-", dir=parent)
    backup = None
    published = False
    try:
        counts = populate(src, stage)
        with open(os.path.join(stage, BUILD_MARKER), "w", encoding="utf-8") as fh:
            json.dump({"source": src}, fh)
        if os.path.exists(dest):
            backup = tempfile.mkdtemp(prefix=".slides-backup-", dir=parent)
            os.rmdir(backup)
            os.replace(dest, backup)
        try:
            os.replace(stage, dest)
            published = True
        except OSError:
            if backup:
                os.replace(backup, dest)
                backup = None
            raise
        return counts
    finally:
        # Both paths were allocated by mkdtemp directly under this parent.
        # Preserve the old build if restoring it also fails (e.g. a file lock).
        for owned_path in (stage, backup if published else None):
            if owned_path and within(os.path.realpath(owned_path), parent) and os.path.isdir(owned_path):
                shutil.rmtree(owned_path)


def vendored_files(src):
    """Published paths whose bytes shared/vendor-manifest.json vouches for."""
    try:
        with open(os.path.join(src, "shared", "vendor-manifest.json"), encoding="utf-8") as fh:
            manifest = json.load(fh)
    except FileNotFoundError:
        return set()
    return {os.path.join("shared", *name.split("/")) for entry in manifest.values()
            for name in entry.get("files") or [entry.get("file")] if name}


def populate(src, dest):
    """Populate a fresh, owned staging directory."""

    entries = list(ALLOWLIST)
    for collection in ("talks", "posters"):
        col_dir = os.path.join(src, collection)
        if os.path.isdir(col_dir):
            for d in sorted(os.listdir(col_dir)):
                if not d.startswith("_") and os.path.isdir(os.path.join(col_dir, d)):
                    entries.append(os.path.join(collection, d))

    for rel in entries:
        s = os.path.join(src, rel)
        if os.path.islink(s):
            raise ValueError(f"refusing symlink in publication: {rel}")
        if not os.path.exists(s):
            continue
        d = os.path.join(dest, rel)
        if os.path.isdir(s):
            copy_tree(s, d, rel)
        else:
            os.makedirs(os.path.dirname(d) or dest, exist_ok=True)
            shutil.copy2(s, d)

    counts = {"aside": 0, "attr": 0, "note": 0, "plugin": 0, "comment": 0, "files": 0}
    vendored = vendored_files(src)
    strippers = {".html": lambda text: strip_notes(text, counts), ".css": strip_css, ".js": strip_js}
    for root, _, names in os.walk(dest):
        for n in names:
            p = os.path.join(root, n)
            strip = strippers.get(os.path.splitext(n)[1].lower())
            if not strip or os.path.relpath(p, dest) in vendored:
                continue
            with open(p, encoding="utf-8", newline="") as fh:
                original = fh.read()
            stripped = strip(original)
            if stripped != original:
                with open(p, "w", encoding="utf-8", newline="") as fh:
                    fh.write(stripped)
                counts["files"] += n.lower().endswith(".html")

    # Post-build assertion: the artifact must be completely notes- and comment-free.
    leftovers = []
    for root, _, names in os.walk(dest):
        for n in names:
            if not n.endswith(".html"):
                continue
            p = os.path.join(root, n)
            with open(p, encoding="utf-8") as fh:
                html = fh.read()
            if remaining_notes(html):
                leftovers.append(os.path.relpath(p, dest))
    if leftovers:
        raise SystemExit("note blocks or comments survived the strip: " + ", ".join(leftovers))
    broken = list(reference_errors(dest))
    if broken:
        raise ValueError("publication references failed: " + "; ".join(
            f"{where}: {message}" for where, message in broken))
    return counts


def main(argv):
    if len(argv) == 1:
        src, dest = ".", argv[0]
    elif len(argv) == 2:
        src, dest = argv
    else:
        sys.exit("usage: strip-notes.py [<src>] <dest>")

    counts = build(src, dest)
    print(f"published to {dest!r}: stripped {counts['aside']} <aside class=notes>, "
          f"{counts['attr']} data-notes attribute(s), {counts['note']} Markdown Note: block(s), "
          f"{counts['plugin']} notes-plugin tag(s) and {counts['comment']} HTML comment(s) across {counts['files']} file(s)")


if __name__ == "__main__":
    main(sys.argv[1:])
