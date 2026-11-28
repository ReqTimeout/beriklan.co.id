#!/usr/bin/env python3
"""Validate the canonical Beriklan Core Offer without changing site data.

The validator implements the local JSON Schema subset used by offer.schema.json,
then applies approved business invariants. It is read-only and performs no
production calls. An optional services.json comparison reports source drift.
"""
from __future__ import annotations

import argparse
import datetime as dt
import hashlib
import json
import re
from pathlib import Path
from typing import Any

ROOT = Path(__file__).resolve().parents[1]
DEFAULT_OFFER = ROOT / "web" / "src" / "data" / "offer.json"
DEFAULT_SCHEMA = ROOT / "web" / "src" / "data" / "offer.schema.json"
DEFAULT_SERVICES = ROOT / "web" / "src" / "data" / "services.json"

APPROVED_RETAINER_FEES = {
    "jasa-iklan-facebook": [3500000],
    "jasa-iklan-google": [2500000, 3500000, 5000000],
    "jasa-iklan-tiktok": [2500000, 4000000],
    "jasa-iklan-youtube": [2500000, 4000000],
    "jasa-iklan-instagram": [3500000],
    "jasa-seo": [2500000],
    "jasa-digital-marketing": [6000000],
    "jasa-kelola-instagram": [2500000, 3500000, 0],
    "jasa-kelola-tiktok": [2500000, 4500000, 7500000],
    "jasa-buzzer-live": [25000],
}
APPROVED_ONETIME_FEES = {
    ("jasa-pembuatan-landing-page", "Landing Page"): 2000000,
    ("jasa-pembuatan-website", "Website company profile"): 5000000,
    ("jasa-pembuatan-website", "Toko online"): 8000000,
    ("jasa-pembuatan-website", "Custom"): 0,
}
APPROVED_ONETIME_LABELS = {
    ("jasa-pembuatan-landing-page", "Landing Page"): "2.000.000",
    ("jasa-pembuatan-website", "Website company profile"): "5.000.000 – 8.000.000",
    ("jasa-pembuatan-website", "Toko online"): "8.000.000 – 15.000.000",
    ("jasa-pembuatan-website", "Custom"): "quote",
}
APPROVED_BUNDLES = {
    "Paket Start": (4900000, 3500000),
    "Paket Grow": (6900000, 5500000),
    "Paket Full": (9900000, 5500000),
}
PAID_ADS_SLUGS = {
    "jasa-iklan-facebook",
    "jasa-iklan-instagram",
    "jasa-iklan-tiktok",
    "jasa-iklan-google",
    "jasa-iklan-youtube",
}
REQUIRED_TRUST_RAILS = {
    "Tanpa kontrak minimum",
    "Tanpa markup budget iklan",
    "Audit awal gratis",
    "Akun iklan 100% milik klien",
    "Laporan tiap Senin bahasa manusia",
}


def idr_label(value: int) -> str:
    return f"{value:,}".replace(",", ".")


FORBIDDEN_PATTERNS = {
    "legacy_package": re.compile(r"\bStandart\b|\bPaket\s+(?:Basic|Business)\b", re.I),
    "included_ad_spend": re.compile(
        r"(?<!tidak\s)(?<!belum\s)(?:sudah\s+termasuk|termasuk)\s+(?:biaya\s+)?ad\s*spend",
        re.I,
    ),
    "three_month_contract": re.compile(r"\b(?:kontrak|komitmen)\b[^.\n]{0,40}\b3\s+bulan\b|\bminimum\s+3\s+bulan\b", re.I),
    "www_entity": re.compile(r"https?://www\.beriklan\.co\.id", re.I),
    "malformed_phone": re.compile(r"\+62-22-XXXXXXX|(?:\+62[\s-]?)?0?811-919-328|\+62[\s-]81-1919-328|\+62-811-9193-328|081-1919-328", re.I),
}


def utc_now() -> str:
    return dt.datetime.now(dt.timezone.utc).isoformat().replace("+00:00", "Z")


def sha256(path: Path) -> str:
    return hashlib.sha256(path.read_bytes()).hexdigest()


def load_json(path: Path) -> Any:
    return json.loads(path.read_text(encoding="utf-8"))


def resolve_ref(root: dict[str, Any], ref: str) -> dict[str, Any]:
    if not ref.startswith("#/"):
        raise ValueError(f"unsupported schema reference: {ref}")
    node: Any = root
    for part in ref[2:].split("/"):
        node = node[part.replace("~1", "/").replace("~0", "~")]
    if not isinstance(node, dict):
        raise ValueError(f"schema reference is not an object: {ref}")
    return node


