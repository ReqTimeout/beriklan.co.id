# SEO Automation Remediation Plan — beriklan.co.id

## Status

**IN PROGRESS — PHASE 2 SCOPED CHECKPOINT COMMITTED; PHASE 3 LOCAL CONTROL PLANE COMMITTED; PHASE 4 P4-A THROUGH P4-F LOCAL REMEDIATION AND COMMITS COMPLETE; ASTRO CHECK BACKLOG AND ALL PRODUCTION GATES REMAIN**

**Document version:** 1.24 — Phase 4 P4-A through P4-F are implemented, validated on the exact staged tree, and committed locally in nested `web/` as `5555db25ccaba0a170538d03c580eeaf7e750438`; the root commit containing this record pins that gitlink and the Phase 4 root scripts. The exact tree passes focused tests, a 10,105-page static build, rendered LocalBusiness/schema validation for 541 canonicals, and sitemap validation for 10,097 unique URLs. `astro check` reports 595 pre-existing diagnostics versus 606 on clean HEAD, with zero added and 11 removed. Phase 2 scoped commits `3c95a0c` and `712d2c8` remain verified. Phase 3 control-plane commit `4246dec` remains intact; unrelated Phase 3/D2/D4 working-tree changes are excluded from the Phase 4 root commit. R2 fallback sanitation, city/article generator execution, visible UI/price changes, push, deployment, production mutation, deletion, and `noindex` changes remain gated.

The read-only socio.my SEO review is complete. Its reusable patterns and required improvements are documented below. S0 is implemented and validated locally; no S0–S5 production job, automatic recovery, ramp, or write path has been enabled.

This document records the confirmed findings from the read-only SEO automation audit and the required remediation sequence. Phase 0 containment, the Phase 1 deployment-only change, the missing-blog header deployment, and the exact 725-row `pending_indexing` deletion were explicitly approved on 27 November 2026. The user subsequently halted further destructive or deindexing actions because affected URLs are already indexed, then instructed continued one-by-one todo execution with no deletion and no `noindex` changes. GSC removal requests, further production changes, D1 content mutations, deployment, restoration, deindexing, and rollback remain subject to fresh specific approval.

The initial Phase 1 rollback anchor was `ce79c0c4-ecb0-4a9e-adb8-21c9cc509de5`, created October 26, 2026. The initial Phase 1 deployment was `d2c4725e-150b-4d57-9be4-4ec75685290f`. The approved missing-blog header deployment is `556d69e5-4d93-491b-bebf-eeb0594f45ba`, confirmed at 100% traffic, with immediate rollback anchor `d2c4725e-150b-4d57-9be4-4ec75685290f`. Re-verify the active version immediately before any further live change.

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
5. Do not perform mass D1 replacement or deletion without a separate explicit approval; already-indexed URLs and their tracking rows are protected pending read-only verification.
6. Preserve existing URLs, canonicals, and article dates unless a specific approved change requires otherwise.
7. Keep the Worker blog-rendering contract intact, including the footer marker and D1/R2 fallback behavior.
8. Use VPS cron for external monitoring; do not introduce GitHub Actions.
9. Do not expose tokens or credentials in logs, commits, or documentation.
10. While the indexed-URL safety hold is active, perform no deletion, restoration, GSC removal, deindexing, deployment, or rollback without fresh explicit approval.
11. Under the current 28 November 2026 instruction, perform no `DELETE` and introduce no new or changed `noindex` behavior; local non-destructive Phase 2 and Phase 3 control-plane work may continue within its explicit approval scope.

---

## Phase 0 — Containment and evidence preservation

### 0.1 Freeze unsafe scaling

- [x] Pause new programmatic publishing if operationally acceptable.
- [x] Keep indexing of valid published pages active.
- [x] Do not increase the daily publishing cap.
- [x] Record the current queue, draft, cron, D1, R2, and GSC baselines before mutation.

### 0.2 Record rollback anchor

- [x] Re-query the active Worker deployment.
- [x] Save the active version ID in the execution log.
- [x] Verify that the rollback target serves the homepage, blog index, a known D1 article, a known R2-only article, `robots.txt`, sitemap endpoints, and `/api/health`.
- [x] Stop if the rollback target cannot be verified.

### 0.3 Preserve evidence

- [x] Export the 107 fresh draft URLs currently present in `pending_indexing` (106 at audit baseline).
- [x] Export the 82 draft URLs already marked `gsc_submitted`.
- [x] Export the 944 Google-related rows currently classified as TikTok.
- [x] Export the five confirmed city pages with mismatched LocalBusiness URLs.
- [x] Export contradictory Core Offer phrase matches before any content replacement.

### Exit criteria

- [x] No new programmatic articles are published during containment; the 15:00 UTC runtime boundary produced no `hourly`/`sync-posts` runs, draft commits, or new posts.
- [x] Rollback anchor is verified.
- [x] All affected URL and row sets are preserved outside production mutation paths.

**Execution evidence:** `dryrun/seo-remediation-evidence-2026-11-27/`. At 14:32 UTC, one approved D1 update disabled only `hourly` and `sync-posts`; indexing, email, lead, and monitoring jobs remained active. Rollback SQL is preserved with the pre/post state files. The read-only runtime verification at 15:03 UTC returned zero post-containment cron, draft, or publication rows and is recorded in `containment-runtime-verification-2026-11-27.json`.

---

## S0 — Read-only unified evidence plane

### Implementation

- [x] Add `scripts/seo_evidence_report.py` with SELECT-only D1 guards, GET-only public sitemap reads, source provenance/freshness, bounded action samples, external-call accounting, atomic local artifacts, and checksum generation.
- [x] Add `scripts/test_seo_evidence_report.py`; all 16 local regression tests pass.
- [x] Validate required metadata, status values, rate fields, action fields, bounded samples, call reconciliation, and zero-write guards before any artifact is written.
- [x] Run two consecutive production snapshots without mutation and verify identical reconciliation counts.
- [x] Verify all artifact SHA-256 checksums and independently revalidate the report contract.

### Verified snapshot — 27 November 2026

Evidence: `dryrun/seo-evidence/seo-evidence-20261127T153121Z-fffc7923/`.

- Status: `degraded`; exit code `1` is expected because the local GSC snapshot is stale and uses the `www` property.
- D1 sources: all 10 queries succeeded with `rows_written=0` and `changed_db=false`.
- Public discovery: all 10 sitemap GETs succeeded; GSC Search Analytics and URL Inspection APIs were explicitly skipped.
- Published corpus: 17,820 expected D1/committed-draft URLs and 17,820 live blog-sitemap URLs; D1-only delta 0; sitemap-only delta 0.
- Indexing queue: 725 unpublished or unmatched URLs, including 673 already marked GSC-submitted; 1,274 published URLs missing from the queue.
- Measured index state: 566 indexed of 1,602 measured rows (35.33%); 15,800 unknown rows remain excluded from the denominator.
- Sitemap dates: 1,962 URLs use the publication date while D1 records a later `iso_updated`; zero unexplained date mismatches remain after separating publication and modification semantics.
- Cron evidence: six `ok:true` responses contain nonempty errors; one shared `cron_name` covers five labels; seven-day timeout rate is 262/1,197 (21.89%).

### Exit criteria

