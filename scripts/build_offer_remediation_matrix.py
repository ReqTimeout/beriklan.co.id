#!/usr/bin/env python3
"""Build a local, page-level Core Offer remediation matrix.

The matrix is planning evidence only. It does not edit site files, contact
production, change publication state, delete data, or modify noindex behavior.
"""
from __future__ import annotations

import argparse
import collections
import datetime as dt
import hashlib
import json
import re
from pathlib import Path
from typing import Any, Iterable

from audit_offer_surfaces import PATTERNS, actionable_included_claim, clean_snippet, source_family

ROOT = Path(__file__).resolve().parents[1]
WEB = ROOT / "web"
CRITICAL_PATTERNS = ("legacy_package", "included_ad_spend", "three_month_contract")
POST_REVIEW_PATTERNS = (*CRITICAL_PATTERNS, "placeholder_phone")

FAMILY_POLICY = {
    "core_commercial": {
        "action": "Align homepage/order/contact/legal entity data, offer copy, schema, and WhatsApp context with the approved offer source.",
        "gate": "ui_copy_approval",
    },
    "paid_ads_core": {
        "action": "Keep inquiry-only pricing; remove legacy package FAQ copy and any price-bearing claims or Offer price ranges.",
        "gate": "ui_copy_approval",
    },
    "core_service": {
        "action": "Replace legacy tiers, prices, and contract FAQs with the approved service architecture.",
        "gate": "ui_copy_approval",
    },
    "city_service": {
        "action": "Replace hardcoded legacy tiers, prices, contract FAQs, and phone variants with approved source-derived values.",
        "gate": "ui_copy_approval",
    },
    "paid_ads_city": {
        "action": "Apply the paid-ads inquiry-only policy to city service pages: remove public prices and price-bearing FAQ/schema claims, then use contextual inquiry CTAs.",
        "gate": "ui_copy_approval",
    },
    "price_landing": {
        "action": "Derive title, description, body copy, schema price range, and breadcrumbs from the approved source; remove www entity URLs.",
        "gate": "ui_copy_approval",
    },
    "pillar": {
        "action": "Align embedded first-party offer data and contract claims; preserve clearly attributed market comparisons.",
        "gate": "ui_copy_approval",
    },
    "worker": {
        "action": "Generate llms.txt and llms-full.txt commercial facts from the approved offer source.",
        "gate": "worker_deploy_approval",
    },
    "generator_scripts": {
        "action": "Update generation prompts/templates and add offer validation before any new draft is published.",
        "gate": "local_nonvisual_then_publish_approval",
    },
    "components": {
        "action": "Derive commercial values and recommendations from the approved offer source; preserve layout unless separately approved.",
        "gate": "ui_copy_approval",
    },
    "data": {
        "action": "Separate canonical offer data from article corpus data; review contradictions before any content replacement.",
        "gate": "source_contract_or_content_approval",
    },
    "offer_source": {
        "action": "Track and version the approved offer source after the source contract is defined.",
        "gate": "local_nonvisual",
    },
    "other": {
        "action": "Review the surfaced claim in context and classify it before any change.",
        "gate": "manual_review",
    },
}

SPECIAL_ACTIONS = {
    "src/pages/index.astro": "Use apex canonical/entity URLs, one phone format, approved priceRange, and a natural primary-keyword H1.",
    "src/pages/kontak.astro": "Replace the stale LocalBusiness priceRange and normalize entity/contact fields.",
    "src/pages/order.astro": "Normalize the visible phone and derive service/package options and WhatsApp prefill from the approved source.",
    "src/pages/terms-of-service.astro": "Reconcile legal contract wording with the approved no-minimum-contract policy before UI changes.",
    "src/components/AuditTool.svelte": "Replace the Starter/Growth/Scale recommendation matrix with approved service/tier logic.",
    "src/components/Services.astro": "Replace hardcoded fee labels with values derived from the approved source.",
    "src/data/services.json": "Reconcile service tiers, FAQs, and the remaining three-month contract answers with the approved source.",
    "src/data/city-content.json": "Review generated city copy for legacy package and price claims before regeneration.",
    "src/data/posts.json": "Preserve all rows; export complete candidate manifests and replace only after separate explicit approval.",
}


