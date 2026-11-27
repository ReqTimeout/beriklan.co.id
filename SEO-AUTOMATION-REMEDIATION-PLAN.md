# SEO Automation Remediation Plan — beriklan.co.id

## Status

**PLANNED — NOT EXECUTED**

This document records the confirmed findings from the read-only SEO automation audit and the required remediation sequence. It does not authorize production changes, D1 mutations, content replacement, deployment, or rollback.

The active Cloudflare Worker version observed during the audit was `ce79c0c4-ecb0-4a9e-adb8-21c9cc509de5`, created October 26, 2026. Re-verify the active version immediately before any live change.

## Business objective

Beriklan is a Bandung-based performance marketing agency selling Meta Ads, Google Ads, TikTok Ads, YouTube Ads, SEO, landing pages, and custom websites to Indonesian UMKM and mid-market businesses. The primary conversion is a qualified WhatsApp or order inquiry.

The approved Core Offer is a flat management fee. Ad spend is paid directly by the client to the platform, without markup. There is no minimum contract, the client owns the ad accounts, reporting is weekly, and the initial audit is free.

SEO success must be measured by qualified organic demand and accurate commercial information, not by article count alone.

## Confirmed audit snapshot

- `posts_meta`: 17,630.
- Pending indexing URLs: 12,762.
- Publishing cap: 15 articles/day.
- Approximate draft buffer: 33 days.
- City sitemap URLs: 385.
- Blog sitemap URLs: 17,820.
- D1 size: approximately 561.9 MB.
- Seven-day cron timeouts: 254 of 1,199 runs, approximately 21.2%.
- Latest 28-day tracked GSC result across properties: 21,860 impressions and 10 clicks.
- co.id result in that period: 3 clicks from 20,595 impressions.
- Latest tracked day: 678 impressions and 0 clicks.
- WhatsApp clicks: 386 total, 9 in seven days, 28 in thirty days.
- Only 1 of the latest 30 WhatsApp clicks came from a blog page.

## Non-negotiable constraints

1. Do not change production without explicit user approval.
2. Do not deploy unless the canonical source builds and all verification gates pass.
3. Record the active Wrangler version before every live change.
4. Back up critical source and tracker files before editing.
5. Do not perform mass D1 replacement or deletion without a separate explicit approval.
6. Preserve existing URLs, canonicals, and article dates unless a specific approved change requires otherwise.
7. Keep the Worker blog-rendering contract intact, including the footer marker and D1/R2 fallback behavior.
8. Use VPS cron for external monitoring; do not introduce GitHub Actions.
9. Do not expose tokens or credentials in logs, commits, or documentation.

---

## Phase 0 — Containment and evidence preservation

### 0.1 Freeze unsafe scaling

- [ ] Pause new programmatic publishing if operationally acceptable.
- [ ] Keep indexing of valid published pages active.
- [ ] Do not increase the daily publishing cap.
- [ ] Record the current queue, draft, cron, D1, R2, and GSC baselines before mutation.

### 0.2 Record rollback anchor

- [ ] Re-query the active Worker deployment.
- [ ] Save the active version ID in the execution log.
- [ ] Verify that the rollback target serves the homepage, blog index, a known D1 article, a known R2-only article, `robots.txt`, sitemap endpoints, and `/api/health`.
- [ ] Stop if the rollback target cannot be verified.

### 0.3 Preserve evidence

- [ ] Export the 106 draft URLs currently present in `pending_indexing`.
- [ ] Export the 82 draft URLs already marked `gsc_submitted`.
- [ ] Export the 944 Google-related rows currently classified as TikTok.
- [ ] Export the five confirmed city pages with mismatched LocalBusiness URLs.
- [ ] Export contradictory Core Offer phrase matches before any content replacement.

### Exit criteria

- No new programmatic articles are published during containment.
- Rollback anchor is verified.
- All affected URL and row sets are preserved outside production mutation paths.

---

## Phase 1 — Prevent unpublished content from being indexed

### 1.1 Enforce publication status at the serving layer

