#!/usr/bin/env python3
"""Validate rendered canonicals and business JSON-LD against built page paths."""

from __future__ import annotations

import argparse
import json
import re
import sys
from html import unescape
from pathlib import Path
from urllib.parse import urlparse

WEB = Path(__file__).resolve().parents[1]
DEFAULT_DIST = WEB / "dist"
SITE = "https://beriklan.co.id"
SITE_HOST = "beriklan.co.id"
CORRECT_TELEPHONE = "+62811919328"
PHONE_NODE_TYPES = {"LocalBusiness", "ProfessionalService", "ContactPoint"}
JSON_LD_PATTERN = re.compile(
    r"<script\b[^>]*\btype\s*=\s*[\"']application/ld\+json[\"'][^>]*>(.*?)</script\s*>",
    re.IGNORECASE | re.DOTALL,
)
CANONICAL_PATTERN = re.compile(
    r"<link\b(?=[^>]*\brel\s*=\s*[\"']canonical[\"'])"
    r"(?=[^>]*\bhref\s*=\s*[\"']([^\"']+)[\"'])[^>]*>",
    re.IGNORECASE,
)


def iter_nodes(value):
    if isinstance(value, dict):
        yield value
        for child in value.values():
            yield from iter_nodes(child)
    elif isinstance(value, list):
        for child in value:
            yield from iter_nodes(child)


def node_types(node: dict) -> list[str]:
    value = node.get("@type")
    if isinstance(value, str):
        return [value]
    if isinstance(value, list):
        return [item for item in value if isinstance(item, str)]
    return []


def route_for_page(path: Path, dist: Path) -> str:
    relative = path.relative_to(dist)
    if relative.as_posix() == "index.html":
        return "/"
    return "/" + relative.parent.as_posix().strip("/") + "/"


def normalized_path(value: str) -> str:
    return urlparse(value).path.rstrip("/")


def has_canonical_origin(value: object, *, allow_fragment: bool = False) -> bool:
    if not isinstance(value, str) or not value.strip():
        return False
    parsed = urlparse(value.strip())
    return (
        parsed.scheme == "https"
        and parsed.netloc == SITE_HOST
        and not parsed.params
        and not parsed.query
        and (allow_fragment or not parsed.fragment)
    )


