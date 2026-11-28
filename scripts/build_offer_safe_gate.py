#!/usr/bin/env python3
"""Build a fail-closed approval-gate manifest for Core Offer remediation.

This script reads the existing remediation matrix and validation evidence only.
It does not edit site data, run generators, contact production, delete data, or
change noindex behavior.
"""
from __future__ import annotations

import argparse
import collections
import datetime as dt
import hashlib
import json
from pathlib import Path
from typing import Any


ROOT = Path(__file__).resolve().parents[1]
DEFAULT_MATRIX = ROOT / "dryrun/p3-offer-remediation-matrix-20261128-v3.json"
DEFAULT_DRIFT = ROOT / "dryrun/p3-offer-services-drift-20261128.json"

GATE_LABELS = {
    "ui_copy_approval": "UI/copy/schema approval required",
    "business_ui_data_approval": "Business decision plus UI/data approval required",
    "worker_deploy_approval": "Worker and deployment approval required",
    "content_replacement_approval": "Existing-content replacement approval required",
    "generator_data_approval": "Generator/data scope approval required before edit or execution",
    "local_nonvisual_then_publish_approval": "Local nonvisual script preparation only; execution/publishing remains gated",
    "commit_approval": "Explicit Git staging/commit approval required",
    "manual_review": "Read-only contextual review; no change authorized",
}

UI_FAMILIES = {
    "core_commercial",
    "paid_ads_core",
    "core_service",
    "city_service",
    "paid_ads_city",
    "price_landing",
    "pillar",
    "components",
}
BUSINESS_UI_DATA_SOURCES = {
    "src/data/services.json",
    "src/data/city-content.json",
    "src/data/local-faqs.json",
    "src/data/pillar-config.json",
}
GENERATOR_DATA_SOURCES = {
    "src/data/clusters.json",
    "src/data/keywords.json",
    "src/data/paa-questions.json",
}

STANDING_PROHIBITIONS = [
    "No file, row, article, draft, R2 object, or tracking-record deletion.",
    "No new or changed noindex behavior.",
    "No GSC removal request.",
    "No D1/R2/content mutation or article replacement.",
    "No generator execution or publishing run under this manifest.",
    "No Git staging, commit, or push without explicit approval.",
    "No deployment or rollback without explicit approval.",
]

SAFE_LOCAL_WORK = [
    {
        "status": "complete",
        "items": [
            "Read-only Core Offer audit and 570-surface remediation matrix.",
            "Canonical offer schema, read-only validator, and 18 regression tests.",
            "Canonical validation and services drift evidence artifacts.",
        ],
    },
    {
        "status": "allowed_without_rendered_or_production_change",
        "items": [
            "Read-only inspection, contextual classification, tests, and evidence generation.",
            "Non-rendered helper preparation that is not imported by UI, Worker, build, or generator execution paths.",
            "Local edits to the 11 generator scripts only when no generator is run and no current rendered output changes.",
        ],
    },
    {
        "status": "not_authorized",
        "items": [
            "Editing offer values or services data consumed by rendered pages.",
            "Running generators, rebuilding publishable output, or replacing existing content.",
            "Staging or committing the currently untracked contract files.",
        ],
    },
]

PENDING_BUSINESS_DECISIONS = [
    {
        "topic": "Three first-party minimum-three-month contract answers",
        "evidence": "dryrun/p3-offer-services-drift-20261128.json",
        "decision": "Approve replacement wording consistent with no minimum contract; no automatic edit or deletion.",
    },
    {
        "topic": "Landing-page tiers absent from canonical offer",
        "evidence": "Funnel Multi-Page and Custom Web App in web/src/data/services.json",
        "decision": "Explicitly add them to the approved canonical architecture or retain them outside the Core Offer contract; no automatic removal.",
    },
    {
        "topic": "Seven malformed phone-format candidates",
        "evidence": "dryrun/p3-offer-services-drift-20261128.json",
        "decision": "Approve one contact format across visible content and schema.",
    },
    {
        "topic": "SEO and Buzzer Live missing from public services cards",
        "evidence": "Validator warnings in dryrun/p3-offer-services-drift-20261128.json",
        "decision": "Confirm whether absence is intentional; warnings are not proof of a defect.",
    },
]


def utc_now() -> str:
    return dt.datetime.now(dt.timezone.utc).isoformat().replace("+00:00", "Z")


def sha256(path: Path) -> str:
    return hashlib.sha256(path.read_bytes()).hexdigest()


def load_json(path: Path) -> Any:
    return json.loads(path.read_text(encoding="utf-8"))