- [ ] Make `draft`, `needs_review`, and rejected content non-indexable.
- [ ] Prefer HTTP 404 for draft URLs.
- [ ] Use `noindex,follow` only when an authenticated preview requirement exists.
- [ ] Ensure Article schema is never emitted with null publication or modification dates.

### 1.2 Enforce publication status in discovery surfaces

- [ ] Exclude drafts from `pending_indexing`.
- [ ] Exclude drafts from all sitemaps.
- [ ] Exclude drafts from `news.xml`.
- [ ] Exclude drafts from RSS feeds.
- [ ] Exclude drafts from `llms.txt` and `llms-full.txt`.
- [ ] Exclude drafts from internal-link and related-article selection.

### 1.3 Reconcile existing draft submissions

- [ ] Remove or reset the 106 draft queue entries after verifying the serving response.
- [ ] For the 82 already submitted draft URLs, apply `noindex` or 404 first.
- [ ] Request removal only after the live response is verified.
- [ ] Monitor GSC URL Inspection until the draft URLs are no longer indexable.

### Acceptance criteria

- Zero draft URLs in `pending_indexing`.
- Zero draft URLs in sitemaps, feeds, or LLM surfaces.
- Every indexable Article URL has valid dates.
- Draft preview URLs return `noindex` or 404.

---

## Phase 2 — Make production reproducible from Git

### 2.1 Select one canonical source tree

- [ ] Decide whether root `src/` or ignored `web/src/` is canonical.
- [ ] Move the complete chosen source tree under version control.
- [ ] Remove or quarantine the duplicate tree.
- [ ] Ensure `offer.json`, Worker code, static pages, scripts, and configuration are committed together.

### 2.2 Unify build and deployment configuration

- [ ] Keep one Wrangler config for `beriklanweb`.
- [ ] Keep one package build script.
- [ ] Ensure the committed cron schedule matches the intended live schedule.
- [ ] Prevent accidental reactivation of legacy cron expressions.
- [ ] Expose a committed source hash or build ID in `/api/health`.

### 2.3 Add deployment gates

- [ ] Clean-clone install and build succeeds.
- [ ] `node --check` passes for the canonical Worker.
- [ ] Wrangler dry-run succeeds.
- [ ] Static route count does not regress.
- [ ] Homepage, service, city, blog, API, sitemap, and News smoke tests pass.
- [ ] The active version and rollback anchor are recorded before deployment.

### Acceptance criteria

- A clean Git clone reproduces production.
- One canonical Wrangler config exists.
- Deployed source hash matches the committed source.
- Live cron schedule matches the committed schedule.

---

## Phase 3 — Align every commercial surface with the Core Offer

### 3.1 Establish one offer source

- [ ] Move `web/src/data/offer.json` into the canonical tracked source tree.
- [ ] Use it for visible copy, schema, WhatsApp prefill, order options, and generator prompts.
- [ ] Version the offer data and record its revision in the execution log.

### 3.2 Update commercial pages

- [ ] Homepage.
- [ ] Ten core service pages.
- [ ] Order and contact pages.
- [ ] City-service pages.
- [ ] Price landing pages.
- [ ] Pillar pages.
- [ ] `llms.txt` and `llms-full.txt`.

### 3.3 Enforce the paid-ads inquiry-only policy

- [ ] Remove public prices from Facebook, Instagram, TikTok, Google, and YouTube paid-ads service pages.
- [ ] Remove price-bearing FAQ answers.
- [ ] Remove Offer price ranges from paid-ads service schema.
- [ ] Replace price sections with contextual inquiry CTAs to `/order`.

### 3.4 Correct entity and contact data

- [ ] Use one valid WhatsApp number: `+62811919328`.
- [ ] Remove `+62-22-XXXXXXX`.
- [ ] Normalize telephone formatting across all schema nodes.
- [ ] Use apex canonicals consistently.
- [ ] Make the homepage H1 include the primary commercial phrase naturally.

### 3.5 Reconcile generated and published content

- [ ] Update article templates and prompts before new drafts are published.
- [ ] Reject drafts containing legacy package names or contradictory ad-spend claims.
- [ ] Back up affected rows before any replacement.
- [ ] Run dry-run counts for each contradictory phrase.
- [ ] Replace contradictory claims only after separate explicit approval.
- [ ] Preserve educational articles that do not contain commercial contradictions.