- [x] The report is snapshot-only, repeatable, and cannot mutate D1, R2, queue state, cron settings, or deployments.
- [x] Published URL counts reconcile between D1 and the live sitemap, with every delta explained.
- [x] Unknown URLs are reported separately and excluded from measured index-rate denominators.
- [x] Stale, missing, or degraded sources are explicit and prevent an `ok` overall status.
- [ ] Refresh the canonical apex-domain GSC snapshot under the S3 approval gate.

---

## Phase 1 — Prevent unpublished content from being indexed

### 1.1 Enforce publication status at the serving layer

- [x] Make `draft`, `needs_review`, and rejected content non-indexable.
- [x] Prefer HTTP 404 for draft URLs.
- [x] Use `noindex,follow` only when an authenticated preview requirement exists.
- [x] Ensure Article schema is never emitted with null publication or modification dates.

### 1.2 Enforce publication status in discovery surfaces

- [x] Exclude drafts from `pending_indexing`.
- [x] Exclude drafts from all sitemaps.
- [x] Exclude drafts from `news.xml`.
- [x] Exclude drafts from RSS feeds; no public RSS/feed route exists in the current Worker or source tree.
- [x] Exclude drafts from `llms.txt` and `llms-full.txt`.
- [x] Exclude drafts from internal-link and related-article selection.

### 1.3 Reconcile existing draft submissions

- [x] Build a collision-aware read-only manifest for the 725 unpublished/unmatched queue candidates and verify every candidate's live response.
- [x] Exclude four legitimate published/draft slug collisions from cleanup/removal; each correctly serves its published `posts_meta` article.
- [x] Approve and execute queue cleanup for the 725 verified 404/no-store/noindex candidates: 681 with GSC removal candidates and 44 queue-only candidates.
- [x] Approve and deploy the missing-blog 404 header policy, regenerate the read-only manifest, and resolve the prior 28 holds through live verification; the fresh manifest has zero holds.
- [ ] Request GSC removals only for the approved verified set of 681 URLs, then monitor URL Inspection until those URLs are no longer indexable. **ON HOLD — do not execute under the 28 November 2026 indexed-URL safety instruction.**

### Acceptance criteria

- Zero draft URLs in `pending_indexing`.
- Zero draft URLs in sitemaps, feeds, or LLM surfaces.
- Every indexable Article URL has valid dates.
- Draft preview URLs return `noindex` or 404.

### 1.4 Local implementation record — 27 November 2026

- Added `web/src/publication-policy.js` as the shared publication rule for serving, R2 fallback, schema dates, discovery, and indexing.
- Known unpublished blog slugs now return an uncacheable 404 before R2/static fallback; versioned cache keys bypass previously cached draft responses.
- Publication predicates run before queue limits in daily indexing, IndexNow, GSC indexing, and URL inspection; JavaScript verification provides defense in depth.
- Manual enqueue, admin resubmit, hourly generation, sync-posts, R2 backfill, and R2 payload status handling now require confirmed publication.
- Article dates are normalized to UTC and omitted when invalid; D1 and R2 schema no longer emit null or empty date literals.
- Added `web/tests/publication-policy.test.mjs`: 18 tests pass, covering serving, queues, GSC, IndexNow, R2, schema dates, sitemap, posts index, News, and LLM discovery.
- `node --check` passes for the Worker, policy, and tests. Wrangler 4.110.0 dry-run succeeds with the expected D1/R2/AI/Assets bindings and exits before upload.
- Pre-edit Worker backup: `web/src/worker-entry.js.bak-p1-publication-20261127`, SHA-256 `c50806d6b88bbc9faaf842a377aa9a927838fc6c2caacdf4d21a843264db290c`.
- Verified local Worker SHA-256: `747d8d4c4c85da33eb3ed844846df096daa0e87e7eda27c8744a2306dbff2ab7`.
- The approved deployment-only change was performed; no live D1 queue mutation, production R2 write, GSC removal request, further cron change, publishing resumption, or commit was performed.

### 1.5 Production deployment record — 27 November 2026

- Deployed Worker version: `d2c4725e-150b-4d57-9be4-4ec75685290f`, confirmed at 100% traffic. Rollback anchor: `ce79c0c4-ecb0-4a9e-adb8-21c9cc509de5`.
- Post-deploy smoke checks passed for the homepage, blog index, published article, `/api/health`, sitemap, News, LLM artifacts, and posts index.
- Six draft-only URLs returned HTTP 404 with `Cache-Control: no-store, max-age=0` and `X-Robots-Tag: noindex, nofollow`; their exact URLs/slugs were absent from the live blog sitemap and posts index.
- `jasa-iklan-instagram-terpercaya` returned 200 because it has both a published `posts_meta` article and a draft row. This is correct publication precedence, not a draft leak; reconciliation must preserve the published URL.
- Containment remained effective: latest draft creation was 14:00:48 UTC and latest commit was 02:00:50 UTC, both before the 14:32 UTC containment. The pending count moved from 12,763 to 12,765 while indexing controls remained enabled.
- Production reconciliation remains pending: no queue cleanup, GSC removal request, D1 content mutation, publishing resumption, or commit has been performed.

### 1.6 Read-only reconciliation manifest — 27 November 2026

- Added `--phase1-manifest` to `scripts/seo_evidence_report.py`; the regression suite now passes 20/20 tests, including collision protection, verified-404 criteria, and hold behavior.
- Artifact: `dryrun/seo-reconciliation/seo-reconciliation-20261127T174811Z-59b37930/`; `summary.json`, `manifest.json`, and `SHA256SUMS` were written and both checksums verified.
- Fresh snapshot: 17,630 `posts_meta` rows, 17,852 draft rows, and 17,403 queue rows. All three D1 reads and all 729 live GET probes succeeded; D1 writes and GSC API calls remained zero.
- Manifest entries: 729 total = 725 unpublished/unmatched candidates + 4 protected published/draft collisions. It identifies 697 queue-removal candidates, including 673 GSC-removal candidates, and 28 holds.
- All 28 holds are unmatched URLs with no draft row. They return generic 404/no-store responses without `X-Robots-Tag`; eight were previously submitted/indexed. They are excluded from cleanup and GSC-removal candidates pending an explicit header-policy decision.
- Independent manifest invariants passed: 729 unique queue IDs, complete probes, no preserved/held row marked for mutation, no GSC removal without `gsc_submitted_at`, and zero production writes.
- No queue mutation, GSC removal request, D1 content mutation, R2 write, cron change, publishing resumption, deployment, or commit was performed. The next step requires separate explicit approval.

### 1.7 Missing-blog 404 header hardening — 27 November 2026