def utc_now() -> str:
    return dt.datetime.now(dt.timezone.utc).isoformat().replace("+00:00", "Z")


def sha256(path: Path) -> str:
    return hashlib.sha256(path.read_bytes()).hexdigest()


def scan_text(text: str) -> dict[str, Any]:
    findings: dict[str, Any] = {}
    for name, pattern in PATTERNS.items():
        matches = list(pattern.finditer(text))
        if name == "included_ad_spend":
            matches = [match for match in matches if actionable_included_claim(text, match)]
        if name == "www_canonical":
            matches = [
                match for match in matches
                if re.search(
                    r"canonical|[\"']url[\"']|@id|rel=[\"']canonical",
                    text[max(0, match.start() - 240):min(len(text), match.end() + 240)],
                    re.I,
                )
            ]
        if not matches:
            continue
        findings[name] = {
            "matches": len(matches),
            "samples": [clean_snippet(match.group(0)) for match in matches[:3]],
        }
    return findings


def read_json(path: Path) -> Any:
    return json.loads(path.read_text(encoding="utf-8"))


def static_route(relative: str) -> str | None:
    path = Path(relative)
    parts = path.parts
    if len(parts) < 3 or parts[:2] != ("src", "pages") or path.suffix != ".astro":
        return None
    if any(part.startswith("[") for part in parts[2:]):
        return None
    route_parts = list(parts[2:-1])
    if path.stem != "index":
        route_parts.append(path.stem)
    return "/" + "/".join(route_parts) + ("/" if route_parts else "")


def iter_page_sources(web: Path) -> Iterable[Path]:
    for path in sorted((web / "src" / "pages").rglob("*.astro")):
        relative = path.relative_to(web).as_posix()
        if static_route(relative):
            yield path
        elif path.name == "[city].astro" and path.parent.name.startswith("harga-iklan-"):
            yield path


def make_surface(
    route: str,
    source: str,
    family: str,
    findings: dict[str, Any],
    url_count: int = 1,
) -> dict[str, Any]:
    policy = FAMILY_POLICY[family]
    critical = sum(findings.get(name, {}).get("matches", 0) for name in CRITICAL_PATTERNS)
    return {
        "route": route,
        "source": source,
        "family": family,
        "url_count": url_count,
        "critical_candidate_matches": critical,
        "findings": findings,
        "action": SPECIAL_ACTIONS.get(source, policy["action"]),
        "gate": policy["gate"],
        "status": "remediation_required" if critical else "review_required",
        "deletion": False,
        "noindex_change": False,
    }


def build_surfaces(web: Path) -> list[dict[str, Any]]:
    surfaces: list[dict[str, Any]] = []
    cities = [city for city in read_json(web / "src" / "data" / "cities.json") if not city.get("is_international")]
    for path in iter_page_sources(web):
        relative = path.relative_to(web).as_posix()
        text = path.read_text(encoding="utf-8")
        findings = scan_text(text)
        route = static_route(relative)
        if route:
            family = source_family(relative)
            if relative == "src/pages/terms-of-service.astro":
                family = "core_commercial"
            surfaces.append(make_surface(route, relative, family, findings))
            continue
        section = path.parent.name
        family = source_family(relative)
        for city in cities:
            city_route = f"/{section}/{city['slug']}/"
            surfaces.append(make_surface(city_route, relative, family, findings))

    worker = web / "src" / "worker-entry.js"
    worker_findings = scan_text(worker.read_text(encoding="utf-8"))
    for route in ("/llms.txt", "/llms-full.txt"):
        surfaces.append(make_surface(route, "src/worker-entry.js", "worker", worker_findings))

    special_sources = (
        "src/components/AuditTool.svelte",
        "src/components/Services.astro",
        "src/components/FeeVsPercent.astro",
        "src/components/OrderWizard.svelte",
        "src/components/Schema.astro",
        "src/layouts/Layout.astro",
        "src/data/offer.json",
        "src/data/services.json",
        "src/data/city-content.json",
        "src/data/posts.json",
    )
    seen_sources: set[str] = set()
    for relative in special_sources:
        path = web / relative
        if not path.exists():
            continue
        seen_sources.add(relative)
        family = source_family(relative)
        surfaces.append(make_surface(
            f"source:{relative}",
            relative,
            family,
            scan_text(path.read_text(encoding="utf-8")),
        ))

    for path in sorted((web / "src" / "data").rglob("*")):
        if not path.is_file() or path.suffix != ".json":
            continue
        relative = path.relative_to(web).as_posix()
        if relative in seen_sources:
            continue
        findings = scan_text(path.read_text(encoding="utf-8"))
        if not any(name in findings for name in (*CRITICAL_PATTERNS, "price_mention", "placeholder_phone")):
            continue
        surfaces.append(make_surface(f"source:{relative}", relative, "data", findings))

    for path in sorted((web / "scripts").rglob("*")):
        if not path.is_file() or path.suffix not in {".py", ".js", ".mjs", ".cjs"}:
            continue
        relative = path.relative_to(web).as_posix()
        findings = scan_text(path.read_text(encoding="utf-8"))
        if not any(name in findings for name in (*CRITICAL_PATTERNS, "price_mention", "placeholder_phone")):
            continue
        surfaces.append(make_surface(f"source:{relative}", relative, "generator_scripts", findings))
    return surfaces