def validate_dist(dist: Path) -> dict:
    errors = []
    pages_scanned = 0
    canonical_links = 0
    local_business_nodes = 0
    telephone_nodes = 0
    faq_pages = 0

    if not dist.is_dir():
        return {
            "status": "fail",
            "dist": str(dist),
            "pages_scanned": 0,
            "canonical_links": 0,
            "local_business_nodes": 0,
            "telephone_nodes": 0,
            "faq_pages": 0,
            "errors": [{"type": "missing_dist", "message": "dist/ not found; run the build first"}],
        }

    for path in sorted(dist.rglob("index.html")):
        relative = path.relative_to(dist)
        if "blog" in relative.parts:
            continue

        pages_scanned += 1
        route = route_for_page(path, dist)
        source = path.read_text(encoding="utf-8", errors="replace")
        canonicals = [unescape(match.group(1)).strip() for match in CANONICAL_PATTERN.finditer(source)]
        canonical_links += len(canonicals)
        if not canonicals:
            errors.append({
                "type": "missing_canonical",
                "file": relative.as_posix(),
                "route": route,
            })
        elif len(canonicals) > 1:
            errors.append({
                "type": "duplicate_canonical",
                "file": relative.as_posix(),
                "route": route,
                "canonicals": canonicals,
            })
        else:
            expected = f"{SITE}{route}"
            if canonicals[0] != expected:
                errors.append({
                    "type": "canonical_mismatch",
                    "file": relative.as_posix(),
                    "route": route,
                    "canonical": canonicals[0],
                    "expected": expected,
                })

        blocks = JSON_LD_PATTERN.findall(source)
        page_faq_pages = 0
        for block_index, block in enumerate(blocks, 1):
            try:
                payload = json.loads(block)
            except json.JSONDecodeError as exc:
                errors.append({
                    "type": "invalid_jsonld",
                    "file": relative.as_posix(),
                    "route": route,
                    "block": block_index,
                    "message": str(exc),
                })
                continue

            for node in iter_nodes(payload):
                types = node_types(node)
                if "FAQPage" in types:
                    page_faq_pages += 1
                    faq_pages += 1

                if "LocalBusiness" in types:
                    local_business_nodes += 1
                    business_url = node.get("url")
                    if not isinstance(business_url, str) or not business_url.strip():
                        errors.append({
                            "type": "missing_local_business_url",
                            "file": relative.as_posix(),
                            "route": route,
                        })
                    elif not has_canonical_origin(business_url):
                        errors.append({
                            "type": "noncanonical_local_business_host",
                            "file": relative.as_posix(),
                            "route": route,
                            "url": business_url,
                        })
                    elif normalized_path(business_url) != normalized_path(route):
                        errors.append({
                            "type": "local_business_path_mismatch",
                            "file": relative.as_posix(),
                            "route": route,
                            "url": business_url,
                        })

                    node_id = node.get("@id")
                    if node_id is not None:
                        if not isinstance(node_id, str) or not node_id.strip():
                            errors.append({
                                "type": "invalid_local_business_id",
                                "file": relative.as_posix(),
                                "route": route,
                                "@id": node_id,
                            })
                        elif not has_canonical_origin(node_id, allow_fragment=True):
                            errors.append({
                                "type": "noncanonical_local_business_id_host",
                                "file": relative.as_posix(),
                                "route": route,
                                "@id": node_id,
                            })
                        elif normalized_path(node_id) != normalized_path(route):
                            errors.append({
                                "type": "local_business_id_path_mismatch",
                                "file": relative.as_posix(),
                                "route": route,
                                "@id": node_id,
                            })

                if set(types) & PHONE_NODE_TYPES:
                    telephone_nodes += 1
                    telephone = node.get("telephone")
                    if telephone != CORRECT_TELEPHONE:
                        errors.append({
                            "type": "invalid_business_telephone",
                            "file": relative.as_posix(),
                            "route": route,
                            "node_types": types,
                            "telephone": telephone,
                            "expected": CORRECT_TELEPHONE,
                        })

        if page_faq_pages > 1:
            errors.append({
                "type": "duplicate_faqpage",
                "file": relative.as_posix(),
                "route": route,
                "count": page_faq_pages,
            })

    if pages_scanned == 0:
        errors.append({
            "type": "no_non_blog_html",
            "message": "no non-blog index.html files found",
        })

    return {
        "status": "fail" if errors else "pass",
        "dist": str(dist),
        "pages_scanned": pages_scanned,
        "canonical_links": canonical_links,
        "local_business_nodes": local_business_nodes,
        "telephone_nodes": telephone_nodes,
        "faq_pages": faq_pages,
        "errors": errors,
    }


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--dist", type=Path, default=DEFAULT_DIST, help="built site directory (default: web/dist)")
    args = parser.parse_args()
    result = validate_dist(args.dist)

    if result["errors"]:
        print(
            f"LocalBusiness/schema validation: FAIL ({len(result['errors'])} errors; "
            f"{result['pages_scanned']} pages, {result['canonical_links']} canonicals, "
            f"{result['telephone_nodes']} telephone nodes, {result['faq_pages']} FAQPage nodes)",
            file=sys.stderr,
        )
        for error in result["errors"]:
            print(json.dumps(error, ensure_ascii=False), file=sys.stderr)
        return 1

    print(
        f"LocalBusiness/schema validation: PASS ({result['pages_scanned']} pages, "
        f"{result['canonical_links']} canonicals, {result['local_business_nodes']} LocalBusiness nodes, "
        f"{result['telephone_nodes']} telephone nodes, {result['faq_pages']} FAQPage nodes)"
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
