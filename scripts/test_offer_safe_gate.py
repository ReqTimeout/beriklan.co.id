#!/usr/bin/env python3
"""Regression tests for the fail-closed Core Offer approval-gate manifest."""
import unittest

import build_offer_safe_gate as gate


class EffectiveGateTests(unittest.TestCase):
    def surface(self, family, source, original_gate="manual_review", findings=None):
        return {
            "family": family,
            "source": source,
            "gate": original_gate,
            "findings": findings or {},
        }

    def test_offer_source_requires_commit_approval(self):
        effective, _ = gate.effective_gate(self.surface("offer_source", "src/data/offer.json", "local_nonvisual"))
        self.assertEqual(effective, "commit_approval")

    def test_existing_articles_require_content_replacement_approval(self):
        effective, _ = gate.effective_gate(
            self.surface("data", "src/data/posts.json", "source_contract_or_content_approval")
        )
        self.assertEqual(effective, "content_replacement_approval")

    def test_commercial_data_requires_business_and_ui_approval(self):
        effective, _ = gate.effective_gate(
            self.surface("data", "src/data/services.json", "source_contract_or_content_approval")
        )
        self.assertEqual(effective, "business_ui_data_approval")

    def test_generator_data_is_fail_closed(self):
        effective, _ = gate.effective_gate(
            self.surface("data", "src/data/keywords.json", "source_contract_or_content_approval")
        )
        self.assertEqual(effective, "generator_data_approval")

    def test_generator_script_preparation_does_not_authorize_execution(self):
        effective, _ = gate.effective_gate(
            self.surface("generator_scripts", "scripts/gen_missing_city_pages.py", "local_nonvisual_then_publish_approval")
        )
        self.assertEqual(effective, "local_nonvisual_then_publish_approval")

    def test_worker_changes_require_deployment_approval(self):
        effective, _ = gate.effective_gate(
            self.surface("worker", "src/worker-entry.js", "worker_deploy_approval")
        )
        self.assertEqual(effective, "worker_deploy_approval")

    def test_static_page_with_findings_requires_ui_approval(self):
        effective, _ = gate.effective_gate(
            self.surface("other", "src/pages/kalkulator-roas.astro", findings={"price_mention": {"matches": 1}})
        )
        self.assertEqual(effective, "ui_copy_approval")

    def test_static_page_without_findings_remains_read_only(self):
        effective, _ = gate.effective_gate(self.surface("other", "src/pages/blog.astro"))
        self.assertEqual(effective, "manual_review")

    def test_unknown_family_fails_closed(self):
        effective, _ = gate.effective_gate(self.surface("unknown", "src/unknown.astro", "local_nonvisual"))
        self.assertEqual(effective, "manual_review")


class RetainedManifestTests(unittest.TestCase):
    def test_retained_inputs_produce_reconciled_fail_closed_manifest(self):
        report = gate.build_report(gate.DEFAULT_MATRIX, gate.DEFAULT_DRIFT)
        self.assertEqual(report["policy"], "fail_closed")
        self.assertEqual(report["summary"]["surfaces"], 570)
        self.assertEqual(sum(report["summary"]["effective_by_gate"].values()), 570)
        self.assertEqual(report["summary"]["overrides"], 12)
        self.assertEqual(report["summary"]["effective_by_gate"]["ui_copy_approval"], 538)
        self.assertEqual(report["summary"]["effective_by_gate"]["commit_approval"], 1)
        self.assertEqual(report["summary"]["effective_by_gate"]["content_replacement_approval"], 1)
        self.assertTrue(report["validation"]["unique_routes"])
        self.assertTrue(report["validation"]["all_deletion_flags_false"])
        self.assertTrue(report["validation"]["all_noindex_change_flags_false"])
        self.assertFalse(report["validation"]["generator_execution"])

    def test_markdown_retains_standing_prohibitions(self):
        report = gate.build_report(gate.DEFAULT_MATRIX, gate.DEFAULT_DRIFT)
        markdown = gate.markdown_report(report)
        self.assertIn("No new or changed noindex behavior.", markdown)
        self.assertIn("No Git staging, commit, or push without explicit approval.", markdown)
        self.assertIn("No deployment or rollback without explicit approval.", markdown)


if __name__ == "__main__":
    unittest.main(verbosity=2)
