# SEO Automation Remediation Plan — beriklan.co.id

## Status

**IN PROGRESS — PHASE 2 SCOPED CHECKPOINT COMMITTED; FULL PRODUCTION-SOURCE PARITY AND DEPLOYMENT GATES REMAIN**

**Document version:** 1.14 — Phase 2 scoped commits `3c95a0c` and `712d2c8` are verified from a fresh local clone. Full production-source parity, fresh dependency installation, push, and deployment remain gated.

The read-only socio.my SEO review is complete. Its reusable patterns and required improvements are documented below; no adaptation has been implemented.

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

- [x] Decide whether root `src/` or ignored `web/src/` is canonical: `web/` is canonical.
- [ ] Move the complete production-equivalent source tree under version control: the Phase 2 checkpoint is committed as `3c95a0c`, but earlier mixed changes and `offer.json` remain outside this scope.
- [x] Quarantine the duplicate root tree non-destructively: root commands delegate to pinned `web/` and root Wrangler mirrors canonical paths.
- [ ] Ensure `offer.json`, the complete production Worker, static pages, scripts, and configuration are committed together.

### 2.2 Unify build and deployment configuration

- [x] Keep one active Wrangler behavior for `beriklanweb`: canonical `web/wrangler.jsonc` plus the root compatibility mirror.
- [x] Keep one package build implementation: root delegates to pinned `web/`.
- [x] Commit only the intended `0 * * * *` cron; retain legacy root expressions as disabled comments.
- [x] Expose generated build ID, source SHA-256, Git commit, and dirty state in `/api/health`.

### 2.3 Add deployment gates

- [ ] Clean-clone install and build succeeds: the pinned checkpoint clean-builds with the existing dependency tree; fresh `npm ci` remains unverified.
- [x] `node --check` passes for the committed Worker, generator, and metadata tests.
- [x] Wrangler dry-run succeeds with expected bindings and no upload.
- [x] Static route count does not regress within Phase 2 scope: no page/data/static-build input changed; clean output is 10,105 pages.
- [ ] Homepage, service, city, blog, API, sitemap, and News smoke tests pass.
- [ ] The active version and rollback anchor are recorded before deployment.

### 2.4 Scoped commit and clean-clone verification — 28 November 2026

- Canonical commit: `3c95a0c6d3726d8760a7f81a72cb78e67b5c3383`.
- Root commit: `712d2c84bb433e9ef6405bd239201a3ef527aa30`; `.gitmodules` and gitlink `web` pin the canonical commit.
- Fresh clone: `dryrun/p2-clean-root-20261128-712d2c8/`; metadata tests pass 2/2; clean build ID `3c95a0c6d372-clean-d154b07806e9`; source SHA-256 `d154b07806e9937e692741c4df586c63de7cac4435d8b2172ac2f2e8b041c060`.
- Clean build: 10,105 pages; static sitemap counts 19 static, 7,497 blog, 500 city, 10 pillar, and 4,952 tag. The live 17,820 blog-sitemap URLs are Worker/D1-generated and remain a separate parity gate.
- Clean-root Wrangler dry-run reads 20,535 assets and exits before upload. No push or deployment occurred. Publish canonical `3c95a0c` before any future root gitlink push.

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

## Socio.my SEO control-plane adaptation

### Review verdict

**ADAPT THE CONTROL PLANE; DO NOT COPY SOCIO.MY'S CONTENT MODEL, HOST-SPECIFIC CODE, OR CURRENT RESULTS.**

The useful asset in the sibling `socio.my` monorepo is not its SMM catalog or publishing volume. It is the control layer around SEO operations: evidence collection, source freshness, indexing diagnosis, publishing gates, validation, measurement, and alerting.

The review was read-only. No socio.my runner, queue, state, repository, deployment, or production endpoint was changed. No beriklan.co.id production system was changed.

Reference modules reviewed:

- `socio.my/repo/seo/run-all-report.mjs` — snapshot-only unified report, provenance, freshness, and action list.
- `socio.my/repo/seo/inspect-index.mjs` and `index-lag-report.mjs` — live-sitemap corpus rotation and root-cause indexing buckets.
- `socio.my/repo/seo/ramp-gate.mjs` — measured indexing policy with minimum sample, discovery hold, and rollback.
- `socio.my/repo/seo/gsc-analytics.mjs` and `content-gap-finder.mjs` — query-to-page attribution and content opportunities.
- `socio.my/repo/seo/lib/publish-gate.mjs`, `publish.mjs`, and `qc-uniqueness.mjs` — per-slug validation, quarantine, and near-duplicate detection.
- `socio.my/repo/seo/internal-linker.mjs` and `mesh-build.mjs` — internal-link and related-content meshes.
- `socio.my/repo/seo/jsonld-validate.mjs`, `fix-sitemap.mjs`, `llms.mjs`, and `cwv-audit.mjs` — post-build technical validation and AI/Core Web Vitals surfaces.
- `socio.my/repo/runner/daily.mjs`, `weekly.mjs`, `health-check.mjs`, and `runner/lib/run-status.mjs` — orchestration, locks, stage status, heartbeat, and alert deduplication.

