#!/usr/bin/env python3
"""Regression tests for the active sitemap policy validator."""

from __future__ import annotations

import tempfile
import unittest
from pathlib import Path

import validate_sitemaps as policy


class SitemapPolicyTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.dist = Path(self.temp.name)
        self.write_urlset(
            "sitemap-services.xml",
            [(policy.LANDING_PAGE, "2026-01-02T00:00:00+00:00")],
        )
        self.write_urlset(
            "sitemap-blog.xml",
            [(f"{policy.SITE}/blog/published/", "2026-01-03T00:00:00+00:00")],
        )
        self.write_index()

    def write_urlset(self, name: str, urls: list[tuple[str, str]]):
        rows = []
        for url, lastmod in urls:
            rows.append(
                "  <url>"
                f"<loc>{url}</loc><lastmod>{lastmod}</lastmod>"
                "</url>"
            )
            self.write_page(url)
        xml = (
            '<?xml version="1.0" encoding="UTF-8"?>'
            f'<urlset xmlns="{policy.SITEMAP_NS}">'
            + "".join(rows)
            + "</urlset>"
        )
        (self.dist / name).write_text(xml, encoding="utf-8")

    def write_page(self, url: str):
        path = policy.urlparse(url).path
        page = self.dist / "index.html" if path == "/" else self.dist / path.strip("/") / "index.html"
        page.parent.mkdir(parents=True, exist_ok=True)
        page.write_text("<!doctype html><title>Fixture</title>", encoding="utf-8")

    def write_index(
        self,
        *,
        services_lastmod: str = "2026-01-02T00:00:00+00:00",
        blog_lastmod: str = "2026-01-03T00:00:00+00:00",
        extra: str = "",
        alias: bool = True,
    ):
        entries = [
            ("/sitemap-services.xml", services_lastmod),
            ("/sitemap-blog.xml", blog_lastmod),
            ("/news.xml", "2026-01-03T00:00:00+00:00"),
        ]
        rows = "".join(
            "  <sitemap>"
            f"<loc>{policy.SITE}{path}</loc><lastmod>{lastmod}</lastmod>"
            "</sitemap>"
            for path, lastmod in entries
        )
        xml = (
            '<?xml version="1.0" encoding="UTF-8"?>'
            f'<sitemapindex xmlns="{policy.SITEMAP_NS}">'
            + rows
            + extra
            + "</sitemapindex>"
        )
        (self.dist / policy.INDEX).write_text(xml, encoding="utf-8")
        if alias:
            (self.dist / policy.ALIAS).write_text(xml, encoding="utf-8")

    def validate(self):
        return policy.validate_dist(self.dist)

    def error_types(self):
        return {error["type"] for error in self.validate()["errors"]}

    def test_valid_active_index_passes_with_content_freshness(self):
        result = self.validate()
        self.assertEqual(result["status"], "pass", result["errors"])
        self.assertEqual(result["total_urls"], 2)
        self.assertEqual(result["unique_urls"], 2)
        self.assertEqual(result["freshness_checks"], 2)
        self.assertEqual(result["dynamic_sitemaps"], 1)

    def test_build_time_index_lastmod_is_rejected(self):
        self.write_index(services_lastmod="2026-01-04T00:00:00+00:00")
        self.assertIn("stale_index_lastmod", self.error_types())

    def test_cross_file_duplicate_is_rejected(self):
        self.write_urlset(
            "sitemap-services.xml",
            [
                (policy.LANDING_PAGE, "2026-01-02T00:00:00+00:00"),
                (f"{policy.SITE}/blog/published/", "2026-01-03T00:00:00+00:00"),
            ],
        )
        self.write_index(services_lastmod="2026-01-03T00:00:00+00:00")
        self.assertIn("cross_file_duplicate", self.error_types())

    def test_foreign_host_is_rejected(self):
        self.write_urlset(
            "sitemap-services.xml",
            [("https://www.beriklan.co.id/jasa-pembuatan-landing-page/", "2026-01-02T00:00:00+00:00")],
        )
        self.assertIn("noncanonical_host", self.error_types())

    def test_landing_page_must_be_in_active_children(self):
        self.write_urlset(
            "sitemap-services.xml",
            [(f"{policy.SITE}/jasa-seo/", "2026-01-02T00:00:00+00:00")],
        )
        self.assertIn("landing_page_missing", self.error_types())

    def test_active_index_must_not_reference_legacy_endpoint(self):
        legacy = (
            "  <sitemap>"
            f"<loc>{policy.SITE}/page-sitemap.xml</loc>"
            "<lastmod>2026-01-03T00:00:00+00:00</lastmod>"
            "</sitemap>"
        )
        self.write_index(extra=legacy)
        self.assertIn("legacy_endpoint_in_active_index", self.error_types())

    def test_sitemap_alias_must_match_active_index(self):
        (self.dist / policy.ALIAS).write_text("<sitemapindex/>", encoding="utf-8")
        self.assertIn("sitemap_alias_mismatch", self.error_types())

    def test_every_sitemap_url_must_have_a_built_page(self):
        (self.dist / "jasa-pembuatan-landing-page/index.html").unlink()
        self.assertIn("missing_built_page", self.error_types())

    def test_sitemap_url_shadowed_by_redirect_alias_is_rejected(self):
        (self.dist / "_redirects").write_text(
            "/jasa-pembuatan-landing-page.html "
            "/blog/jasa-pembuatan-landing-page/ 301\n",
            encoding="utf-8",
        )
        result = self.validate()
        self.assertEqual(result["status"], "fail")
        self.assertEqual(result["redirect_collisions"], 1)
        self.assertIn(
            {
                "type": "sitemap_url_redirected",
                "url": policy.LANDING_PAGE,
                "target": "/blog/jasa-pembuatan-landing-page/",
            },
            result["errors"],
        )

    def test_invalid_child_lastmod_is_rejected(self):
        self.write_urlset(
            "sitemap-services.xml",
            [(policy.LANDING_PAGE, "not-a-date")],
        )
        self.assertIn("invalid_child_lastmod", self.error_types())

    def test_dynamic_news_overlap_is_allowed_without_static_asset(self):
        self.write_urlset(
            "news.xml",
            [(f"{policy.SITE}/blog/published/", "2026-01-03T00:00:00+00:00")],
        )
        result = self.validate()
        self.assertEqual(result["status"], "pass", result["errors"])
        self.assertEqual(result["dynamic_sitemaps"], 1)


if __name__ == "__main__":
    unittest.main()
