#!/usr/bin/env python3
"""Tests for tools/zenodo.py against a stand-in server; nothing leaves the machine."""
import contextlib
import hashlib
import importlib.util
import io
import json
import tempfile
import threading
import unittest
from dataclasses import replace
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from unittest import mock

from slideslib.manifest import Poster, Talk, load_manifest, manifest_text, parse_manifest

HERE = Path(__file__).resolve().parent
spec = importlib.util.spec_from_file_location("zenodo", HERE / "zenodo.py")
zenodo = importlib.util.module_from_spec(spec)
spec.loader.exec_module(zenodo)

SITE = "https://slides.example.test"
TALK = Talk("2026-01-02-demo", "2026-01-02", "fr", "Colloque · Ville", "Salle", "Un titre", "Titre",
            "Une <description>.", ("Frédérick Madore", "B. Author"), ("OCR",))
PDF = b"%PDF-1.7 demo"


class StandIn(BaseHTTPRequestHandler):
    """Just enough of the deposit API, recording every request."""
    def log_message(self, *_):
        pass

    def answer(self, value, status=200):
        body = json.dumps(value).encode()
        self.send_response(status)
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def handle_any(self):
        state = self.server.state
        body = self.rfile.read(int(self.headers.get("Content-Length") or 0))
        state["log"].append((self.command, self.path))
        if self.headers.get("Authorization") != "Bearer good":
            return self.answer({"message": "no"}, 401)
        records = state["records"]
        if self.command == "GET":
            page = int(self.path.rsplit("page=", 1)[1])
            size = zenodo.PAGE_SIZE
            return self.answer(records[(page - 1) * size:page * size])
        if "/api/files/" in self.path:
            record = records[int(self.path.split("/")[3]) - 1]
            name = self.path.rsplit("/", 1)[1]
            record["files"] = [{"filename": name, "checksum": hashlib.md5(body).hexdigest()}]
            return self.answer({})
        value = json.loads(body)["metadata"]
        if state.get("reject"):
            return self.answer({"message": "Validation error.", "errors": [{"field": "metadata.title", "message": "bad"}]}, 400)
        value["prereserve_doi"] = {"doi": "10.5281/zenodo.7"}
        if self.command == "POST":
            number = len(records) + 1
            bucket = state.get("bucket") or f"{state['base']}/api/files/{number}"
            records.append({"id": number, "submitted": False, "files": [],
                            "links": {"bucket": bucket, "html": f"{state['base']}/deposit/{number}"}})
            record = records[-1]
        else:
            record = records[int(self.path.rsplit("/", 1)[1]) - 1]
        record["metadata"] = value
        return self.answer(record)

    do_GET = do_POST = do_PUT = do_DELETE = handle_any


class Drafts(unittest.TestCase):
    def setUp(self):
        self.server = ThreadingHTTPServer(("127.0.0.1", 0), StandIn)
        base = f"http://127.0.0.1:{self.server.server_port}"
        self.state = self.server.state = {"log": [], "records": [], "base": base}
        threading.Thread(target=self.server.serve_forever, daemon=True).start()
        self.addCleanup(self.server.server_close)
        self.addCleanup(self.server.shutdown)
        self.api = zenodo.Api(base, "good", timeout=5)
        temporary = tempfile.TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        self.build = Path(temporary.name)
        self.pdf = self.build / "talks" / TALK.slug / "slides.pdf"
        self.pdf.parent.mkdir(parents=True)
        self.pdf.write_bytes(PDF)

    def send(self):
        return zenodo.send(self.api, TALK, SITE, self.api.depositions(), self.build)

    def test_a_second_run_updates_the_same_draft_and_uploads_only_a_new_file(self):
        self.assertIn("draft created, DOI reserved: 10.5281/zenodo.7", self.send())
        self.assertIn("draft updated", self.send())
        self.assertEqual(len(self.state["records"]), 1)
        uploads = lambda: [path for method, path in self.state["log"] if "/api/files/" in path]
        self.assertEqual(uploads(), [f"/api/files/1/{TALK.slug}.pdf"])
        self.pdf.write_bytes(PDF + b" changed")
        self.send()
        self.assertEqual(len(uploads()), 2)

    def test_nothing_ever_publishes_or_deletes(self):
        self.send()
        self.send()
        self.assertFalse([entry for entry in self.state["log"] if "actions" in entry[1] or entry[0] == "DELETE"])
        self.assertNotIn("actions/publish", (HERE / "zenodo.py").read_text(encoding="utf-8"))

    def test_a_published_record_is_left_alone(self):
        self.send()
        self.state["records"][0]["submitted"] = True
        self.state["log"].clear()
        self.assertIn("already published", self.send())
        self.assertEqual([method for method, _ in self.state["log"]], ["GET"])

    def test_a_draft_beyond_the_first_page_is_found(self):
        other = {"metadata": {"related_identifiers": []}, "submitted": False}
        self.state["records"] += [{**other, "id": number + 1} for number in range(zenodo.PAGE_SIZE)]
        self.send()
        self.assertIn("draft updated", self.send())

    def test_without_a_real_pdf_no_draft_is_made(self):
        self.pdf.write_bytes(b"<html>not found</html>")
        with self.assertRaisesRegex(zenodo.ZenodoError, "is not one"):
            self.send()
        self.assertEqual(self.state["records"], [])

    def test_the_credential_goes_to_no_other_host(self):
        self.state["bucket"] = "https://elsewhere.example.test/api/files/1"
        with self.assertRaisesRegex(zenodo.ZenodoError, "refusing to send the credential"):
            self.send()

    def test_refusals_are_explained(self):
        with self.assertRaisesRegex(zenodo.ZenodoError, "deposit:write"):
            zenodo.Api(self.state["base"], None, timeout=5).depositions()
        self.state["reject"] = True
        with self.assertRaisesRegex(zenodo.ZenodoError, "metadata.title: bad"):
            self.send()

    def test_published_dois_reach_the_manifest_and_drafts_do_not(self):
        path = self.build / "talks.json"
        path.write_text(manifest_text(parse_manifest({"site": SITE, "talks": [TALK.to_dict()]})), encoding="utf-8")
        self.send()
        self.assertEqual(zenodo.sync_dois(self.api.depositions(), path, load_manifest), [])
        self.state["records"][0].update(submitted=True, doi="10.5281/zenodo.7")
        self.assertEqual(zenodo.sync_dois(self.api.depositions(), path, load_manifest), [f"{TALK.slug}: 10.5281/zenodo.7"])
        self.assertEqual(load_manifest(path).talks[0].optional["doi"], "10.5281/zenodo.7")
        self.assertEqual(zenodo.sync_dois(self.api.depositions(), path, load_manifest), [])