The inspected runner snapshot is evidence that monitoring is necessary, not a success benchmark: 2,945 live sitemap URLs after deduplication, 2,837 measured, 643 indexed, 1,409 not indexed, and 108 still unmeasured. The measured index rate was 22.66%. The 108 unmeasured URLs must remain separate from `not indexed`.

### Adaptation principles

1. Copy the decision architecture, not the source files verbatim.
2. Treat D1 published state and the live sitemap as authoritative; local runner state is a cache.
3. Never combine `unknown`, `not_discovered`, and `not_indexed` into one failure bucket.
4. Fail closed for critical pipeline stages; quarantine an individual bad slug instead of blocking the entire cycle.
5. Parameterize host, environment, paths, and business data. No `socio.my`, SMM, Malay, Malaysian pricing, or locale rules may survive in beriklan code or artifacts.
6. Preserve the Cloudflare Worker/D1/R2 serving contract. VPS jobs monitor and orchestrate; they do not replace the Worker.
7. Use VPS cron for external monitoring. Do not introduce GitHub Actions.
8. Keep automatic volume increases disabled until the existing remediation and approval gates pass.

### Reusable components and beriklan adaptations

| Socio.my component | Reusable pattern | Required beriklan.co.id adaptation | Phase | Priority |
|---|---|---|---|---|
| Unified report | One snapshot-only report with source status, timestamps, site provenance, metrics, and evidence-based actions | Build from D1, live sitemap, cron logs, GSC snapshots, and publication transactions; no API calls or production writes during report generation | 6 | P0 |
| URL Inspection rotation | Read the live sitemap, deduplicate, inspect never-measured URLs first, checkpoint progress, then rotate older checks | Use `sc-domain:beriklan.co.id`; reconcile the corpus to D1; persist failed URL IDs; return `degraded` on partial failure | 5, 6 | P0 |
| Index-lag report | Classify non-indexed URLs by actionable cause instead of resubmitting everything | Add beriklan buckets for draft leakage, canonical mismatch, service misclassification, soft 404, thin content, and commercial-page priority | 4, 5, 6 | P0 |
| Ramp gate | Hold on insufficient sample or discovery gap; reduce volume on quality deterioration; keep a manual halt | Make the gate advisory during remediation. Default to hold. Any increase above the current 15/day cap requires explicit approval | 0, 6 | P1 |
| GSC analytics | Search Analytics query and query+page attribution, low-CTR detection, and query gaps | Use repeated `dimensions` parameters, retain window/provenance, map queries to service/city/pillar/article intent, and return failure on API errors | 7, 8 | P1 |
| Publish gate and quarantine | Shared lint, per-slug checks, candidate pool larger than quota, and quarantine instead of deadlock | Add Core Offer, publication status, service/city classification, canonical, schema, and internal-link checks; use the same validator in generation and publication | 1, 5, 7 | P0 |
| Uniqueness gate | Normalized shingles, cosine, overlap, exact-title collisions, and cluster awareness | Calibrate against beriklan's Indonesian agency corpus; keep normalized five-gram overlap as a guardrail; critical tool errors must block publication | 7 | P0 |
| Internal-link mesh | Published-only reciprocal related links and money-page contextual links | Build from D1-published rows only; include service/city/pillar-to-article routes; detect orphans and broken links; review exact-match anchors | 7 | P1 |
| JSON-LD validator | Parse built HTML, validate required fields and coverage, and fail the build on errors | Validate full canonical path, duplicate FAQPage nodes, visible-offer equivalence, LocalBusiness URL/path agreement, and News XML separately | 4 | P0 |
| Sitemap repair | Honest `lastmod`, preserved image/hreflang children, and complete sitemap index | Derive `lastmod` from real D1 content changes; compute index freshness from child sitemaps; parameterize host; never stamp unchanged content with build time | 4 | P1 |
| LLM artifacts | Exclude drafts, use live URLs, avoid empty-sitemap overwrites, and chunk large output | Generate from D1-published content plus the approved offer source; keep chunks at or below 900 KB; remove stale parts; no drafts or fabricated metrics | 1, 3 | P1 |
| Core Web Vitals audit | Mobile post-deploy smoke test for LCP, CLS, FCP, TBT, and TTFB | Cover homepage, service, city, pillar, blog, and order templates; treat local results as lab data and supplement with field data where available | 2, 4 | P1 |
| Runner reliability | Anti-double-run locks, staged execution, atomic status files, heartbeat, and deduplicated alerts | Give every cron a unique job/run ID; keep daily/weekly history; use D1/sitemap counts; alert on stale, partial, failed, and notification-failed states | 6 | P0 |
| GEO/LLM checks | Rotating query samples with grounded evidence and visible error counts | Optional later layer using approved Core Offer facts; do not copy socio.my seed queries, scores, or provider assumptions | 8 | P2 |