### Acceptance criteria

- Zero live contradictory ad-spend inclusion claims.
- Zero three-month minimum-contract claims.
- One valid phone number across visible content and schema.
- Schema matches visible offers.
- `llms.txt` matches the approved Core Offer.
- Ten random new drafts pass the offer-model check.

---

## Phase 4 — Repair schema and discovery defects

### 4.1 Google News sitemap

- [ ] Replace `news:publication_date` with `news:publicationDate`.
- [ ] Validate the XML namespace and every required News element.
- [ ] Confirm all entries contain valid publication dates.

### 4.2 City-page schema

- [ ] Add a post-build validator comparing each page path with LocalBusiness `url`.
- [ ] Correct the five confirmed Google/Facebook city mismatches.
- [ ] Scan all 385 city URLs for the same defect.
- [ ] Remove `Rp 12.000 - Rp 175.000`.
- [ ] Correct stale telephone and contract assumptions.
- [ ] Regenerate city pages from validated data instead of manual copy/paste.

### 4.3 FAQ and page schema

- [ ] Keep at most one FAQPage per page.
- [ ] Make FAQ schema match visible FAQ content exactly.
- [ ] Remove the duplicate FAQPage emitted by `PAASection.astro` or the duplicate Layout FAQ source.
- [ ] Add BreadcrumbList and FAQPage schema to `/order/`.
- [ ] Add Service and BreadcrumbList schema to pillar pages.

### 4.4 Sitemap freshness

- [ ] Generate sitemap-index `lastmod` from actual child-sitemap freshness.
- [ ] Keep the dynamic blog sitemap duplicate-free.
- [ ] Add automated checks for sitemap URL count and canonical host consistency.

### Acceptance criteria

- Zero invalid News date tags.
- Zero city LocalBusiness URL mismatches.
- Zero duplicate FAQPage blocks.
- Order and pillar schema coverage is complete.
- Sitemap index metadata is fresh.

---

## Phase 5 — Repair classification and publishing integrity

### 5.1 Google-to-TikTok classification defect

- [ ] Identify the authoritative service field in the VPS payload.
- [ ] Prevent stale default classification before draft creation.
- [ ] Validate keyword, service, category, tags, and Article `articleSection` before publication.
- [ ] Backfill the 944 affected rows after preserving a backup.
- [ ] Refresh related metadata and indexes after backfill.

### 5.2 Publication acknowledgement ordering

- [ ] Send VPS acknowledgement only after D1 publication is confirmed.
- [ ] Record a publication transaction ID or slug-level result.
- [ ] Retry safely when D1 publication fails after VPS handoff.

### 5.3 Indexing queue correctness

- [ ] Enqueue only successfully published slugs.
- [ ] Normalize apex and `www` URLs before duplicate comparison.
- [ ] Reconcile the 1,269 `posts_meta` URLs missing from `pending_indexing`.
- [ ] Investigate the August 26–28 coverage gap.
- [ ] Add a daily published-URL versus indexing-queue reconciliation report.

### Acceptance criteria

- New Google articles retain Google classification in metadata and schema.
- No VPS acknowledgement precedes confirmed D1 publication.
- Published URL indexing coverage reaches 100%.
- Apex and `www` duplicate checks are consistent.

---

## Phase 6 — Harden cron reliability and observability

### 6.1 Unique job identity

- [ ] Give `gsc-indexing`, `sitemap-ping`, trending, rank sync, and cleanup distinct cron identities.
- [ ] Stop grouping unrelated jobs under one cron name.

### 6.2 Truthful success semantics

- [ ] Treat nonempty `errors` arrays as failure even when `ok:true`.
- [ ] Record partial counts and failed item samples.
- [ ] Distinguish Worker timeout from confirmed external side effects.
- [ ] Make external submissions idempotent.

### 6.3 D1 contention controls

- [ ] Alert on `D1 DB is overloaded` responses.
- [ ] Reduce expensive full scans.
- [ ] Do not use `rows_read` as an official billing quota.
- [ ] Monitor official Cloudflare metrics where available.
- [ ] Keep retry and backoff logic bounded.

