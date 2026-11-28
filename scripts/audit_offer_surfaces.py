#!/usr/bin/env python3
"""Audit commercial surfaces against the approved Beriklan Core Offer.

The auditor is local and read-only. It scans source files, optional built HTML,
and the local post corpus, then writes a JSON/Markdown evidence pair. It does
not contact production or change publication state.
"""
from __future__ import annotations

import argparse
import collections
import datetime as dt
import json
import re
from pathlib import Path
from typing import Any, Iterable

ROOT = Path(__file__).resolve().parents[1]
WEB = ROOT / "web"
SCHEMA_VERSION = "1.0"
SAMPLE_LIMIT = 25
AFFECTED_LIMIT = 500
SNIPPET_LIMIT = 240

PATTERNS = {
    "legacy_package": re.compile(
        r"\bStandart\b"
        r"|\bPaket\s+(?:Basic|Business|Starter)\b"
        r"|\bStandart\s*(?:dan|/)\s*Business\b"
        r"|(?<!Meta )(?<!Google )\b(?:Basic|Business)(?=\s*(?:</td>|[\"',)\]]))"
        r"|(?<!Meta )(?<!Google )\b(?:Basic|Business)\s+(?:untuk|dengan|lebih|mendapat|punya|memiliki|yang)\b",
        re.I,
    ),
    "included_ad_spend": re.compile(
        r"(?<!belum )(?<!tidak )(?:sudah\s+termasuk|termasuk)\s+(?:biaya\s+)?ad\s*spend"
        r"|(?<!belum )(?<!tidak )ad\s*spend\s+(?:sudah\s+)?termasuk",
        re.I,
    ),
    "three_month_contract": re.compile(
        r"(?:kontrak|komitmen)[^.\n]{0,35}(?:minimum|minimal)?\s*3\s+bulan"
        r"|(?:minimum|minimal)\s*3\s+bulan[^.\n]{0,35}(?:kontrak|komitmen)"
        r"|\b(?:minimum|minimal)\s+3\s+bulan\b"
        r"|kontrak\s+3\s+bulan",
        re.I,
    ),
    "price_mention": re.compile(r"\bRp\s?\d[\d.,–\-\s]*(?:jt|juta|rb|ribu|bln|bulan)?", re.I),
    "schema_price": re.compile(r"\b(?:priceRange|lowPrice|highPrice)\b", re.I),
    "www_canonical": re.compile(r"https?://www\.beriklan\.co\.id", re.I),
    "placeholder_phone": re.compile(r"\+62-22-XXXXXXX|(?:\+62[\s-]?)?0?811-919-328|\+62[\s-]81-1919-328|\+62-811-9193-328|081-1919-328", re.I),
    "offer_import": re.compile(r"(?:from\s+['\"][^'\"]*offer\.json['\"]|require\(['\"][^'\"]*offer\.json['\"]\))", re.I),
}

PAID_ADS_SLUGS = (
    "jasa-iklan-facebook",
    "jasa-iklan-instagram",
    "jasa-iklan-tiktok",
    "jasa-iklan-google",
    "jasa-iklan-youtube",
)


def utc_now() -> str:
    return dt.datetime.now(dt.timezone.utc).isoformat().replace("+00:00", "Z")


def clean_snippet(text: str) -> str:
    return re.sub(r"\s+", " ", text).strip()[:SNIPPET_LIMIT].rstrip()


def line_snippet(text: str, start: int, end: int) -> tuple[int, str]:
    line = text.count("\n", 0, start) + 1
    left = max(0, start - 90)
    right = min(len(text), end + 150)
    return line, clean_snippet(text[left:right])


def actionable_included_claim(text: str, match: re.Match[str]) -> bool:
    left = text[max(0, match.start() - 180):match.start()]
    right = text[match.end():match.end() + 100]
    if re.search(r"\b(?:apakah|apa)\b[^?]{0,140}$", left, re.I) and "?" in right:
        return False
    if re.match(r"\s*(?:\+|\(|dan\s+biaya\s+(?:jasa|agency))", right, re.I):
        return False
    return True