def type_matches(value: Any, expected: str) -> bool:
    if expected == "object":
        return isinstance(value, dict)
    if expected == "array":
        return isinstance(value, list)
    if expected == "string":
        return isinstance(value, str)
    if expected == "integer":
        return isinstance(value, int) and not isinstance(value, bool)
    if expected == "number":
        return isinstance(value, (int, float)) and not isinstance(value, bool)
    if expected == "boolean":
        return isinstance(value, bool)
    if expected == "null":
        return value is None
    raise ValueError(f"unsupported schema type: {expected}")


def schema_errors(value: Any, schema: dict[str, Any], root: dict[str, Any], path: str = "$") -> list[str]:
    errors: list[str] = []
    if "$ref" in schema:
        return schema_errors(value, resolve_ref(root, schema["$ref"]), root, path)
    expected_type = schema.get("type")
    if expected_type and not type_matches(value, expected_type):
        return [f"{path}: expected {expected_type}, got {type(value).__name__}"]
    if "const" in schema and value != schema["const"]:
        errors.append(f"{path}: expected constant {schema['const']!r}")
    if isinstance(value, dict):
        for key in schema.get("required", []):
            if key not in value:
                errors.append(f"{path}.{key}: required property is missing")
        properties = schema.get("properties", {})
        if schema.get("additionalProperties") is False:
            for key in sorted(set(value) - set(properties)):
                errors.append(f"{path}.{key}: additional property is not allowed")
        for key, child_schema in properties.items():
            if key in value:
                errors.extend(schema_errors(value[key], child_schema, root, f"{path}.{key}"))
    if isinstance(value, list):
        if len(value) < schema.get("minItems", 0):
            errors.append(f"{path}: expected at least {schema['minItems']} items")
        if "maxItems" in schema and len(value) > schema["maxItems"]:
            errors.append(f"{path}: expected at most {schema['maxItems']} items")
        if schema.get("uniqueItems"):
            serialized = [json.dumps(item, ensure_ascii=False, sort_keys=True) for item in value]
            if len(serialized) != len(set(serialized)):
                errors.append(f"{path}: items must be unique")
        if "items" in schema:
            for index, item in enumerate(value):
                errors.extend(schema_errors(item, schema["items"], root, f"{path}[{index}]"))
    if isinstance(value, str):
        if len(value) < schema.get("minLength", 0):
            errors.append(f"{path}: string is shorter than {schema['minLength']}")
        if "pattern" in schema and re.search(schema["pattern"], value) is None:
            errors.append(f"{path}: string does not match {schema['pattern']}")
        if schema.get("format") == "date":
            try:
                dt.date.fromisoformat(value)
            except ValueError:
                errors.append(f"{path}: expected an ISO date")
    if isinstance(value, (int, float)) and not isinstance(value, bool):
        if "minimum" in schema and value < schema["minimum"]:
            errors.append(f"{path}: value is below minimum {schema['minimum']}")
    return errors