### Improvements required before reuse

| socio.my weakness or risk | Required improvement for beriklan.co.id |
|---|---|
| Partial URL Inspection failures can still exit successfully when at least one URL succeeds | Persist every failed URL and error; return `degraded` or failed status; never report `ok:true` with failures |
| The main GSC Search Analytics catch can return exit code 0 after an API failure | Return nonzero or an explicit degraded result; preserve the last good snapshot and label it stale |
| Some status/health calculations include `unknown` in the discovery gap | Exclude unmeasured URLs from both discovery-gap and index-rate denominators; publish numerator, denominator, and sample size |
| Health and reports can rely on stale `state.published` | Recompute published counts from D1 and reconcile them to the live sitemap; local state is only a cache |
| Uniqueness tool errors are treated as non-blocking warnings | Treat missing corpus, parser failure, or timeout as a critical gate failure; quarantine the slug and alert |
| Draft state and queue status change before build/deploy confirmation | Use a staged publication transaction: prepared, validated, deployed, live-verified, then committed; roll back or retain draft state on failure |
| JSON-LD URL validation compares host but not full path | Compare normalized canonical path as well as host; detect duplicate page-level entities and schema/content contradictions |
| Sitemap-index generation hardcodes the socio.my host and build date | Derive host from configuration and freshness from actual child-sitemap/content timestamps |
| Internal linking uses simplistic keyword substitution | Route through service/city/intent metadata and semantic relevance; validate anchors and reciprocal links |
| A shared pipeline-status file can obscure daily versus weekly runs | Store append-only run history keyed by unique job ID; heartbeat checks the expected job, not whichever job wrote last |
| Automatic recovery can lift a transient halt | Keep manual halt owner-controlled; require a reason and explicit reset; automatic recovery must never override a manual halt |
| Core Web Vitals values are local lab estimates | Label them as lab data; do not present them as CrUX field metrics; use field data when available |
| LLM artifacts are generated from source files rather than beriklan's D1 publication state | Generate only from confirmed D1-published URLs and the approved offer data; refuse empty or cross-domain input |
| Report freshness thresholds are generic | Define per-source freshness SLOs and prevent stale GSC, sitemap, or publication snapshots from driving automated decisions |

### Target control architecture

```text
VPS monitor / cron
  -> read D1 publication state + live sitemap + GSC snapshots + cron logs
  -> reconcile corpus and denominators
  -> unified snapshot report + prioritized action manifest
  -> heartbeat and deduplicated alerts

VPS generator / publisher
  -> shared per-slug validation
  -> offer, metadata, schema, canonical, uniqueness, and link gates
  -> quarantine failures; prepare only accepted slugs
  -> D1 publication transaction
  -> live verification
  -> enqueue confirmed URLs for IndexNow / sitemap discovery

GSC URL Inspection rotation
  -> indexed / not_indexed / not_discovered / blocked / unknown
  -> root-cause lag manifest
  -> remediation backlog
  -> advisory ramp/hold/rollback policy
```

The Cloudflare Worker remains the serving authority. The VPS control plane must not bypass Worker publication endpoints, mutate D1 directly during reporting, or change cron schedules without approval.

### Required report and state contract

Every generated artifact must include:

- `site`, `environment`, `schema_version`, `job_id`, `generated_at`, and `source`.
- `status`: `ok`, `degraded`, or `failed`.
- Source-level provenance, timestamp, freshness limit, and domain validation.
- For every rate: numerator, denominator, sample size, unknown count, and observation window.
- For every action: priority, owner, reason, evidence, source references, and bounded URL samples.
- For every external call: attempted, succeeded, failed, skipped, and remaining counts.
- No credentials, tokens, or sensitive response bodies.