### 6.4 Reliability targets

- [ ] Seven-day timeout rate below 5%.
- [ ] Zero `ok:true` responses containing errors.
- [ ] `index-verify`, `growth-gsc-loop`, `lead-pipeline`, and scrape jobs have actionable failure alerts.

### Acceptance criteria

- Cron dashboard reflects real partial failures.
- Every job has a unique identity.
- Timeout rate is below 5% over seven days.
- D1 overloads trigger alerts.

---

## Phase 7 — Improve content quality and reduce cannibalization

### 7.1 Pre-publication quality gates

- [ ] Require service and city metadata for programmatic articles.
- [ ] Reject embedded H1 tags.
- [ ] Enforce title and description length guidance.
- [ ] Reject thin content below the approved minimum.
- [ ] Reject legacy offer language.
- [ ] Calculate normalized five-gram overlap before publication.

### 7.2 Increase genuine differentiation

- [ ] Add original local market evidence.
- [ ] Add industry-specific use cases.
- [ ] Add practical budget and campaign examples.
- [ ] Add distinct commercial guidance and CTAs.
- [ ] Avoid city-name-only substitutions.

### 7.3 Existing content cleanup

- [ ] Review 343 articles under 3,000 HTML characters.
- [ ] Review the 212-character article.
- [ ] Review 61 articles with embedded H1 tags.
- [ ] Review 956 titles longer than 60 characters.
- [ ] Review duplicate-title clusters.
- [ ] Improve, consolidate, or deindex low-value pages only after approval.

### Acceptance criteria

- New articles have zero missing service/city metadata.
- New articles contain no embedded H1 tags.
- New articles above 80% normalized five-gram overlap are below 5%.
- Thin and duplicate clusters have documented dispositions.

---

## Phase 8 — Connect organic SEO to qualified leads

### 8.1 Complete WhatsApp attribution

- [ ] Record landing page.
- [ ] Record page type.
- [ ] Record service slug.
- [ ] Record city.
- [ ] Record referrer.
- [ ] Record organic, paid, direct, or AI referral source.

### 8.2 Close the lead loop

- [ ] Join organic landing sessions to WhatsApp clicks.
- [ ] Join WhatsApp clicks to qualified leads.
- [ ] Populate `conversion_log`.
- [ ] Reconcile `lead_pipeline` queued and matched states.
- [ ] Report qualified organic leads weekly.

### 8.3 Reset the KPI hierarchy

Primary KPI:

- Qualified WhatsApp leads from organic co.id traffic.

Secondary KPIs:

- Commercial-page organic clicks.
- Organic conversion rate.
- Cost per qualified organic lead.
- Service and city lead contribution.
- Indexed commercial-page coverage.

Guardrail KPIs:

- Draft indexing incidents.
- Schema errors.
- Offer contradictions.
- Cron timeout rate.
- Queue coverage.
- Content overlap.

### Acceptance criteria

- 100% of WhatsApp clicks have complete attribution for 30 consecutive days.
- A reliable organic conversion baseline exists.
- Weekly reporting includes qualified organic leads.

---

## Execution order

1. Containment and rollback evidence.
2. Draft indexing containment.
3. Canonical source and deployment reproducibility.
4. Core Offer alignment.
5. Schema and sitemap repairs.
6. Classification and publishing integrity.
7. Cron reliability.
8. Content quality.
9. Attribution and commercial measurement.

Do not skip directly to content generation or indexing volume increases.

## Required approval gates

- Approval before any production mutation.
- Approval before any D1 content replacement.
- Approval before deployment.
- Approval before deindexing or consolidating existing URLs.
- Approval before changing cron schedules.
- Approval before resuming programmatic publishing at scale.

## Definition of done

The remediation is complete only when:

- No unpublished content is indexable or submitted.
- Production is reproducible from Git.
- One approved offer is consistent across visible pages, schema, AEO, and generator output.
- Google News, city schema, FAQ schema, canonicals, and contact data validate.
- Classification and queue coverage are correct.
- Cron failures are visible and actionable.
- New content passes quality and originality gates.
- Organic traffic is attributable to qualified WhatsApp leads.
