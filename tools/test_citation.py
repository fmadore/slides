#!/usr/bin/env python3
"""How a talk is cited: one reference and one BibTeX record per page."""
import unittest
from dataclasses import replace

from slideslib import citation
from slideslib.manifest import Poster, Talk

SITE = "https://slides.example.test"
TALK = Talk("2026-01-01-demo", "2026-01-01", "en", "Congress · City", "Room", "The “Peripheries” of AI",
            "Demo", "Summary", ("Frédérick Madore",))
URL = f"{SITE}/talks/2026-01-01-demo/"


class Citation(unittest.TestCase):
    def test_english_reference(self):
        self.assertEqual(citation.reference(TALK, SITE),
                         f"Madore, Frédérick. “The ‘Peripheries’ of AI.” Presentation, Congress, City, 1 January 2026. {URL}.")

    def test_french_reference_with_two_authors(self):
        talk = replace(TALK, language="fr", title="Ouvrir l’accès ?", presenters=("Vincent Hiribarren", "Frédérick Madore"))
        self.assertEqual(citation.reference(talk, SITE),
                         "Hiribarren, Vincent et Frédérick Madore. «\u00a0Ouvrir l’accès ?\u00a0». "
                         f"Communication, Congress, City, 1er janvier 2026. {URL}.")

    def test_a_title_that_asks_keeps_only_its_own_mark(self):
        self.assertIn("“Who reads?” Presentation", citation.reference(replace(TALK, title="Who reads?"), SITE))

    def test_an_initial_does_not_double_the_full_stop(self):
        self.assertTrue(citation.reference(replace(TALK, presenters=("Author B.",)), SITE).startswith("B., Author. "))

    def test_the_doi_replaces_the_page_address(self):
        talk = replace(TALK, optional={"doi": "10.5281/zenodo.7"})
        self.assertTrue(citation.reference(talk, SITE).endswith("https://doi.org/10.5281/zenodo.7."))
        self.assertIn("  doi          = {10.5281/zenodo.7},", citation.bibtex(talk, SITE))

    def test_bibtex_is_balanced_escaped_and_keyed(self):
        talk = replace(TALK, title="The 100% case: R&D {now}", presenters=("Mirco Schönfeld", "A. Author"))
        record = citation.bibtex(talk, SITE)
        self.assertTrue(record.startswith("@misc{schonfeld2026100,"))
        self.assertIn(r"{{The 100\% case: R\&D \{now\}}}", record)
        self.assertIn("author       = {Schönfeld, Mirco and Author, A.}", record)
        self.assertIn("month        = jan,", record)

    def test_a_poster_and_its_talk_have_different_keys(self):
        poster = Poster(*(getattr(TALK, name) for name in ("slug", "date", "language", "event", "venue", "title",
                                                          "short_title", "description", "presenters")))
        self.assertNotEqual(citation.bibtex_key(poster), citation.bibtex_key(TALK))
        self.assertIn("Poster, Congress", citation.reference(poster, SITE))

    def test_markup_in_a_title_is_escaped(self):
        self.assertIn("&lt;b&gt;", citation.reference_html(replace(TALK, title="<b>"), SITE))


if __name__ == "__main__":
    unittest.main()
