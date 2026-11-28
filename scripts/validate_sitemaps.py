#!/usr/bin/env python3
"""Validate the active beriklan.co.id sitemap index and its static children."""

from __future__ import annotations

import argparse
import datetime as dt
import json
import sys
import xml.etree.ElementTree as ET
from pathlib import Path
from urllib.parse import urlparse

WEB = Path(__file__).resolve().parents[1]
DEFAULT_DIST = WEB / "dist"
SITE = "https://beriklan.co.id"
SITE_HOST = "beriklan.co.id"
INDEX = "sitemap-index.xml"
ALIAS = "sitemap.xml"
NEWS = "/news.xml"
LANDING_PAGE = f"{SITE}/jasa-pembuatan-landing-page/"
LEGACY_ENDPOINTS = {
    "/sitemap_index.xml",
    "/page-sitemap.xml",
    "/post-sitemap.xml",
}
REQUIRED_CHILDREN = {
    "/sitemap-services.xml",
    "/sitemap-blog.xml",
    NEWS,
}
SITEMAP_NS = "http://www.sitemaps.org/schemas/sitemap/0.9"
NS = {"sm": SITEMAP_NS}


def local_name(tag: str) -> str:
    return tag.rsplit("}", 1)[-1]


def parse_lastmod(value: str | None) -> dt.datetime | None:
    if not value:
        return None
    try:
        parsed = dt.datetime.fromisoformat(value.strip().replace("Z", "+00:00"))
    except ValueError:
        return None
    if parsed.tzinfo is None:
        parsed = parsed.replace(tzinfo=dt.timezone.utc)
    return parsed.astimezone(dt.timezone.utc)


def read_xml(path: Path, errors: list[dict], relative: str) -> ET.Element | None:
    if not path.is_file():
        errors.append({"type": "missing_sitemap", "file": relative})
        return None
    try:
        return ET.parse(path).getroot()
    except (ET.ParseError, OSError) as exc:
        errors.append({"type": "invalid_xml", "file": relative, "message": str(exc)})
        return None


def child_entries(root: ET.Element, name: str) -> list[ET.Element]:
    return [child for child in root if local_name(child.tag) == name]


def element_text(parent: ET.Element, name: str) -> str | None:
    for child in parent:
        if local_name(child.tag) == name:
            return (child.text or "").strip()
    return None


def validate_absolute_url(value: str, file: str, errors: list[dict], *, page_url: bool) -> None:
    parsed = urlparse(value)
    if parsed.scheme != "https" or parsed.netloc != SITE_HOST:
        errors.append({
            "type": "noncanonical_host",
            "file": file,
            "url": value,
            "expected": SITE,
        })
    if parsed.params or parsed.query or parsed.fragment:
        errors.append({"type": "url_has_suffix", "file": file, "url": value})
    if page_url and not parsed.path.endswith("/"):
        errors.append({"type": "missing_trailing_slash", "file": file, "url": value})


def built_page_exists(dist: Path, url: str) -> bool:
    path = urlparse(url).path
    if path == "/":
        return (dist / "index.html").is_file()
    return (dist / path.strip("/") / "index.html").is_file()


def load_redirects(dist: Path) -> dict[str, str]:
    path = dist / "_redirects"
    if not path.is_file():
        return {}
    redirects: dict[str, str] = {}
    for line in path.read_text(encoding="utf-8").splitlines():
        parts = line.split()
        if len(parts) < 2 or parts[0].startswith("#"):
            continue
        src, dst = parts[0], parts[1]
        redirects[src] = dst
        if src.endswith(".html"):
            no_ext = src[:-5]
            redirects.setdefault(no_ext, dst)
            redirects.setdefault(no_ext + "/", dst)
    return redirects


def redirect_target(redirects: dict[str, str], url: str) -> str | None:
    path = urlparse(url).path
    return (
        redirects.get(path)
        or redirects.get(path + "/")
        or redirects.get(path[:-1] if path.endswith("/") else path)
    )


def index_signature(root: ET.Element) -> list[tuple[str | None, str | None]]:
    return [
        (element_text(entry, "loc"), element_text(entry, "lastmod"))
        for entry in child_entries(root, "sitemap")
    ]