def effective_gate(surface: dict[str, Any]) -> tuple[str, str]:
    source = surface.get("source", "")
    family = surface.get("family", "")
    findings = surface.get("findings", {})
    original = surface.get("gate", "manual_review")

    if family == "offer_source":
        return "commit_approval", "Tracking/versioning is local, but Git staging and commit require explicit approval."
    if family == "worker":
        return "worker_deploy_approval", "Worker feed changes affect live serving and require deployment approval."
    if family == "generator_scripts":
        return (
            "local_nonvisual_then_publish_approval",
            "Script preparation may be local; running generation or publishing is not authorized.",
        )
    if source == "src/data/posts.json":
        return "content_replacement_approval", "Existing article rows must be preserved until separate replacement approval."
    if source in BUSINESS_UI_DATA_SOURCES:
        return (
            "business_ui_data_approval",
            "This data feeds commercial UI or generated city/pillar content and needs a business plus UI/data decision.",
        )
    if source in GENERATOR_DATA_SOURCES:
        return (
            "generator_data_approval",
            "This data can feed generation/build paths; do not edit or execute without an approved scope.",
        )
    if family == "data":
        return (
            "generator_data_approval",
            "Unclassified data is fail-closed until its build/generator consumers are reviewed.",
        )
    if family in UI_FAMILIES:
        return "ui_copy_approval", "Rendered commercial copy, price, FAQ, CTA, or schema changes need UI approval."
    if family == "other":
        if (source.startswith("src/pages/") or source.startswith("src/layouts/")) and findings:
            return "ui_copy_approval", "A static page/layout has findings; any rendered change needs UI approval."
        return "manual_review", "No change is authorized until contextual review establishes a specific need."
    return "manual_review", f"Unrecognized original gate {original!r}; fail closed to read-only review."


def build_report(matrix_path: Path, drift_path: Path) -> dict[str, Any]:
    matrix = load_json(matrix_path)
    drift = load_json(drift_path)
    surfaces = matrix.get("surfaces")
    if not isinstance(surfaces, list) or not surfaces:
        raise ValueError("matrix must contain a non-empty surfaces list")

    routes = [surface.get("route") for surface in surfaces]
    if len(routes) != len(set(routes)):
        raise ValueError("matrix contains duplicate route identifiers")
    if any(surface.get("deletion") is not False or surface.get("noindex_change") is not False for surface in surfaces):
        raise ValueError("matrix safety flags must all be false")

    original_counts = collections.Counter(surface.get("gate") for surface in surfaces)
    effective_counts: collections.Counter[str] = collections.Counter()
    gated_surfaces: list[dict[str, Any]] = []
    overrides: list[dict[str, Any]] = []
    for surface in surfaces:
        gate, reason = effective_gate(surface)
        effective_counts[gate] += 1
        row = {
            "route": surface.get("route"),
            "source": surface.get("source"),
            "family": surface.get("family"),
            "original_gate": surface.get("gate"),
            "effective_gate": gate,
            "gate_reason": reason,
            "action": surface.get("action"),
            "critical_candidate_matches": surface.get("critical_candidate_matches", 0),
            "deletion": False,
            "noindex_change": False,
        }
        gated_surfaces.append(row)
        if gate != surface.get("gate"):
            overrides.append({
                "route": surface.get("route"),
                "source": surface.get("source"),
                "original_gate": surface.get("gate"),
                "effective_gate": gate,
                "reason": reason,
            })

    if sum(effective_counts.values()) != len(surfaces):
        raise ValueError("effective gate counts do not reconcile to matrix surfaces")
    if matrix.get("summary", {}).get("surfaces") != len(surfaces):
        raise ValueError("matrix summary surface count does not reconcile")
    if drift.get("status") != "fail":
        raise ValueError("expected the retained services drift artifact to fail")

    return {
        "schema_version": "1.0",
        "generated_at": utc_now(),
        "policy": "fail_closed",
        "inputs": {
            "matrix": {"path": str(matrix_path), "sha256": sha256(matrix_path)},
            "services_drift": {"path": str(drift_path), "sha256": sha256(drift_path)},
        },
        "summary": {
            "surfaces": len(surfaces),
            "original_by_gate": dict(sorted(original_counts.items())),
            "effective_by_gate": dict(sorted(effective_counts.items())),
            "gate_labels": GATE_LABELS,
            "overrides": len(overrides),
        },
        "safe_local_work": SAFE_LOCAL_WORK,
        "pending_business_decisions": PENDING_BUSINESS_DECISIONS,
        "standing_prohibitions": STANDING_PROHIBITIONS,
        "services_drift": {
            "status": drift.get("status"),
            "errors": drift.get("validation", {}).get("errors", []),
            "warnings": drift.get("services", {}).get("warnings", []),
            "forbidden_pattern_counts": drift.get("services", {}).get("forbidden_pattern_counts", {}),
        },
        "gate_overrides": overrides,
        "surfaces": gated_surfaces,
        "validation": {
            "unique_routes": True,
            "all_deletion_flags_false": True,
            "all_noindex_change_flags_false": True,
            "effective_counts_reconcile": True,
            "production_calls": False,
            "writes_to_site_data": False,
            "generator_execution": False,
            "deletion": False,
            "noindex_change": False,
        },
    }