- Decision: every final `/blog/<slug>/` miss now uses the same uncacheable `404` response as known drafts, including `Cache-Control: no-store, max-age=0` and `X-Robots-Tag: noindex, nofollow`. Non-blog 404 responses are unchanged.
- The Worker change covers both the static-asset 404 fallback and the asset-fetch exception fallback. Valid D1, committed-draft, R2, and static 200 responses retain their existing behavior.
- Pre-edit backup: `web/src/worker-entry.js.bak-p1-missing-404-20261127`, SHA-256 `747d8d4c4c85da33eb3ed844846df096daa0e87e7eda27c8744a2306dbff2ab7`. Verified local Worker SHA-256: `a527a0b6822658a30121b0f24ed9a3c6d2a3fec1376bdec7ac53f20e27594dbc`.
- `web/tests/publication-policy.test.mjs` passes 21/21 tests, including normal missing-blog and asset-fetch-failure header coverage. Worker/test syntax checks pass. Wrangler 4.110.0 dry-run succeeds with the expected D1/R2/AI/Assets bindings and exits before upload; the only warning is the pre-existing missing Astro base tsconfig.
- Approved deployment completed at 18:07 UTC as `556d69e5-4d93-491b-bebf-eeb0594f45ba`, confirmed at 100% traffic. Immediate rollback anchor: `d2c4725e-150b-4d57-9be4-4ec75685290f`.
- Post-deploy smoke checks passed for the homepage, blog index, published D1 article, health, blog sitemap, News, and sampled former holds. Former holds now return HTTP 404 with `Cache-Control: no-store, max-age=0` and `X-Robots-Tag: noindex, nofollow`.
- Fresh artifact: `dryrun/seo-reconciliation/seo-reconciliation-20261127T180908Z-c409b9e5/`. All 729 probes succeeded with zero D1 writes and zero GSC API calls. Decisions: 725 queue-removal candidates, including 681 GSC-removal candidates and 44 queue-only candidates; 4 protected published collisions; 0 holds. Checksums and independent invariants passed.
- No queue mutation, GSC removal request, D1 content mutation, R2 write, cron change, publishing resumption, or commit had been performed at the time of the fresh pre-cleanup manifest. Queue cleanup was subsequently approved and completed; see the execution record below.

### 1.8 Approved queue cleanup — 27 November 2026

- Explicit approval covered deletion of exactly the 725 verified stale `pending_indexing` rows after a dated full remote D1 SQL export. The four published/draft collisions were excluded.
- Full pre-change D1 export: `dryrun/seo-reconciliation/seo-reconciliation-20261127T180908Z-c409b9e5/d1-full-before-queue-cleanup-20261127T181257Z.sql`, 474 MB, SHA-256 `aa60f94e2abebdbca3e46554aef6122114237760bdae79ec19256eee95e9e7d3`.
- Generated deletion SQL: `pending-indexing-cleanup-approved-725.sql`, SHA-256 `5b64a8f900205048d3e93d1e16b7202c9221945313a4ad9b29edd59203c3fbc0`. The generator is `scripts/phase1_queue_cleanup_sql.py`; it refuses unexpected counts, duplicate IDs, unverified 404s, or unprotected collisions.
- The first D1 import rejected the explicit `BEGIN TRANSACTION` wrapper before applying changes; verification confirmed the total remained 17,403. The retry used one atomic `DELETE ... WHERE id IN (...)` statement and D1 reported exactly 725 rows written.
- Post-cleanup verification: `pending_indexing` total is 16,678; sampled deleted IDs are absent; homepage, health, a protected published collision, and a deleted 404 URL behave correctly.
- Post-cleanup manifest: `dryrun/seo-reconciliation/seo-reconciliation-20261127T181652Z-cdcd676d/`. It contains only the four protected published collisions, with zero cleanup candidates and zero holds; checksums and independent invariants passed.
- No GSC removal request, D1 content mutation, R2 write, cron change, publishing resumption, or commit has been performed. The pre-cleanup manifest remains the evidence set for the 681 formerly proposed GSC-removal candidates.

### 1.9 Indexed-URL safety hold — 28 November 2026

- User instruction: do not perform casual deletion; the affected URLs are already indexed. This supersedes the pending GSC-removal step and pauses production-mutating Phase 2+ steps; non-destructive local Phase 2 work may continue under the no-DELETE/no-`noindex` instruction.
- Hard hold: no further D1 deletes, row restoration, GSC removal requests, deindexing, deployment, or rollback. Under the 28 November continuation instruction, local non-destructive source/configuration work may proceed, but no `DELETE` and no new or changed `noindex` behavior are permitted.
- Scope clarification: the 27 November cleanup deleted exactly 725 `pending_indexing` bookkeeping rows. It did not delete `posts_meta`, `posts_content`, `generated_drafts`, or R2 objects. All four published/draft collisions were preserved.
- Rollback artifact retained: `dryrun/seo-reconciliation/seo-reconciliation-20261127T180908Z-c409b9e5/d1-full-before-queue-cleanup-20261127T181257Z.sql`, 474 MB, SHA-256 `aa60f94e2abebdbca3e46554aef6122114237760bdae79ec19256eee95e9e7d3`.
- No GSC removal request has been submitted. The queue-row deletion itself is not a Search Console removal request; however, existing 404/noindex responses may still cause Google to drop URLs after recrawling, so index-state verification is required before any new action.
- Required next evidence: a read-only GSC index-state review for the 681 pre-cleanup candidates, cross-checked against current serving state and the full D1 export. Present retain/restore/redirect options without executing them.

---

## Phase 2 — Make production reproducible from Git

### 2.1 Select one canonical source tree

- [x] Decide whether root `src/` or ignored `web/src/` is canonical: `web/` is canonical because its Worker matched the deployed Phase 1 artifact before this local health-only edit and project handoffs explicitly identify it as production source.
- [ ] Move the complete production-equivalent source tree under version control: the approved Phase 2 checkpoint is committed as `3c95a0c`, the offer source/schema are now tracked in `0d2da74`, and the nested repository still contains earlier/unrelated working-tree changes. Full-source commit requires a separate scope decision.
- [x] Quarantine the duplicate root tree non-destructively: root npm scripts now delegate to `web/`; root `wrangler.jsonc` is a compatibility mirror pointing at `web/src/worker-entry.js`, `web/dist`, and the single canonical cron. No root source file was deleted.
- [ ] Ensure the complete production Worker, static pages, scripts, and configuration are committed together with the now-tracked offer source. The Phase 2-only and Phase 3 contract-only checkpoints intentionally exclude earlier mixed changes.

### 2.2 Unify build and deployment configuration

- [x] Keep one active Wrangler behavior for `beriklanweb`: `web/wrangler.jsonc` is canonical and the root mirror resolves the same Worker, assets, bindings, and cron.
- [x] Keep one package build implementation: root `package.json` delegates `dev`, `build`, `preview`, `astro`, `sitemap`, and build-metadata tests to pinned `web/`.
- [x] Ensure the committed cron schedule matches the intended live schedule: canonical and root configs now commit only `0 * * * *`; legacy root expressions remain disabled comments.
- [x] Prevent accidental reactivation of legacy cron expressions: the four root legacy schedules are retained only as disabled comments.
- [x] Expose a source fingerprint in `/api/health`: generated build metadata now reports build ID, SHA-256 source fingerprint, Git commit, and dirty state. Local implementation only; deployment remains gated.

### 2.3 Add deployment gates

- [ ] Clean-clone install and build succeeds. A fresh local clone of the pinned checkpoint builds successfully with the existing dependency tree; a fresh `npm ci` remains unverified.
- [x] `node --check` passes for the canonical Worker, publication policy, tests, and build-metadata generator.
- [x] Wrangler dry-run succeeds through the root compatibility mirror with expected D1/R2/AI/Assets bindings and no upload.
- [x] Static route count does not regress within the Phase 2 scope: the checkpoint changes no page, data, or static build script and clean-builds 10,105 pages. Its 7,497 static blog URLs are not comparable to the 17,820 live Worker/D1 blog-sitemap URLs.
- [ ] Homepage, service, city, blog, API, sitemap, and News smoke tests pass against a new deployment.
- [ ] The active version and rollback anchor are re-recorded immediately before any approved deployment.