def source_family(relative: str) -> str:
    path = Path(relative)
    parts = path.parts
    name = path.name
    if relative == "src/data/offer.json":
        return "offer_source"
    if relative == "src/worker-entry.js":
        return "worker"
    if relative.startswith("src/components/"):
        return "components"
    if relative.startswith("src/data/"):
        return "data"
    if relative.startswith("scripts/"):
        return "generator_scripts"
    if relative.startswith("src/pages/"):
        if re.fullmatch(r"jasa-[a-z0-9-]+\.astro", name):
            return "paid_ads_core" if name[:-6] in PAID_ADS_SLUGS else "core_service"
        if len(parts) >= 4 and parts[2].startswith("harga-iklan-"):
            return "price_landing"
        if len(parts) >= 5 and parts[2].startswith("jasa-"):
            if "pilar" in parts:
                return "pillar"
            return "paid_ads_city" if parts[2] in PAID_ADS_SLUGS else "city_service"
        if name in {"index.astro", "order.astro", "kontak.astro"}:
            return "core_commercial"
    return "other"


def dist_family(relative: str) -> str:
    path = Path(relative)
    parts = path.parts
    if path.name in {"llms.txt", "llms-full.txt"}:
        return "llms"
    if parts and parts[0] == "blog":
        return "blog"
    if len(parts) >= 3 and parts[0].startswith("harga-iklan-"):
        return "price_landing"
    if len(parts) >= 3 and parts[0].startswith("jasa-"):
        if "pilar" in parts:
            return "pillar"
        return "paid_ads_city" if parts[0] in PAID_ADS_SLUGS else "city_service"
    if len(parts) == 2 and parts[0].startswith("jasa-") and path.name == "index.html":
        return "paid_ads_core" if parts[0] in PAID_ADS_SLUGS else "core_service"
    if len(parts) <= 2 and re.fullmatch(r"jasa-[a-z0-9-]+\.html", path.name):
        return "paid_ads_core" if path.stem in PAID_ADS_SLUGS else "core_service"
    if path.name in {"index.html", "order.html", "kontak.html"} and len(parts) <= 2:
        return "core_commercial"
    return "other"


def iter_source_files(web: Path) -> Iterable[Path]:
    for path in sorted((web / "src").rglob("*")):
        if path.is_file() and path.suffix in {".astro", ".svelte", ".js", ".mjs", ".ts", ".json"}:
            yield path
    worker = web / "src" / "worker-entry.js"
    if worker.exists():
        yield worker
    for path in sorted((web / "scripts").rglob("*")):
        if path.is_file() and path.suffix in {".py", ".js", ".mjs", ".cjs"}:
            yield path


def iter_dist_files(dist: Path) -> Iterable[Path]:
    for path in sorted(dist.rglob("*")):
        if path.is_file() and (path.suffix == ".html" or path.name in {"llms.txt", "llms-full.txt"}):
            yield path


def empty_pattern_counts() -> dict[str, Any]:
    return {
        "files_scanned": 0,
        "files_with_findings": 0,
        "patterns": {
            name: {"matches": 0, "files": 0, "samples": []}
            for name in PATTERNS
        },
    }


def scan_files(files: Iterable[Path], base: Path, family_fn) -> dict[str, Any]:
    result: dict[str, Any] = collections.defaultdict(empty_pattern_counts)
    seen: set[Path] = set()
    for path in files:
        if path in seen or path.resolve() == Path(__file__).resolve():
            continue
        seen.add(path)
        try:
            text = path.read_text(encoding="utf-8")
        except (OSError, UnicodeDecodeError):
            continue
        relative = path.relative_to(base).as_posix()
        family = family_fn(relative)
        bucket = result[family]
        bucket["files_scanned"] += 1
        file_has_finding = False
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
            file_has_finding = True
            finding = bucket["patterns"][name]
            finding["matches"] += len(matches)
            finding["files"] += 1
            for match in matches:
                if len(finding["samples"]) >= SAMPLE_LIMIT:
                    break
                line, snippet = line_snippet(text, match.start(), match.end())
                finding["samples"].append({"file": relative, "line": line, "snippet": snippet})
        if file_has_finding:
            bucket["files_with_findings"] += 1
    return dict(sorted(result.items()))