def semantic_errors(offer: dict[str, Any]) -> list[str]:
    errors: list[str] = []
    meta = offer.get("meta")
    if not isinstance(meta, dict):
        meta = {}

    retainers = offer.get("retainers", [])
    by_service: dict[str, list[dict[str, Any]]] = {}
    if isinstance(retainers, list):
        for index, retainer in enumerate(retainers):
            if not isinstance(retainer, dict):
                errors.append(f"retainers[{index}]: expected object")
                continue
            service = retainer.get("service")
            if not isinstance(service, str):
                errors.append(f"retainers[{index}].service: expected string")
                continue
            if service in by_service:
                errors.append(f"retainers: duplicate service key {service}")
            tiers = retainer.get("tiers", [])
            if not isinstance(tiers, list):
                errors.append(f"retainers.{service}.tiers: expected array")
                tiers = []
            by_service[service] = tiers
            tier_names = [
                tier.get("name")
                for tier in tiers
                if isinstance(tier, dict) and isinstance(tier.get("name"), str)
            ]
            if len(tier_names) != len(set(tier_names)):
                errors.append(f"retainers.{service}: duplicate tier names")
    if set(by_service) != set(APPROVED_RETAINER_FEES):
        errors.append(
            "retainers: service set differs from approved architecture; "
            f"missing={sorted(set(APPROVED_RETAINER_FEES) - set(by_service))}, "
            f"unexpected={sorted(set(by_service) - set(APPROVED_RETAINER_FEES))}"
        )
    for service, expected_fees in APPROVED_RETAINER_FEES.items():
        tiers = [tier for tier in by_service.get(service, []) if isinstance(tier, dict)]
        actual_fees = [tier.get("fee") for tier in tiers]
        if actual_fees != expected_fees:
            errors.append(f"retainers.{service}: fees {actual_fees} differ from approved {expected_fees}")
        for tier in tiers:
            fee = tier.get("fee")
            label = tier.get("feeLabel")
            if service == "jasa-buzzer-live" and fee == 25000:
                expected_label = "25rb – 175rb"
            elif fee == 0:
                expected_label = "custom"
            elif isinstance(fee, int) and not isinstance(fee, bool):
                expected_label = idr_label(fee)
            else:
                continue
            if label != expected_label:
                errors.append(f"retainers.{service}.{tier.get('name')}: feeLabel must be {expected_label!r}")

    onetime_items = offer.get("onetime", [])
    onetime: dict[tuple[str, str], dict[str, Any]] = {}
    if isinstance(onetime_items, list):
        for index, item in enumerate(onetime_items):
            if not isinstance(item, dict):
                errors.append(f"onetime[{index}]: expected object")
                continue
            service = item.get("service")
            name = item.get("name")
            if not isinstance(service, str) or not isinstance(name, str):
                errors.append(f"onetime[{index}]: service and name must be strings")
                continue
            key = (service, name)
            if key in onetime:
                errors.append(f"onetime: duplicate service/tier key {key}")
            onetime[key] = item
    actual_onetime_fees = {key: item.get("fee") for key, item in onetime.items()}
    if actual_onetime_fees != APPROVED_ONETIME_FEES:
        errors.append(f"onetime: fee map differs from approved values: {actual_onetime_fees}")
    for key, expected_label in APPROVED_ONETIME_LABELS.items():
        item = onetime.get(key)
        if item and item.get("feeLabel") != expected_label:
            errors.append(f"onetime.{key[0]}.{key[1]}: feeLabel must be {expected_label!r}")

    bundle_items = offer.get("bundles", [])
    bundles: dict[str, dict[str, Any]] = {}
    if isinstance(bundle_items, list):
        for index, item in enumerate(bundle_items):
            if not isinstance(item, dict):
                errors.append(f"bundles[{index}]: expected object")
                continue
            name = item.get("name")
            if not isinstance(name, str):
                errors.append(f"bundles[{index}].name: expected string")
                continue
            if name in bundles:
                errors.append(f"bundles: duplicate name {name}")
            bundles[name] = item
    actual_bundle_fees = {
        name: (item.get("firstMonth"), item.get("monthly"))
        for name, item in bundles.items()
    }
    if actual_bundle_fees != APPROVED_BUNDLES:
        errors.append(f"bundles: fee map differs from approved values: {actual_bundle_fees}")
    for name, item in bundles.items():
        first_month = item.get("firstMonth")
        monthly = item.get("monthly")
        if isinstance(first_month, int) and not isinstance(first_month, bool):
            if item.get("firstMonthLabel") != idr_label(first_month):
                errors.append(f"bundles.{name}: firstMonthLabel must be {idr_label(first_month)!r}")
        if isinstance(monthly, int) and not isinstance(monthly, bool):
            if item.get("monthlyLabel") != idr_label(monthly):
                errors.append(f"bundles.{name}: monthlyLabel must be {idr_label(monthly)!r}")
        if isinstance(first_month, int) and isinstance(monthly, int) and monthly > first_month:
            errors.append(f"bundles.{name}: recurring fee exceeds first-month fee")

    rails = offer.get("trustRails", [])
    trust = {rail for rail in rails if isinstance(rail, str)} if isinstance(rails, list) else set()
    for rail in sorted(REQUIRED_TRUST_RAILS - trust):
        errors.append(f"trustRails: missing required rail {rail!r}")

    principle = str(meta.get("principle", "")).lower()
    if "terpisah" not in principle or "tanpa markup" not in principle:
        errors.append("meta.principle: must state that ad spend is separate and without markup")
    honest_value = offer.get("faqHonest")
    honest = str(honest_value.get("a", "")) if isinstance(honest_value, dict) else ""
    if not honest.upper().startswith("BELUM") or "tanpa markup" not in honest.lower():
        errors.append("faqHonest.a: must explicitly say ad spend is not included and there is no markup")
    wa_template = str(meta.get("waTemplate", ""))
    if "{service}" not in wa_template or "{fee}" not in wa_template:
        errors.append("meta.waTemplate: must include {service} and {fee} placeholders")

    paid_fees = [
        tier.get("fee", 0)
        for service in PAID_ADS_SLUGS
        for tier in by_service.get(service, [])
        if isinstance(tier, dict) and isinstance(tier.get("fee", 0), int) and tier.get("fee", 0) > 0
    ]
    expected_floor = min(paid_fees) if paid_fees else None
    if meta.get("floorRetainerAds") != expected_floor:
        errors.append(f"meta.floorRetainerAds: expected {expected_floor}")

    serialized = json.dumps(offer, ensure_ascii=False)
    for name, pattern in FORBIDDEN_PATTERNS.items():
        if pattern.search(serialized):
            errors.append(f"offer: forbidden {name} pattern is present")
    return errors