### Acceptance criteria

- A clean Git clone reproduces production.
- One canonical Wrangler config exists.
- Deployed source hash matches the committed source.
- Live cron schedule matches the committed schedule.

### 2.4 Local execution record — 28 November 2026

- Fresh source census: root HEAD `9cafc0a`; nested `web/` HEAD `7bce0f4a237642e69614c66d4ae86b6eba92edf1`; both repositories point to the same GitHub remote but have different commits. The nested repository has 613 uncommitted changes, including pre-existing unrelated work; none was reset, cleaned, or deleted.
- Production-matching Worker: `web/src/worker-entry.js`, 16,528 lines, SHA-256 `398b6da4459c310545d0a5cf83ce156555c778616425b0468304310aad316f64` after the local health metadata change. Root Worker remains stale at 14,259 lines, SHA-256 `db5b62ef8ddc1c163f80e84cd43b6df2de96fdcf178a7d4754ee5923d56e3312`.
- Root `package.json` now delegates all site commands to `web/`; root publication tests pass 22/22 through that delegation. Root `wrangler.jsonc` now mirrors canonical paths and one cron while retaining legacy schedules as comments.
- Added `web/scripts/generate_build_meta.mjs`; generated `web/src/build-meta.js` is ignored by Git and recreated by `prebuild`/`pretest:publication`. Current local build ID: `7bce0f4a2376-dirty-5e4787244206`; source fingerprint: `5e47872442064d1ce4412e79a55464442b069ec095b460fad683b4a86d609264`.
- `/api/health` now returns `build`, `source_sha256`, `git_commit`, and `source_dirty`. No serving, publication, `noindex`, sitemap, cron, D1, R2, or GSC behavior was changed.
- Wrangler dry-run artifact: `dryrun/p2-root-wrangler-buildmeta-20261128/`; 20,551 assets read, expected bindings present, exit before upload. The only warning is the pre-existing missing Astro base tsconfig.
- No deployment, push, file deletion, D1 mutation, R2 write, GSC request, or `noindex` change was performed. The approved scoped commits are local only.

### 2.5 Scoped commit and clean-clone verification — 28 November 2026

- Canonical commit: `3c95a0c6d3726d8760a7f81a72cb78e67b5c3383` — build metadata, health fields, metadata tests, ignored generated file, and one canonical cron.
- Root commit: `712d2c84bb433e9ef6405bd239201a3ef527aa30` — `.gitmodules`, gitlink `web` pinned to `3c95a0c`, root command delegation, and Wrangler compatibility mirror.
- Fresh local clone verification: `dryrun/p2-clean-root-20261128-712d2c8/`; submodule pin verified; metadata tests pass 2/2; clean build ID `3c95a0c6d372-clean-d154b07806e9`; source SHA-256 `d154b07806e9937e692741c4df586c63de7cac4435d8b2172ac2f2e8b041c060`.
- Clean build output: 10,105 pages; static sitemap counts 19 static, 7,497 blog, 500 city, 10 pillar, and 4,952 tag URLs. The live 17,820 blog-sitemap count is Worker/D1-generated and remains a separate parity gate.
- Clean-root Wrangler dry-run reads 20,535 assets, exits before upload, and exposes expected D1/R2/AI/Assets bindings. The pre-existing hard-coded admin variable remains in the committed baseline; its working-tree cleanup is unstaged and outside Phase 2 scope.
- No push or deployment was approved. Before any future push, the canonical `3c95a0c` commit must be published before the root gitlink is published. Full production-equivalent source parity remains required before deployment.

---

## Phase 3 — Align every commercial surface with the Core Offer

### 3.0 Audit and remediation matrix — 28 November 2026

- [x] Add `scripts/audit_offer_surfaces.py` as a local read-only auditor for source files, optional built HTML, and the local post corpus. It performs no production calls and changes no publication state.
- [x] Produce authoritative audit v4 at `dryrun/p3-offer-audit-20261128-v4.json` and `.md`: 1,879 critical source candidates; 7,497 posts scanned; 6,103 posts with at least one finding. Candidates are not all confirmed contradictions.
- [x] Correct v3's missed standalone `Minimum 3 bulan` pattern. `services.json` alone contains three first-party contract candidates.
- [x] Produce `scripts/build_offer_remediation_matrix.py` and matrix v3 at `dryrun/p3-offer-remediation-matrix-20261128-v3.json` and `.md`.
- [x] Validate 570 unique surfaces: 260 non-paid city/service surfaces, 125 paid-ads city surfaces, 120 price-landing URLs, 10 pillar pages, five paid-ads core pages, five other core service pages, five core commercial/legal surfaces, two Worker LLM feeds, and supporting components/data/scripts.
- [x] Export complete article review lists rather than truncated samples: 3,059 legacy-package candidates, seven included-ad-spend candidates, 112 three-month-contract candidates, and 179 phone-format candidates. These remain review-only until contextual classification and separate approval.
- [x] Verify live read-only examples: the Facebook price landing mixes the new Meta card with old Standart/Business metadata and body copy; homepage canonical/entity data still uses `www`; contact schema retains a stale price range; both LLM feeds retain old fees, a three-month minimum contract, and malformed phone formatting.
- [x] Classify every matrix row with an approval gate. Paid-ads core and city service surfaces follow the inquiry-only policy; price-landing pages remain the approved public-price surface.
- [ ] Implement the remaining UI, Worker, and content changes only under the gates in §3.6. No deletion, `noindex` change, article replacement, deployment, or push is authorized by this audit.

### 3.0.1 Core Offer source contract — 28 November 2026

- [x] Add `web/src/data/offer.schema.json` with strict metadata, retainer, one-time, bundle, trust-rail, process, and FAQ structures. The schema requires 10 retainers, four one-time entries, and three bundles.
- [x] Add `scripts/validate_offer_contract.py` as a standard-library-only, read-only validator. It checks schema structure, approved fee maps and display labels, trust rails, WhatsApp/entity invariants, forbidden legacy claims, and optional `services.json` drift.
- [x] Add `scripts/test_offer_contract.py`; all 18 regression tests pass, including malformed-input handling and negative ad-spend wording such as `tidak termasuk ad spend`.
- [x] Produce `dryrun/p3-offer-contract-validation-20261128.json`: canonical `offer.json` passes with SHA-256 `d68298d741dcb2c221da684ee409e87ce784caaf5a6403acdf95a9f3295e8bfc`; schema SHA-256 is `af796d5902134f0038588a795100a39346ab6c78bdfc1b3bb3ec009b9ce55ba7`.
- [x] Produce `dryrun/p3-offer-services-drift-20261128.json`: read-only comparison fails on three first-party three-month-contract candidates and two landing-page tiers absent from the canonical contract (`Funnel Multi-Page` and `Custom Web App`). It also reports seven malformed-phone warnings and missing public `services.json` entries for SEO and Buzzer Live.
- [x] Verify that approved Digital Marketing bundle cards are not mistaken for retainer-tier drift and that `tidak termasuk ad spend` is not treated as an inclusion claim.
- [ ] Resolve the three contract answers and two landing-page tiers only after an explicit business/UI decision. The standing instruction prohibits deletion, so no tier or row is removed automatically.
- [x] Track and commit `offer.json`, `offer.schema.json`, the validator, tests, and retained evidence after explicit local-commit approval. Nested commit `0d2da74` contains the offer source/schema; root commit `4246dec` contains the Phase 3 control plane and gitlink. No push or deployment occurred.