def scan_posts(path: Path) -> dict[str, Any]:
    result: dict[str, Any] = {
        "path": str(path),
        "entries_scanned": 0,
        "entries_with_findings": 0,
        "patterns": {
            name: {"entries": 0, "matches": 0, "samples": [], "affected_slugs": [], "affected_slugs_truncated": False}
            for name in PATTERNS
            if name not in {"offer_import", "www_canonical", "schema_price"}
        },
    }
    if not path.exists():
        result["status"] = "missing"
        return result
    try:
        posts = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, UnicodeDecodeError, json.JSONDecodeError) as exc:
        result["status"] = f"error: {exc}"
        return result
    if not isinstance(posts, list):
        result["status"] = "error: root must be a list"
        return result
    result["status"] = "ok"
    for post in posts:
        if not isinstance(post, dict):
            continue
        result["entries_scanned"] += 1
        fields = {key: post.get(key) for key in ("slug", "title", "excerpt", "content") if post.get(key)}
        text = "\n".join(str(value) for value in fields.values())
        entry_has_finding = False
        for name, pattern in PATTERNS.items():
            if name not in result["patterns"]:
                continue
            matches = list(pattern.finditer(text))
            if name == "included_ad_spend":
                matches = [match for match in matches if actionable_included_claim(text, match)]
            if not matches:
                continue
            entry_has_finding = True
            finding = result["patterns"][name]
            finding["entries"] += 1
            finding["matches"] += len(matches)
            if len(finding["affected_slugs"]) < AFFECTED_LIMIT:
                finding["affected_slugs"].append(post.get("slug"))
            else:
                finding["affected_slugs_truncated"] = True
            if len(finding["samples"]) < SAMPLE_LIMIT:
                finding["samples"].append({
                    "slug": post.get("slug"),
                    "title": post.get("title"),
                    "snippet": clean_snippet(matches[0].group(0)),
                })
        if entry_has_finding:
            result["entries_with_findings"] += 1
    return result


def audit_offer(path: Path) -> dict[str, Any]:
    result: dict[str, Any] = {"path": str(path), "status": "missing", "issues": []}
    if not path.exists():
        return result
    try:
        offer = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, UnicodeDecodeError, json.JSONDecodeError) as exc:
        result["status"] = f"error: {exc}"
        return result
    result["status"] = "ok"
    meta = offer.get("meta", {})
    result["version"] = meta.get("version")
    result["updated"] = meta.get("updated")
    result["waBase"] = meta.get("waBase")
    result["principle"] = meta.get("principle")
    result["retainer_services"] = len(offer.get("retainers", []))
    result["onetime_services"] = len(offer.get("onetime", []))
    result["bundles"] = len(offer.get("bundles", []))
    for key in ("version", "updated", "currency", "principle", "waBase", "waTemplate"):
        if not meta.get(key):
            result["issues"].append(f"meta.{key} is missing")
    if meta.get("waBase") != "https://wa.me/62811919328":
        result["issues"].append("meta.waBase does not match the approved WhatsApp number")
    trust = offer.get("trustRails", [])
    for required in ("Tanpa kontrak minimum", "Tanpa markup budget iklan", "Audit awal gratis"):
        if required not in trust:
            result["issues"].append(f"trust rail missing: {required}")
    services = [item.get("service") for item in offer.get("retainers", [])]
    duplicates = sorted(service for service, count in collections.Counter(services).items() if count > 1)
    if duplicates:
        result["issues"].append(f"duplicate retainer service keys: {', '.join(map(str, duplicates))}")
    result["retainer_fees"] = {
        item.get("service"): [tier.get("fee") for tier in item.get("tiers", [])]
        for item in offer.get("retainers", [])
    }
    return result


def md_table(headers: list[str], rows: list[list[Any]]) -> str:
    lines = ["| " + " | ".join(headers) + " |", "| " + " | ".join("---" for _ in headers) + " |"]
    for row in rows:
        lines.append("| " + " | ".join(str(value).replace("|", "\\|") for value in row) + " |")
    return "\n".join(lines)


