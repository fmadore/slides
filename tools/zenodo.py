#!/usr/bin/env python3
"""Prepare Zenodo drafts, so that each talk can be cited by a DOI.

Usage:
  python3 tools/zenodo.py                        show what each draft would hold; sends nothing
  python3 tools/zenodo.py --send                 create the drafts, or update those already there
  python3 tools/zenodo.py --decks slug,...       only these talks
  python3 tools/zenodo.py --posters              the posters too
  python3 tools/zenodo.py --sandbox --send       rehearse on sandbox.zenodo.org (its own account and token)
  python3 tools/zenodo.py --sync-dois            copy the DOIs of published records into the manifests

This script cannot publish: a published record can be deleted only within 30
days, and leaves a public notice in its place, so that last step stays with a person, on zenodo.org, who opens each draft, reads it
and presses Publish. Where a talk has co-authors, they agree first. After
publishing, --sync-dois and tools/build-index.py put the DOI in the citation,
the page metadata and the landing page.

A draft holds the published PDF, which carries no speaker notes, and is found
again by the address of the talk's page, so a second --send updates it instead
of adding another. A record already published is never touched. A talk with "zenodo": false in
talks/talks.json is left out of everything here.

The token needs only the `deposit:write` scope. It is read from ZENODO_TOKEN;
without that, requests go out bare, for a network that adds the credential.
"""
import argparse
import hashlib
import json
import os
import sys
import urllib.error
import urllib.request
from dataclasses import replace
from html import escape
from pathlib import Path
from urllib.parse import quote, urljoin, urlparse

from slideslib import citation
from slideslib.files import atomic_write
from slideslib.manifest import Poster, load_manifest, load_poster_manifest, manifest_text
from slideslib.metadata import OWNER, pdf_url

ROOT = Path(__file__).resolve().parent.parent
ZENODO = "https://zenodo.org"
SANDBOX = "https://sandbox.zenodo.org"
AFFILIATION = "University of Bayreuth"
LANGUAGES = {"en": "eng", "fr": "fra", "de": "deu"}
LICENCE_NOTE = ("CC BY 4.0 covers the text and the original figures. Logos, screenshots and images "
                "credited to other sources keep their own rights.")
PAGE_SIZE = 100


class ZenodoError(RuntimeError):
    pass


def creator(name):
    value = {"name": citation.inverted(name)}
    if name == OWNER["name"]:
        value.update(affiliation=AFFILIATION, orcid=OWNER["orcid"].rsplit("/", 1)[-1])
    return value


def metadata(entry, site):
    """The record as the deposit API takes it."""
    page = entry.canonical_url(site)
    conference, _, place = entry.event.partition(" · ")
    value = {
        "upload_type": "poster" if isinstance(entry, Poster) else "presentation",
        "title": entry.display_title,
        "creators": [creator(name) for name in entry.presenters],
        "description": (f"<p>{escape(entry.description)}</p>"
                        f"<p>{citation.kind(entry)}, {escape(citation.place(entry))}, {citation.date_text(entry)}. "
                        f'<a href="{escape(page, quote=True)}">{escape(page)}</a></p>'),
        "publication_date": entry.date,
        "access_right": "open",
        "license": "cc-by-4.0",
        "language": LANGUAGES[entry.language[:2]],
        "keywords": list(entry.tags),
        "conference_title": conference,
        "conference_dates": citation.date_text(entry),
        "related_identifiers": [{"identifier": page, "relation": "isVariantFormOf"}],
        "notes": LICENCE_NOTE,
        # Reserves a DOI on the draft; it resolves only once a person publishes.
        "prereserve_doi": True,
    }
    if place:
        value["conference_place"] = place
    if entry.optional.get("eventUrl"):
        value["conference_url"] = entry.optional["eventUrl"]
    if entry.optional.get("paperUrl"):
        value["related_identifiers"].append(
            {"identifier": entry.optional["paperUrl"], "relation": "isSupplementTo"})
    return value


def wanted_on_zenodo(entry):
    return getattr(entry, "zenodo", True)


def is_for(record, page):
    return any(item.get("identifier") == page
               for item in (record.get("metadata") or {}).get("related_identifiers") or [])