### 3.1 Establish one offer source

- [x] Track `web/src/data/offer.json` in the canonical nested repository after the source contract is defined; committed in `0d2da74`.
- [ ] Use it for visible copy, schema, WhatsApp prefill, order options, and generator prompts.
- [x] Version the offer data and record its revision in the execution log: nested commit `0d2da7481e5293a38d3fea727c2f4dfc012bd1ed`.

### 3.2 Update commercial pages

- [ ] Homepage.
- [ ] Ten core service pages.
- [ ] Order and contact pages.
- [ ] City-service pages.
- [ ] Price landing pages.
- [ ] Pillar pages.
- [ ] `llms.txt` and `llms-full.txt`.

### 3.3 Enforce the paid-ads inquiry-only policy

- [ ] Remove public prices from Facebook, Instagram, TikTok, Google, and YouTube paid-ads service pages, including their city-service variants.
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

- Zero first-party live contradictory ad-spend inclusion claims.
- Zero first-party three-month minimum-contract claims; clearly attributed educational market comparisons remain preserved.
- One valid phone number across visible content and schema.
- Schema matches visible offers.
- `llms.txt` matches the approved Core Offer.
- Ten random new drafts pass the offer-model check.

### 3.6 Approval gates

- **Safe local nonvisual work:** define the offer schema, add validators/tests, generate evidence, and prepare source-derived helpers without changing rendered UI or production behavior.
- **UI approval required:** any visible copy, price, FAQ, CTA, schema, canonical, H1, or layout change on static pages/components.
- **Worker/deployment approval required:** any `worker-entry.js`, `/llms.txt`, `/llms-full.txt`, cron, or live serving change.
- **Content approval required:** any replacement of existing article or D1 content. Audit candidates are not replacement instructions.
- **Standing hold:** no deletion, no new or changed `noindex`, no GSC removal, no push, and no deployment under the current instruction.

### 3.6.1 Fail-closed safe-gate manifest — 28 November 2026

- [x] Add `scripts/build_offer_safe_gate.py` and `scripts/test_offer_safe_gate.py`; all 11 safe-gate tests pass, bringing the Phase 3 regression total to 29 passing tests.
- [x] Produce `dryrun/p3-safe-gate-20261128.json` and `.md` from matrix v3 plus the retained services drift artifact. The manifest validates 570 unique routes/source surfaces and reconciles every effective gate.
- [x] Refine 12 overly broad matrix gates. Effective counts are 538 UI/copy/schema approvals, four business-plus-UI/data approvals, three generator-data approvals, 11 local-script-preparation gates, 10 read-only manual reviews, two Worker/deployment approvals, one existing-content replacement approval, and one explicit commit approval.
- [x] Keep paid-ads core/city pages inquiry-only and price-landing pages as the approved public-price surface.
- [x] Record pending business decisions for the three contract answers, two noncanonical landing-page tiers, seven phone-format candidates, and the intentionality of missing SEO/Buzzer Live public cards.
- [x] Verify every surface retains `deletion: false` and `noindex_change: false`; the manifest performs no production call, site-data write, or generator execution.
- [ ] Implement any gated UI, data, Worker, content, or production change only after its specific approval. Completion of this manifest does not grant that approval.

### 3.6.2 Approved local commit record — 28 November 2026

- [x] User approved local commits only for the verified Phase 3 contract, scripts, evidence, and documentation; push and deployment were not approved.
- [x] Nested `web/` commit `0d2da7481e5293a38d3fea727c2f4dfc012bd1ed` adds only `src/data/offer.json` and `src/data/offer.schema.json`.
- [x] Root commit `4246dec79b8024dd88bfaa11ec438da6c97b547b` records 26 Phase 3 files plus the `web` gitlink: six scripts, 18 retained artifacts, two trackers, and the pointer.
- [x] Pre-commit verification passed: six Python compilations, 29/29 regression tests, 10 JSON artifact parses, canonical offer validation, credential-pattern checks, and scoped `git diff --check`.
- [x] Generated audit Markdown was normalized only for trailing whitespace; `clean_snippet()` now strips trailing whitespace after truncation. Evidence content otherwise remains unchanged.
- [x] No file, row, article, draft, R2 object, or tracking record was deleted; no `noindex`, UI, Worker, D1/R2, GSC, production, push, or deployment change occurred.
- [ ] Business/UI/data, Worker/deployment, content-replacement, generator execution, and production approvals remain separate and pending.

---

## Phase 4 — Repair schema and discovery defects

### 4.0 Read-only preflight and approval matrix — 28 November 2026

**Status:** historical census and defect classification complete. At preflight, no Phase 4 implementation had been approved or performed. P4-A through P4-F were subsequently implemented and verified locally; see §4.5 and §4.6. Fresh build and rendered-output validation are recorded in §4.6; `astro check` exposes a separate unrelated type-error backlog. Evidence was produced by `dryrun/p4_preflight_scan.py` (SHA-256 `26b0788680723f7c3cd02db4c54aa9868334a84c21b0e35815fc3692496a1cb0`), which makes no network calls and writes no files. The current `web/dist/` is a fresh local build of the working tree and is validation evidence only, not a deployment.

Timestamped tracker backups were created before this record:

```text
SEO-AUTOMATION-REMEDIATION-PLAN.md.bak-p4-preflight-20261128-195058
REKAP-COID.md.bak-p4-preflight-20261128-195058
```

#### Corrected route and source census

- Current source contains 434 Astro page files: 380 city pages, five View Live platform indexes, 10 pillars, 13 `/jasa-*/` service roots, and 26 other pages.
- The 380 city pages are 250 service-city pages across 10 services × 25 cities, plus 130 View Live city pages across five platforms × 26 cities.
- The old broad city regex returned 395 because it also included the five View Live platform indexes and 10 pillars. The existing `sitemap-city.xml` contains 385 URLs: 250 service cities + 130 View Live cities + five View Live platform indexes.
- All 250 service-city pages use `LocalSchema`. The 130 View Live city pages use `Layout` schema props instead, so `LocalSchema` component coverage is not total city-schema coverage.
- Current source has 261 `LocalSchema` pages, 88 `pageUrl` mismatches, and 75 final-breadcrumb URL mismatches.
- Scope-aware Layout parsing found duplicate `faq` and `service` props on 135 View Live pages: all five platform indexes and all 130 city pages. The View Live root is not in that duplicate-prop set. The earlier broad regex result of 402 files was invalid and is discarded.

#### City schema defects

- 75 generated pages still point to `/jasa-iklan-google/medan/`: 25 `jasa-kelola-instagram`, 25 `jasa-kelola-tiktok`, and 25 `jasa-pembuatan-website` pages. These 75 also retain incorrect breadcrumb URLs.
- The remaining 13 copied-page `pageUrl` defects are:
  - Digital Marketing: Jakarta, Makassar, Sidoarjo → Bandung (3).
  - Facebook: Jakarta, Makassar, Sidoarjo → Bandung (3).
  - Google: Jakarta, Sidoarjo → Makassar (2).
  - Instagram: Sidoarjo → Jakarta (1).
  - TikTok: Makassar, Sidoarjo → Jakarta (2).
  - YouTube: Sidoarjo → Jakarta (1).
  - Landing Page: Sidoarjo → Jakarta (1).
