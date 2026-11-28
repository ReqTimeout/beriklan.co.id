#!/usr/bin/env python3
"""Local regression tests for the canonical Core Offer contract."""
import copy
import json
import unittest
from pathlib import Path

import validate_offer_contract as contract
import audit_offer_surfaces as audit


ROOT = Path(__file__).resolve().parents[1]


class OfferContractTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.offer = json.loads((ROOT / "web/src/data/offer.json").read_text(encoding="utf-8"))
        cls.schema = json.loads((ROOT / "web/src/data/offer.schema.json").read_text(encoding="utf-8"))
        cls.services = json.loads((ROOT / "web/src/data/services.json").read_text(encoding="utf-8"))

    def validate(self, offer):
        return contract.validate_offer(offer, self.schema)

    def assert_fails_with(self, offer, fragment):
        result = self.validate(offer)
        self.assertEqual(result["status"], "fail")
        self.assertTrue(
            any(fragment in error for error in result["errors"]),
            f"expected error containing {fragment!r}, got {result['errors']}",
        )

    def test_current_canonical_offer_passes(self):
        result = self.validate(copy.deepcopy(self.offer))
        self.assertEqual(result, {"status": "pass", "errors": []})

    def test_missing_required_metadata_fails(self):
        offer = copy.deepcopy(self.offer)
        del offer["meta"]["updated"]
        self.assert_fails_with(offer, "$.meta.updated: required property is missing")

    def test_invalid_date_and_additional_property_fail(self):
        offer = copy.deepcopy(self.offer)
        offer["meta"]["updated"] = "01-10-2026"
        offer["meta"]["unexpected"] = True
        result = self.validate(offer)
        self.assertEqual(result["status"], "fail")
        self.assertTrue(any("expected an ISO date" in error for error in result["errors"]))
        self.assertTrue(any("additional property is not allowed" in error for error in result["errors"]))

    def test_wrong_whatsapp_number_fails(self):
        offer = copy.deepcopy(self.offer)
        offer["meta"]["waBase"] = "https://wa.me/62800000000"
        self.assert_fails_with(offer, "$.meta.waBase: expected constant")

    def test_duplicate_retainer_service_fails(self):
        offer = copy.deepcopy(self.offer)
        offer["retainers"][-1]["service"] = offer["retainers"][0]["service"]
        self.assert_fails_with(offer, "duplicate service key")

    def test_approved_fee_drift_fails(self):
        offer = copy.deepcopy(self.offer)
        offer["retainers"][0]["tiers"][0]["fee"] += 1
        self.assert_fails_with(offer, "fees [3500001] differ from approved [3500000]")

    def test_displayed_retainer_fee_drift_fails(self):
        offer = copy.deepcopy(self.offer)
        offer["retainers"][0]["tiers"][0]["feeLabel"] = "1.000.000"
        self.assert_fails_with(offer, "feeLabel must be '3.500.000'")

    def test_forbidden_commercial_claims_fail(self):
        cases = {
            "legacy_package": "Paket Business",
            "included_ad_spend": "Harga sudah termasuk ad spend.",
            "three_month_contract": "Minimum 3 bulan.",
            "www_entity": "https://www.beriklan.co.id/",
            "malformed_phone": "0811-919-328",
        }
        for name, claim in cases.items():
            with self.subTest(name=name):
                offer = copy.deepcopy(self.offer)
                offer["retainers"][0]["note"] = claim
                self.assert_fails_with(offer, f"forbidden {name} pattern")

    def test_all_malformed_phone_variants_fail(self):
        cases = [
            "0811-919-328",
            "081-1919-328",
            "+62-81-1919-328",
            "+62-811-9193-328",
            "+62 811-919-328",
            "+62-811-919-328",
        ]
        for claim in cases:
            with self.subTest(claim=claim):
                offer = copy.deepcopy(self.offer)
                offer["retainers"][0]["note"] = claim
                self.assert_fails_with(offer, "forbidden malformed_phone pattern")

    def test_correct_phone_formats_are_accepted(self):
        cases = ["+62811919328", "+62 811-9193-328", "0811-9193-328"]
        for claim in cases:
            with self.subTest(claim=claim):
                offer = copy.deepcopy(self.offer)
                offer["retainers"][0]["note"] = claim
                self.assertEqual(self.validate(offer), {"status": "pass", "errors": []})

    def test_offer_auditor_phone_pattern_matches_contract_policy(self):
        malformed = ["0811-919-328", "081-1919-328", "+62-81-1919-328", "+62-811-9193-328"]
        for claim in malformed:
            with self.subTest(claim=claim):
                self.assertRegex(claim, contract.FORBIDDEN_PATTERNS["malformed_phone"])
                self.assertRegex(claim, audit.PATTERNS["placeholder_phone"])
        for claim in ["+62811919328", "+62 811-9193-328", "0811-9193-328"]:
            with self.subTest(claim=claim):
                self.assertNotRegex(claim, contract.FORBIDDEN_PATTERNS["malformed_phone"])
                self.assertNotRegex(claim, audit.PATTERNS["placeholder_phone"])

    def test_negative_ad_spend_statement_is_accepted(self):
        offer = copy.deepcopy(self.offer)
        offer["retainers"][0]["note"] = "Biaya jasa ini tidak termasuk ad spend."
        self.assertEqual(self.validate(offer), {"status": "pass", "errors": []})

    def test_recurring_bundle_fee_above_first_month_fails(self):
        offer = copy.deepcopy(self.offer)
        bundle = offer["bundles"][0]
        bundle["monthly"] = bundle["firstMonth"] + 1
        bundle["monthlyLabel"] = contract.idr_label(bundle["monthly"])
        self.assert_fails_with(offer, "recurring fee exceeds first-month fee")

    def test_displayed_bundle_fee_drift_fails(self):
        offer = copy.deepcopy(self.offer)
        offer["bundles"][0]["monthlyLabel"] = "1.000.000"
        self.assert_fails_with(offer, "monthlyLabel must be '3.500.000'")

    def test_whatsapp_template_requires_context_placeholders(self):
        offer = copy.deepcopy(self.offer)
        offer["meta"]["waTemplate"] = "Halo Beriklan, mohon info."
        self.assert_fails_with(offer, "must include {service} and {fee} placeholders")

    def test_malformed_nested_shapes_report_errors_without_crashing(self):
        offer = {
            "meta": [],
            "retainers": [None],
            "onetime": "invalid",
            "bundles": [{"name": []}],
            "trustRails": [[]],
            "faqHonest": [],
        }
        result = self.validate(offer)
        self.assertEqual(result["status"], "fail")
        self.assertTrue(result["errors"])


class ServicesComparisonTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.offer = json.loads((ROOT / "web/src/data/offer.json").read_text(encoding="utf-8"))
        cls.services = json.loads((ROOT / "web/src/data/services.json").read_text(encoding="utf-8"))

    def service(self, services, slug):
        return next(item for item in services if item["slug"] == slug)

    def test_current_services_drift_is_specific_and_context_aware(self):
        result = contract.compare_services(self.offer, self.services)
        self.assertEqual(result["matched_retainers"], 8)
        self.assertEqual(result["matched_onetime"], 4)
        self.assertEqual(result["matched_bundles"], 3)
        self.assertEqual(result["forbidden_pattern_counts"]["included_ad_spend"], 0)
        self.assertEqual(result["forbidden_pattern_counts"]["three_month_contract"], 3)
        self.assertEqual(
            set(result["errors"]),
            {
                "services.jasa-pembuatan-landing-page: unexpected tier 'Custom Web App'",
                "services.jasa-pembuatan-landing-page: unexpected tier 'Funnel Multi-Page'",
                "services: 3 forbidden three_month_contract candidate(s) present",
            },
        )
        self.assertFalse(any("jasa-digital-marketing" in error for error in result["errors"]))
        self.assertFalse(any("jasa-pembuatan-website" in error for error in result["errors"]))

    def test_services_fee_label_drift_is_detected(self):
        services = copy.deepcopy(self.services)
        self.service(services, "jasa-iklan-facebook")["tiers"][0]["priceLabel"] = "1.000.000"
        result = contract.compare_services(self.offer, services)
        self.assertTrue(
            any("services.jasa-iklan-facebook.Meta Ads: fee label differs" in error for error in result["errors"])
        )

    def test_unapproved_services_tier_is_detected(self):
        services = copy.deepcopy(self.services)
        self.service(services, "jasa-iklan-facebook")["tiers"].append(
            {"name": "Paket Business", "priceLabel": "1.000.000", "budgetSuggested": 0}
        )
        result = contract.compare_services(self.offer, services)
        self.assertTrue(any("unexpected tier 'Paket Business'" in error for error in result["errors"]))
        self.assertEqual(result["forbidden_pattern_counts"]["legacy_package"], 1)

    def test_bundle_recurring_label_drift_is_detected(self):
        services = copy.deepcopy(self.services)
        digital = self.service(services, "jasa-digital-marketing")
        start = next(tier for tier in digital["tiers"] if tier["name"] == "Paket Start")
        start["duration"] = "bulan pertama"
        result = contract.compare_services(self.offer, services)
        self.assertTrue(
            any("services.jasa-digital-marketing.Paket Start: recurring fee label differs" in error for error in result["errors"])
        )

    def test_missing_canonical_one_time_tier_is_detected(self):
        services = copy.deepcopy(self.services)
        landing = self.service(services, "jasa-pembuatan-landing-page")
        landing["tiers"] = [tier for tier in landing["tiers"] if tier["name"] != "Landing Page"]
        result = contract.compare_services(self.offer, services)
        self.assertTrue(
            any("canonical one-time tier 'Landing Page' is absent" in error for error in result["errors"])
        )


if __name__ == "__main__":
    unittest.main(verbosity=2)