class Api:
    def __init__(self, base, token=None, timeout=120):
        self.base, self.token, self.timeout = base.rstrip("/"), token, timeout

    def request(self, method, url, body=None, content_type="application/json"):
        url = urljoin(f"{self.base}/", url)
        # The upload address comes from the answer to an earlier request; the
        # token goes nowhere but to the service it belongs to.
        if urlparse(url)[:2] != urlparse(self.base)[:2]:
            raise ZenodoError(f"refusing to send the credential to {urlparse(url).netloc}")
        headers = {"Accept": "application/json", "User-Agent": "slides-zenodo-tool"}
        if self.token:
            headers["Authorization"] = f"Bearer {self.token}"
        if body is not None:
            headers["Content-Type"] = content_type
        try:
            with urllib.request.build_opener(NoRedirect).open(
                    urllib.request.Request(url, data=body, method=method, headers=headers), timeout=self.timeout) as answer:
                return json.loads(answer.read() or b"null")
        except urllib.error.HTTPError as error:
            raise ZenodoError(self.explain(error)) from None
        except (OSError, ValueError) as error:
            raise ZenodoError(f"{method} {urlparse(url).path}: {error}") from None

    @staticmethod
    def explain(error):
        if error.code in (401, 403):
            return (f"Zenodo refused the credential (HTTP {error.code}). Make a token with the deposit:write "
                    "scope under Applications in the Zenodo account, and give it as ZENODO_TOKEN.")
        try:
            answer = json.loads(error.read())
            details = "; ".join([answer.get("message") or "",
                                 *(f"{item.get('field')}: {item.get('message')}" for item in answer.get("errors") or [])])
        except (ValueError, AttributeError, OSError):
            details = error.reason
        return f"HTTP {error.code}: {details}"

    def json(self, method, url, value):
        return self.request(method, url, json.dumps(value).encode())

    def depositions(self):
        found, page = [], 1
        while True:
            batch = self.request("GET", f"api/deposit/depositions?size={PAGE_SIZE}&page={page}")
            found += batch
            if len(batch) < PAGE_SIZE:
                return found
            page += 1


class NoRedirect(urllib.request.HTTPRedirectHandler):
    """urllib would carry the Authorization header along to another host."""
    def redirect_request(self, *args):
        return None


def published_pdf(entry, site, build=None):
    """(file name, bytes) of the PDF the site offers, or one from a local build."""
    name = f"{entry.slug}-poster.pdf" if isinstance(entry, Poster) else f"{entry.slug}.pdf"
    if build:
        source = Path(build) / entry.COLLECTION / entry.slug / entry.PDF
        try:
            data = source.read_bytes()
        except OSError as error:
            raise ZenodoError(f"no PDF in the build: {error}") from None
    else:
        url = pdf_url(entry, site)
        try:
            with urllib.request.urlopen(
                    urllib.request.Request(url, headers={"User-Agent": "slides-zenodo-tool"}), timeout=120) as answer:
                data = answer.read()
        except OSError as error:
            raise ZenodoError(f"no published PDF at {url}: {error}") from None
    if not data.startswith(b"%PDF-"):
        raise ZenodoError(f"what {entry.slug} offers as its PDF is not one")
    return name, data


def send(api, entry, site, records, build=None):
    """Create or update one draft; returns a line saying what happened."""
    page = entry.canonical_url(site)
    mine = [record for record in records if is_for(record, page)]
    if any(record.get("submitted") for record in mine):
        return f"{entry.slug}: already published, left alone"
    # The file first: without one there is no point in making a draft.
    name, data = published_pdf(entry, site, build)
    value = {"metadata": metadata(entry, site)}
    if mine:
        record, verb = api.json("PUT", f"api/deposit/depositions/{mine[0]['id']}", value), "updated"
    else:
        record, verb = api.json("POST", "api/deposit/depositions", value), "created"
        records.append(record)
    same = any(item.get("filename") == name and item.get("checksum") == hashlib.md5(data).hexdigest()
               for item in record.get("files") or [])
    if not same:
        api.request("PUT", f"{record['links']['bucket']}/{quote(name)}", data, "application/octet-stream")
    doi = ((record.get("metadata") or {}).get("prereserve_doi") or {}).get("doi")
    return (f"{entry.slug}: draft {verb}{f', DOI reserved: {doi}' if doi else ''}\n"
            f"    read it and publish at {record['links'].get('html', api.base)}")