- `scripts/gen_missing_city_pages.py` replaces city/service data and canonicals but not `pageUrl` or breadcrumbs. It also targets root `src/`, not canonical `web/src/`; no canonical `web/scripts/gen_missing_city_pages.py` currently exists. Generator ownership/delegation therefore requires an explicit decision before future regeneration is enabled.
- The generator still contains visible three-month minimum-contract assumptions. Those are commercial/UI corrections, not schema-only URL repairs.

#### FAQ, pillar, and order schema defects

- Ten source pages have duplicate FAQ emitters: nine service roots combine Layout `faq` with `PAASection`; the Landing Page root combines `LocalSchema faqs` with `PAASection`.
- Removing one emitter alone is insufficient if both visible FAQ sections remain. The approved repair must produce one FAQPage representing all visible Q/A, or separately approve consolidation/removal of visible FAQ content.
- The stale-build scanner reports 10 duplicate-FAQ pages and 10 visible/schema count mismatches under its `<details>`-only logic. That mismatch metric is provisional because `FaqAccordion.svelte`, static `.faq-item` blocks, and native `<details>` require different visible-content extraction.
- Nine pillar pages still call `LocalSchema` with obsolete `pageType`, `description`, `url`, and `serviceSlug` props. The Landing Page pillar already uses the current `type`, `service`, `pageUrl`, and `breadcrumbs` contract.
- `/order/` already has four visible static FAQ items but no Layout `faq`, `breadcrumb`, or `service` props and no `LocalSchema`. Its meta description also contains malformed phone copy `0811-919-328`.

#### Price, telephone, contract, and host candidates

- Exact stale range `Rp 12.000 - Rp 175.000` occurs 262 times in 132 files: twice on each of 130 View Live city pages, once in `LocalSchema.astro`, and once in `kontak.astro`.
- View Live has separate visible pricing from Rp 12.000 to Rp 175.000. Omitting a generic schema `priceRange`, replacing it, or changing visible View Live pricing are different decisions; no replacement value is approved.
- Current stale-term line matches are 262 price-range, 236 `minimum contract`, 121 malformed-phone, and 11 long-contract lines. These are candidate line counts, not unique defects: compliant negative statements, article content, and Worker normalization code are included.
- `LocalSchema.astro` and `kontak.astro` already use `+62811919328`. The homepage still uses `+62-811-9193-328`.
- Current homepage source uses `https://www.beriklan.co.id/` as canonical and contains four apex-`www` literals in its breadcrumb/LocalBusiness data.
- The research report passes relative canonical `/riset/laporan-industri-iklan-digital-indonesia-2026/` from `research-data.js`; this confirms the stale-build relative canonical is still present in current source.
- Exact lowercase `https://www.beriklan.co.id` occurs 6,161 times across 159 source files, including 4,186 in `posts.json` and 827 in `posts-meta.json`. This is a normalization candidate set, not a confirmed JSON-LD defect total; article text and legitimate external social URLs must not be mass-replaced.

#### Existing stale-build schema baseline

- 558 non-blog HTML pages were scanned: 407 pages with FAQ schema, 417 FAQPage nodes, 252 LocalBusiness nodes, 88 LocalBusiness path mismatches, and 251 stale LocalBusiness price ranges.
- The baseline contains 1,215 non-apex JSON-LD URL string values. Two canonical URL issues were found: the homepage `www` canonical and the research report relative canonical. Both are confirmed in current source. The stale View Live root canonical-path mismatch was already corrected by approved D4 work and is not counted as a current defect.
- All 10 pillars lack Service and BreadcrumbList in the stale baseline. `/order/` has zero FAQPage, BreadcrumbList, and Service nodes.

#### Sitemap and News findings

- Existing sitemap URL counts: page 16; post 7,497; blog pagination 312; blog tag 1,754; blog 7,497; city 385; harga 120; pillar 10; services 10; static 8. Both active indexes reference nine children; legacy `sitemap_index.xml` references four.
- No scanned sitemap has an intra-file duplicate `<loc>`, foreign host, or XML parse failure. Cross-file duplication totals 7,512 URLs: 7,497 shared by `post-sitemap.xml` and `sitemap-blog.xml`, nine shared by `page-sitemap.xml` and `sitemap-services.xml`, and six shared by `page-sitemap.xml` and `sitemap-static.xml`.
- `/jasa-pembuatan-landing-page/` exists only in legacy `page-sitemap.xml`; it is absent from the active index's child sitemaps. The active Python generator explicitly excludes it from `is_service()`, and no other generated bucket includes it.
- The active generator stamps non-blog child sitemaps and index entries with build time. The existing blog index entry is `2026-10-16T03:18:08+00:00` while the child maximum is `2026-08-09T21:00:11.345Z`.
- Legacy `page-sitemap.xml`, `post-sitemap.xml`, and `sitemap_index.xml` remain in stale `dist/`. Whether all survive a fresh build is unverified because no full build is approved.
- Worker News source contains one `<news:publication_date>` and zero `<news:publicationDate>` tags. Nonempty XML declares the News namespace and emits publication/name/language/title elements. Two empty/error responses return a standard sitemap without the News namespace and HTTP 200.
- All 7,497 local `posts.json` dates are valid for the current minute-level UTC formatting logic; the confirmed defect is the element name, not local date parsing.

#### Approval-gated implementation batches

| Batch | Exact proposed scope | Explicit exclusions |
|---|---|---|
| P4-A News | Correct the News publication-date element; add Worker regression assertions for namespace, required elements, valid dates, draft exclusion, and agreed empty/error behavior. | Deployment, cron, D1/R2/GSC mutation, publishing changes. |
| P4-B City schema | Correct 88 `pageUrl` values and 75 breadcrumb URLs; add a post-build LocalBusiness path validator; decide canonical generator ownership and fix generator URL/breadcrumb substitution in source only. | Generator execution, visible copy/pricing changes, route deletion, redirects, deployment. |
| P4-C FAQ/page schema | Consolidate 10 duplicate-FAQ sources into one FAQPage matching all visible Q/A; add `/order/` FAQ/Breadcrumb/Service schema from existing visible content; migrate nine pillars to the current `LocalSchema` API. | Visible FAQ removal/consolidation, UI redesign, phone-copy changes unless separately approved. |
| P4-D View Live source | Repair duplicate `faq`/`service` props on 135 pages; normalize owned `www` schema/breadcrumb URLs; decide schema-only treatment of the generic price range. | Visible price, performance, safety, or claim changes; article-content replacement. |
| P4-E Sitemaps/validators | Include Landing Page in the active index; derive index freshness from child sitemaps; add URL-count, duplicate, canonical-host, and legacy-endpoint policy checks to the build chain. | Full build, generator execution beyond source edits, deployment, URL removal. |
| P4-F Canonical/contact/content | Correct homepage canonical/owned JSON-LD host and telephone; make the research canonical absolute; separately approve generator contract copy and remaining contact normalization. | Mass article rewrite, broad `www` replacement, UI copy changes outside the exact approved list. |