def build_post_review(posts_path: Path) -> dict[str, Any]:
    posts = read_json(posts_path)
    result: dict[str, Any] = {
        "path": str(posts_path),
        "entries_scanned": len(posts),
        "patterns": {
            name: {"entries": 0, "matches": 0, "slugs": [], "samples": []}
            for name in POST_REVIEW_PATTERNS
        },
        "policy": "Candidates only. Preserve every row; no automatic replacement, deletion, or noindex change.",
    }
    for post in posts:
        if not isinstance(post, dict):
            continue
        text = "\n".join(str(post.get(key)) for key in ("slug", "title", "excerpt", "content") if post.get(key))
        for name in POST_REVIEW_PATTERNS:
            matches = list(PATTERNS[name].finditer(text))
            if name == "included_ad_spend":
                matches = [match for match in matches if actionable_included_claim(text, match)]
            if not matches:
                continue
            finding = result["patterns"][name]
            finding["entries"] += 1
            finding["matches"] += len(matches)
            finding["slugs"].append(post.get("slug"))
            if len(finding["samples"]) < 10:
                finding["samples"].append({
                    "slug": post.get("slug"),
                    "title": post.get("title"),
                    "snippet": clean_snippet(text[max(0, matches[0].start() - 80):matches[0].end() + 120]),
                })
    return result


def md_table(headers: list[str], rows: list[list[Any]]) -> str:
    lines = ["| " + " | ".join(headers) + " |", "| " + " | ".join("---" for _ in headers) + " |"]
    for row in rows:
        lines.append("| " + " | ".join(str(value).replace("|", "\\|") for value in row) + " |")
    return "\n".join(lines)