def compare_services(offer: dict[str, Any], services: list[dict[str, Any]]) -> dict[str, Any]:
    errors: list[str] = []
    warnings: list[str] = []
    if not isinstance(services, list):
        return {
            "errors": ["services: root must be a list"],
            "warnings": [],
            "matched_retainers": 0,
            "matched_onetime": 0,
            "matched_bundles": 0,
            "forbidden_pattern_counts": {},
        }

    service_map: dict[str, dict[str, Any]] = {}
    for index, item in enumerate(services):
        if not isinstance(item, dict) or not isinstance(item.get("slug"), str):
            errors.append(f"services[{index}]: expected object with string slug")
            continue
        slug = item["slug"]
        if slug in service_map:
            errors.append(f"services: duplicate service slug {slug}")
        service_map[slug] = item

    tier_maps: dict[str, dict[str, dict[str, Any]]] = {}
    for slug, service in service_map.items():
        tiers = service.get("tiers", [])
        indexed: dict[str, dict[str, Any]] = {}
        if isinstance(tiers, list):
            for tier in tiers:
                if not isinstance(tier, dict) or not isinstance(tier.get("name"), str):
                    errors.append(f"services.{slug}.tiers: expected tiers with string names")
                    continue
                name = tier["name"]
                if name in indexed:
                    errors.append(f"services.{slug}: duplicate tier name {name}")
                indexed[name] = tier
        else:
            errors.append(f"services.{slug}.tiers: expected array")
        tier_maps[slug] = indexed

    bundle_names = set(APPROVED_BUNDLES)
    checked_slugs: set[str] = set()

    def check_extra_tiers(slug: str, expected_names: set[str]) -> None:
        if slug in checked_slugs:
            return
        checked_slugs.add(slug)
        extras = set(tier_maps.get(slug, {})) - expected_names - bundle_names
        for name in sorted(extras):
            errors.append(f"services.{slug}: unexpected tier {name!r}")

    matched_retainers = 0
    retainers = offer.get("retainers", [])
    if isinstance(retainers, list):
        for retainer in retainers:
            if not isinstance(retainer, dict) or not isinstance(retainer.get("service"), str):
                continue
            slug = retainer["service"]
            if slug not in service_map:
                warnings.append(f"services: canonical retainer {slug} has no public services.json entry")
                continue
            matched_retainers += 1
            actual_tiers = tier_maps[slug]
            expected_names: set[str] = set()
            tiers = retainer.get("tiers", [])
            if not isinstance(tiers, list):
                tiers = []
            for tier in tiers:
                if not isinstance(tier, dict) or not isinstance(tier.get("name"), str):
                    continue
                name = tier["name"]
                expected_names.add(name)
                actual = actual_tiers.get(name)
                if actual is None:
                    errors.append(f"services.{slug}: canonical retainer tier {name!r} is absent")
                    continue
                if actual.get("priceLabel") != tier.get("feeLabel"):
                    errors.append(f"services.{slug}.{name}: fee label differs from offer.json")
                if actual.get("budgetSuggested") != tier.get("budgetSuggested"):
                    errors.append(f"services.{slug}.{name}: suggested budget differs from offer.json")
            check_extra_tiers(slug, expected_names)

    matched_onetime = 0
    onetime = offer.get("onetime", [])
    expected_onetime_names: dict[str, set[str]] = {}
    if isinstance(onetime, list):
        for item in onetime:
            if not isinstance(item, dict) or not isinstance(item.get("service"), str):
                continue
            slug = item["service"]
            if slug not in service_map:
                warnings.append(f"services: canonical one-time service {slug} is absent")
                continue
            matched_onetime += 1
            name = item.get("name")
            if isinstance(name, str):
                expected_onetime_names.setdefault(slug, set()).add(name)
            actual = tier_maps[slug].get(name) if isinstance(name, str) else None
            if actual is None:
                errors.append(f"services.{slug}: canonical one-time tier {name!r} is absent")
            elif actual.get("priceLabel") != item.get("feeLabel"):
                errors.append(f"services.{slug}.{name}: fee label differs from offer.json")
    for slug, expected_names in expected_onetime_names.items():
        check_extra_tiers(slug, expected_names)

    matched_bundles = 0
    bundles = offer.get("bundles", [])
    if isinstance(bundles, list):
        for bundle in bundles:
            if not isinstance(bundle, dict) or not isinstance(bundle.get("name"), str):
                continue
            name = bundle["name"]
            candidates = [
                (slug, tier_maps[slug][name])
                for slug in sorted(tier_maps)
                if name in tier_maps[slug]
            ]
            if len(candidates) != 1:
                errors.append(f"services: canonical bundle {name!r} must occur exactly once")
                continue
            matched_bundles += 1
            slug, actual = candidates[0]
            if actual.get("priceLabel") != bundle.get("firstMonthLabel"):
                errors.append(f"services.{slug}.{name}: first-month fee label differs from offer.json")
            monthly = bundle.get("monthly")
            if isinstance(monthly, int) and not isinstance(monthly, bool):
                if idr_label(monthly) not in str(actual.get("duration", "")):
                    errors.append(f"services.{slug}.{name}: recurring fee label differs from offer.json")

    serialized = json.dumps(services, ensure_ascii=False)
    pattern_counts: dict[str, int] = {}
    for name, pattern in FORBIDDEN_PATTERNS.items():
        count = len(pattern.findall(serialized))
        pattern_counts[name] = count
        if name in {"legacy_package", "included_ad_spend", "three_month_contract"} and count:
            errors.append(f"services: {count} forbidden {name} candidate(s) present")
        elif name in {"www_entity", "malformed_phone"} and count:
            warnings.append(f"services: {count} {name} candidate(s) present")
    return {
        "errors": errors,
        "warnings": warnings,
        "matched_retainers": matched_retainers,
        "matched_onetime": matched_onetime,
        "matched_bundles": matched_bundles,
        "forbidden_pattern_counts": pattern_counts,
    }