At preflight, no batch was approved. P4-A through P4-F were subsequently implemented and verified locally; see §4.5 and §4.6. Full build and rendered validators are complete; `astro check` was executed and reports unrelated diagnostics in untouched files. City/article generator execution, staging, commit, push, deployment, rollback, Worker/D1/R2/GSC/article/cron mutation, deletion, redirect, and new/changed `noindex` behavior remain separately gated.

### 4.1 Google News sitemap

- [x] Replace `news:publication_date` with `news:publicationDate`.
- [x] Validate the XML namespace and every required News element.
- [x] Confirm all entries contain valid publication dates.

### 4.2 City-page schema

- [x] Add a post-build validator comparing each page path with LocalBusiness `url`.
- [x] Correct the 88 confirmed city `pageUrl` mismatches and 75 final-breadcrumb URL mismatches.
- [x] Scan all 380 city pages, keeping the five View Live platform indexes separately classified.
- [x] Remove the stale generic `LocalSchema` price range without changing View Live route-level pricing. The separate View Live schema-price decision remains deferred; see §4.5.
- [ ] Correct stale telephone and contract assumptions in existing visible city-page copy. Generator source was corrected in P4-F; a broad visible UI rewrite remains outside the approved scope.
- [ ] Regenerate city pages from validated data instead of manual copy/paste, after canonical generator ownership is decided. Source-only generator repair is complete; execution remains gated.
- [x] Repair duplicate `faq`/`service` props on the 135 View Live platform/city Layout invocations.

### 4.3 FAQ and page schema

- [x] Keep at most one FAQPage per page.
- [x] Make FAQ schema match visible FAQ content exactly at source-data-flow level.
- [x] Remove the duplicate FAQPage emitted by `PAASection.astro` or the duplicate Layout FAQ source.
- [x] Add BreadcrumbList, FAQPage, and Service schema to `/order/` from existing visible content.
- [x] Add Service and BreadcrumbList schema to pillar pages.

### 4.4 Sitemap freshness

- [x] Generate sitemap-index `lastmod` from actual child-sitemap freshness.
- [x] Keep the dynamic blog sitemap duplicate-free.
- [x] Add automated checks for sitemap URL count, cross-file duplicates, canonical host consistency, and Landing Page inclusion in the active index.

### Acceptance criteria

- [x] Zero invalid News date tags.
- [x] Zero city LocalBusiness URL mismatches.
- [x] Zero duplicate FAQPage source emitters and zero duplicate Layout schema props.
- [x] Order and pillar schema coverage is complete.
- [x] Sitemap index metadata is fresh, and the Landing Page root is reachable through an active index child.

### 4.5 P4-A through P4-D local implementation and validation — 28 November 2026

**Status:** complete locally for P4-A, P4-B, P4-C, and P4-D. P4-E/P4-F and fresh-build validation were subsequently completed; see §4.6. No fresh build had been run at this checkpoint.

Timestamped tracker backups created before this record:

```text
SEO-AUTOMATION-REMEDIATION-PLAN.md.bak-p4-abcd-20261128-205324
REKAP-COID.md.bak-p4-abcd-20261128-205324
```

#### Implemented scope

- **P4-A News:** `web/src/worker-entry.js` now emits `news:publicationDate`; regression coverage checks the News namespace, required elements, valid UTC dates, draft exclusion, and empty/error behavior.
- **P4-B city schema:** 88 service-city files have route-correct `pageUrl` values and 75 final-breadcrumb corrections. Archive comparison confirms exactly 88 changed service-city files and no changed lines outside `pageUrl`/`breadcrumbs`. `web/scripts/validate_local_schema.py` validates built LocalBusiness `url`/`@id` paths and is wired into the build script. Root `scripts/gen_missing_city_pages.py` now targets `web/src` and rewrites schema routes; no generator was executed.
- **P4-C FAQ/page schema:** nine service roots and the Landing Page root now have one combined FAQPage source through `PAASection`; `/order/` uses one `orderFaqs` source for visible content and FAQ/Breadcrumb/Service schema; nine pillars use the current `LocalSchema` API. Archive diffs show no visible FAQ removal or rewriting, apart from Order's text-preserving move to shared data. The shared generic `LocalSchema` price range was removed.
- **P4-D View Live:** all 135 platform/city files have one `faq`, one `service`, and one `breadcrumb` prop. Archive-exact transformation confirms 135 duplicate `faq` removals, 135 duplicate `service` removals, and 805 owned `www` URL normalizations. Canonical, Service URL, and final breadcrumb URL match the route on all 135 files.

#### Validation evidence

```text
astro_pages=434
duplicate_layout_schema_prop_pages=0
local_schema_pages=261
local_schema_pageurl_mismatches=0
local_schema_breadcrumb_mismatches=0
potential_duplicate_faq_source_files=0
order_faq_breadcrumb_service_props=true
pillars_on_current_contract=10/10
news_legacy_publication_date_tags=0
news_publicationDate_tags=1
valid_post_dates=7497
invalid_post_dates=0
publication_news_tests=25/25
view_live_verified_files=135
view_live_route_url_matches=135
astro_files_parsed=464
python_scripts_parsed=4
worker_node_syntax=pass
generator_route_rewrite_test=pass
scoped_git_diff_check=pass
```

Protected archive/verifier hashes:

```text
p4d_repair_view_live.py
b068d892c09bf38ee52cbded25e18b53df9f58149ce20dba7b4971219efea9c5

p4b-city-sources-before-20261128-201629.tar.gz
a4319815f837a03e84434b16079e2e0e33776ce6124c13524fb38502b2d5608b

p4cd-sources-before-20261128.tar.gz
d39bd291025c02e2b4f78b7d1ea26fe5e1f4126d918d89caa90f34a4bad5d74f

p4cd-sources-before-20261128-203223.tar.gz
ab5905dfa46e8a71affef41fe75030a965c62b68749550bb0a8e452a4ff91ebc

p4c-pillars-before-20261128.tar.gz
114c3720e397175d0a07e03a5c0e933aadbb8c22915959f2fa0fccb12a77dec8
```

#### Deferred gates

- The 130 View Live city schemas retain their existing `Rp 12.000 - Rp 175.000` `priceRange`; the five platform indexes retain their existing `Rp 25.000 - Rp 175.000` range. No schema-only omission/replacement or visible-price change was approved for these route-level values.
- At the P4-A–P4-D checkpoint, `kontak.astro`, malformed phone copy, generator contract copy, homepage canonical/contact normalization, research canonical, and broad article-host cleanup remained outside scope. P4-F subsequently completed the approved homepage, research, Order, Worker, generator, and contact-policy items; broad article-host cleanup remains excluded.
- P4-E sitemap freshness/duplication/Landing Page inclusion and P4-F canonical/contact/content work were pending at this checkpoint and were subsequently completed in §4.6.
- Fresh-dist validation was pending at this checkpoint and was subsequently completed in §4.6. City/article generator execution, staging, commit, push, deployment, rollback, D1/R2/GSC/article/cron mutation, deletion, redirects, and `noindex` changes remain unapproved.

### 4.6 P4-E/P4-F exact staged-tree validation and local commit — 28 November 2026