def markdown_report(report: dict[str, Any]) -> str:
    summary = report["summary"]
    lines = [
        "# Core Offer Safe-Gate Manifest",
        "",
        f"- Generated: `{report['generated_at']}`",
        f"- Matrix: `{report['inputs']['matrix']['path']}`",
        f"- Matrix SHA-256: `{report['inputs']['matrix']['sha256']}`",
        f"- Services drift: `{report['inputs']['services_drift']['path']}`",
        f"- Services drift SHA-256: `{report['inputs']['services_drift']['sha256']}`",
        f"- Policy: **{report['policy']}**",
        f"- Surfaces: **{summary['surfaces']}**",
        "- Safety: no deletion, no `noindex` change, no production call, no generator execution, and no automatic content replacement.",
        "",
        "## Effective gate summary",
        "",
        "| Effective gate | Surfaces | Meaning |",
        "| --- | ---: | --- |",
    ]
    for gate, count in summary["effective_by_gate"].items():
        lines.append(f"| `{gate}` | {count} | {GATE_LABELS[gate]} |")

    lines.extend([
        "",
        "## Original matrix gates",
        "",
        "| Original gate | Surfaces |",
        "| --- | ---: |",
    ])
    for gate, count in summary["original_by_gate"].items():
        lines.append(f"| `{gate}` | {count} |")

    lines.extend([
        "",
        "## Gate refinements",
        "",
        f"{summary['overrides']} surface(s) were reclassified to avoid treating UI, content, data, or Git work as unconditionally safe.",
        "",
        "| Route/source | Original | Effective | Reason |",
        "| --- | --- | --- | --- |",
    ])
    for item in report["gate_overrides"]:
        lines.append(
            f"| `{item['route']}` | `{item['original_gate']}` | `{item['effective_gate']}` | {item['reason']} |"
        )

    lines.extend(["", "## Safe local work", ""])
    for group in report["safe_local_work"]:
        lines.append(f"### {group['status']}")
        lines.append("")
        for item in group["items"]:
            lines.append(f"- {item}")
        lines.append("")

    lines.extend(["## Pending business decisions", ""])
    for item in report["pending_business_decisions"]:
        lines.append(f"- **{item['topic']}** — {item['decision']} Evidence: `{item['evidence']}`.")

    lines.extend(["", "## Standing prohibitions", ""])
    for item in report["standing_prohibitions"]:
        lines.append(f"- {item}")

    lines.extend(["", "## Retained services drift", ""])
    for error in report["services_drift"]["errors"]:
        lines.append(f"- Error: {error}")
    for warning in report["services_drift"]["warnings"]:
        lines.append(f"- Warning: {warning}")

    lines.extend([
        "",
        "## Interpretation",
        "",
        "- Paid-ads core and city service pages remain inquiry-only; dedicated price-landing pages remain the approved public-price surface.",
        "- The canonical offer contract is complete, but tracking/committing it is still gated.",
        "- No matrix row authorizes deletion, `noindex` changes, article replacement, production mutation, push, or deployment.",
        "",
    ])
    return "\n".join(lines)


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--matrix", type=Path, default=DEFAULT_MATRIX)
    parser.add_argument("--drift", type=Path, default=DEFAULT_DRIFT)
    parser.add_argument("--output", type=Path, required=True)
    parser.add_argument("--markdown", type=Path, required=True)
    return parser.parse_args()


def main() -> int:
    args = parse_args()
    matrix_path = args.matrix.resolve()
    drift_path = args.drift.resolve()
    output = args.output.resolve()
    markdown = args.markdown.resolve()
    if output.exists() or markdown.exists():
        raise SystemExit("Refusing to overwrite existing safe-gate artifacts")
    report = build_report(matrix_path, drift_path)
    output.parent.mkdir(parents=True, exist_ok=True)
    markdown.parent.mkdir(parents=True, exist_ok=True)
    output.write_text(json.dumps(report, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    markdown.write_text(markdown_report(report), encoding="utf-8")
    print(json.dumps({
        "status": "pass",
        "output": str(output),
        "markdown": str(markdown),
        "surfaces": report["summary"]["surfaces"],
        "effective_by_gate": report["summary"]["effective_by_gate"],
        "overrides": report["summary"]["overrides"],
        "safety": report["validation"],
    }, ensure_ascii=False, indent=2))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
