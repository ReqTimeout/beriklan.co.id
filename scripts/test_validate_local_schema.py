#!/usr/bin/env python3
"""Regression tests for rendered canonical and business-schema policy."""

from __future__ import annotations

import copy
import json
import tempfile
import unittest
from pathlib import Path

import validate_local_schema as policy


class LocalSchemaPolicyTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.dist = Path(self.temp.name)

    def default_blocks(self):
        return [
            {
                "@context": "https://schema.org",
                "@type": "ProfessionalService",
                "telephone": policy.CORRECT_TELEPHONE,
            },
            {
                "@context": "https://schema.org",
                "@type": "Organization",
                "contactPoint": {
                    "@type": "ContactPoint",
                    "telephone": policy.CORRECT_TELEPHONE,
                },
            },
            {
                "@context": "https://schema.org",
                "@type": "LocalBusiness",
                "@id": f"{policy.SITE}/#business",
                "url": f"{policy.SITE}/",
                "telephone": policy.CORRECT_TELEPHONE,
            },
            {
                "@context": "https://schema.org",
                "@type": "FAQPage",
                "mainEntity": [],
            },
        ]

    def write_page(self, canonical: str | None = None, *, blocks=None, route: str = "/"):
        page = self.dist / "index.html" if route == "/" else self.dist / route.strip("/") / "index.html"
        page.parent.mkdir(parents=True, exist_ok=True)
        canonical_html = "" if canonical is None else f'<link rel="canonical" href="{canonical}">'
        scripts = "".join(
            f'<script type="application/ld+json">{json.dumps(block)}</script>'
            for block in (self.default_blocks() if blocks is None else blocks)
        )
        page.write_text(
            f"<!doctype html><head>{canonical_html}</head><body>{scripts}</body>",
            encoding="utf-8",
        )

    def validate(self):
        return policy.validate_dist(self.dist)

    def error_types(self):
        return {error["type"] for error in self.validate()["errors"]}

    def test_valid_rendered_contract_passes(self):
        self.write_page(f"{policy.SITE}/")
        result = self.validate()
        self.assertEqual(result["status"], "pass", result["errors"])
        self.assertEqual(result["canonical_links"], 1)
        self.assertEqual(result["telephone_nodes"], 3)
        self.assertEqual(result["faq_pages"], 1)

    def test_canonical_must_be_absolute_apex_and_match_route(self):
        for canonical in [
            "https://www.beriklan.co.id/",
            "/",
            f"{policy.SITE}/order/",
            f"{policy.SITE}/?utm_source=test",
        ]:
            with self.subTest(canonical=canonical):
                self.write_page(canonical)
                self.assertIn("canonical_mismatch", self.error_types())

    def test_missing_and_duplicate_canonicals_fail(self):
        self.write_page(None)
        self.assertIn("missing_canonical", self.error_types())
        self.write_page(f"{policy.SITE}/")
        page = self.dist / "index.html"
        page.write_text(
            page.read_text(encoding="utf-8").replace(
                "</head>",
                f'<link rel="canonical" href="{policy.SITE}/"></head>',
            ),
            encoding="utf-8",
        )
        self.assertIn("duplicate_canonical", self.error_types())

    def test_business_telephone_must_use_e164(self):
        for telephone in ["+62-811-9193-328", "+62 811-9193-328", "0811-919-328", "081-1919-328"]:
            with self.subTest(telephone=telephone):
                blocks = self.default_blocks()
                blocks[0]["telephone"] = telephone
                self.write_page(f"{policy.SITE}/", blocks=blocks)
                self.assertIn("invalid_business_telephone", self.error_types())

    def test_local_business_origin_id_and_path_are_enforced(self):
        blocks = self.default_blocks()
        blocks[2]["url"] = "https://www.beriklan.co.id/"
        blocks[2]["@id"] = f"{policy.SITE}/order/#business"
        self.write_page(f"{policy.SITE}/", blocks=blocks)
        self.assertIn("noncanonical_local_business_host", self.error_types())
        self.assertIn("local_business_id_path_mismatch", self.error_types())

    def test_duplicate_faqpage_nodes_fail(self):
        blocks = self.default_blocks()
        blocks.append(copy.deepcopy(blocks[3]))
        self.write_page(f"{policy.SITE}/", blocks=blocks)
        self.assertIn("duplicate_faqpage", self.error_types())

    def test_noncanonical_local_business_id_host_fails(self):
        blocks = self.default_blocks()
        blocks[2]["@id"] = "https://www.beriklan.co.id/#business"
        self.write_page(f"{policy.SITE}/", blocks=blocks)
        self.assertIn("noncanonical_local_business_id_host", self.error_types())


if __name__ == "__main__":
    unittest.main()