def sync_dois(records, path, load):
    """Write each published record's DOI into the manifest entry it is for."""
    manifest = load(path)
    entries, changed = [], []
    for entry in manifest.entries:
        doi = next((record["doi"] for record in records
                    if wanted_on_zenodo(entry) and record.get("submitted") and record.get("doi") and is_for(record, entry.canonical_url(manifest.site))), None)
        if doi and entry.optional.get("doi") != doi:
            entry = replace(entry, optional={**entry.optional, "doi": doi})
            changed.append(f"{entry.slug}: {doi}")
        entries.append(entry)
    if changed:
        atomic_write(path, manifest_text(replace(manifest, entries=tuple(entries))))
    return changed


def preview(entry, site):
    value = metadata(entry, site)
    others = [name for name in entry.presenters if name != OWNER["name"]]
    lines = [f"{entry.slug}", f"    {value['title']}",
             f"    {'; '.join(person['name'] for person in value['creators'])}",
             f"    {value['upload_type']}, {value['conference_title']}, {value['conference_dates']}, "
             f"{value['language']}, {value['license']}"]
    if others:
        lines.append(f"    before publishing, ask: {', '.join(others)}")
    return "\n".join(lines)


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    action = parser.add_mutually_exclusive_group()
    action.add_argument("--send", action="store_true", help="create or update the drafts")
    action.add_argument("--sync-dois", action="store_true", help="write published DOIs into the manifests")
    parser.add_argument("--decks", help="comma-separated talk folders (default: all)")
    parser.add_argument("--posters", action="store_true", help="include the posters")
    parser.add_argument("--build", help="take the PDFs from this publication build, not from the live site")
    parser.add_argument("--sandbox", action="store_true", help="use sandbox.zenodo.org")
    args = parser.parse_args(argv)
    if args.sync_dois and args.sandbox:
        parser.error("sandbox DOIs are not real ones; --sync-dois reads zenodo.org only")

    paths = {ROOT / "talks" / "talks.json": load_manifest, ROOT / "posters" / "posters.json": load_poster_manifest}
    talks, posters = (load(path) for path, load in paths.items())
    entries = list(talks.entries)
    if args.decks:
        wanted = {slug.strip() for slug in args.decks.split(",") if slug.strip()}
        if unknown := wanted - {entry.slug for entry in entries}:
            parser.error(f"unknown talks: {', '.join(sorted(unknown))}")
        entries = [entry for entry in entries if entry.slug in wanted]
        if refused := [entry.slug for entry in entries if not wanted_on_zenodo(entry)]:
            parser.error(f"kept off Zenodo by talks.json: {', '.join(refused)}")
    entries = [entry for entry in entries if wanted_on_zenodo(entry)]
    if args.posters:
        entries += posters.entries
    if not (args.send or args.sync_dois):
        print("\n".join(preview(entry, talks.site) for entry in entries))
        print(f"\nNothing was sent. --send prepares {len(entries)} draft(s) on "
              f"{urlparse(SANDBOX if args.sandbox else ZENODO).netloc}; only a person can publish them.")
        return 0

    api = Api(SANDBOX if args.sandbox else ZENODO, os.environ.get("ZENODO_TOKEN"))
    failed = 0
    try:
        records = api.depositions()
        if args.sync_dois:
            changed = [line for path, load in paths.items() for line in sync_dois(records, path, load)]
            print("\n".join(changed) + "\nNow run tools/build-index.py." if changed else "No new DOI.")
            return 0
        for entry in entries:
            try:
                print(send(api, entry, talks.site, records, args.build))
            except ZenodoError as error:
                failed += 1
                print(f"{entry.slug}: {error}", file=sys.stderr)
    except ZenodoError as error:
        print(error, file=sys.stderr)
        return 1
    return int(failed > 0)


if __name__ == "__main__":
    raise SystemExit(main())