def render_markdown(report: dict[str, Any]) -> str:
    lines = [
        "# Core Offer Surface Audit",
        "",
        f"- Generated: `{report['generated_at']}`",
        f"- Web root: `{report['web_root']}`",
        f"- Status: **{report['status']}**",
        "- Scope: local source, optional built HTML, and local post corpus; no production calls.",
        "",
        "## Offer source",
        "",
        f"- Path: `{report['offer']['path']}`",
        f"- Status: `{report['offer']['status']}`",
        f"- Version: `{report['offer'].get('version')}`",
        f"- Updated: `{report['offer'].get('updated')}`",
        f"- WhatsApp: `{report['offer'].get('waBase')}`",
        f"- Retainer services: {report['offer'].get('retainer_services')}",
        f"- One-time services: {report['offer'].get('onetime_services')}",
        f"- Bundles: {report['offer'].get('bundles')}",
    ]
    if report["offer"]["issues"]:
        lines.extend(["", "Issues:"])
        lines.extend(f"- {issue}" for issue in report["offer"]["issues"])
    for scan_key, title in (("source", "Source scan"), ("dist", "Built HTML scan")):
        scan = report.get(scan_key)
        if not scan:
            continue
        lines.extend(["", f"## {title}", ""])
        rows = []
        for family, bucket in scan.items():
            legacy = bucket["patterns"]["legacy_package"]
            included = bucket["patterns"]["included_ad_spend"]
            contract = bucket["patterns"]["three_month_contract"]
            prices = bucket["patterns"]["price_mention"]
            schema = bucket["patterns"]["schema_price"]
            rows.append([
                family,
                bucket["files_scanned"],
                legacy["matches"],
                included["matches"],
                contract["matches"],
                prices["matches"],
                schema["matches"],
            ])
        lines.append(md_table(
            ["Family", "Files", "Legacy package candidates", "Included ad-spend claims", "3-month contract candidates", "Price mentions", "Schema price"],
            rows,
        ))
    lines.extend(["", "## Local post corpus", ""])
    posts = report["posts"]
    lines.append(f"- Status: `{posts['status']}`")
    lines.append(f"- Entries scanned: {posts['entries_scanned']}")
    lines.append(f"- Entries with findings: {posts['entries_with_findings']}")
    post_rows = []
    for name, finding in posts["patterns"].items():
        post_rows.append([name, finding["entries"], finding["matches"]])
    lines.extend(["", md_table(["Pattern", "Entries", "Matches"], post_rows)])
    lines.extend(["", "## Bounded samples", ""])
    for scan_key, title in (("source", "Source"), ("dist", "Built HTML")):
        scan = report.get(scan_key)
        if not scan:
            continue
        for family, bucket in scan.items():
            for name, finding in bucket["patterns"].items():
                if name in {"price_mention", "www_canonical", "schema_price"}:
                    continue
                for sample in finding["samples"][:3]:
                    lines.append(f"- **{title} / {family} / {name}** — `{sample['file']}:{sample['line']}`: {sample['snippet']}")
    for name, finding in posts["patterns"].items():
        for sample in finding["samples"][:3]:
            lines.append(f"- **Posts / {name}** — `{sample.get('slug')}`: {sample.get('snippet')}")
    return "\n".join(lines) + "\n"


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--web", type=Path, default=WEB)
    parser.add_argument("--dist", type=Path)
    parser.add_argument("--posts", type=Path)
    parser.add_argument("--output", type=Path, required=True)
    return parser.parse_args()


def main() -> int:
    args = parse_args()
    web = args.web.resolve()
    output = args.output.resolve()
    markdown_output = output.with_suffix(".md")
    if output.exists() or markdown_output.exists():
        raise SystemExit("Refusing to overwrite existing audit artifacts")
    source_files = list(iter_source_files(web))
    report: dict[str, Any] = {
        "schema_version": SCHEMA_VERSION,
        "generated_at": utc_now(),
        "web_root": str(web),
        "offer": audit_offer(web / "src" / "data" / "offer.json"),
        "source": scan_files(source_files, web, source_family),
        "posts": scan_posts(args.posts or web / "src" / "data" / "posts.json"),
    }
    if args.dist:
        dist = args.dist.resolve()
        report["dist_root"] = str(dist)
        report["dist"] = scan_files(iter_dist_files(dist), dist, dist_family)
    else:
        default_dist = web / "dist"
        if default_dist.exists():
            report["dist_root"] = str(default_dist)
            report["dist"] = scan_files(iter_dist_files(default_dist), default_dist, dist_family)
    critical_families = (
        "paid_ads_core", "core_service", "paid_ads_city", "city_service",
        "price_landing", "pillar", "worker", "generator_scripts",
    )
    critical_matches = sum(
        report["source"].get(family, {}).get("patterns", {}).get(name, {}).get("matches", 0)
        for family in critical_families
        for name in ("legacy_package", "included_ad_spend", "three_month_contract")
    )
    report["critical_candidate_matches"] = critical_matches
    report["status"] = "action_required" if critical_matches or report["offer"]["issues"] else "pass"
    output.parent.mkdir(parents=True, exist_ok=True)
    output.write_text(json.dumps(report, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    markdown_output.write_text(render_markdown(report), encoding="utf-8")
    print(json.dumps({
        "status": report["status"],
        "critical_candidate_matches": critical_matches,
        "posts_with_findings": report["posts"]["entries_with_findings"],
        "json": str(output),
        "markdown": str(markdown_output),
    }, ensure_ascii=False))
    return 1 if report["status"] == "action_required" else 0


if __name__ == "__main__":
    raise SystemExit(main())