def validate_offer(offer: Any, schema: dict[str, Any]) -> dict[str, Any]:
    errors = schema_errors(offer, schema, schema)
    if isinstance(offer, dict):
        errors.extend(semantic_errors(offer))
    return {"status": "pass" if not errors else "fail", "errors": errors}


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--offer", type=Path, default=DEFAULT_OFFER)
    parser.add_argument("--schema", type=Path, default=DEFAULT_SCHEMA)
    parser.add_argument("--services", type=Path)
    parser.add_argument("--output", type=Path)
    return parser.parse_args()


def main() -> int:
    args = parse_args()
    offer_path = args.offer.resolve()
    schema_path = args.schema.resolve()
    output = args.output.resolve() if args.output else None
    if output and output.exists():
        raise SystemExit("Refusing to overwrite existing validation artifact")
    offer = load_json(offer_path)
    schema = load_json(schema_path)
    result = validate_offer(offer, schema)
    report: dict[str, Any] = {
        "schema_version": "1.0",
        "generated_at": utc_now(),
        "offer": {"path": str(offer_path), "sha256": sha256(offer_path)},
        "schema": {"path": str(schema_path), "sha256": sha256(schema_path)},
        "validation": result,
        "safety": {"production_calls": False, "writes_to_site_data": False, "deletion": False, "noindex_change": False},
    }
    if args.services:
        services_path = args.services.resolve()
        services = load_json(services_path)
        if not isinstance(services, list):
            raise SystemExit("services.json root must be a list")
        comparison = compare_services(offer, services)
        report["services"] = {"path": str(services_path), "sha256": sha256(services_path), **comparison}
        if comparison["errors"]:
            result["status"] = "fail"
            result["errors"].extend(comparison["errors"])
    report["status"] = result["status"]
    if output:
        output.parent.mkdir(parents=True, exist_ok=True)
        output.write_text(json.dumps(report, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    print(json.dumps(report, ensure_ascii=False, indent=2))
    return 0 if report["status"] == "pass" else 1


if __name__ == "__main__":
    raise SystemExit(main())