def validate_dist(dist: Path) -> dict:
    errors: list[dict] = []
    child_counts: dict[str, int] = {}
    index_entries: list[tuple[str | None, str | None]] = []
    active_paths: set[str] = set()
    regular_urls: dict[str, list[str]] = {}
    total_urls = 0
    dynamic_sitemaps = 0
    freshness_checks = 0
    redirect_collisions = 0

    if not dist.is_dir():
        return {
            "status": "fail",
            "dist": str(dist),
            "errors": [{"type": "missing_dist", "message": "dist/ not found; run the build first"}],
        }

    index_root = read_xml(dist / INDEX, errors, INDEX)
    alias_root = read_xml(dist / ALIAS, errors, ALIAS)

    if index_root is not None:
        if local_name(index_root.tag) != "sitemapindex":
            errors.append({"type": "invalid_index_root", "file": INDEX, "root": local_name(index_root.tag)})
        else:
            index_entries = index_signature(index_root)
            seen_index_locs: set[str] = set()
            for entry in child_entries(index_root, "sitemap"):
                loc = element_text(entry, "loc")
                lastmod = element_text(entry, "lastmod")
                if not loc:
                    errors.append({"type": "missing_index_loc", "file": INDEX})
                    continue
                validate_absolute_url(loc, INDEX, errors, page_url=False)
                path = urlparse(loc).path
                if loc in seen_index_locs:
                    errors.append({"type": "duplicate_index_loc", "file": INDEX, "url": loc})
                seen_index_locs.add(loc)
                active_paths.add(path)
                if path in LEGACY_ENDPOINTS:
                    errors.append({"type": "legacy_endpoint_in_active_index", "file": INDEX, "url": loc})
                parsed_lastmod = parse_lastmod(lastmod)
                if parsed_lastmod is None:
                    errors.append({"type": "invalid_index_lastmod", "file": INDEX, "url": loc, "value": lastmod})
                if path == NEWS:
                    dynamic_sitemaps += 1
                    continue

                child_file = path.lstrip("/")
                child_root = read_xml(dist / child_file, errors, child_file)
                if child_root is None:
                    continue
                if local_name(child_root.tag) != "urlset":
                    errors.append({"type": "invalid_urlset_root", "file": child_file, "root": local_name(child_root.tag)})
                    continue

                urls = child_entries(child_root, "url")
                child_counts[child_file] = len(urls)
                if not urls:
                    errors.append({"type": "empty_child_sitemap", "file": child_file})
                seen_urls: set[str] = set()
                child_lastmods: list[dt.datetime] = []
                for url_entry in urls:
                    url = element_text(url_entry, "loc")
                    if not url:
                        errors.append({"type": "missing_url_loc", "file": child_file})
                        continue
                    validate_absolute_url(url, child_file, errors, page_url=True)
                    if url in seen_urls:
                        errors.append({"type": "intra_file_duplicate", "file": child_file, "url": url})
                    seen_urls.add(url)
                    regular_urls.setdefault(url, []).append(child_file)
                    if not built_page_exists(dist, url):
                        errors.append({"type": "missing_built_page", "file": child_file, "url": url})
                    parsed_child_lastmod = parse_lastmod(element_text(url_entry, "lastmod"))
                    if parsed_child_lastmod is None:
                        errors.append({"type": "invalid_child_lastmod", "file": child_file, "url": url})
                    else:
                        child_lastmods.append(parsed_child_lastmod)
                    total_urls += 1

                if child_lastmods:
                    newest = max(child_lastmods)
                    if parsed_lastmod != newest:
                        errors.append({
                            "type": "stale_index_lastmod",
                            "file": INDEX,
                            "child": child_file,
                            "index_lastmod": lastmod,
                            "child_max_lastmod": newest.isoformat(),
                        })
                    else:
                        freshness_checks += 1

    if alias_root is not None:
        if local_name(alias_root.tag) != "sitemapindex":
            errors.append({"type": "invalid_alias_root", "file": ALIAS, "root": local_name(alias_root.tag)})
        elif index_root is not None and index_signature(alias_root) != index_entries:
            errors.append({"type": "sitemap_alias_mismatch", "file": ALIAS})

    missing_required = sorted(REQUIRED_CHILDREN - active_paths)
    for path in missing_required:
        errors.append({"type": "missing_required_child", "file": INDEX, "path": path})

    for url, files in regular_urls.items():
        if len(files) > 1:
            errors.append({"type": "cross_file_duplicate", "url": url, "files": sorted(set(files))})

    if LANDING_PAGE not in regular_urls:
        errors.append({"type": "landing_page_missing", "url": LANDING_PAGE})

    redirects = load_redirects(dist)
    for url in regular_urls:
        target = redirect_target(redirects, url)
        if target:
            redirect_collisions += 1
            errors.append({"type": "sitemap_url_redirected", "url": url, "target": target})

    unique_urls = len(regular_urls)
    if total_urls != unique_urls:
        errors.append({
            "type": "url_count_mismatch",
            "total_urls": total_urls,
            "unique_urls": unique_urls,
        })

    return {
        "status": "fail" if errors else "pass",
        "dist": str(dist),
        "index_sitemaps": len(index_entries),
        "dynamic_sitemaps": dynamic_sitemaps,
        "static_children": len(child_counts),
        "total_urls": total_urls,
        "unique_urls": unique_urls,
        "freshness_checks": freshness_checks,
        "redirect_collisions": redirect_collisions,
        "child_counts": child_counts,
        "errors": errors,
    }


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--dist", type=Path, default=DEFAULT_DIST, help="built site directory (default: web/dist)")
    args = parser.parse_args()
    result = validate_dist(args.dist)

    if result["errors"]:
        print(
            f"Sitemap validation: FAIL ({len(result['errors'])} errors; "
            f"{result.get('total_urls', 0)} URLs)",
            file=sys.stderr,
        )
        for error in result["errors"]:
            print(json.dumps(error, ensure_ascii=False), file=sys.stderr)
        return 1

    print(
        "Sitemap validation: PASS "
        f"({result['static_children']} static children, {result['dynamic_sitemaps']} dynamic, "
        f"{result['total_urls']} unique URLs, {result['freshness_checks']} freshness checks)"
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