def render_markdown(report: dict[str, Any]) -> str:
    lines = [
        "# Core Offer Remediation Matrix",
        "",
        f"- Generated: `{report['generated_at']}`",
        f"- Audit evidence: `{report['audit']['path']}`",
        f"- Audit SHA-256: `{report['audit']['sha256']}`",
        f"- Offer source SHA-256: `{report['offer_source']['sha256']}`",
        f"- Page/source surfaces: {report['summary']['surfaces']}",
        f"- Expanded URLs: {report['summary']['expanded_urls']}",
        "- Safety: no deletion, no `noindex` change, no production call, and no automatic article replacement.",
        "",
        "## Gate summary",
        "",
    ]
    gate_rows = []
    for gate, count in sorted(report["summary"]["by_gate"].items()):
        gate_rows.append([gate, count])
    lines.append(md_table(["Gate", "Surfaces"], gate_rows))

    lines.extend(["", "## Family summary", ""])
    family_rows = []
    for family, item in sorted(report["summary"]["by_family"].items()):
        family_rows.append([
            family,
            item["surfaces"],
            item["expanded_urls"],
            item["critical_candidate_matches"],
            item["gate"],
        ])
    lines.append(md_table(
        ["Family", "Surfaces", "Expanded URLs", "Critical candidates", "Default gate"],
        family_rows,
    ))

    lines.extend(["", "## High-risk named surfaces", ""])
    named = [surface for surface in report["surfaces"] if surface["source"] in SPECIAL_ACTIONS or surface["family"] == "worker"]
    named_rows = [[surface["route"], surface["source"], surface["critical_candidate_matches"], surface["gate"]] for surface in named]
    lines.append(md_table(["Route/source", "File", "Critical candidates", "Gate"], named_rows))

    lines.extend(["", "## Page-level route inventory", ""])
    route_rows = [[surface["route"], surface["family"], surface["critical_candidate_matches"], surface["gate"]] for surface in report["surfaces"] if not surface["route"].startswith("source:")]
    lines.append(md_table(["Route", "Family", "Critical candidates", "Gate"], route_rows))

    lines.extend(["", "## Article corpus review manifest", ""])
    lines.append("The JSON artifact contains complete slug lists for each candidate pattern. These are review candidates, not confirmed first-party contradictions.")
    lines.append("")
    post_rows = [[name, item["entries"], item["matches"]] for name, item in report["post_review"]["patterns"].items()]
    lines.append(md_table(["Pattern", "Entries", "Matches"], post_rows))
    lines.extend(["", "### Bounded article samples", ""])
    for name, finding in report["post_review"]["patterns"].items():
        for sample in finding["samples"][:3]:
            lines.append(f"- **{name}** — `{sample['slug']}`: {sample['snippet']}")
    return "\n".join(lines) + "\n"


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--web", type=Path, default=WEB)
    parser.add_argument("--audit", type=Path, required=True)
    parser.add_argument("--output", type=Path, required=True)
    return parser.parse_args()


def main() -> int:
    args = parse_args()
    web = args.web.resolve()
    audit_path = args.audit.resolve()
    output = args.output.resolve()
    markdown_output = output.with_suffix(".md")
    if output.exists() or markdown_output.exists():
        raise SystemExit("Refusing to overwrite existing matrix artifacts")
    audit = read_json(audit_path)
    surfaces = build_surfaces(web)
    by_gate: collections.Counter[str] = collections.Counter(surface["gate"] for surface in surfaces)
    by_family: dict[str, dict[str, Any]] = {}
    for surface in surfaces:
        item = by_family.setdefault(surface["family"], {
            "surfaces": 0,
            "expanded_urls": 0,
            "critical_candidate_matches": 0,
            "gate": surface["gate"],
        })
        item["surfaces"] += 1
        item["expanded_urls"] += surface["url_count"]
        item["critical_candidate_matches"] += surface["critical_candidate_matches"]
    report = {
        "schema_version": "1.0",
        "generated_at": utc_now(),
        "audit": {"path": str(audit_path), "sha256": sha256(audit_path), "critical_candidate_matches": audit.get("critical_candidate_matches")},
        "offer_source": {"path": str(web / "src" / "data" / "offer.json"), "sha256": sha256(web / "src" / "data" / "offer.json")},
        "summary": {
            "surfaces": len(surfaces),
            "expanded_urls": sum(surface["url_count"] for surface in surfaces),
            "by_gate": dict(sorted(by_gate.items())),
            "by_family": dict(sorted(by_family.items())),
        },
        "surfaces": surfaces,
        "post_review": build_post_review(web / "src" / "data" / "posts.json"),
        "safety": {"deletion": False, "noindex_change": False, "production_calls": False, "automatic_article_replacement": False},
    }
    output.parent.mkdir(parents=True, exist_ok=True)
    output.write_text(json.dumps(report, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    markdown_output.write_text(render_markdown(report), encoding="utf-8")
    print(json.dumps({
        "status": "ok",
        "surfaces": report["summary"]["surfaces"],
        "expanded_urls": report["summary"]["expanded_urls"],
        "json": str(output),
        "markdown": str(markdown_output),
    }, ensure_ascii=False))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