class Record(unittest.TestCase):
    def test_metadata_describes_the_talk(self):
        value = zenodo.metadata(TALK, SITE)
        self.assertEqual(value["creators"], [
            {"name": "Madore, Frédérick", "affiliation": "University of Bayreuth", "orcid": "0000-0003-0959-2092"},
            {"name": "Author, B."}])
        self.assertEqual((value["language"], value["conference_title"], value["conference_place"]), ("fra", "Colloque", "Ville"))
        self.assertIn("Une &lt;description&gt;.", value["description"])
        self.assertEqual(value["related_identifiers"][0]["identifier"], f"{SITE}/talks/{TALK.slug}/")

    def test_a_poster_is_a_poster(self):
        poster = Poster(*(getattr(TALK, name) for name in ("slug", "date", "language", "event", "venue", "title",
                                                          "short_title", "description", "presenters")))
        self.assertEqual(zenodo.metadata(poster, SITE)["upload_type"], "poster")

    def test_a_talk_kept_off_zenodo_is_never_sent(self):
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            for name, value in (("talks", [replace(TALK, zenodo=False).to_dict(),
                                           replace(TALK, slug="2025-01-01-other", date="2025-01-01").to_dict()]),
                                ("posters", [])):
                (root / name).mkdir()
                (root / name / f"{name}.json").write_text(json.dumps({"site": SITE, name: value}), encoding="utf-8")
            with mock.patch.object(zenodo, "ROOT", root), mock.patch.object(zenodo.Api, "depositions", return_value=[]), \
                    mock.patch.object(zenodo, "send", return_value="") as send, \
                    contextlib.redirect_stdout(io.StringIO()), contextlib.redirect_stderr(io.StringIO()) as err:
                self.assertEqual(zenodo.main(["--send"]), 0)
                self.assertEqual([call.args[1].slug for call in send.call_args_list], ["2025-01-01-other"])
                with self.assertRaises(SystemExit):
                    zenodo.main(["--send", "--decks", TALK.slug])
                self.assertIn("kept off Zenodo", err.getvalue())
                record = {"submitted": True, "doi": "10.5281/zenodo.7", "metadata":
                          {"related_identifiers": [{"identifier": TALK.canonical_url(SITE)}]}}
                self.assertEqual(zenodo.sync_dois([record], root / "talks" / "talks.json", load_manifest), [])

    def test_every_published_talk_can_be_described_and_a_plain_run_sends_nothing(self):
        out = io.StringIO()
        with mock.patch.object(zenodo.Api, "request", side_effect=AssertionError("sent")), contextlib.redirect_stdout(out):
            self.assertEqual(zenodo.main(["--posters"]), 0)
        self.assertIn("Nothing was sent", out.getvalue())
        self.assertIn("before publishing, ask: Vincent Hiribarren", out.getvalue())


if __name__ == "__main__":
    unittest.main()