A report generator must be safe to run repeatedly and must not call external APIs, alter the publishing queue, change ramp configuration, or write production data.

### Implementation slices

| Slice | Scope | Dependency | Exit gate |
|---|---|---|---|
| S0 — Evidence plane | Unified report, D1/sitemap reconciliation, source freshness, truthful partial failures, unique cron identities | Phase 0 baselines | Report reproduces current state without mutation and exposes every stale/missing/degraded source |
| S1 — Publication integrity | Shared validation gate, quarantine, transactional publication, post-deploy verification, indexing enqueue after confirmation | Phases 1, 2, and 5 | No failed build/deploy can leave a slug marked published or submitted |
| S2 — Technical validation | JSON-LD, canonical, News XML, sitemap freshness, LLM artifact, and CWV validators | Canonical source tree and Core Offer | Clean build fails on confirmed schema/discovery defects; no cross-domain artifacts |
| S3 — Indexing diagnosis | Live-sitemap inspection rotation, root-cause lag buckets, remediation manifests | S0 and valid GSC credentials | Every failed inspection is traceable; unknown is excluded from failure denominators |
| S4 — Content mesh and demand routing | D1-published internal-link mesh, orphan detection, GSC query-to-page routing, commercial intent scoring | S1, S2, and Phase 7 quality gates | No draft links; commercial pages receive relevant article links; opportunities retain GSC provenance |
| S5 — Controlled ramp | Advisory hold/rollback policy and owner-approved manual halt | S0–S4 and explicit approval | Auto-increase remains disabled; rollback is deterministic and audited |

### Acceptance criteria for the adaptation

- [ ] The unified report is snapshot-only, repeatable, and cannot mutate D1, R2, queue state, cron settings, or deployments.
- [ ] Published URL counts reconcile between D1 and the live sitemap, with every delta explained.
- [ ] `unknown` URLs are reported separately and excluded from index-rate and discovery-gap denominators.
- [ ] Every partial inspection failure records the failed URL IDs and produces a degraded or failed status.
- [ ] GSC Search Analytics failures cannot appear as successful empty reports.
- [ ] No cron response can contain `ok:true` together with a nonempty error list.
- [ ] Every job has a unique identity, lock, stage status, run history, and heartbeat expectation.
- [ ] No article is marked published or queued for indexing until validation, deployment, and live verification succeed.
- [ ] Critical validation-tool failures block the affected slug and create an actionable quarantine record.
- [ ] JSON-LD validation checks full canonical paths, duplicate entities, required fields, and visible offer consistency.
- [ ] Sitemap `lastmod` reflects real content changes; sitemap-index freshness reflects its children.
- [ ] LLM artifacts contain only confirmed published URLs, use the approved Core Offer, and respect chunk-size limits.
- [ ] Internal links reference only published URLs; orphan and broken-link reports exist for commercial and article templates.
- [ ] Mobile lab smoke tests cover every major template and are not mislabeled as field Core Web Vitals.
- [ ] No socio.my host, SMM copy, Malaysian pricing, Malay locale rules, or seed queries remain in beriklan implementation or generated artifacts.
- [ ] Automatic publishing-volume increases remain disabled until all required approval gates are satisfied.

### Explicit exclusions

Do not copy:

- socio.my product copy, prices, currency, route names, Malay/English rules, or SMM keyword seeds.
- Hardcoded hosts, container paths, project names, or deployment commands.
- `state.published` as the authoritative published corpus.
- Legacy Google Indexing API submission for blog posts; URL Inspection reads status and does not force indexing.
- Current socio.my index rates, queue sizes, or publishing cadence as beriklan targets.
- Automatic halt recovery, automatic volume increases, or deployment behavior that bypasses owner approval.

### Approval boundary

This section documents an adaptation plan only. Implementing S0–S5, enabling new VPS jobs, changing cron schedules, mutating D1/R2, altering publication state, or deploying any validator requires the explicit approvals already listed in this document.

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

Do not skip directly to content generation or indexing volume increases. The read-only S0 evidence plane should be established alongside Phases 0–6 before any automated publishing or ramp decision is enabled.

## Required approval gates

- Approval before any production mutation.
- Approval before any D1 content replacement.
- Approval before deployment.
- Approval before deindexing or consolidating existing URLs.
- Approval before changing cron schedules.
- Approval before resuming programmatic publishing at scale.
- Approval before enabling the S0–S5 control-plane jobs, automatic halt recovery, or any production write from the unified report.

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