**Status:** P4-E and P4-F are complete and verified locally. The exact staged tree passed the focused gates, full static build, and both fail-closed rendered validators, and was committed in nested `web/` as `5555db25ccaba0a170538d03c580eeaf7e750438`. The root commit containing this record pins that web commit and the Phase 4 root scripts. Push, deployment, and production actions remain gated.

Timestamped source and tracker backups created before this batch:

```text
dryrun/p4ef-web-sources-before-20261128-215512.tar.gz
dryrun/p4ef-root-sources-before-20261128-215512.tar.gz
SEO-AUTOMATION-REMEDIATION-PLAN.md.bak-p4ef-20261128-222908
REKAP-COID.md.bak-p4ef-20261128-222908
```

#### Implemented scope

- **P4-E sitemaps:** Landing Page is included in `sitemap-services.xml`; index `lastmod` values are derived from child URL freshness; the dynamic Worker blog sitemap deduplicates committed/published slugs and junk artifacts; `validate_sitemaps.py` fails the build on URL-count, duplicate, host, trailing-slash, built-page, freshness, required-child, alias, Landing Page, or legacy-endpoint policy defects.
- **P4-F canonical/contact:** the homepage uses the apex canonical and owned entity/image URLs with E.164 telephone; the research report renders an absolute apex canonical; Order metadata uses the approved display telephone; the Worker D1 response path normalizes malformed WhatsApp, `tel:`, JSON-LD telephone, title, excerpt, SERP, and display values; LLM discovery and email-footer copy use the approved contact and no-minimum-contract wording. R2 fallback sanitation is explicitly excluded from this batch.
- **Generators and regressions:** both root and `web/` generator copies emit `+62811919328` and no-minimum-contract monthly-evaluation copy. Focused Node/Python suites cover sitemap policy, rendered canonicals/schema, D1 blog normalization and response identity, dynamic sitemap deduplication, source policy, and offer-contract/auditor phone-pattern parity.

#### Exact staged-tree validation evidence

```text
validation_tree=c0afe5dc09266d883d4e0b4046931ebb517eddf7
validation_commit=6028476b85206d7562344360f16d4d5a2a6a3a93
build_status=pass
build_pages=10105
build_fingerprint=6028476b8520-clean-8838061135ea
rendered_schema_status=pass
rendered_non_blog_pages=541
rendered_canonicals=541
rendered_local_business_nodes=252
rendered_valid_telephone_nodes=1585
rendered_faqpage_nodes=408
sitemap_status=pass
sitemap_static_children=8
sitemap_dynamic_children=1
sitemap_total_urls=10097
sitemap_unique_urls=10097
sitemap_freshness_checks=8
sitemap_service_urls=11
landing_page_active_occurrences=1
active_legacy_endpoint_references=0
build_meta_tests=2/2
source_policy_node_tests=11/11
rendered_schema_tests=7/7
offer_contract_tests=16/16
offer_gate=OfferContractTests
sitemap_policy_tests=10/10
worker_node_syntax=pass
scoped_diff_check=pass
astro_check_status=fail_preexisting_diagnostics
astro_check_baseline_errors=606
astro_check_staged_errors=595
astro_check_added_diagnostics=0
astro_check_removed_diagnostics=11
root_head_before_commit=2f5f7b1232a8eabe87293637caf24385eb87aab0
web_commit=5555db25ccaba0a170538d03c580eeaf7e750438
web_commit_files=267
```

Rendered spot checks confirm `https://beriklan.co.id/` on the homepage, `https://beriklan.co.id/riset/laporan-industri-iklan-digital-indonesia-2026/` on the research report, `https://beriklan.co.id/order/` on Order, `https://beriklan.co.id/jasa-view-live/` on the View Live root, and `https://beriklan.co.id/jasa-pembuatan-landing-page/` on Landing Page. Homepage ProfessionalService, Organization ContactPoint, and LocalBusiness telephone values render as `+62811919328`. The active index references eight static children plus `/news.xml`; the blog child and News entry use the newest local post timestamp rather than build time.

The exact tree was validated in detached worktrees with lockfile-installed dependencies. The existing `@astrojs/check@0.9.12` binary was invoked against both clean HEAD and the staged tree without changing package manifests or lockfiles. Clean HEAD reports 606 errors; the staged tree reports 595, with zero added file/error-code diagnostics and 11 removed diagnostics. The remaining 595 diagnostics are pre-existing and outside Phase 4 scope. The full legacy offer suite is not the Phase 4 gate: the gate runs `OfferContractTests`; legacy `ServicesComparisonTests` retains pre-existing failures against the committed HEAD web data. The build retains non-blocking `/whatsapp.svg` resolution and stale Browserslist-data warnings.

Protected source-archive hashes:

```text
p4ef-web-sources-before-20261128-215512.tar.gz
ced868153ca9266fe0023d19596bd71271a2f17e9ef6fd37813bd4c5fdd25faf

p4ef-root-sources-before-20261128-215512.tar.gz
aa47159ea39f06041e93f590366a09ef31b870e2629ca317c38c7cbc5d10ab50
```

#### Deferred gates

- The 130 View Live city schemas retain `Rp 12.000 - Rp 175.000`; five platform indexes retain `Rp 25.000 - Rp 175.000`. Route-level schema-price treatment and visible-price changes remain deferred.
- Existing visible city-page/UI contract copy, broad article-host cleanup, mass article rewrites, city/article generator execution, and R2 fallback sanitation remain outside this batch.
- The 595 pre-existing `astro check` diagnostics are a separate type-remediation backlog; this batch adds none and removes 11.
- The approved local web commit and scoped root commit are complete. Push, deployment, rollback, D1/R2/GSC/article/cron mutation, deletion, redirects, and new/changed `noindex` behavior remain unapproved.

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
| S0 — Evidence plane | Unified report, D1/sitemap reconciliation, source freshness, truthful partial failures, unique cron identities | Phase 0 baselines | Local implementation complete: repeatable snapshots, contract validation, zero writes, and explicit stale/degraded sources; production job remains disabled |
| S1 — Publication integrity | Shared validation gate, quarantine, transactional publication, post-deploy verification, indexing enqueue after confirmation | Phases 1, 2, and 5 | No failed build/deploy can leave a slug marked published or submitted |
| S2 — Technical validation | JSON-LD, canonical, News XML, sitemap freshness, LLM artifact, and CWV validators | Canonical source tree and Core Offer | Clean build fails on confirmed schema/discovery defects; no cross-domain artifacts |
| S3 — Indexing diagnosis | Live-sitemap inspection rotation, root-cause lag buckets, remediation manifests | S0 and valid GSC credentials | Every failed inspection is traceable; unknown is excluded from failure denominators |
| S4 — Content mesh and demand routing | D1-published internal-link mesh, orphan detection, GSC query-to-page routing, commercial intent scoring | S1, S2, and Phase 7 quality gates | No draft links; commercial pages receive relevant article links; opportunities retain GSC provenance |
| S5 — Controlled ramp | Advisory hold/rollback policy and owner-approved manual halt | S0–S4 and explicit approval | Auto-increase remains disabled; rollback is deterministic and audited |

### Acceptance criteria for the adaptation

- [x] The unified report is snapshot-only, repeatable, and cannot mutate D1, R2, queue state, cron settings, or deployments.
- [x] Published URL counts reconcile between D1 and the live sitemap, with every delta explained.
- [x] `unknown` URLs are reported separately and excluded from index-rate and discovery-gap denominators.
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
